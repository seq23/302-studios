// Captures the sample-studio screens shown on the my302studio.com home page.
// Run: node scripts/home-shots.mjs [baseUrl]   (default https://demo.my302studio.com)
// Playwright (headless Chromium, 390 px phone, 2x) -> sharp -> site/public/shots/*.webp.
// Sample data only: the demo studio is a pretend creator with licensed faceless stock footage.
// A screen that shows an empty state or a blank page is NOT saved (the run says SKIPPED).
import { chromium } from "playwright";
import sharp from "sharp";
import { mkdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const base = (process.argv[2] || "https://demo.my302studio.com").replace(/\/$/, "");
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "site", "public", "shots");
mkdirSync(out, { recursive: true });
const W = 390, H = 844, MAX = 100 * 1024;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

async function open(path) {
  const page = await ctx.newPage();
  await page.goto(base + path, { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  const text = await page.evaluate(() => document.body.innerText);
  if (!text.includes("Sample studio, pretend data.")) throw new Error(`${path}: sample banner missing, not a sample studio`);
  return { page, text };
}

// name, path, what must be on the screen, what must not, how to frame it
const shots = [
  { name: "review", path: "/review", need: "New posts to look at", bad: [],
    async frame(page) {
      // the third clip card: its footage bottom, title, caption and Approve button, under the sticky banner
      const approve = page.getByRole("button", { name: "Approve", exact: true }).nth(2);
      await approve.scrollIntoViewIfNeeded();
      const top = await approve.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
      await page.evaluate((y) => window.scrollTo(0, y), top - 600);
      await page.waitForTimeout(1500);
    } },
  { name: "work", path: "/work", need: "What the studio is making", bad: [], async frame() {} },
  { name: "home", path: "/", need: "9 new posts to look at", bad: [], clip: { x: 0, y: 0, width: W, height: 312 }, async frame() {} },
  { name: "voice", path: "/voice", need: "Automatic voice overs", bad: [],
    async frame(page) { await page.evaluate(() => window.scrollTo(0, 215)); await page.waitForTimeout(500); } },
  { name: "posts", path: "/calendar", need: "Posts", bad: ["No posts coming", "Nothing is planned to go out"], clip: { x: 0, y: 0, width: W, height: 330 },
    async frame(page) {
      // the first day of the list: its date and first two post rows (thumbnail, title, Open), under the sticky banner.
      // Only the first day is kept: later rows are sample posts whose thumbnails do not always match their titles.
      const open = page.getByRole("button", { name: /^Open/ }).first();
      await open.scrollIntoViewIfNeeded();
      const top = await open.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
      await page.evaluate((y) => window.scrollTo(0, y - 110), top);
      await page.waitForTimeout(1500);
    } },
];

for (const s of shots) {
  const { page, text } = await open(s.path);
  const bad = s.bad.find((b) => text.includes(b));
  if (!text.includes(s.need) || bad) {
    console.log(`SKIPPED ${s.name}: ${bad ? `shows "${bad}"` : `missing "${s.need}"`}`);
    await page.close();
    continue;
  }
  await s.frame(page);
  const png = await page.screenshot(s.clip ? { clip: s.clip } : {});
  let width = W * 2, q = 80, buf;
  for (;;) {
    buf = await sharp(png).resize({ width }).webp({ quality: q }).toBuffer();
    if (buf.length <= MAX || (q <= 55 && width <= 560)) break;
    if (q > 55) q -= 5; else width -= 40;
  }
  const meta = await sharp(buf).metadata();
  await sharp(buf).toFile(join(out, `${s.name}.webp`));
  console.log(`${s.name}.webp ${meta.width}x${meta.height} ${statSync(join(out, `${s.name}.webp`)).size} bytes (q${q})`);
  await page.close();
}
await browser.close();
