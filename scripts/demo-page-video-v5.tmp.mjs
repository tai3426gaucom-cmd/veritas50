// Records /demo page — same flow as Veritas50_Demo_v5.mp4, updated for the
// current tabbed console UI. Silent, English captions on-page.
// Usage: node scripts/demo-page-video-v5.tmp.mjs  (requires `npm run demo` running)
// Output: ./video-tmp-demo3/*.webm → ffmpeg → Veritas50_Demo_v7.mp4
import { chromium } from "playwright";
import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIDEO_DIR = join(root, "video-tmp-demo3");
const URL = "http://localhost:3000/demo";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(VIDEO_DIR, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: VIDEO_DIR, size: { width: 1440, height: 900 } },
  locale: "en-US",
});
const page = await context.newPage();
page.setDefaultTimeout(30000);

await page.goto(URL, { waitUntil: "networkidle" });
await sleep(9000); // hero + progress chips + audit feed populate

// gentle scroll through hero → steps so layout reads top-to-bottom
await page.mouse.wheel(0, 350);
await sleep(2500);
await page.mouse.wheel(0, -350);
await sleep(2000);

// Step 1 — instant certificate
await page.locator(".demo-steps-grid .demo-step").nth(0).locator(".demo-btn").click();
await page.waitForSelector(".demo-result.ok", { timeout: 30000 });
await sleep(5000);

// Step 2 — velocity freeze burst
await page.locator(".demo-steps-grid .demo-step").nth(1).locator(".demo-btn").click();
await page.waitForSelector(".demo-result.bad", { timeout: 60000 });
await sleep(5000);

// Step 3 — Base Sepolia settlement card
await page.locator(".demo-step", { hasText: "Live on Base Sepolia" }).scrollIntoViewIfNeeded();
await sleep(8000);

// Audit feed
await page.locator(".demo-feed").scrollIntoViewIfNeeded();
await sleep(8000);

// CTA → operator console
await page.locator(".demo-cta .demo-btn").scrollIntoViewIfNeeded();
await sleep(2000);
await page.locator(".demo-cta .demo-btn").click();
await page.waitForSelector(".api-pill", { timeout: 30000 });
await sleep(4000); // hold dashboard top: flow bar, agents, KPIs

// Connect modal — cycle all 4 tabs: MCP / SDK / Plugin / Register Agent API
await page.locator(".connect-btn").click();
await sleep(2500);
for (const i of [0, 1, 2, 3]) {
  await page.locator(".modal-tabs button").nth(i).click();
  await sleep(1800);
}
await page.locator(".modal-head .secondary").click().catch(() => {});
await sleep(1200);

// Agents view — registered agents, scores, verified badges
await page.locator(".side-nav .nav-btn").nth(1).click();
await sleep(5000);
await page.mouse.wheel(0, 500);
await sleep(3000);

await context.close();
await browser.close();

const files = readdirSync(VIDEO_DIR).filter((f) => f.endsWith(".webm"));
if (!files.length) throw new Error("no webm produced");
renameSync(join(VIDEO_DIR, files.sort().pop()), join(root, "Veritas50_Demo_v7.webm"));
console.log("saved Veritas50_Demo_v7.webm");
