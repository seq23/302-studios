// Connect a Stripe account to my302studio.com with one command (docs/302/STRIPE-SETUP.md).
//
//   pbpaste | node scripts/stripe-setup.mjs          (the key on stdin, or in the STRIPE_KEY env var)
//
// Makes, once each (a second run reuses them): the $50 a month price, the $500 setup price, the tester coupon (50% off,
// once), the webhook endpoint with its four events, and the customer portal settings. Writes the ids into
// site/wrangler.jsonc and puts the two secrets on the site Worker from stdin. The key is never taken from the command
// line and never printed. It does not open sign-up: TRIAL_SIGNUP_ENABLED is not touched.
//
// Docs read 22 Dec 2026: docs.stripe.com/api/prices/create and /list, /api/coupons/create,
// /api/webhook_endpoints/create, /api/customer_portal/configurations/create, /keys (restricted keys).
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const APP = "302-studios";
export const HOOK_URL = "https://my302studio.com/api/stripe/webhook";
export const EVENTS = ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted", "invoice.paid"];
export const COUPON_ID = "302_TESTER_HALF";
export const PRICES = {
  STRIPE_PRICE_MONTHLY: { lookup: "302_studio_monthly_5000", cents: 5000, monthly: true, product: "302 Studios monthly" },
  STRIPE_PRICE_SETUP: { lookup: "302_studio_setup_50000", cents: 50000, monthly: false, product: "302 Studios setup" },
};
/** What the one restricted key needs. Printed by the script and listed in the doc. */
export const KEY_SCOPES = [
  ["Products", "Write"],
  ["Prices", "Write"],
  ["Coupons", "Write"],
  ["Promotion Codes", "Write"],
  ["Webhook Endpoints", "Write"],
  ["Customer portal", "Write"],
  ["Checkout Sessions", "Write"],
  ["Invoices (and Invoice Items)", "Write"],
  ["Subscriptions", "Read"],
];

const hide = (s) => String(s).replace(/\b(sk|rk)_(test|live)_[\w*]+/g, "$1_$2_...").replace(/whsec_\w+/g, "whsec_...");

function client(key, fetcher) {
  return async (method, p, params = {}) => {
    const qs = new URLSearchParams(params).toString();
    const headers = { Authorization: `Bearer ${key}` };
    const init = { method, headers };
    if (method === "POST") {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      init.body = qs;
    }
    const r = await fetcher(`https://api.stripe.com${p}${method === "GET" && qs ? `?${qs}` : ""}`, init);
    const body = await r.json().catch(() => null);
    if (!r.ok || !body) {
      const e = new Error(hide(`Stripe ${method} ${p} answered ${r.status}: ${body?.error?.message ?? body?.error?.code ?? "no readable answer"}`));
      e.status = r.status;
      e.code = body?.error?.code;
      throw e;
    }
    return body;
  };
}

/** The whole setup. Everything outside Stripe (Worker secrets, the config file) comes in, so a test can fake it all. */
export async function setupStripe({ key, fetcher, worker, vars, log }) {
  const mode = /^(sk|rk)_(test|live)_\w{8,}$/.exec(key)?.[2];
  if (!mode) throw new Error("That is not a Stripe secret or restricted key (it starts sk_ or rk_, then test_ or live_).");
  const api = client(key, fetcher);
  log(`Stripe ${mode.toUpperCase()} mode.`);
  // Read everything first, so a key with a missing permission stops before anything is made.
  for (const p of ["/v1/products", "/v1/prices", "/v1/coupons", "/v1/promotion_codes", "/v1/webhook_endpoints", "/v1/billing_portal/configurations", "/v1/checkout/sessions", "/v1/invoices", "/v1/invoiceitems", "/v1/subscriptions"]) await api("GET", p, { limit: "1" });
  // The Worker must be reachable too, before Stripe is changed.
  const secrets = await worker.secretNames();

  for (const [name, want] of Object.entries(PRICES)) {
    const found = (await api("GET", "/v1/prices", { "lookup_keys[0]": want.lookup, active: "true", limit: "1" })).data?.[0];
    const right = found && found.unit_amount === want.cents && found.currency === "usd" && (want.monthly ? found.recurring?.interval === "month" && found.recurring?.interval_count === 1 : !found.recurring);
    const price = right
      ? found
      : await api("POST", "/v1/prices", {
          unit_amount: String(want.cents),
          currency: "usd",
          ...(want.monthly ? { "recurring[interval]": "month" } : {}),
          "product_data[name]": want.product,
          lookup_key: want.lookup,
          transfer_lookup_key: "true",
        });
    vars.write(name, price.id);
    log(`${name} ${price.id} (${right ? "already there" : "made"})`);
  }

  let coupon = null;
  try {
    coupon = await api("GET", `/v1/coupons/${COUPON_ID}`);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  const madeCoupon = !coupon;
  if (!coupon) coupon = await api("POST", "/v1/coupons", { id: COUPON_ID, percent_off: "50", duration: "once", name: "Founding tester: half off setup" });
  if (coupon.percent_off !== 50 || coupon.duration !== "once" || coupon.valid === false) throw new Error(`Coupon ${COUPON_ID} exists but is not "50% off, once". Delete it in the Stripe Dashboard and run this again.`);
  vars.write("STRIPE_TESTER_COUPON", coupon.id);
  log(`STRIPE_TESTER_COUPON ${coupon.id} (${madeCoupon ? "made" : "already there"})`);

  const events = Object.fromEntries(EVENTS.map((ev, i) => [`enabled_events[${i}]`, ev]));
  const same = ((await api("GET", "/v1/webhook_endpoints", { limit: "100" })).data ?? []).filter((e) => e.url === HOOK_URL);
  // Stripe shows a signing secret only when an endpoint is made. Keep one only if this script made it, wrote down its id,
  // and the Worker still holds a secret; otherwise make a new one (and put its secret) before removing the old.
  const kept = same.find((e) => e.id === vars.read("STRIPE_WEBHOOK_ID") && e.metadata?.app === APP);
  if (kept && secrets.includes("STRIPE_WEBHOOK_SECRET")) {
    await api("POST", `/v1/webhook_endpoints/${kept.id}`, { ...events, disabled: "false" });
    log(`webhook ${kept.id} (already there)`);
  } else {
    const made = await api("POST", "/v1/webhook_endpoints", { url: HOOK_URL, ...events, "metadata[app]": APP });
    try {
      await worker.putSecret("STRIPE_WEBHOOK_SECRET", made.secret);
    } catch (e) {
      await api("DELETE", `/v1/webhook_endpoints/${made.id}`);
      throw e;
    }
    vars.write("STRIPE_WEBHOOK_ID", made.id);
    log(`webhook ${made.id} (made; its signing secret is on the Worker)`);
    for (const e of same) {
      if (e.metadata?.app === APP) {
        await api("DELETE", `/v1/webhook_endpoints/${e.id}`);
        log(`webhook ${e.id} (the old one, removed)`);
      } else log(`NOTE: ${e.id} points at the same address and was not made here. Delete it in the Stripe Dashboard.`);
    }
  }

  const portal = {
    "features[subscription_cancel][enabled]": "true",
    "features[subscription_cancel][mode]": "immediately",
    "features[payment_method_update][enabled]": "true",
    "features[invoice_history][enabled]": "true",
    default_return_url: "https://my302studio.com/start",
    "business_profile[privacy_policy_url]": "https://my302studio.com/privacy",
    "business_profile[terms_of_service_url]": "https://my302studio.com/terms",
  };
  const ours = ((await api("GET", "/v1/billing_portal/configurations", { limit: "100", active: "true" })).data ?? []).find((c) => c.metadata?.app === APP);
  const config = ours ? await api("POST", `/v1/billing_portal/configurations/${ours.id}`, portal) : await api("POST", "/v1/billing_portal/configurations", { ...portal, "metadata[app]": APP });
  vars.write("STRIPE_PORTAL_CONFIG", config.id);
  log(`STRIPE_PORTAL_CONFIG ${config.id} (${ours ? "already there" : "made"})`);

  // Last, so a half-finished run leaves the Worker without a working key.
  await worker.putSecret("STRIPE_SECRET_KEY", key);
  log("STRIPE_SECRET_KEY is on the Worker.");
  return { mode };
}

// ---------- the real Worker and config file ----------
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ACCOUNT = "a1810250cfca42bb1d203099bf7f286c";

/** `"NAME": "value"` in site/wrangler.jsonc. */
export function varsFile(file) {
  const find = (name) => new RegExp(`("${name}"\\s*:\\s*")([^"]*)(")`);
  return {
    read: (name) => find(name).exec(readFileSync(file, "utf8"))?.[2] ?? "",
    write: (name, value) => {
      const text = readFileSync(file, "utf8");
      if (!/^[\w-]+$/.test(value) || !find(name).test(text)) throw new Error(`${name} could not be written into ${file}`);
      writeFileSync(file, text.replace(find(name), `$1${value}$3`));
    },
  };
}

/** wrangler, signed in to 302's own account; a secret value only ever goes in on stdin. */
function wranglerWorker() {
  const bin = process.env.WRANGLER || path.join(ROOT, "node_modules/.bin/wrangler");
  const env = { ...process.env, HOME: path.join(homedir(), ".config", "302-cloudflare"), CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.STRIPE_KEY;
  const run = (args, input) => {
    const r = spawnSync(bin, args, { cwd: path.join(ROOT, "site"), env, input, encoding: "utf8" });
    if (r.status !== 0) throw new Error(hide(`wrangler ${args.slice(0, 3).join(" ")} failed: ${(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" ")} (the 302 Cloudflare sign-in: HOME=~/.config/302-cloudflare wrangler login)`));
    return r.stdout;
  };
  return {
    secretNames: async () => JSON.parse(run(["secret", "list", "--format", "json"])).map((s) => s.name),
    putSecret: async (name, value) => void run(["secret", "put", name], value),
  };
}

async function main() {
  if (process.argv.length > 2) throw new Error("This takes no arguments. Never put a key on a command line: pipe it in, e.g. pbpaste | node scripts/stripe-setup.mjs");
  let key = (process.env.STRIPE_KEY ?? "").trim();
  if (!key) {
    if (process.stdin.isTTY) throw new Error(`Give the key on stdin (pbpaste | node scripts/stripe-setup.mjs) or in STRIPE_KEY. The restricted key needs: ${KEY_SCOPES.map(([r, a]) => `${r} ${a}`).join(", ")}.`);
    for await (const chunk of process.stdin) key += chunk;
    key = key.trim();
  }
  const { mode } = await setupStripe({ key, fetcher: fetch, worker: wranglerWorker(), vars: varsFile(path.join(ROOT, "site/wrangler.jsonc")), log: (m) => console.log(m) });
  console.log(`Done (${mode} mode). Commit site/wrangler.jsonc and merge it so the site is published with these ids. Sign-up stays closed until TRIAL_SIGNUP_ENABLED is "1".`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`NAMED STOP: ${hide(e?.message ?? e)}`);
    process.exit(1);
  });
}
