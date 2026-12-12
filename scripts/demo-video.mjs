// Automated demo-video recorder for grant reviewers.
// Records http://localhost:3000 (parent console) with Playwright recordVideo.
// Requires `npm run demo` (or dev:server + dev:web) already running.
// Output: ./Veritas50_Demo_Video.webm  (gitignored — local artifact only)
// Usage:  node scripts/demo-video.mjs
import { chromium } from "playwright";
import { mkdirSync, readdirSync, renameSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIDEO_DIR = join(root, "video-tmp");
const OUT = join(root, "Veritas50_Demo_Video.webm");
const URL = process.env.DEMO_URL ?? "http://localhost:3000";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function smoothScroll(page, toY, stepPx = 500, stepMs = 350) {
  await page.evaluate(async ({ toY, stepPx, stepMs }) => {
    const start = window.scrollY;
    const dir = Math.sign(toY - start);
    for (let y = start; dir > 0 ? y < toY : y > toY; y += dir * stepPx) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, stepMs));
    }
    window.scrollTo(0, toY);
  }, { toY, stepPx, stepMs });
}

async function scrollToText(page, text) {
  await page.evaluate((txt) => {
    const els = [...document.querySelectorAll("h2,h3,b,td,th")];
    const el = els.find((e) => e.textContent?.toLowerCase().includes(txt.toLowerCase()));
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, text);
  await sleep(2400);
}

mkdirSync(VIDEO_DIR, { recursive: true });
if (existsSync(OUT)) { /* keep previous take */ }

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: VIDEO_DIR, size: { width: 1440, height: 900 } },
  locale: "en-US",
});
const page = await context.newPage();
page.setDefaultTimeout(20000);

// ---------- Scene 1: overview + 9-language switch ----------
await page.goto(URL, { waitUntil: "networkidle" });
await sleep(3000); // let the dashboard populate

// slow full-page scroll so reviewers see every panel
const pageHeight = await page.evaluate(() => document.body.scrollHeight);
await smoothScroll(page, pageHeight - 900);
await sleep(1500);

// back to top, switch language EN → JA → EN
await smoothScroll(page, 0, 900, 200);
await sleep(800);
const langSelect = page.locator('select[aria-label="Language"]');
await langSelect.selectOption("ja");
await sleep(3000); // hold Japanese UI
await langSelect.selectOption("en");
await sleep(2500); // back to English

// ---------- Scene 2: Security tab — alerts + blacklist ----------
const navBtn = (name) => page.locator(".nav-btn", { hasText: name }).first();
await navBtn("Security").click();
await sleep(1500);
await scrollToText(page, "Alerts");
await sleep(1500);

// ---------- Scene 3: Settlements tab — frozen certificate approval ----------
await navBtn("Settlements").click();
await sleep(1800);
const approveBtn = page.getByRole("button", { name: "Approve" }).first();
if (await approveBtn.count()) {
  await approveBtn.scrollIntoViewIfNeeded();
  await sleep(1200);
  await approveBtn.click();
  await sleep(3500); // status flips frozen → issued on refresh
} else {
  await sleep(2000);
}

// ---------- Scene 4: tamper-evident audit log detail ----------
await navBtn("Security").click();
await sleep(1500);
await scrollToText(page, "Audit");
// audit table = the table inside the .table-wrap that follows the "Audit" h2
const auditTable = page.locator('h2:has-text("Audit")').locator("xpath=following-sibling::div[1]//table");
const auditRows = auditTable.locator("tbody tr");
const rowCount = await auditRows.count();
if (rowCount) {
  const firstLogRow = auditRows.first();
  await firstLogRow.scrollIntoViewIfNeeded();
  await sleep(1200);
  await firstLogRow.click(); // expand evidence detail
  await sleep(3500); // hold the JSON evidence view
} else {
  await sleep(2000);
}

// ---------- Scene 5: home top — guarantee lock + fee rules recap ----------
await navBtn("Home").click();
await smoothScroll(page, 0, 900, 220);
await sleep(3500); // hold top cards: fee rules + guarantee locked

await page.screenshot({ path: join(root, "demo-video-last-frame.png"), fullPage: false });
await context.close(); // flushes the .webm
await browser.close();

// pick up the recorded webm and rename to the deliverable name
const files = readdirSync(VIDEO_DIR).filter((f) => f.endsWith(".webm"));
if (!files.length) throw new Error("no .webm produced — did the page record?");
const src = join(VIDEO_DIR, files.sort().pop());
renameSync(src, OUT);
console.log(`\nDemo video saved: ${OUT}`);
