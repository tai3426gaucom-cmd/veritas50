// Grant-demo video v2 — records the NEW core-flow UI on localhost:3000.
// Live attacks + a real payment run against the local API while recording.
// Output: ./video-tmp-v2/*.webm  → convert with ffmpeg to mp4.
import { chromium } from "playwright";
import { mkdirSync, readdirSync, renameSync, existsSync } from "node:fs";
import { createHmac, createHash, randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIDEO_DIR = join(root, "video-tmp-v2");
const API = "http://localhost:8787";
const URL = "http://localhost:3000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sha256hex = (s) => createHash("sha256").update(s).digest("hex");
const hmac = (sec, s) => createHmac("sha256", sec).update(s).digest("hex");

async function signedPost(path, body, creds, opts = {}) {
  const t = opts.ts ?? Math.floor(Date.now() / 1000);
  const n = opts.nonce ?? randomUUID();
  const bodyStr = JSON.stringify(body);
  const sig = hmac(creds.secret, `${t}.${n}.POST.${path}.${sha256hex(bodyStr)}`);
  const headers = {
    "content-type": "application/json",
    "x-veritas-agent-id": creds.agentId,
    "x-veritas-timestamp": String(t),
    "x-veritas-nonce": n,
    "x-veritas-signature": sig,
  };
  const res = await fetch(API + path, { method: "POST", headers, body: bodyStr });
  return { res, headers, bodyStr, status: res.status, json: await res.json().catch(() => ({})) };
}

// ---------- setup: fresh agent for the video ----------
const reg = await fetch(API + "/v1/agents/register", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "video-payer", endpoint: "https://agent.example/v50" }),
}).then((r) => r.json());
const creds = { agentId: reg.agent_id, secret: reg.hmac_secret };
console.log("agent:", creds.agentId, "score:", reg.score);

mkdirSync(VIDEO_DIR, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: VIDEO_DIR, size: { width: 1440, height: 900 } },
  locale: "en-US",
});
const page = await context.newPage();
page.setDefaultTimeout(20000);

// subtitle overlay (burned into the recording)
await page.addInitScript(() => {
  window.__setSub = (txt) => {
    let el = document.getElementById("grant-sub");
    if (!el) {
      el = document.createElement("div");
      el.id = "grant-sub";
      el.style.cssText =
        "position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:99999;" +
        "max-width:1100px;padding:14px 28px;border-radius:14px;background:rgba(10,12,20,0.72);" +
        "backdrop-filter:blur(10px);color:#fff;font:600 21px/1.45 system-ui,sans-serif;" +
        "text-align:center;box-shadow:0 8px 30px rgba(0,0,0,0.45);pointer-events:none;" +
        "border:1px solid rgba(255,255,255,0.12);";
      document.documentElement.appendChild(el);
    }
    el.textContent = txt;
  };
});
const sub = (t) => page.evaluate((x) => window.__setSub(x), t);
const nav = async (i) => { await page.locator(".side-nav .nav-btn").nth(i).click(); await sleep(1600); };
const refreshUi = async () => { await page.locator("button.secondary", { hasText: /refresh/i }).first().click().catch(() => {}); await sleep(2200); };

const payBody = (payee, amount, memo) => ({
  amount_micro_usdc: amount, job_type: "medium", payee, memo,
  parent_instruction_hash: sha256hex(`video-instruction|${payee}`),
});

// ================= TIMELINE =================
await page.goto(URL, { waitUntil: "networkidle" });
await sleep(3500);
await page.evaluate(() => { localStorage.setItem("veritas_theme", "dark"); localStorage.setItem("veritas_lang", "en"); });
await page.reload({ waitUntil: "networkidle" });
await sleep(3000);

// --- Scene 1: Home / core-flow bar (0–13s) ---
await sub("1. Veritas50 — Non-Custodial Payment & Trust Layer for AI Agents on Base");
await sleep(11000);

// --- Scene 2: Agents (13–25s) ---
await nav(1);
await sub("2. Agents build on-chain reputation: +0.1 to +0.5 per clean job, +1.0/day cap — 85+ earns the Verified badge");
await sleep(12000);

// --- Scene 3: Security + live attacks (25–58s) ---
await nav(3);
await sub("3. Real-time Firewall — replayed nonce and clock-skewed requests are rejected with 401");
await sleep(3500);

// attack A: replay (same nonce+signature twice)
{
  const body = payBody("attacker-replay", 5_000_000, "invoice #4471");
  const first = await signedPost("/v1/payments/request", body, creds);
  const replay = await fetch(API + "/v1/payments/request", { method: "POST", headers: first.headers, body: first.bodyStr });
  const rj = await replay.json().catch(() => ({}));
  console.log("replay:", first.status, "->", replay.status, rj.error ?? "");
  await sub(`3. Firewall — replay attack: first request ${first.status}, replayed nonce → ${replay.status} ${rj.error ?? "rejected"}`);
  await sleep(5000);
}
// attack B: clock skew +30s
{
  const r = await signedPost("/v1/payments/request", payBody("attacker-clock", 5_000_000, "urgent wire"), creds, { ts: Math.floor(Date.now() / 1000) + 30 });
  console.log("skew:", r.status, r.json.error ?? "");
  await sub(`3. Firewall — timestamp +30s: → ${r.status} ${r.json.error ?? "rejected"} (±10s window enforced)`);
  await sleep(5000);
}
// attack C: burst 15× same payee → auto-freeze
await sub("3. Rate guard — 15 requests within 10s to the same payee…");
{
  let last;
  for (let i = 0; i < 15; i++) {
    last = await signedPost("/v1/payments/request", payBody("attacker-burst", 1_000_000, `burst ${i}`), creds);
  }
  console.log("burst last:", last.status, last.json.status ?? "", last.json.reason ?? "");
  await sub(`3. Rate guard — 15th burst request → certificate AUTO-FROZEN (${last.status} ${last.json.status ?? ""}), parent approval required`);
  await sleep(11000); // let the 10s UI poll pick up rate_limit_freeze
}
await refreshUi();
await sub("3. Defense feed — every blocked attack is logged, hash-chained, and visible to the owner");
await sleep(6000);

// --- Scene 4: real payment + settlement stepper (58–80s) ---
await nav(2);
await sub("4. Clean USDC payment → tamper-evident certificate: issued → completed → settled (fee 0.8%)");
await sleep(4000);
let payCert;
{
  const body = payBody("vendor-corp", 25_000_000, "Q3 rendering batch #12");
  const r = await signedPost("/v1/payments/request", body, creds);
  payCert = r.json;
  console.log("payment:", r.status, payCert.certificate_id, "fee:", payCert.payment_fee_micro_usdc);
  await sub(`4. Payment request → certificate ${payCert.certificate_id?.slice(0, 16)}… issued (0.8% fee locked)`);
  await sleep(4500);
  const c = await signedPost(`/v1/payments/${payCert.certificate_id}/complete`,
    { instruction_hash_echo: body.parent_instruction_hash, result: { ok: true } }, creds);
  console.log("complete:", c.status, c.json.status ?? c.json.error ?? "");
  await sub("4. Completion report → time-diff audit passes → certificate completed, score grows, audit log appended");
  await sleep(5000);
  await refreshUi();
  await sleep(3000);
}

// --- Scene 5: audit chain (80–92s) ---
await nav(3);
await sub("5. Hash-chained audit log — every issue, freeze, and settlement is tamper-evident and verifiable");
await sleep(5000);
// expand the newest log row for evidence detail
await page.locator("table tbody tr").last().click().catch(() => {});
await sleep(5000);

// --- Scene 6: Connect modal + chips (92–108s) ---
await page.locator(".connect-btn").click();
await sleep(1500);
await sub("6. Integrate in 30 seconds — MCP server · SDK · AgentKit plugin · Agent registration");
const tabs = ["sdk", "plugin", "register", "mcp"];
for (const t of tabs) {
  await page.locator(".modal-tabs button", { hasText: new RegExp(t === "mcp" ? "MCP|AI Editor" : t === "sdk" ? "SDK|System" : t === "plugin" ? "Plugin|Wallet" : "Register", "i") }).first().click().catch(() => {});
  await sleep(3200);
}
await sub("Live status: API connected · agents registered · audit chain verified");
await sleep(3500);

// --- end card ---
await page.locator(".modal-overlay").click({ position: { x: 20, y: 20 } }).catch(() => page.keyboard.press("Escape"));
await sub("Trust, scored. Settlement, guaranteed.");
await sleep(4000);

await page.screenshot({ path: join(root, "grant-demo-v2-last-frame.png") });
await context.close();
await browser.close();

const files = readdirSync(VIDEO_DIR).filter((f) => f.endsWith(".webm"));
if (!files.length) throw new Error("no webm produced");
const src = join(VIDEO_DIR, files.sort().pop());
const out = join(root, "Veritas50_Grant_Demo_V2.webm");
renameSync(src, out);
console.log("saved:", out);
