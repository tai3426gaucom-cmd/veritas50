// Records the FINAL demo video (docs/demo/veritas50-demo-final.mp4, ~70s):
//   clipA public home (no token) -> clipB payments + cert-ID copy ->
//   clipC evidence modals (completed + blocked cert) -> clipD on-chain
//   3-way split evidence page. Subtitles burned per clip, then concatenated.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import http from "node:http";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = join(root, "docs", "demo", "assets");
const CLIP_DIR = join(root, "video-tmp-final");
const FONT = join(ASSETS, "segoeuib.ttf");
const TOKEN = "v50-0789ed253e3ecf54f7da608ae20bb46e628b4ff8c3a50af1";
const SITE = "https://veritas50.dev/";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(CLIP_DIR, { recursive: true });

// subtitle text files (<=45 chars/line, max 2 lines)
const SUBS = [
  ["Veritas50: Non-custodial Escrow &", "State Guard for AI Agents on Base."],
  ["Flexible 6h-48h escrow window with", "instant Payment Cert verification."],
  ["Human-readable audit summary, timeline,", "and tamper-evident SHA-256 proof."],
  ["3-way non-custodial auto-split on Base:", "Payee + Platform + Integrator."],
];
SUBS.forEach((lines, i) => lines.forEach((l, j) =>
  writeFileSync(join(ASSETS, `final-sub${i + 1}-${j + 1}.txt`), l)));

// tiny static server for the on-chain evidence page
const server = http.createServer((req, res) => {
  const f = join(ASSETS, decodeURIComponent((req.url || "/").split("?")[0]));
  try {
    const data = require("node:fs").readFileSync(f);
    res.writeHead(200, { "content-type": f.endsWith(".html") ? "text/html" : "application/octet-stream" });
    res.end(data);
  } catch { res.writeHead(404); res.end("nf"); }
});
await new Promise((r) => server.listen(8899, r));

async function record(name, fn, { token = false, port = null } = {}) {
  const dir = join(CLIP_DIR, name);
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir, size: { width: 1280, height: 720 } },
  });
  // force English UI for the international audience
  await context.addInitScript(() => localStorage.setItem("veritas_lang", "en"));
  if (token) await context.addInitScript((t) => localStorage.setItem("veritas_token", t), TOKEN);
  const page = await context.newPage();
  try { await fn(page); } catch (e) { console.log(`[${name}] action error:`, e.message); }
  const vid = page.video();
  await context.close();
  await browser.close();
  return vid.path();
}

// ---------- clipA: public home (no token) ----------
const webmA = await record("A", async (page) => {
  await page.goto(SITE);
  await page.waitForTimeout(5500);           // data loads, chart draws
  await page.mouse.wheel(0, 260);            // gentle scroll
  await page.waitForTimeout(2500);
  await page.mouse.wheel(0, 260);
  await page.waitForTimeout(3500);
});
console.log("clipA done");

// ---------- clipB: payments + cert-ID copy ----------
const webmB = await record("B", async (page) => {
  await page.goto(SITE);
  await page.waitForTimeout(4500);
  await page.evaluate(() => [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "Payments")?.click());
  await page.waitForFunction(() => document.querySelectorAll("tbody tr").length > 10, { timeout: 20000 });
  await page.waitForTimeout(1500);
  // scroll the new completed cert into view
  await page.evaluate(() => {
    const tr = [...document.querySelectorAll("tbody tr")].find(t => t.textContent.includes("cert_1aabc9c"));
    tr?.scrollIntoView({ block: "center", behavior: "smooth" });
  });
  await page.waitForTimeout(1500);
  const clicked = await page.evaluate(() => {
    const tr = [...document.querySelectorAll("tbody tr")].find(t => t.textContent.includes("cert_1aabc9c"));
    const btn = tr?.querySelector(".copy-btn");
    if (btn) { btn.click(); return true; }
    return false;
  });
  console.log("clipB copy clicked:", clicked);
  await page.waitForTimeout(1400);            // green check visible
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(2500);
}, { token: true });
console.log("clipB done");

// ---------- clipC: evidence modals ----------
const webmC = await record("C", async (page) => {
  await page.goto(SITE);
  await page.waitForTimeout(4500);
  await page.evaluate(() => [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "Payments")?.click());
  await page.waitForFunction(() => document.querySelectorAll("tbody tr").length > 10, { timeout: 20000 });
  await page.waitForTimeout(1500);
  const openEvidence = async (frag, tag) => {
    const found = await page.evaluate((f) => {
      const tr = [...document.querySelectorAll("tbody tr")].find(t => t.textContent.includes(f));
      if (!tr) return false;
      tr.scrollIntoView({ block: "center", behavior: "smooth" });
      return true;
    }, frag);
    console.log(`clipC row ${tag} found:`, found);
    if (!found) return false;
    await page.waitForTimeout(1400);
    await page.evaluate((f) => {
      const tr = [...document.querySelectorAll("tbody tr")].find(t => t.textContent.includes(f));
      [...tr.querySelectorAll("button")].find(b => /Evidence|証拠/i.test(b.textContent))?.click();
    }, frag);
    await page.waitForSelector(".ev-modal", { timeout: 10000 }).catch(() => console.log("clipC modal timeout", tag));
    return true;
  };
  const closeModal = async () => {
    await page.evaluate(() => [...document.querySelectorAll(".ev-modal button")].find(b => /Close|閉じる/i.test(b.textContent))?.click());
    await page.waitForTimeout(1200);
  };
  // completed cert modal
  if (await openEvidence("cert_1aabc9c", "completed")) {
    await page.waitForTimeout(6500);
    await page.evaluate(() => document.querySelector(".ev-modal .modal-body")?.scrollBy(0, 260));
    await page.waitForTimeout(2500);
    await closeModal();
  }
  // blocked cert modal (attack A — hash tampering, cancelled)
  if (await openEvidence("cert_e573f67", "blocked")) {
    await page.waitForTimeout(6500);
    await page.evaluate(() => document.querySelector(".ev-modal .modal-body")?.scrollBy(0, 260));
    await page.waitForTimeout(2500);
  }
}, { token: true });
console.log("clipC done");

// ---------- clipD: on-chain 3-way split evidence ----------
const webmD = await record("D", async (page) => {
  await page.goto("http://localhost:8899/onchain-settle2.html");
  await page.waitForTimeout(3500);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(3000);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(3500);
});
console.log("clipD done");

server.close();

// ---------- burn subtitles per clip ----------
// copy font + subtitle files next to the clips so ffmpeg drawtext can use
// bare relative filenames (absolute Windows paths break the filter parser)
const { copyFileSync } = await import("node:fs");
copyFileSync(FONT, join(CLIP_DIR, "segoeuib.ttf"));
SUBS.forEach((lines, i) => lines.forEach((l, j) =>
  copyFileSync(join(ASSETS, `final-sub${i + 1}-${j + 1}.txt`), join(CLIP_DIR, `sub${i + 1}-${j + 1}.txt`))));

const clips = [webmA, webmB, webmC, webmD];
const mp4s = [];
for (let i = 0; i < 4; i++) {
  const out = `clip${i + 1}.mp4`;
  const df = [
    `drawtext=fontfile=segoeuib.ttf:textfile=sub${i + 1}-1.txt:fontsize=21:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=14:x=(w-text_w)/2:y=h*0.852`,
    `drawtext=fontfile=segoeuib.ttf:textfile=sub${i + 1}-2.txt:fontsize=21:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=14:x=(w-text_w)/2:y=h*0.852+34`,
  ].join(",");
  execSync(`ffmpeg -y -i "${clips[i]}" -vf "${df}" -c:v libx264 -pix_fmt yuv420p -r 30 "${out}"`, { stdio: "inherit", cwd: CLIP_DIR });
  mp4s.push(join(CLIP_DIR, out));
}

// ---------- concat ----------
const listFile = join(CLIP_DIR, "concat.txt");
writeFileSync(listFile, mp4s.map((p) => `file '${p.replace(/\\/g, "/")}'`).join("\n"));
const FINAL = join(root, "docs", "demo", "veritas50-demo-final.mp4");
execSync(`ffmpeg -y -f concat -safe 0 -i "concat.txt" -c copy "${FINAL}"`, { stdio: "inherit", cwd: CLIP_DIR });
console.log("saved:", FINAL);
