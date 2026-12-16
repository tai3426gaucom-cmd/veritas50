// State Guard + LI.FI execution tests — run in-process with stubbed D1.
//   npx tsx --test test/stateguard.test.ts   (from apps/worker)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash, randomUUID } from "node:crypto";
// @ts-expect-error TS import executed by tsx
import worker from "../src/index.ts";

const AGENT = {
  id: "agt_sg", parent_id: null, developer_id: null, pubkey: null,
  name: "sg-agent", hmac_secret: "sgsecret", score: 50, violations: 0,
  status: "active", created_at: 1_700_000_000, rolled_back_at: null,
};
const PAYER = "0x1111111111111111111111111111111111111111";
const PAYEE = "0x2222222222222222222222222222222222222222";

// Stateful stub: captures INSERTs/UPDATEs so we can assert on them.
const makeDb = () => {
  const inserts: { sql: string; args: unknown[] }[] = [];
  const updates: { sql: string; args: unknown[] }[] = [];
  const stmt = (sql: string): any => {
    const s: any = { _args: [] as unknown[],
      bind(...a: unknown[]) { s._args = a; return s; },
      first: async () => {
        if (sql.includes("FROM agents")) return { ...AGENT };
        if (sql.includes("COUNT(*)") && sql.includes("status = 'issued'")) return { c: 0 };
        return null;
      },
      all: async () => ({ results: [] }),
      run: async () => {
        if (sql.trimStart().toUpperCase().startsWith("INSERT")) inserts.push({ sql, args: s._args });
        if (sql.trimStart().toUpperCase().startsWith("UPDATE")) updates.push({ sql, args: s._args });
        return { success: true, meta: { changes: 1 } };
      },
    };
    return s;
  };
  return { db: { prepare: (sql: string) => stmt(sql) }, inserts, updates };
};

const env = (db: any, extra: any = {}): any => ({
  DB: db, PARENT_TOKEN: "p", MASTER_TOKEN: "m",
  ONCHAIN_ESCROW: "1",
  ESCROW_ADDRESS: "0x3333333333333333333333333333333333333333",
  USDC_ADDRESS: "0x4444444444444444444444444444444444444444",
  ...extra,
});

const req = (path: string, init: RequestInit = {}, e: any) =>
  worker.fetch(new Request(`http://test${path}`, init), e, {} as any);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");
const hmacHex = (sec: string, s: string) => createHmac("sha256", sec).update(s).digest("hex");
const signedPost = (path: string, body: unknown, e: any) => {
  const t = Math.floor(Date.now() / 1000), n = randomUUID(), bs = JSON.stringify(body);
  return req(path, post(path, body, {
    "x-veritas-agent-id": AGENT.id,
    "x-veritas-timestamp": String(t),
    "x-veritas-nonce": n,
    "x-veritas-signature": hmacHex(AGENT.hmac_secret, `${t}.${n}.POST.${path}.${sha256hex(bs)}`),
  }), e);
};

test("state_guard: request with state_guard=true → 120bps fee recorded", async () => {
  const { db, inserts } = makeDb();
  const res = await signedPost("/v1/payments/request",
    { amount_micro_usdc: 1_000_000, job_type: "light", payee: PAYEE, payer_address: PAYER, state_guard: true },
    env(db));
  assert.equal(res.status, 201);
  const j = await res.json() as any;
  assert.equal(j.state_guard, true);
  assert.equal(j.platform_fee_bps, 120); // 80 + 40
  assert.equal(j.payment_fee_micro_usdc, 12_000); // 1.2% of 1 USDC
  const certInsert = inserts.find(i => i.sql.includes("INSERT INTO certificates"));
  assert.ok(certInsert);
  assert.equal(certInsert!.args[certInsert!.args.length - 4], 1); // state_guard column = 1 (3 cols appended after)
});

test("state_guard: lock fee_bps is 120 for guarded certs", async () => {
  const { db } = makeDb();
  const res = await signedPost("/v1/payments/request",
    { amount_micro_usdc: 1_000_000, job_type: "light", payee: PAYEE, payer_address: PAYER, state_guard: true },
    env(db));
  const j = await res.json() as any;
  assert.equal(j.lock.fee_bps, 120);
});

test("LI.FI deposits/tx: 404 without LIFI_EXECUTION=1", async () => {
  const { db } = makeDb();
  const res = await req("/v1/deposits/tx", post("/v1/deposits/tx",
    { source_chain: "ethereum", amount_micro_usdc: 10_000_000, payer_address: PAYER }), env(db));
  assert.equal(res.status, 404);
});

test("LI.FI deposits/status: 404 without LIFI_EXECUTION=1", async () => {
  const { db } = makeDb();
  const res = await req("/v1/deposits/status?txHash=0x" + "ab".repeat(32), {}, env(db));
  assert.equal(res.status, 404);
});

test("state-guard endpoints require agent auth", async () => {
  const { db } = makeDb();
  const e = env(db);
  const g = await req("/v1/agents/me/state-guard", {}, e);
  assert.equal(g.status, 401);
});
