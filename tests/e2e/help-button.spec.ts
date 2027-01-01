// The "?" on a phone never sits on top of anything: at 320 and 390 px, on every screen, scrolled all
// the way down, no line of text and no control is under it. It used to float over the ends of lines.
import { expect, test, type Page } from "@playwright/test";
import { TOUR_OFF } from "./demo";

const SCREENS = [
  "/", "/dump", "/photos", "/review", "/calendar", "/calendar/bin", "/brain", "/research", "/stats", "/voice",
  "/settings", "/start", "/setup", "/settings/connections", "/clipping", "/deals", "/deals/sponsored",
  "/lanes", "/work", "/brand-examples", "/help",
];

/** What the button covers right now: visible words and controls whose box crosses its box. */
function covered(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const help = document.querySelector(".help-btn");
    if (!help) return ["no help button"];
    const h = help.getBoundingClientRect();
    const hits = (r: DOMRect) => r.width > 0 && r.height > 0 && r.left < h.right - 1 && r.right > h.left + 1 && r.top < h.bottom - 1 && r.bottom > h.top + 1;
    const skip = (e: Element) => help.contains(e) || !!e.closest(".tabbar, .toast-host") || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const out: string[] = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const words = (node.textContent ?? "").trim();
      if (!words || skip(node.parentElement!)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      if ([...range.getClientRects()].some(hits)) out.push(words.slice(0, 40));
    }
    for (const e of document.querySelectorAll(".page button, .page a, .page input, .page select, .page textarea")) {
      if (!skip(e) && hits(e.getBoundingClientRect())) out.push(`<${e.tagName.toLowerCase()}> ${(e.textContent ?? "").trim().slice(0, 30)}`);
    }
    return out;
  });
}

test("the help button covers no text or control on a phone", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "phone widths only");
  test.setTimeout(240_000);
  await page.addInitScript(TOUR_OFF);
  const bad: string[] = [];
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 });
    for (const path of SCREENS) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.locator(".help-btn"), `${path} has its help button`).toBeVisible();
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      for (let y = 0; y < height; y += 120) {
        await page.evaluate((to) => window.scrollTo(0, to), y);
        const under = await covered(page);
        if (under.length) {
          bad.push(`${width}px ${path} scrolled ${y}: ${under.slice(0, 3).join(" | ")}`);
          break;
        }
      }
    }
  }
  expect(bad).toEqual([]);
});
