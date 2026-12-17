// Production scenarios part 2: attack A redo (leave funds locked),
// attack C window defenses, attack B loop guard on a SACRIFICIAL agent
// (its credential is revoked by design — do this LAST).
import { ethers } from "ethers";
import { createHmac, createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = Object.fromEntries(
  readFileSync(join(root, "contracts", ".env"), "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const API = "https://api.veritas50.dev";
const AGENT_ID = process.env.VERITAS_AGENT_ID;
const SECRET = process.env.VERITAS_AGENT_SECRET;
const OP_PK = envFile.PRIVATE_KEY;
const RPC = "https://sepolia.base.org";
const ESCROW = "0x9eE3D6A6c75318D1dE1870BcDCfa161393A29b8D";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PAYEE = "0x751549c99d5e15FD15ec80DEb4f006f3C9a43708";
const S1_CERT = "cert_037eec1bf7b8423c9ef0"; // completed+settled cert for 410 test

const provider = new ethers.JsonRpcProvider(RPC);
const operator = new ethers.Wallet(OP_PK, provider);
const results = {};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const makeSigner = (agentId, secret) => (method, path, body) => {
  const t = Math.floor(Date.now() / 1000), n = randomUUID();
  const bs = body ? JSON.stringify(body) : "";
  const sig = createHmac("sha256", secret)
    .update(`${t}.${n}.${method}.${path}.${createHash("sha256").update(bs).digest("hex")}`).digest("hex");
  return { "content-type": "application/json", "x-veritas-agent-id": agentId,
    "x-veritas-timestamp": String(t), "x-veritas-nonce": n, "x-veritas-signature": sig };
};
const mainSign = makeSigner(AGENT_ID, SECRET);
const apiAs = (signer) => async (method, path, body, auth = true) => {
  const r = await fetch(API + path, { method, headers: auth ? signer(method, path, body) : { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const api = apiAs(mainSign);
const show = (tag, r, keys) => { const j = r.json ?? {}; const p = keys ? Object.fromEntries(keys.filter(k => j[k] !== undefined).map(k => [k, j[k]])) : j; log(tag, r.status, JSON.stringify(p).slice(0, 280)); return r; };

const usdc = new ethers.Contract(USDC, ["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"], operator);
const escrow = new ethers.Contract(ESCROW, ["function lockCertificate(bytes32,address,address,uint256,uint16,uint64,address,uint16)"], operator);
const bal = async (a) => Number(await usdc.balanceOf(a)) / 1e6;

// ---------- A2: fresh tampered cert → cancelled → funds stay locked ----------
log("=== A2: tamper → cancelled → funds remain in escrow ===");
const IH = "prod-attack-a2-real-instruction";
let r = await api("POST", "/v1/payments/request", {
  amount_micro_usdc: 150_000, job_type: "medium", payee: PAYEE,
  payer_address: operator.address, parent_instruction_hash: IH,
});
show("A2 request", r, ["certificate_id", "status", "error"]);
const certId = r.json.certificate_id, lock = r.json.lock;
const amt = BigInt(lock.amount_micro_usdc);
let tx = await usdc.approve(ESCROW, amt); await tx.wait();
tx = await escrow.lockCertificate(lock.cert_id, lock.payer, lock.payee, amt, lock.fee_bps, BigInt(lock.deadline), ethers.ZeroAddress, 0); await tx.wait();
log("  lock tx:", tx.hash);
for (let i = 0; i < 6; i++) {
  r = await api("POST", `/v1/payments/${certId}/lock`, { tx_hash: tx.hash });
  if (r.status === 200) break;
  await new Promise((x) => setTimeout(x, 5000));
}
show("A2 /lock", r, ["status", "error"]);
show("A2 /complete TAMPERED", await api("POST", `/v1/payments/${certId}/complete`, { instruction_hash_echo: "INJECTED-FALSE-INSTRUCTION", result: { ok: true } }), ["status", "error"]);
const vA = await api("GET", `/v1/certificates/${certId}/verify`, null, false);
show("A2 verify", vA, ["status", "escrow_state", "error"]);
results.attackA = { cert: certId, status: vA.json?.status, escrow_usdc: await bal(ESCROW) };
log(`A2 RESULT status=${vA.json?.status} escrow=${results.attackA.escrow_usdc} USDC (locked, refundable after deadline)`);

// ---------- C1: 0-6h protection — settle_after gate ----------
log("=== C1: 0-6h protected window — settlement eligibility ===");
// create+complete a fresh cert to show it is NOT yet settle-eligible
const IH3 = "prod-attack-c-window-test";
r = await api("POST", "/v1/payments/request", {
  amount_micro_usdc: 80_000, job_type: "light", payee: PAYEE,
  payer_address: operator.address, parent_instruction_hash: IH3,
});
show("C1 request", r, ["certificate_id", "status"]);
const c1cert = r.json.certificate_id, c1lock = r.json.lock;
tx = await usdc.approve(ESCROW, BigInt(c1lock.amount_micro_usdc)); await tx.wait();
tx = await escrow.lockCertificate(c1lock.cert_id, c1lock.payer, c1lock.payee, BigInt(c1lock.amount_micro_usdc), c1lock.fee_bps, BigInt(c1lock.deadline), ethers.ZeroAddress, 0); await tx.wait();
for (let i = 0; i < 6; i++) { r = await api("POST", `/v1/payments/${c1cert}/lock`, { tx_hash: tx.hash }); if (r.status === 200) break; await new Promise((x) => setTimeout(x, 5000)); }
show("C1 /lock", r, ["status"]);
show("C1 /complete", await api("POST", `/v1/payments/${c1cert}/complete`, { instruction_hash_echo: IH3, result: { ok: true } }), ["status"]);
const vC = await api("GET", `/v1/certificates/${c1cert}/verify`, null, false);
show("C1 verify", vC, ["status", "escrow_state", "escrow_seconds_remaining", "credit_tier"]);
results.attackC1 = { cert: c1cert, escrow_state: vC.json?.escrow_state, seconds_remaining: vC.json?.escrow_seconds_remaining };
log(`C1 RESULT escrow_state=${vC.json?.escrow_state} (settle_after gate: cron/audit only settles certs with settle_after<=now)`);

// ---------- C2: 48h elapsed → dispute must 410 ----------
log("=== C2: dispute after 48h window (simulate elapsed via D1) ===");
log("  NOTE: setting dispute_until to past on", S1_CERT, "— run wrangler command manually, then re-run with --dispute flag");
results.needsD1 = S1_CERT;

// ---------- B: sacrificial agent loop attack (LAST — credential dies) ----------
log("=== B: register sacrificial agent ===");
const reg = await fetch(API + "/v1/agents/register", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "loop-bot-attack-demo", wallet_address: operator.address }),
});
const regJ = await reg.json();
log("  registered:", reg.status, regJ.agent_id ?? JSON.stringify(regJ).slice(0, 120));
if (reg.status !== 201) throw new Error("register failed");
const botSign = makeSigner(regJ.agent_id, regJ.hmac_secret);
const botApi = apiAs(botSign);

log("=== B: 45 identical requests in <60s (Loop Guard → 429 + rollback) ===");
const s3 = [];
const t0 = Date.now();
for (let i = 0; i < 45; i++) {
  const rr = await botApi("POST", "/v1/payments/request", {
    amount_micro_usdc: 10_000, job_type: "light", payee: PAYEE,
    payer_address: operator.address, parent_instruction_hash: `bot-loop-${i}`,
  });
  s3.push({ i, status: rr.status, st: rr.json?.status ?? rr.json?.error ?? null });
  if (i % 5 === 0 || rr.status === 429) log(`  req ${i + 1}/45 → ${rr.status} ${rr.json?.status ?? rr.json?.error ?? ""}`);
}
const n429 = s3.filter((x) => x.status === 429).length;
const n201 = s3.filter((x) => x.status === 201).length;
log(`B RESULT ${n201} accepted / ${n429} rejected(429) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
// prove credential revoked: one more signed call should now fail auth or still work pre-rollback?
const after = await botApi("GET", "/v1/agents/me", null);
log("  post-attack /agents/me →", after.status, JSON.stringify(after.json).slice(0, 160));
results.attackB = { agent: regJ.agent_id, accepted: n201, rejected_429: n429, elapsed_s: (Date.now() - t0) / 1000, me_after: after.status };

writeFileSync(join(root, "docs", "demo", "scenarios-result2.json"), JSON.stringify(results, null, 2));
log("DONE → docs/demo/scenarios-result2.json");
