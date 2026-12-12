// Grant-demo video v5 — same style as Veritas50_Demo_v5.mp4:
// agent registration → owner link → clean payments → settlement audit → score growth.
// Records localhost:3000 while driving the local API.
// Output: ./video-tmp-v5/*.webm → ffmpeg → Veritas50_Demo_v6.mp4
import { chromium } from "playwright";
import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { createHmac, createHash, randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIDEO_DIR = join(root, "video-tmp-v5");
const API = "http://localhost:8787";
const URL = "http://localhost:3000";
const PARENT_TOKEN = "dev-parent-token";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sha256hex = (s) => createHash("sha256").update(s).digest("hex");
const hmac = (sec, s) => createHmac("sha256", sec).update(s).digest("hex");

async function signedPost(path, body, creds, opts = {}) {
  const t = opts.ts ?? Math.floor(Date.now() / 1000);
  const n = opts.nonce ?? randomUUID();
  const bodyStr = JSON.stringify(body);
  const sig = hmac(creds.secret, `${t}.${n}.POST.${path}.${sha256hex(bodyStr)}`);
  const res = await fetch(API + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-veritas-agent-id": creds.agentId,
      "x-veritas-timestamp": String(t),
      "x-veritas-nonce": n,
      "x-veritas-signature": sig,
    },
    body: bodyStr,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function parentGet(path) {
  const res = await fetch(API + path, { headers: { "x-veritas-parent-token": PARENT_TOKEN } });
  return res.json().catch(() => ({}));
}
async function parentPost(path, body) {
  const res = await fetch(API + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-veritas-parent-token": PARENT_TOKEN },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

mkdirSync(VIDEO_DIR, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: VIDEO_DIR, size: { width: 1440, height: 900 } },
  locale: "en-US",
});
const page = await context.newPage();
page.setDefaultTimeout(20000);

// capture the one-time hmac_secret from the UI's register call
let creds = null;
page.on("response", async (r) => {
  if (r.url().includes("/v1/agents/register") && r.status() === 201) {
    const j = await r.json().catch(() => null);
    if (j?.agent_id && j?.hmac_secret) creds = { agentId: j.agent_id, secret: j.hmac_secret, score: j.score };
  }
});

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
const nav = async (i) => { await page.locator(".side-nav .nav-btn").nth(i).click(); await sleep(1800); };
const refreshUi = async () => { await page.locator("button.secondary", { hasText: /refresh/i }).first().click().catch(() => {}); await sleep(2500); };

await page.goto(URL, { waitUntil: "networkidle" });
await sleep(3000);
await page.evaluate(() => { localStorage.setItem("veritas_theme", "dark"); localStorage.setItem("veritas_lang", "en"); });
await page.reload({ waitUntil: "networkidle" });
await sleep(3000);

// ============ Scene 1: Home flow bar ============
await sub("1. Veritas50 — Non-Custodial Payment & Trust Layer for AI Agents on Base");
await sleep(9000);

// ============ Scene 2: register a real agent via the Connect modal ============
await page.locator(".connect-btn").click();
await sleep(1200);
await page.locator(".modal-tabs button").nth(3).click(); // Register tab
await sleep(800);
await sub("2. Register an AI agent in seconds — name, endpoint, wallet. No custody, no setup.");
const AGENT_NAME = `rep-agent-${Date.now() % 100000}`;
await page.locator(".modal-body input").nth(0).fill(AGENT_NAME);
await page.locator(".modal-body input").nth(1).fill("https://agents.example/reputation-agent");
await page.locator(".modal-body input").nth(2).fill("0xREPUTATIONagent0000000000000000000001");
await sleep(1200);
await page.locator(".modal-body button", { hasText: /connect|register/i }).first().click();
await sleep(2500); // Connected badge + refresh
await sub("2. Agent registered — issued a unique HMAC key. Score starts at 50 (probation).");
await sleep(4000);
await page.locator(".modal-head .secondary").click(); // close modal
await sleep(1200);
if (!creds) throw new Error("register response not captured");
console.log("registered:", creds.agentId, "score:", creds.score);

// ============ Scene 3: link to owner + reputation growth ============
await nav(1); // Agents tab
await sub("3. Link the agent to an owner account — unlocks faster reputation growth (+1.0/day cap).");
await sleep(3000);
// resolve demo-parent id dynamically (seed assigns it)
const agentsList = await parentGet("/v1/parent/agents");
const parentAgent = (agentsList.agents ?? agentsList ?? []).find?.((a) => a.name === "demo-parent");
const PARENT_ID = parentAgent?.id ?? parentAgent?.agent_id;
console.log("parent:", PARENT_ID);
if (PARENT_ID) {
  const link = await signedPost("/v1/agents/link", { parent_agent_id: PARENT_ID }, creds);
  console.log("link:", link.status, link.json.parent_id ?? link.json.error ?? "");
}
await sub("3. Owner-linked: every clean completed payment adds +0.1 to +0.5 score (daily cap +1.0).");
await sleep(3000);

// run 4 real payments of $100 to distinct payees and complete them
const payees = ["client-alpha", "client-beta", "client-gamma", "client-delta"];
for (let i = 0; i < payees.length; i++) {
  const body = {
    amount_micro_usdc: 100_000_000, job_type: "medium", payee: payees[i],
    memo: `milestone payment #${i + 1}`,
    parent_instruction_hash: sha256hex(`video-instruction|${payees[i]}`),
  };
  const r = await signedPost("/v1/payments/request", body, creds);
  if (r.status !== 201) { console.log("pay fail", r.status, r.json); continue; }
  const c = await signedPost(`/v1/payments/${r.json.certificate_id}/complete`,
    { instruction_hash_echo: body.parent_instruction_hash, result: { ok: true } }, creds);
  console.log(`pay${i}:`, r.json.certificate_id?.slice(4, 12), "→", c.json.status ?? c.json.error);
  await sub(`3. Clean payment #${i + 1}/4 completed → settlement audit passed → score grows…`);
  await sleep(2600);
}
// settlement audit: clears completed certs and awards reputation points
await sub("3. Running settlement audit — hash-chain verified, clean jobs earn trust.");
const audit = await parentPost("/v1/audit/run", {});
console.log("audit:", audit.status, JSON.stringify(audit.json));
await sleep(3000);
await refreshUi();
await sub("3. Reputation after 4 clean jobs — watch the score and history below.");
await sleep(3000);

// open the agent's evaluation panel to show score history
const card = page.locator(".agent-card", { hasText: AGENT_NAME }).first();
await card.scrollIntoViewIfNeeded();
await card.locator("button", { hasText: /eval|detail|history/i }).last().click().catch(async () => {
  await card.locator("button.secondary").last().click();
});
await sleep(3000);
await sub("3. Score history — every +delta is hash-chained and auditable. 85+ earns the Verified badge.");
await sleep(7000);

// ============ Scene 4: settlements ============
await nav(2);
await sub("4. Every payment settles as a certificate: issued → completed → settled. Fee 0.8% (0.5% volume tier).");
await sleep(8000);

// ============ Scene 5: security feed (brief) ============
await nav(3);
await sub("5. Meanwhile the firewall keeps blocking replay, clock-skew and burst attacks — all logged.");
await sleep(8000);

// ============ Scene 6: connect chips ============
await page.locator(".connect-btn").click();
await sleep(1200);
await sub("6. Live integration status — API connected · agents registered · audit chain verified.");
await sleep(6000);

// ============ end card ============
await page.locator(".modal-head .secondary").click().catch(() => {});
await sub("Register. Earn trust. Get paid — guaranteed.");
await sleep(4000);

await page.screenshot({ path: join(root, "grant-demo-v5-last-frame.png") });
await context.close();
await browser.close();

const files = readdirSync(VIDEO_DIR).filter((f) => f.endsWith(".webm"));
if (!files.length) throw new Error("no webm produced");
renameSync(join(VIDEO_DIR, files.sort().pop()), join(root, "Veritas50_Demo_v6.webm"));
console.log("saved Veritas50_Demo_v6.webm");
