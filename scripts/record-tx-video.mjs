// Records a LIVE Base Sepolia transaction: runs a real E2E payment
// (request -> approve -> lockCertificate -> /lock -> /complete -> oracle approve -> batchSettle)
// while a terminal-style console page shows every step in real time.
// Output: docs/demo/veritas50-tx-live.mp4
import { chromium } from "playwright";
import { ethers } from "ethers";
import { createHmac, createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIDEO_DIR = join(root, "video-tmp-tx");
const OUT_WEBM = join(VIDEO_DIR, "tx.webm");
const OUT_MP4 = join(root, "docs", "demo", "veritas50-tx-live.mp4");

// secrets come from contracts/.env (gitignored) — never hardcode keys here
const envFile = Object.fromEntries(
  readFileSync(join(root, "contracts", ".env"), "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);

const API = "https://api.veritas50.dev";
const AGENT_ID = process.env.VERITAS_AGENT_ID;
const SECRET = process.env.VERITAS_AGENT_SECRET;
if (!AGENT_ID || !SECRET) throw new Error("set VERITAS_AGENT_ID / VERITAS_AGENT_SECRET env vars");
const OP_PK = envFile.PRIVATE_KEY;
const OR_PK = envFile.ORACLE_PRIVATE_KEY;
if (!OP_PK || !OR_PK) throw new Error("contracts/.env missing PRIVATE_KEY / ORACLE_PRIVATE_KEY");
const RPC = "https://sepolia.base.org";
const ESCROW = "0x9eE3D6A6c75318D1dE1870BcDCfa161393A29b8D";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const AMOUNT_MICRO = 200_000; // 0.2 USDC
const PAYEE = "0x751549c99d5e15FD15ec80DEb4f006f3C9a43708"; // oracle wallet

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : "");
const fmtUsdc = (micro) => (Number(micro) / 1e6).toFixed(3);

const provider = new ethers.JsonRpcProvider(RPC);
const operator = new ethers.Wallet(OP_PK, provider);
const oracle = new ethers.Wallet(OR_PK, provider);

// ---------- console page ----------
const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0A0A0D;color:#F7F7F8;font-family:'Cascadia Code','Consolas',monospace;height:100vh;display:flex;flex-direction:column;overflow:hidden}
header{padding:18px 28px;border-bottom:1px solid #262630;display:flex;align-items:center;gap:14px}
.dot{width:11px;height:11px;border-radius:50%}
h1{font-size:17px;font-weight:700;letter-spacing:.02em}
.badge{margin-left:auto;background:rgba(99,91,255,.15);color:#8F88FF;border:1px solid rgba(99,91,255,.4);border-radius:999px;padding:4px 14px;font-size:12px;font-weight:700}
#stage{padding:10px 28px;font-size:13px;color:#8792A2;border-bottom:1px solid #262630;min-height:40px}
#log{flex:1;overflow-y:auto;padding:18px 28px;font-size:14px;line-height:1.75}
.line{white-space:pre-wrap;word-break:break-all;opacity:0;animation:fade .35s forwards}
@keyframes fade{to{opacity:1}}
.dim{color:#5b6472}.cmd{color:#8F88FF}.ok{color:#34d399}.warn{color:#fbbf24}.err{color:#f87171}.tx{color:#7dd3fc}
.balance{background:#141419;border:1px solid #262630;border-radius:12px;padding:16px 22px;margin:0 28px 20px;display:flex;gap:36px}
.balance .k{font-size:11px;color:#8792A2;text-transform:uppercase;letter-spacing:.08em}
.balance .v{font-size:22px;font-weight:800;font-variant-numeric:tabular-nums}
.footer{padding:12px 28px;border-top:1px solid #262630;font-size:11px;color:#5b6472;display:flex;justify-content:space-between}
</style></head><body>
<header><span class="dot" style="background:#f87171"></span><span class="dot" style="background:#fbbf24"></span><span class="dot" style="background:#34d399"></span>
<h1>Veritas50 — Live Transaction Console</h1><span class="badge">BASE SEPOLIA · TESTNET</span></header>
<div id="stage">initializing…</div>
<div id="log"></div>
<div class="balance" id="bal" style="display:none">
<div><div class="k">Payee received</div><div class="v" style="color:#34d399" id="bPayee">—</div></div>
<div><div class="k">Platform fee</div><div class="v" style="color:#8F88FF" id="bFee">—</div></div>
<div><div class="k">Escrow remaining (other cert)</div><div class="v" id="bEscrow">—</div></div>
</div>
<div class="footer"><span>non-custodial · USDC escrow · State Guard</span><span id="clock"></span></div>
<script>
const log=document.getElementById('log'),stage=document.getElementById('stage');
window.addLine=(t,c='')=>{const d=document.createElement('div');d.className='line '+c;d.textContent=t;log.appendChild(d);log.scrollTop=log.scrollHeight;};
window.setStage=s=>{stage.textContent=s;};
setInterval(()=>{document.getElementById('clock').textContent=new Date().toUTCString().slice(17,25)+' UTC';},1000);
</script></body></html>`;

mkdirSync(VIDEO_DIR, { recursive: true });
if (existsSync(OUT_WEBM)) execSync(`del "${OUT_WEBM}"`);

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  recordVideo: { dir: VIDEO_DIR, size: { width: 1280, height: 720 } },
});
const page = await context.newPage();
await page.setContent(HTML);
await page.evaluate(() => addLine("Veritas50 live transaction — Base Sepolia testnet", "dim"));
await sleep(1200);

const ui = (fn, arg) => page.evaluate(fn, arg);
const L = async (t, c = "", d = 550) => { console.log(t); await ui(([tt, cc]) => addLine(tt, cc), [t, c]); await sleep(d); };
const S = (s) => ui((x) => setStage(x), s);

// balances before
const usdc = new ethers.Contract(USDC, ["function balanceOf(address) view returns (uint256)"], provider);
const bal = async (a) => fmtUsdc(await usdc.balanceOf(a));
const [payeeB0, feeB0, escB0] = await Promise.all([bal(PAYEE), bal(operator.address), bal(ESCROW)]);

try {
  await S("Step 1/6 — AI agent requests payment (POST /v1/payments/request)");
  await L(`$ curl -X POST ${API}/v1/payments/request \\`, "cmd", 300);
  await L(`    -d '{"amount_micro_usdc":${AMOUNT_MICRO},"job_type":"light","state_guard":true,…}'`, "cmd", 900);

  const sign = (method, path, body) => {
    const t = Math.floor(Date.now() / 1000), n = randomUUID();
    const bs = JSON.stringify(body);
    const sig = createHmac("sha256", SECRET)
      .update(`${t}.${n}.${method}.${path}.${createHash("sha256").update(bs).digest("hex")}`).digest("hex");
    return { "content-type": "application/json", "x-veritas-agent-id": AGENT_ID,
      "x-veritas-timestamp": String(t), "x-veritas-nonce": n, "x-veritas-signature": sig };
  };
  const api = async (method, path, body) => {
    const r = await fetch(API + path, { method, headers: sign(method, path, body), body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  };

  const req = await api("POST", "/v1/payments/request", {
    amount_micro_usdc: AMOUNT_MICRO, job_type: "light", payee: PAYEE,
    payer_address: operator.address, state_guard: true,
  });
  if (req.status !== 201) throw new Error("request failed: " + JSON.stringify(req.json));
  const certId = req.json.certificate_id;
  const lock = req.json.lock;
  await L(`← 201 Created  certificate_id: ${certId}`, "ok", 700);
  await L(`   escrow_state: awaiting_lock · fee_bps: ${lock.fee_bps} (State Guard)`, "dim", 700);
  await L(`   cert_hash on-chain: ${short(lock.cert_id)}`, "dim", 500);

  await S("Step 2/6 — payer approves USDC & locks funds on-chain");
  const escrow = new ethers.Contract(ESCROW, [
    "function lockCertificate(bytes32,address,address,uint256,uint16,uint64,address,uint16)",
    "function approveCertificate(bytes32,uint8,uint8,bytes32,bytes32)",
    "function batchSettle(bytes32[])",
  ], operator);
  const approveAbi = ["function approve(address,uint256) returns (bool)"];
  const usdcW = new ethers.Contract(USDC, approveAbi, operator);
  const amt = BigInt(lock.amount_micro_usdc);

  await L(`$ usdc.approve(escrow, ${fmtUsdc(amt)} USDC)`, "cmd", 800);
  let tx = await usdcW.approve(ESCROW, amt);
  await L(`   tx sent: ${short(tx.hash)}`, "tx", 400);
  const rcpt = await tx.wait();
  await L(`   ✓ confirmed in block ${rcpt.blockNumber}`, "ok", 600);

  await L(`$ escrow.lockCertificate(certHash, payer, payee, ${fmtUsdc(amt)}, feeBps, deadline)`, "cmd", 800);
  tx = await escrow.lockCertificate(lock.cert_id, lock.payer, lock.payee, amt, lock.fee_bps, BigInt(lock.deadline), ethers.ZeroAddress, 0);
  await L(`   tx sent: ${short(tx.hash)}`, "tx", 400);
  const rcpt2 = await tx.wait();
  await L(`   ✓ confirmed in block ${rcpt2.blockNumber} — funds locked in contract`, "ok", 800);
  const lockTx = tx.hash;

  await S("Step 3/6 — verify on-chain lock (POST /lock)");
  await L(`$ curl -X POST ${API}/v1/payments/${certId}/lock \\`, "cmd", 700);
  await L(`    -d '{"tx_hash":"${lockTx}"}'`, "cmd", 800);
  let lk;
  for (let i = 0; i < 5; i++) {
    lk = await api("POST", `/v1/payments/${certId}/lock`, { tx_hash: lockTx });
    if (lk.status === 200) break;
    await L(`   … RPC propagation delay, retry ${i + 1}/5`, "warn", 4000);
  }
  if (lk.status !== 200) throw new Error("lock verify failed: " + JSON.stringify(lk.json));
  await L(`← 200 OK  status: ${lk.json.status ?? "issued"} · escrow_state: protected`, "ok", 900);

  await S("Step 4/6 — agent completes the job (POST /complete)");
  await L(`$ curl -X POST ${API}/v1/payments/${certId}/complete \\`, "cmd", 700);
  await L(`    -d '{"instruction_hash_echo":"…","result":{"ok":true}}'`, "cmd", 800);
  const cp = await api("POST", `/v1/payments/${certId}/complete`, { result: { ok: true, note: "deliverable accepted" } });
  await L(`← ${cp.status}  status: ${cp.json.status ?? "completed"} — Payment Cert final`, "ok", 900);

  await S("Step 5/6 — oracle signs SETTLE (action=1)");
  const certHash = ethers.id(certId);
  const digest = ethers.keccak256(ethers.solidityPacked(["bytes32", "uint8"], [certHash, 1]));
  const sig = oracle.signingKey.sign(digest);
  await L(`oracle = ${oracle.address}`, "dim", 600);
  await L(`digest = keccak256(certHash ‖ 0x01) → ECDSA sign`, "dim", 700);
  await L(`$ escrow.approveCertificate(certHash, SETTLE, v, r, s)`, "cmd", 800);
  tx = await escrow.approveCertificate(certHash, 1, sig.v, sig.r, sig.s);
  await L(`   tx sent: ${short(tx.hash)}`, "tx", 400);
  const rcpt3 = await tx.wait();
  await L(`   ✓ oracle approval confirmed in block ${rcpt3.blockNumber}`, "ok", 700);

  await S("Step 6/6 — batchSettle: non-custodial 3-way split");
  await L(`$ escrow.batchSettle([certHash])`, "cmd", 800);
  tx = await escrow.batchSettle([certHash]);
  await L(`   tx sent: ${short(tx.hash)}`, "tx", 400);
  const rcpt4 = await tx.wait();
  await L(`   ✓ confirmed in block ${rcpt4.blockNumber}`, "ok", 900);
  const settleTx = tx.hash;
  await L(`   basescan: https://sepolia.basescan.org/tx/${settleTx}`, "tx", 1200);

  // final balances
  const [payeeB1, feeB1, escB1] = await Promise.all([bal(PAYEE), bal(operator.address), bal(ESCROW)]);
  const dPayee = Math.round((Number(payeeB1) - Number(payeeB0)) * 1e6);
  const dFee = Math.round((Number(feeB1) - Number(feeB0)) * 1e6);
  await ui((b) => {
    document.getElementById("bal").style.display = "flex";
    document.getElementById("bPayee").textContent = `+${(b.dPayee / 1e6).toFixed(3)} USDC`;
    document.getElementById("bFee").textContent = `+${(b.dFee / 1e6).toFixed(3)} USDC`;
    document.getElementById("bEscrow").textContent = `${b.esc} USDC`;
  }, { dPayee, dFee, esc: escB1 });
  await L("", "", 400);
  await L("■ DONE — funds moved non-custodially: payee + fee recipient settled on-chain", "ok", 2600);
  await L(`cert: ${certId}`, "dim", 800);
} catch (e) {
  await L(`✗ ERROR: ${e.message}`, "err", 4000);
}

await sleep(1500);
const vid = page.video();
await context.close();
await browser.close();
const webm = await vid.path();
execSync(`ffmpeg -y -i "${webm}" -c:v libx264 -pix_fmt yuv420p -r 30 "${OUT_MP4}"`, { stdio: "inherit" });
console.log("saved:", OUT_MP4);
