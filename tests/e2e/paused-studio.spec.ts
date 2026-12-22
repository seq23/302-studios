import { expect, test } from "@playwright/test";

// The team's Pause makes every /api answer a 423 with its own words (worker/lib/studioState.ts).
// The client must see those words, never "check your connection" (found live on studio1, 22 Dec 2026).
test("a paused studio shows the pause notice, not a connection error", async ({ page }) => {
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 423, json: { error: "This studio is paused. Contact 302 Studios to turn it back on.", paused: true } }),
  );
  await page.goto("/");
  await expect(page.getByText("This studio is paused. Contact 302 Studios to turn it back on.")).toBeVisible();
  await expect(page.getByText(/check your connection/i)).toHaveCount(0);
});

test("a server that does not answer still says to check the connection", async ({ page }) => {
  await page.route("**/api/me", (route) => route.fulfill({ status: 503, json: { error: "Down for a moment." } }));
  await page.goto("/");
  await expect(page.getByText(/check your connection/i)).toBeVisible();
});
