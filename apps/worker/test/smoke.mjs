// Worker smoke test — boots `wrangler dev` (local D1 + miniflare), runs API
// assertions against the real worker code path, then shuts down.
// Usage: npm run test:worker   (from apps/worker)
// No extra deps: node >= 18 fetch + child_process only.
import { spawn, spawnSync } from "node:child_process";
import { createHmac, createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const workerDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8799;
const API = `http://127.0.0.1:${PORT}`;

// ---- local dev secrets from .dev.vars (never committed) ----
const devVars = {};
for (const line of readFileSync(join(workerDir, ".dev.vars"), "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0) devVars[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}
const PARENT = devVars.PARENT_TOKEN;
const MASTER = devVars.MASTER_TOKEN;
if (!PARENT || !MASTER) { console.error(".dev.vars missing PARENT_TOKEN/MASTER_TOKEN"); process.exit(1); }

const sha256hex = (s) => createHash("sha256").update(s).digest("hex");
const hmac = (sec, s) => createHmac("sha256", sec).update(s).digest("hex");

const jpost = (path, body, headers = {}) =>
  fetch(API + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
const jget = (path, headers = {}) =>
  fetch(API + path, { headers }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));

const signedPost = (path, body, creds) => {
  const t = Math.floor(Date.now() / 1000), n = randomUUID(), bs = JSON.stringify(body);
  return jpost(path, body, {
    "x-veritas-agent-id": creds.agentId,
    "x-veritas-timestamp": String(t),
    "x-veritas-nonce": n,
    "x-veritas-signature": hmac(creds.secret, `${t}.${n}.POST.${path}.${sha256hex(bs)}`),
  });
};
const parentPost = (path, body = {}) => jpost(path, body, { "x-veritas-parent-token": PARENT });
const masterPost = (path, body = {}) => jpost(path, body, { "x-veritas-master-token": MASTER });

// run SQL against the same local D1 that `wrangler dev` uses.
// --file avoids shell-quoting issues with SQL containing spaces/quotes.
let d1Seq = 0;
const d1 = (sql) => {
  const f = join(tmpdir(), `v50-smoke-${process.pid}-${d1Seq++}.sql`);
  writeFileSync(f, sql);
  // shell:true required on Windows for .cmd shims; args contain no SQL
  // (the statement lives in --file) so concatenation is safe.
  const r = spawnSync("npx", ["wrangler", "d1", "execute", "veritas50-db", "--local", "--file", f],
    { cwd: workerDir, shell: true, encoding: "utf8" });
  try { unlinkSync(f); } catch { /* ignore */ }
  if (r.status !== 0) console.log(`  [d1] ${sql.slice(0, 60)}… → ${String(r.stderr || r.stdout).slice(0, 160)}`);
  return r.status === 0;
};

// ---- tiny assert runner ----
let pass = 0, fail = 0;
const results = [];
function check(name, cond, extra = "") {
  if (cond) { pass++; results.push(`  PASS ${name}`); }
  else { fail++; results.push(`  FAIL ${name} ${extra}`); }
}

// ---- boot wrangler dev ----
console.log("applying local migrations…");
const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "veritas50-db", "--local"],
  { cwd: workerDir, shell: true, encoding: "utf8" });
if (mig.status !== 0) { console.error(mig.stdout, mig.stderr); process.exit(1); }

console.log(`starting wrangler dev on :${PORT}…`);
// Smoke covers the full cert lifecycle (complete/dispute/review), which is only
// exercisable without a real on-chain lock — force off-chain escrow mode for
// this run (wrangler.toml ships ONCHAIN_ESCROW=1 for production).
const dev = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1",
  "--var", "ONCHAIN_ESCROW:0",
  // Smoke exercises feature-flagged routes (review/entities) — enable them
  // for this local run; production keeps them off per wrangler.toml.
  "--var", "FEAT_REVIEW:1", "--var", "FEAT_ENTITIES:1",
  "--var", "FEAT_INVESTIGATIONS:1", "--var", "FEAT_ALLOCATIONS:1",
  "--var", "FEAT_ADMIN:1"],
  { cwd: workerDir, shell: true, stdio: ["ignore", "pipe", "pipe"] });
dev.stderr.on("data", () => {}); // swallow noisy logs
dev.stdout.on("data", (d) => { if (String(d).includes("Ready")) console.log("  worker ready"); });

const killDev = () => {
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(dev.pid), "/T", "/F"]);
    else dev.kill("SIGTERM");
  } catch { /* already dead */ }
};
process.on("exit", killDev);

// wait for readiness (up to 90s — cold start on Windows is slow)
const deadline = Date.now() + 90_000;
let up = false;
while (Date.now() < deadline) {
  try { const r = await fetch(`${API}/v1/agents/__nope__/score`); if (r.status === 404) { up = true; break; } } catch { /* retry */ }
  await new Promise((r) => setTimeout(r, 1500));
}
if (!up) { console.error("worker did not become ready"); killDev(); process.exit(1); }
console.log("worker is up — running assertions\n");

const run = async () => {
  // T1 register + public rank
  const reg = await jpost("/v1/agents/register", { name: `smoke-${Date.now() % 100000}` });
  check("register 201 + hmac_secret", reg.status === 201 && !!reg.json.hmac_secret, JSON.stringify(reg.json).slice(0, 120));
  const creds = { agentId: reg.json.agent_id, secret: reg.json.hmac_secret };
  const pub = await jget(`/v1/agents/${creds.agentId}/score`);
  check("public rank = standard (score 50 hidden)", pub.json.rank === "standard" && pub.json.badge === null, JSON.stringify(pub.json));

  // T2 payment request → settle_after ≈ +6h
  const payBody = { amount_micro_usdc: 500_000, job_type: "light", payee: "0xsmokepayee00000000000000000000001",
    memo: "smoke", parent_instruction_hash: sha256hex(`smoke|${Date.now()}`) };
  const req = await signedPost("/v1/payments/request", payBody, creds);
  check("payments/request 201", req.status === 201 && !!req.json.certificate_id, JSON.stringify(req.json).slice(0, 120));
  const certId = req.json.certificate_id;
  const sixH = 6 * 3600;
  check("settle_after ≈ issued+6h", Math.abs((req.json.settle_after ?? 0) - (Math.floor(Date.now() / 1000) + sixH)) < 120,
    `settle_after=${req.json.settle_after}`);

  // T3 dispute issued → frozen
  const d1r = await parentPost(`/v1/payments/${certId}/dispute`, { reason: "smoke freeze" });
  check("dispute(issued) → frozen", d1r.json.status === "frozen", JSON.stringify(d1r.json));

  // T4 completed → dispute → pending_review (AI judge async; local AI may GRAY)
  const body2 = { ...payBody, payee: "0xsmokepayee2", memo: "smoke2", parent_instruction_hash: sha256hex(`smoke2|${Date.now()}`) };
  const req2 = await signedPost("/v1/payments/request", body2, creds);
  const cert2 = req2.json.certificate_id;
  const comp2 = await signedPost(`/v1/payments/${cert2}/complete`, { instruction_hash_echo: body2.parent_instruction_hash, result: { ok: true } }, creds);
  check("complete → completed", comp2.json.status === "completed", JSON.stringify(comp2.json).slice(0, 120));
  const d2 = await parentPost(`/v1/payments/${cert2}/dispute`, { reason: "smoke dispute" });
  check("dispute(completed) → pending_review", d2.json.status === "pending_review" && d2.json.ai_review === "pending", JSON.stringify(d2.json));

  // T5 operator review release → completed + public verify (no auth)
  const rel = await masterPost(`/v1/certificates/${cert2}/review`, { action: "release" });
  check("review release → completed", rel.status === 200, JSON.stringify(rel.json));
  const ver = await jget(`/v1/certificates/${cert2}/verify`);
  check("public verify 200 (no auth)", ver.status === 200 && !!ver.json.status, JSON.stringify(ver.json).slice(0, 120));

  // T6 review reject path
  const body3 = { ...payBody, payee: "0xsmokepayee3", memo: "smoke3", parent_instruction_hash: sha256hex(`smoke3|${Date.now()}`) };
  const req3 = await signedPost("/v1/payments/request", body3, creds);
  const cert3 = req3.json.certificate_id;
  await signedPost(`/v1/payments/${cert3}/complete`, { instruction_hash_echo: body3.parent_instruction_hash, result: { ok: true } }, creds);
  await parentPost(`/v1/payments/${cert3}/dispute`, { reason: "smoke reject" });
  const rej = await masterPost(`/v1/certificates/${cert3}/review`, { action: "reject" });
  check("review reject → rejected", rej.status === 200, JSON.stringify(rej.json));

  // T7 developer cap via max_agents (Pro-tier column)
  const ent = await parentPost("/v1/entities", { kind: "developer", name: `smoke-dev-${Date.now() % 10000}` });
  check("entity developer created", ent.status === 201 && !!ent.json.entity_id, JSON.stringify(ent.json));
  const devId = ent.json.entity_id;
  d1(`UPDATE entities SET max_agents = 2 WHERE id = '${devId}'`);
  const mkDevAgent = (n) => jpost("/v1/agents/register", { name: `devagent-${n}-${Date.now() % 100000}`, developer_id: devId });
  const a1 = await mkDevAgent(1), a2 = await mkDevAgent(2), a3 = await mkDevAgent(3);
  check("max_agents=2 → 3rd agent 403 + Pro message",
    a1.status === 201 && a2.status === 201 && a3.status === 403 &&
    /Agent limit reached/.test(a3.json.error ?? "") && /Pro plan/.test(a3.json.error ?? ""),
    `a3=${a3.status} ${a3.json.error ?? ""}`);

  // T8 restricted tier: >1 USDC blocked, ≤1 USDC allowed
  d1(`UPDATE agents SET score = 30 WHERE id = '${creds.agentId}'`);
  const big = await signedPost("/v1/payments/request", { ...payBody, amount_micro_usdc: 2_000_000, payee: "0xsmokebig", memo: "big", parent_instruction_hash: sha256hex(`big|${Date.now()}`) }, creds);
  check("restricted >1 USDC → 403", big.status === 403, `${big.status} ${big.json.error ?? ""}`);
  const small = await signedPost("/v1/payments/request", { ...payBody, amount_micro_usdc: 500_000, payee: "0xsmokesmall", memo: "small", parent_instruction_hash: sha256hex(`small|${Date.now()}`) }, creds);
  check("restricted ≤1 USDC → 201", small.status === 201, `${small.status} ${small.json.error ?? ""}`);

  // T9 rank boundaries via score override
  const ranks = [[90, "verified"], [70, "preferred"], [50, "standard"], [30, "restricted"]];
  for (const [score, want] of ranks) {
    d1(`UPDATE agents SET score = ${score} WHERE id = '${creds.agentId}'`);
    const p = await jget(`/v1/agents/${creds.agentId}/score`);
    check(`score ${score} → rank ${want}`, p.json.rank === want, `got ${p.json.rank}`);
  }
};

try { await run(); } catch (e) { fail++; results.push(`  FAIL unexpected: ${e.message}`); }

console.log("\n===== smoke results =====");
results.forEach((r) => console.log(r));
console.log(`\n${pass} passed, ${fail} failed`);
killDev();
process.exit(fail ? 1 : 0);
