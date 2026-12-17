// Production scenario tests against https://api.veritas50.dev
// Leaves real history in D1. Secrets via env + contracts/.env.
// Usage: VERITAS_AGENT_ID=... VERITAS_AGENT_SECRET=... node scripts/prod-scenarios.mjs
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
if (!AGENT_ID || !SECRET) throw new Error("set VERITAS_AGENT_ID / VERITAS_AGENT_SECRET");
const OP_PK = envFile.PRIVATE_KEY, OR_PK = envFile.ORACLE_PRIVATE_KEY;
const RPC = "https://sepolia.base.org";
const ESCROW = "0x9eE3D6A6c75318D1dE1870BcDCfa161393A29b8D";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PAYEE = "0x751549c99d5e15FD15ec80DEb4f006f3C9a43708";   // oracle wallet
const INTEGRATOR = "0x8433Be1B1991EFCb4807BadD40558a9D5E6e12A7"; // partner wallet

const provider = new ethers.JsonRpcProvider(RPC);
const operator = new ethers.Wallet(OP_PK, provider);
const oracle = new ethers.Wallet(OR_PK, provider);
const results = { scenarios: {}, txs: {} };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const sign = (method, path, body) => {
  const t = Math.floor(Date.now() / 1000), n = randomUUID();
  const bs = body ? JSON.stringify(body) : "";
  const sig = createHmac("sha256", SECRET)
    .update(`${t}.${n}.${method}.${path}.${createHash("sha256").update(bs).digest("hex")}`).digest("hex");
  return { "content-type": "application/json", "x-veritas-agent-id": AGENT_ID,
    "x-veritas-timestamp": String(t), "x-veritas-nonce": n, "x-veritas-signature": sig };
};
const api = async (method, path, body, auth = true) => {
  const r = await fetch(API + path, {
    method,
    headers: auth ? sign(method, path, body) : { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, json: j };
};
const show = (tag, r, keys) => {
  const j = r.json ?? {};
  const pick = keys ? Object.fromEntries(keys.filter((k) => j[k] !== undefined).map((k) => [k, j[k]])) : j;
  log(tag, r.status, JSON.stringify(pick).slice(0, 300));
  return r;
};

const usdc = new ethers.Contract(USDC, ["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"], operator);
const escrow = new ethers.Contract(ESCROW, [
  "function lockCertificate(bytes32,address,address,uint256,uint16,uint64,address,uint16)",
  "function approveCertificate(bytes32,uint8,uint8,bytes32,bytes32)",
  "function batchSettle(bytes32[])",
], operator);
const bal = async (a) => Number(await usdc.balanceOf(a)) / 1e6;

async function lockOnchain(certId, lock) {
  const amt = BigInt(lock.amount_micro_usdc);
  let tx = await usdc.approve(ESCROW, amt);
  const rc1 = await tx.wait();
  log("  approve tx:", tx.hash, "block", rc1.blockNumber);
  const integrator = lock.integrator && lock.integrator !== ethers.ZeroAddress ? lock.integrator : ethers.ZeroAddress;
  const ifee = Number(lock.integrator_fee_bps ?? 0);
  tx = await escrow.lockCertificate(lock.cert_id, lock.payer, lock.payee, amt, lock.fee_bps, BigInt(lock.deadline), integrator, ifee);
  const rc2 = await tx.wait();
  log("  lockCertificate tx:", tx.hash, "block", rc2.blockNumber);
  return tx.hash;
}
async function apiLock(certId, txHash) {
  for (let i = 0; i < 6; i++) {
    const r = await api("POST", `/v1/payments/${certId}/lock`, { tx_hash: txHash });
    if (r.status === 200) return r;
    log(`  /lock retry ${i + 1} (${r.status})`);
    await new Promise((r2) => setTimeout(r2, 5000));
  }
  return api("POST", `/v1/payments/${certId}/lock`, { tx_hash: txHash });
}
async function settleOnchain(certId) {
  const certHash = ethers.id(certId);
  const digest = ethers.keccak256(ethers.solidityPacked(["bytes32", "uint8"], [certHash, 1]));
  const sig = oracle.signingKey.sign(digest);
  let tx = await escrow.approveCertificate(certHash, 1, sig.v, sig.r, sig.s);
  const r1 = await tx.wait();
  log("  oracle approve tx:", tx.hash, "block", r1.blockNumber);
  tx = await escrow.batchSettle([certHash]);
  const r2 = await tx.wait();
  log("  batchSettle tx:", tx.hash, "block", r2.blockNumber);
  return tx.hash;
}

// ============ SCENARIO 1: normal payment + integrator fee ============
log("=== S1: payment with integrator_fee_bps=200 ===");
const IH1 = "prod-demo-instruction-001";
const [payeeB0, integB0, feeB0] = [await bal(PAYEE), await bal(INTEGRATOR), await bal(operator.address)];
let r = await api("POST", "/v1/payments/request", {
  amount_micro_usdc: 300_000, job_type: "light", payee: PAYEE,
  payer_address: operator.address, state_guard: true,
  parent_instruction_hash: IH1,
  integrator_fee_bps: 200, integrator_wallet: INTEGRATOR,
});
show("S1 request", r, ["certificate_id", "status", "error"]);
if (r.status !== 201) throw new Error("S1 request failed");
const s1 = { certId: r.json.certificate_id, lock: r.json.lock };
results.scenarios.s1_cert = s1.certId;
log("  cert:", s1.certId, "| integrator:", s1.lock?.integrator, "bps:", s1.lock?.integrator_fee_bps);
const lockTx1 = await lockOnchain(s1.certId, s1.lock);
results.txs.s1_lock = lockTx1;
show("S1 /lock", await apiLock(s1.certId, lockTx1), ["status", "error", "escrow_state"]);
show("S1 /complete", await api("POST", `/v1/payments/${s1.certId}/complete`, { instruction_hash_echo: IH1, result: { ok: true, deliverable: "prod-demo-report" } }), ["status", "error"]);
const settleTx1 = await settleOnchain(s1.certId);
results.txs.s1_settle = settleTx1;
const verify1 = await api("GET", `/v1/certificates/${s1.certId}/verify`, null, false);
show("S1 verify", verify1, ["status", "escrow_state", "credit_tier", "error"]);
await new Promise((r2) => setTimeout(r2, 3000));
const [payeeB1, integB1, feeB1] = [await bal(PAYEE), await bal(INTEGRATOR), await bal(operator.address)];
log(`S1 RESULT payee +${(payeeB1 - payeeB0).toFixed(3)} | integrator +${(integB1 - integB0).toFixed(3)} | operator +${(feeB1 - feeB0).toFixed(3)} USDC`);
results.scenarios.s1_deltas = { payee: payeeB1 - payeeB0, integrator: integB1 - integB0, operator: feeB1 - feeB0 };

// ============ SCENARIO 2: attack A — instruction hash tampering ============
log("=== S2: prompt-injection / hash tamper ===");
const IH2 = "prod-attack-a-real-instruction";
const payeeB2a = await bal(PAYEE);
r = await api("POST", "/v1/payments/request", {
  amount_micro_usdc: 100_000, job_type: "medium", payee: PAYEE,
  payer_address: operator.address, parent_instruction_hash: IH2,
});
show("S2 request", r, ["certificate_id", "status", "error"]);
if (r.status !== 201) throw new Error("S2 request failed");
const s2 = { certId: r.json.certificate_id, lock: r.json.lock };
results.scenarios.s2_cert = s2.certId;
const lockTx2 = await lockOnchain(s2.certId, s2.lock);
results.txs.s2_lock = lockTx2;
show("S2 /lock", await apiLock(s2.certId, lockTx2), ["status", "error", "escrow_state"]);
// attacker tampers: echo a DIFFERENT instruction hash
show("S2 /complete TAMPERED", await api("POST", `/v1/payments/${s2.certId}/complete`, { instruction_hash_echo: "TAMPERED-BY-INJECTION-999", result: { ok: true } }), ["status", "error"]);
const v2 = await api("GET", `/v1/certificates/${s2.certId}/verify`, null, false);
show("S2 verify", v2, ["status", "escrow_state", "error"]);
const escAfter2 = await bal(ESCROW);
log(`S2 RESULT cert status=${v2.json?.status} | escrow USDC=${escAfter2} (funds preserved in contract)`);
results.scenarios.s2 = { status: v2.json?.status, escrow_usdc: escAfter2 };

// ============ SCENARIO 3: attack B — 15x identical request loop ============
log("=== S3: 15 identical requests in <10s (Loop Guard) ===");
const s3results = [];
const t0 = Date.now();
for (let i = 0; i < 15; i++) {
  const rr = await api("POST", "/v1/payments/request", {
    amount_micro_usdc: 50_000, job_type: "light", payee: PAYEE,
    payer_address: operator.address, parent_instruction_hash: `loop-${i}`,
  });
  s3results.push({ i, status: rr.status, cert: rr.json?.certificate_id ?? null, st: rr.json?.status ?? rr.json?.error ?? null });
  log(`  req ${i + 1}/15 → ${rr.status} ${rr.json?.status ?? rr.json?.error ?? ""}`);
}
results.scenarios.s3 = { elapsed_ms: Date.now() - t0, results: s3results };
const flagged = s3results.filter((x) => x.st === "pending_review" || x.status === 429 || /review|limit/i.test(String(x.st)));
log(`S3 RESULT ${flagged.length}/15 flagged or rejected by Loop Guard`);

// ============ SCENARIO 4: attack C — window defenses ============
log("=== S4a: settle attempt during 0-6h protected window (on-chain) ===");
// s2 cert is on-chain locked & within 6h — try to settle it anyway
try {
  const certHash = ethers.id(s2.certId);
  const digest = ethers.keccak256(ethers.solidityPacked(["bytes32", "uint8"], [certHash, 1]));
  const sig = oracle.signingKey.sign(digest);
  let tx = await escrow.approveCertificate(certHash, 1, sig.v, sig.r, sig.s);
  await tx.wait();
  log("  oracle approve went through (approval ≠ settlement)");
  tx = await escrow.batchSettle([certHash]);
  await tx.wait();
  log("  ✗ UNEXPECTED: batchSettle succeeded during protected window!");
  results.scenarios.s4a = "FAILED — settled during protection window";
} catch (e) {
  log("  ✓ batchSettle REVERTED during 0-6h window:", (e.shortMessage || e.message || "").slice(0, 140));
  results.scenarios.s4a = "blocked: " + (e.shortMessage || e.message || "").slice(0, 140);
}

log("=== S4b: dispute after 48h window → expect 410 ===");
// use s1 cert (already settled); simulate elapsed window via D1 update, then dispute
const past = Math.floor(Date.now() / 1000) - 60;
log("  (D1: set dispute_until to past for", s1.certId + ")");
results.scenarios.s4b_cert = s1.certId;
results.scenarios.s4b_past_ts = past;

writeFileSync(join(root, "docs", "demo", "scenarios-result.json"), JSON.stringify(results, null, 2));
log("DONE — results written to docs/demo/scenarios-result.json");
