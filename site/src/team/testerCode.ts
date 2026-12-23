// One Stripe promotion code per founding tester, so it is known which tester sent which customer. Made on the tester
// coupon with the tester's email on it; asked for again, the same code comes back. No key yet = nothing is made and
// the Studios page says so; the daily run makes them once Stripe is connected.
import { codesReady, stripeCall, StripeError, type Deps, type TrialEnv } from "../trial/stripe";

export type CodeResult = { ok: true; code: string } | { ok: false; why: "not_a_tester" | "not_connected" | "stripe" };

/** NOVA50 from "Nova": the letters and digits of the business name, then 50. */
export const codeBase = (name: string): string => (name.normalize("NFKD").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "TESTER") + "50";

interface Tester {
  name: string;
  owner_email: string;
  tester_free_until: string | null;
  tester_code: string | null;
}

async function create(env: TrialEnv, deps: Deps, code: string, slug: string, email: string): Promise<{ id: string }> {
  const params = { code, "metadata[tester_email]": email, "metadata[slug]": slug };
  const coupon = env.STRIPE_TESTER_COUPON!;
  const idem = `tester-code:${slug}:${code}`;
  try {
    return await stripeCall<{ id: string }>(env, deps, "POST", "/v1/promotion_codes", { ...params, "promotion[type]": "coupon", "promotion[coupon]": coupon }, idem);
  } catch (e) {
    // An account on an older API version names the coupon directly.
    if (!(e instanceof StripeError) || e.code !== "parameter_unknown") throw e;
    return stripeCall<{ id: string }>(env, deps, "POST", "/v1/promotion_codes", { ...params, coupon }, `${idem}:old`);
  }
}

/** This tester's code: the saved one, the one Stripe already has for them, or a new one. */
export async function testerCode(env: TrialEnv, deps: Deps, slug: string): Promise<CodeResult> {
  const db = env.DB!;
  const t = await db.prepare("SELECT name, owner_email, tester_free_until, tester_code FROM team_handovers WHERE slug = ?").bind(slug).first<Tester>();
  if (!t?.tester_free_until) return { ok: false, why: "not_a_tester" };
  if (t.tester_code) return { ok: true, code: t.tester_code };
  if (!codesReady(env)) return { ok: false, why: "not_connected" };
  const save = async (code: string, id: string): Promise<CodeResult> => {
    await db.prepare("UPDATE team_handovers SET tester_code = ?, tester_promo_id = ? WHERE slug = ? AND tester_code IS NULL").bind(code, id, slug).run();
    return { ok: true, code };
  };
  try {
    const base = codeBase(t.name);
    for (let n = 1; n <= 20; n++) {
      const code = n === 1 ? base : `${base}${n}`;
      if (await db.prepare("SELECT 1 FROM team_handovers WHERE tester_code = ?").bind(code).first()) continue;
      const list = await stripeCall<{ data?: any[] }>(env, deps, "GET", "/v1/promotion_codes", { code, active: "true", limit: "1" });
      const there = list.data?.[0];
      // Made before but not saved (a lost answer): take it. Somebody else's: try the next number.
      if (there) {
        if (there.metadata?.slug === slug && there.metadata?.tester_email === t.owner_email) return save(code, String(there.id));
        continue;
      }
      return save(code, String((await create(env, deps, code, slug, t.owner_email)).id));
    }
    return { ok: false, why: "stripe" };
  } catch (e) {
    console.warn("tester.code.failed", slug, (e as { code?: string })?.code ?? "unknown");
    return { ok: false, why: "stripe" };
  }
}

/** Daily: every tester without a code gets one. */
export async function testerCodes(env: TrialEnv, deps: Deps): Promise<{ made: number; failed: number }> {
  if (!env.DB || !codesReady(env)) return { made: 0, failed: 0 };
  const { results } = await env.DB.prepare("SELECT slug FROM team_handovers WHERE tester_free_until IS NOT NULL AND tester_code IS NULL ORDER BY slug LIMIT 50").all<{ slug: string }>();
  let made = 0;
  let failed = 0;
  for (const { slug } of results ?? []) {
    if ((await testerCode(env, deps, slug)).ok) made++;
    else failed++;
  }
  return { made, failed };
}
