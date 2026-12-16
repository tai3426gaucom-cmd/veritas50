// Records the 4-scene Base Sepolia E2E demo → video-tmp/sceneN.webm
// Requires playwright chromium. Run: node scripts/demo-video-onchain.mjs
import { chromium } from "playwright";
import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VDIR = join(root, "video-tmp");
mkdirSync(VDIR, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function record(name, url, actions, seconds) {
  const dir = join(VDIR, name);
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir, size: { width: 1280, height: 720 } },
    locale: "en-US",
  });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "networkidle", timeout: 45000 }).catch(() => {});
  await sleep(1200);
  if (actions) await actions(page);
  await sleep(seconds * 1000);
  await ctx.close();
  await browser.close();
  const f = readdirSync(dir).find(f => f.endsWith(".webm"));
  renameSync(join(dir, f), join(VDIR, `${name}.webm`));
  console.log("saved", name);
}

// Scene 1 (15s): production dashboard home
await record("scene1", "https://veritas50.dev/", async (page) => {
  await sleep(4000);
  await page.mouse.wheel(0, 500); await sleep(2500);
  await page.mouse.wheel(0, -500); await sleep(1500);
}, 8);

// Scene 2 (20s): Payment Cert issued + verify response
await record("scene2", "file:///" + join(root, "docs/demo/cert-ok.html").split("\\").join("/"), null, 17);

// Scene 3 (15s): State Guard block (hash mismatch → cancelled, funds safe)
await record("scene3", "file:///" + join(root, "docs/demo/cert-blocked.html").split("\\").join("/"), null, 12);

// Scene 4 (20s): BaseScan batchSettle tx
await record("scene4", "https://sepolia.basescan.org/tx/0x1b05a695b35a59665b0e20b393ab6e4e8cfcc206948d58c339d2c53beca56847", async (page) => {
  await sleep(5000);
  await page.mouse.wheel(0, 600); await sleep(3000);
  await page.mouse.wheel(0, 400); await sleep(2000);
}, 10);

console.log("all scenes recorded");
