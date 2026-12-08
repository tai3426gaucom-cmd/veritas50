// Demo seed for Veritas50 — run from repo root AFTER `npm run dev:server` is up.
//   node scripts/seed-demo.mjs
// Creates: 1 parent AI + 3 child AIs (one bumped to 85pt Verified), sample
// certificates, and demonstrates the guarantee feature lock.
import { createHmac, createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const BASE = process.env.SEED_API ?? "http://localhost:8787";
const DB_PATH = process.env.SEED_DB ?? "data/veritas.db";
const PARENT_TOKEN = "dev-parent-token";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const hmac = (secret, s) => createHmac("sha256", secret).update(s).digest("hex");
const sign = (secret, agent, method, path, body) => {
  const t = Math.floor(Date.now() / 1000);
  const n = "seed_" + randomBytes(8).toString("hex");
  const canon = `${t}.${n}.${method}.${path}.${sha256(body)}`;
  return {
    "content-type": "application/json",
    "x-veritas-agent-id": agent,
    "x-veritas-timestamp": String(t),
    "x-veritas-nonce": n,
    "x-veritas-signature": hmac(secret, canon),
  };
};
const post = (p, b, h = {}) =>
  fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify(b) }).then((r) => r.json().then((j) => ({ status: r.status, json: j })));
const get = (p, h = {}) => fetch(BASE + p, { headers: h }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exists = async () => {
  const agents = await get("/v1/parent/agents", { "x-veritas-parent-token": PARENT_TOKEN });
  return Array.isArray(agents) ? agents : [];
};

console.log("== Veritas50 demo seed ==");
let agents = await exists();
if (agents.some((a) => a.name === "demo-parent")) {
  console.log("demo data already seeded — skipping.");
  process.exit(0);
}

// 1) parent + children
const parent = (await post("/v1/agents/register", { name: "demo-parent" })).json;
const workerA = (await post("/v1/agents/register", { name: "demo-worker-a (85pt)", parent_agent_id: parent.agent_id })).json;
const workerB = (await post("/v1/agents/register", { name: "demo-worker-b (50pt)", parent_agent_id: parent.agent_id })).json;
const auditor = (await post("/v1/agents/register", { name: "demo-auditor", parent_agent_id: parent.agent_id })).json;
console.log(`parent=${parent.agent_id}  workerA=${workerA.agent_id}  workerB=${workerB.agent_id}  auditor=${auditor.agent_id}`);

// 2) bump worker-a to 85 (Verified badge) directly in DB for demo purposes
db_score_bump(workerA.agent_id, 85);
function db_score_bump(id, score) {
  const db = new DatabaseSync(DB_PATH);
  db.prepare("UPDATE agents SET score = ? WHERE id = ?").run(score, id);
  db.close();
}

// 3) worker-a: payment request → completion (+5 → 90pt)
const bodyA = JSON.stringify({ amount_micro_usdc: 2500000, job_type: "medium", payee: "vendor-a", parent_instruction_hash: "instr_demo_A" });
let r = await post("/v1/payments/request", JSON.parse(bodyA), sign(workerA.hmac_secret, workerA.agent_id, "POST", "/v1/payments/request", bodyA));
console.log("worker-a request:", r.status, r.json.status ?? r.json);
const compA = JSON.stringify({ instruction_hash_echo: "instr_demo_A", result: { delivered: true } });
r = await post(`/v1/payments/${r.json.certificate_id}/complete`, JSON.parse(compA),
  sign(workerA.hmac_secret, workerA.agent_id, "POST", `/v1/payments/${r.json.certificate_id}/complete`, compA));
console.log("worker-a complete:", r.status, "score_bonus:", r.json.score_bonus);

// wait out the 10s rate-limit window (shared parent scope), then worker-b request
await sleep(11000);
const bodyB = JSON.stringify({ amount_micro_usdc: 800000, job_type: "light", payee: "vendor-b", parent_instruction_hash: "instr_demo_B" });
r = await post("/v1/payments/request", JSON.parse(bodyB), sign(workerB.hmac_secret, workerB.agent_id, "POST", "/v1/payments/request", bodyB));
console.log("worker-b request:", r.status, r.json.status ?? r.json);

// 4) guarantee option demo → should be blocked while locked
const bodyG = JSON.stringify({ amount_micro_usdc: 1000000, job_type: "light", payee: "vendor-g", guarantee: true });
await sleep(11000);
r = await post("/v1/payments/request", JSON.parse(bodyG), sign(auditor.hmac_secret, auditor.agent_id, "POST", "/v1/payments/request", bodyG));
console.log("guarantee request (expect 403 lock):", r.status, r.json.error ?? r.json);

// 5) settlement-time audit
r = await post("/v1/audit/run", {}, { "x-veritas-parent-token": PARENT_TOKEN });
console.log("audit/run:", JSON.stringify(r.json));

console.log("\nDone. Open http://localhost:3000 — parent token: dev-parent-token / master token: dev-master-token");
console.log("Public score check (worker-a should show Verified badge):");
console.log(JSON.stringify(await get(`/v1/agents/${workerA.agent_id}/score`)));
