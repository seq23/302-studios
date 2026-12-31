// The private registry: a client studio handed over at my302studio.com/team/new. Its name (and owner email and
// logo) live ONLY in the team D1; this repo is public. At deploy time the studios are read back through a signed
// call (GET /api/team/registry, HMAC with TEAM_ADMIN_KEY: the same signing as shared/teamSign.ts) and written to
// studios/.private/<slug>.json, which is gitignored (validator private-registry-untracked). The committed
// wrangler.jsonc and site/src/team/studios.json are generated from the PUBLIC registry only (studio.mjs gen).
import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ACCENT_RE } from "./accent.mjs";

export const SITE = "https://my302studio.com";
export const PRIVATE_DIR = path.join("studios", ".private");
export const privateDirOf = (root) => path.join(root, PRIVATE_DIR);
export const SLUG_RE = /^studio[0-9]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What every new client studio starts from (the same as studios/studio1.json, minus what is its own). */
export const CLIENT_TEMPLATE = {
  ownerName: "Owner",
  theme: "slate",
  kind: "client",
  audienceTimezone: "America/Chicago",
  photoPosts: { on: false, platforms: ["facebook", "instagram", "tiktok", "pinterest"], headsUpHours: 24, postHour: 11 },
  studioRules: { cta_phrases: [], cta_link: "", bar: 70, place_words: [], prices: false, clip_target: { min: 6, max: 10 } },
  upgrades: {
    pausePosting: true, bulkCalendar: true, postCheck: true, smartFill: true, emailDigest: true, lanes: true, workView: true,
    keepPartly: true, calendarQueue: true, liveFeedback: true, brandExamples: true, longEdit: true, voiceWhenChosen: true, pinnedModels: true,
  },
  // The ONE shared Google web client (RUNBOOK secrets table): without it a handed-over client cannot connect YouTube
  // (studio2's first hand-over, 22 Dec 2026, came up with no Google keys).
  hostSecrets: { GITHUB_DISPATCH_TOKEN: "file:GITHUB_DISPATCH_TOKEN", GOOGLE_CLIENT_ID: "file:GOOGLE_CLIENT_ID", GOOGLE_CLIENT_SECRET: "file:GOOGLE_CLIENT_SECRET" },
  jobSecretOnHostRepo: true,
  // 302 stores every client studio's files: its own <slug>-302-media bucket on 302's account, 40 GB
  // (worker/domain/tidy.ts HOST_STORAGE). Without this a new studio deploys with no storage at all.
  hostStorageGb: 40,
};

/** One registry entry from a site row. Pure. A row that is not shaped right is refused, never half-built. */
export function buildStudioEntry({ slug, name, d1_id, brand_accent }) {
  if (!SLUG_RE.test(slug ?? "")) throw new Error("private registry: a row has a slug that is not studioN");
  if (typeof name !== "string" || name.trim().length < 2 || name.length > 80 || /[\u0000-\u001f<>"`\\]/.test(name)) throw new Error(`private registry: ${slug} has a name that is not valid`);
  if (d1_id != null && !UUID_RE.test(d1_id)) throw new Error(`private registry: ${slug} has a storage id that is not valid`);
  // The client's colour: only a plain #rrggbb ever reaches a theme (accentVars refuses anything else too).
  if (brand_accent != null && !ACCENT_RE.test(brand_accent)) throw new Error(`private registry: ${slug} has a brand colour that is not #rrggbb`);
  return {
    slug,
    worker: `${slug}-302`,
    hostname: `${slug}.my302studio.com`,
    appName: name,
    ...(brand_accent ? { brandAccent: brand_accent } : {}),
    ...CLIENT_TEMPLATE,
    d1: { name: `${slug}-302-db`, ...(d1_id ? { id: d1_id } : {}) },
    r2: { bucket: `${slug}-302-media` },
  };
}

const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
/** Signed headers, the shape shared/teamSign.ts verifies. */
export function signHeaders(key, method, pathAndQuery, now = Date.now()) {
  const exp = String(now + 2 * 60_000);
  return { "X-Team-Exp": exp, "X-Team-Sig": hmac(key, `${method.toUpperCase()}\n${pathAndQuery}\n${exp}`) };
}
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export async function signedCall({ key, method, pathname, body, fetcher = fetch, site = SITE }) {
  if (!key || key.length < 32) throw new Error("TEAM_ADMIN_KEY is missing or too short");
  const text = body === undefined ? undefined : JSON.stringify(body);
  const pq = text === undefined ? pathname : `${pathname}?h=${sha256(text)}`;
  const r = await fetcher(`${site}${pq}`, {
    method,
    headers: { ...signHeaders(key, method, pq), ...(text === undefined ? {} : { "content-type": "application/json" }) },
    body: text,
    signal: AbortSignal.timeout(20_000),
  });
  return r;
}

/** The handed-over studios, or a thrown error. An unsigned-looking answer, an error or junk is never "no studios". */
export async function fetchPrivateRegistry({ key, fetcher = fetch, site = SITE }) {
  const r = await signedCall({ key, method: "GET", pathname: "/api/team/registry", fetcher, site });
  if (!r.ok) throw new Error(`private registry: the site answered ${r.status}`);
  const j = await r.json().catch(() => null);
  if (!j || !Array.isArray(j.studios)) throw new Error("private registry: the site's answer was not a studio list");
  return j.studios;
}

/**
 * Write studios/.private/<slug>.json. With `only`, that one slug (any status: it is being made now); without,
 * every studio that is live or invited and has its storage. Names are masked in Actions logs. Returns the slugs.
 */
export function writePrivateEntries(root, rows, { only = null, env = process.env, say = console.log } = {}) {
  const dir = privateDirOf(root);
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const row of rows) {
    if (only ? row.slug !== only : !(row.d1_id && (row.status === "live" || row.status === "invited"))) continue;
    const entry = buildStudioEntry(row);
    // Anything that prints a var (wrangler deploy) must not show a client's name in a public log.
    if (env.GITHUB_ACTIONS) say(`::add-mask::${entry.appName}`);
    writeFileSync(path.join(dir, `${entry.slug}.json`), JSON.stringify(entry, null, 2) + "\n", { mode: 0o600 });
    written.push(entry.slug);
  }
  if (only && !written.length) throw new Error(`private registry: ${only} is not on the site's list`);
  return written;
}

/** The entries already written here (raw, before urls are derived). */
export function readPrivateEntries(root) {
  const dir = privateDirOf(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^studio[0-9]+\.json$/.test(f))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
}
