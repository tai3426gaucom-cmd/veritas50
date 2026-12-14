// Velocity-guard + AI-verdict tests — run the real worker app in-process
// with a stateful D1 stub (rate_events are actually counted).
//   npm run test:auth   (includes this file via tsx --test test/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash, randomUUID } from "node:crypto";
// @ts-expect-error TS import executed by tsx
import worker from "../src/index.ts";

const AGENT = {
  id: "agt_vel", parent_id: null, developer_id: null, pubkey: null,
  name: "vel-agent", hmac_secret: "velsecret", score: 80, violations: 0,
  status: "active", created_at: 1_700_000_000,
};

// Stateful D1 stub: rate_events inserts are recorded and COUNT(*) queries
// are answered from the recorded rows (real window math).
const makeDb = () => {
  const rateEvents: { scope: string; created_at: number }[] = [];
  const statements: { sql: string; args: unknown[] }[] = [];
  const flaggedCerts = new Set<string>(); // cert_ids with a rate_limit_flag audit row
  const stmt = (sql: string): any => {
    const s: any = { _args: [] as unknown[],
      bind(...a: unknown[]) { s._args = a; return s; },
      first: async () => {
        if (sql.includes("FROM rate_events") && sql.includes("COUNT(*)")) {
          const [scope, cutoff] = s._args as [string, number];
          return { c: rateEvents.filter(e => e.scope === scope && e.created_at > cutoff).length };
        }
        if (sql.includes("audit_logs") && sql.includes("rate_limit_flag"))
          return flaggedCerts.has(s._args[0] as string) ? { x: 1 } : null;
        if (sql.includes("FROM agents")) return AGENT;
        return null;
      },
      all: async () => ({ results: [] }),
      run: async () => {
        statements.push({ sql, args: [...s._args] });
        if (sql.includes("INSERT INTO rate_events"))
          rateEvents.push({ scope: s._args[0] as string, created_at: s._args[2] as number });
        if (sql.includes("INSERT INTO audit_logs") && s._args[2] === "rate_limit_flag")
          flaggedCerts.add(s._args[3] as string);
        return { success: true, meta: { changes: 1 } };
      },
    };
    return s;
  };
  return { prepare: (sql: string) => stmt(sql), _rateEvents: rateEvents, _statements: statements };
};

const AI_YES = { run: async () => ({ choices: [{ message: { content: "YES" } }] }) };
const AI_NO = { run: async () => ({ choices: [{ message: { content: "NO" } }] }) };

const makeEnv = (db: any, extra: any = {}) => ({
  DB: db, PARENT_TOKEN: "p", MASTER_TOKEN: "m", ...extra,
}) as any;

const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");
const hmacHex = (sec: string, s: string) => createHmac("sha256", sec).update(s).digest("hex");
const signedPost = (path: string, body: unknown) => {
  const t = Math.floor(Date.now() / 1000), n = randomUUID(), bs = JSON.stringify(body);
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-veritas-agent-id": AGENT.id,
      "x-veritas-timestamp": String(t),
      "x-veritas-nonce": n,
      "x-veritas-signature": hmacHex(AGENT.hmac_secret, `${t}.${n}.POST.${path}.${sha256hex(bs)}`),
    },
    body: bs,
  };
};

const pay = (env: any, body: unknown) =>
  worker.fetch(new Request("http://test/v1/payments/request", signedPost("/v1/payments/request", body)), env, {} as any);

const REQ = { amount_micro_usdc: 100_000, job_type: "light", parent_instruction_hash: "ih" };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ---------- spec 1: same-pattern velocity guard ----------

test("velocity: 15 identical requests/10s → pending_review (inspection), not frozen", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const results: number[] = [];
  const bodies: any[] = [];
  for (let i = 0; i < 15; i++) {
    const res = await pay(env, { ...REQ, payee: "0xSamePayee" });
    results.push(res.status);
    bodies.push(await res.json());
  }
  // requests 1-14 issue normally, #15 is held for inspection
  assert.ok(results.slice(0, 14).every(s => s === 201), `expected 201s, got ${results}`);
  assert.equal(results[14], 202);
  assert.equal(bodies[14].status, "pending_review");
  assert.equal(bodies[14].reason, "velocity_anomaly");
  // the held cert (last insert) was created as pending_review, NOT frozen
  const ins = db._statements.filter(s => s.sql.includes("INSERT INTO certificates")).pop();
  assert.ok(ins, "certificate insert missing");
  assert.equal(ins!.args[5], "pending_review"); // status bind position
  // anomaly is logged, never a freeze/score hit
  assert.ok(db._statements.some(s => s.sql.includes("audit_logs") && s.args.includes("rate_limit_flag")));
  assert.ok(!db._statements.some(s => /UPDATE agents SET (score|violations)/.test(s.sql)),
    "velocity flag must never touch the agent score");
});

test("velocity: 40 identical requests/60s → 429, no certificate issued", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  let last: Response | null = null;
  for (let i = 0; i < 40; i++) last = await pay(env, { ...REQ, payee: "0xFloodPayee" });
  assert.equal(last!.status, 429);
  const json = await last!.json() as any;
  assert.match(json.error ?? "", /rate limit/i);
  // exactly 39 certificates were created (the 40th was rejected pre-insert)
  const certInserts = db._statements.filter(s => s.sql.includes("INSERT INTO certificates"));
  assert.equal(certInserts.length, 39);
});

test("velocity: different counterparties / amounts are NOT throttled", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  // 50 requests across 5 payees × 10 each — exceeds the old agent-wide
  // 40/60s guard; every request must pass because patterns differ.
  const payees = ["0xaaa", "0xbbb", "0xccc", "0xddd", "0xeee"];
  const results: number[] = [];
  for (let i = 0; i < 50; i++) {
    const res = await pay(env, { ...REQ, payee: payees[i % 5] });
    results.push(res.status);
  }
  assert.ok(results.every(s => s === 201), `expected all 201, got ${results.filter(s => s !== 201)}`);
  // and interleaved amounts to the SAME payee are different patterns —
  // 20 requests (10×200k + 10×300k alternating): under the old
  // agent×payee-only scope this would have frozen at #15; now all pass
  for (let i = 0; i < 20; i++) {
    const res = await pay(env, { ...REQ, amount_micro_usdc: i % 2 ? 300_000 : 200_000, payee: "0xSamePayee" });
    assert.equal(res.status, 201, `interleaved-amount request ${i} should pass`);
  }
});

// ---------- spec 2: AI YES verdict blocks the transaction only ----------

test("ai judge: YES rejects the certificate but NEVER deducts score", async () => {
  const db = makeDb();
  const env = makeEnv(db, { AI: AI_YES });
  const res = await pay(env, { ...REQ, payee: "0xAiTarget" });
  assert.equal(res.status, 201); // issued first; AI screen is async
  await sleep(150); // let waitUntil/catch-path aiScreen finish
  // certificate rejected (transaction blocked)
  assert.ok(db._statements.some(s =>
    s.sql.includes("UPDATE certificates SET status = 'rejected'")),
    "AI YES must reject the certificate");
  // NO score/violation penalty of any kind
  assert.ok(!db._statements.some(s => /UPDATE agents SET (score|violations)/.test(s.sql)),
    "AI YES must not deduct score or increment violations");
  assert.ok(!db._statements.some(s => s.sql.includes("ai_fraud") || (s.sql.includes("audit_logs") && s.args.includes("ai_fraud"))));
});

test("ai judge: YES also rejects a velocity-flagged (pending_review) cert", async () => {
  const db = makeDb();
  const env = makeEnv(db, { AI: AI_YES });
  // burn 14 normal requests to prime the pattern, then the 15th is flagged
  for (let i = 0; i < 14; i++) await pay(env, { ...REQ, payee: "0xFlaggedPayee" });
  const res = await pay(env, { ...REQ, payee: "0xFlaggedPayee" });
  const body = await res.json() as any;
  assert.equal(body.status, "pending_review");
  await sleep(150);
  assert.ok(db._statements.some(s =>
    s.sql.includes("UPDATE certificates SET status = 'rejected'")),
    "AI YES must reject even pending_review certs");
  assert.ok(!db._statements.some(s => /UPDATE agents SET (score|violations)/.test(s.sql)));
});

test("ai judge: NO verdict releases a velocity-flagged cert back to issued", async () => {
  const db = makeDb();
  const env = makeEnv(db, { AI: AI_NO });
  for (let i = 0; i < 14; i++) await pay(env, { ...REQ, payee: "0xClearedPayee" });
  const res = await pay(env, { ...REQ, payee: "0xClearedPayee" });
  const body = await res.json() as any;
  assert.equal(body.status, "pending_review");
  await sleep(150);
  const release = db._statements.find(s =>
    s.sql.includes("SET status = 'issued'") && s.sql.includes("pending_review"));
  assert.ok(release, "AI NO should release the flagged cert to issued");
});
