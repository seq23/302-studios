// A 302 client studio (the default e2e kind) sends /privacy and /terms to 302's own pages
// (worker/routes/legal.ts uses302Legal): proved on the redirect itself, not by following it to the live site.
// A host-accounts studio keeps its own pages: legal-pages-host.spec.ts (npm run e2e:host).
import { expect, test } from "@playwright/test";

test.describe("client studio: privacy and terms are 302's", () => {
  for (const [p, to] of [["/privacy", "https://my302studio.com/privacy"], ["/terms", "https://my302studio.com/terms"]]) {
    test(`${p} is a 302 redirect to ${to}`, async ({ request }) => {
      const res = await request.get(p, { maxRedirects: 0 });
      expect(res.status()).toBe(302);
      expect(res.headers()["location"]).toBe(to);
    });
  }
  test("the login card still shows the Privacy and Terms links", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    await page.goto("/");
    await expect(page.locator(".login-card").getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
    await expect(page.locator(".login-card").getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
    await ctx.close();
  });
});
