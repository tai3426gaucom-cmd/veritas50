// Seed a few clean completed certs for the demo dashboard: register a fresh
// agent, then run request -> approve -> lockCertificate -> /lock -> /complete
// on Base Sepolia for each. Leaves certs in 'completed' (protected window).
import { ethers } from "ethers";
import { createHmac, createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = Object.fromEntries(
  readFileSync(join(root, "contracts", ".env"), "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const API = "https://api.veritas50.dev";
const RPC = "https://sepolia.base.org";
const ESCROW = "0x9eE3D6A6c75318D1dE1870BcDCfa161393A29b8D";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PAYEE = "0x751549c99d5e15FD15ec80DEb4f006f3C9a43708";

const provider = new ethers.JsonRpcProvider(RPC);
const operator = new ethers.Wallet(envFile.PRIVATE_KEY, provider);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const reg = await fetch(API + "/v1/agents/register", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "demo-merchant-clean", wallet_address: operator.address }),
});
const regJ = await reg.json();
if (reg.status !== 201) throw new Error("register failed: " + JSON.stringify(regJ));
const AGENT = regJ.agent_id, SECRET = regJ.hmac_secret;
log("agent:", AGENT, "score:", regJ.score);

const sign = (method, path, body) => {
  const t = Math.floor(Date.now() / 1000), n = randomUUID();
  const bs = body ? JSON.stringify(body) : "";
  const sig = createHmac("sha256", SECRET)
    .update(`${t}.${n}.${method}.${path}.${createHash("sha256").update(bs).digest("hex")}`).digest("hex");
  return { "content-type": "application/json", "x-veritas-agent-id": AGENT,
    "x-veritas-timestamp": String(t), "x-veritas-nonce": n, "x-veritas-signature": sig };
};
const api = async (method, path, body) => {
  const r = await fetch(API + path, { method, headers: sign(method, path, body), body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};

const usdc = new ethers.Contract(USDC, ["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"], operator);
const escrow = new ethers.Contract(ESCROW, ["function lockCertificate(bytes32,address,address,uint256,uint16,uint64,address,uint16)"], operator);
log("operator USDC:", Number(await usdc.balanceOf(operator.address)) / 1e6);

const JOBS = [
  { amount: 300_000, job: "medium", ih: "demo-seed-inference-batch-01", memo: "LLM inference batch — 10k rows" },
  { amount: 180_000, job: "light", ih: "demo-seed-data-label-02", memo: "data labeling QA pass" },
  { amount: 450_000, job: "heavy", ih: "demo-seed-model-eval-03", memo: "model evaluation suite run" },
];

for (const j of JOBS) {
  let r = await api("POST", "/v1/payments/request", {
    amount_micro_usdc: j.amount, job_type: j.job, payee: PAYEE,
    payer_address: operator.address, parent_instruction_hash: j.ih, memo: j.memo,
  });
  if (r.status !== 201) { log("request FAIL", r.status, JSON.stringify(r.json).slice(0, 200)); continue; }
  const certId = r.json.certificate_id, lock = r.json.lock;
  log("request:", certId, r.json.status);
  const amt = BigInt(lock.amount_micro_usdc);
  let tx = await usdc.approve(ESCROW, amt); await tx.wait();
  tx = await escrow.lockCertificate(lock.cert_id, lock.payer, lock.payee, amt, lock.fee_bps, BigInt(lock.deadline), ethers.ZeroAddress, 0); await tx.wait();
  log("  lock tx:", tx.hash.slice(0, 14));
  for (let i = 0; i < 6; i++) {
    r = await api("POST", `/v1/payments/${certId}/lock`, { tx_hash: tx.hash });
    if (r.status === 200) break;
    await sleep(5000);
  }
  log("  /lock:", r.status, r.json?.status ?? r.json?.error);
  r = await api("POST", `/v1/payments/${certId}/complete`, { instruction_hash_echo: j.ih, result: { ok: true, deliverable: "accepted" } });
  log("  /complete:", r.status, r.json?.status ?? r.json?.error);
}
log("DONE");
