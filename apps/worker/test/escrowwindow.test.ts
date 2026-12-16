// Variable escrow window (6h claimable → 48h dispute cutoff) + partner
// integrator fee tests. Run: npx tsx --test test/escrowwindow.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash, randomUUID } from "node:crypto";
// @ts-expect-error TS import executed by tsx
import worker from "../src/index.ts";

const AGENT = {
  id: "agt_ew", parent_id: null, developer_id: null, pubkey: null,
  name: "ew-agent", hmac_secret: "ewsecret", score: 50, violations: 0,
  status: "active", created_at: 1_700_000_000,
};
const PAYER = "0x1111111111111111111111111111111111111111";
const PAYEE = "0x2222222222222222222222222222222222222222";
const INTEGRATOR = "0x9999999999999999999999999999999999999999";

const makeDb = (cert: any = null): any => {
  const inserts: { sql: string; args: unknown[] }[] = [];
  const stmt = (sql: string): any => {
    const s: any = { _args: [] as unknown[],
      bind(...a: unknown[]) { s._args = a; return s; },
      first: async () => {
        if (sql.includes("FROM agents")) return { ...AGENT };
        if (sql.includes("FROM certificates WHERE id")) return cert;
        if (sql.includes("COUNT(*)") && sql.includes("status = 'issued'")) return { c: 0 };
        if (sql.includes("FROM audit_logs")) return { hash: "0xabc" };
        return null;
      },
      all: async () => ({ results: [] }),
      run: async () => {
        if (sql.trimStart().toUpperCase().startsWith("INSERT")) inserts.push({ sql, args: s._args });
        return { success: true, meta: { changes: 1 } };
      },
    };
    return s;
  };
  return { db: { prepare: (sql: string) => stmt(sql) }, inserts };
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

const baseReq = { amount_micro_usdc: 100_000, job_type: "light", payee: PAYEE, payer_address: PAYER };

test("integrator: valid fee → 201, lock params + DB columns carry partner info", async () => {
  const { db, inserts } = makeDb();
  const res = await signedPost("/v1/payments/request",
    { ...baseReq, integrator_fee_bps: 250, integrator_wallet: INTEGRATOR }, env(db));
  assert.equal(res.status, 201);
  const j = await res.json() as any;
  assert.equal(j.lock.integrator, INTEGRATOR);
  assert.equal(j.lock.integrator_fee_bps, 250);
  const ins = inserts.find(i => i.sql.includes("INSERT INTO certificates"))!;
  // last 3 binds: dispute_until, integrator_fee_bps, integrator_wallet
  assert.equal(ins.args[ins.args.length - 2], 250);
  assert.equal(ins.args[ins.args.length - 1], INTEGRATOR);
  assert.ok((ins.args[ins.args.length - 3] as number) > Math.floor(Date.now() / 1000) + 47 * 3600);
});

test("integrator: fee_bps > 500 → 400; >0 without wallet → 400; bad wallet → 400", async () => {
  const { db } = makeDb();
  let res = await signedPost("/v1/payments/request",
    { ...baseReq, integrator_fee_bps: 501, integrator_wallet: INTEGRATOR }, env(db));
  assert.equal(res.status, 400);
  res = await signedPost("/v1/payments/request",
    { ...baseReq, integrator_fee_bps: 100 }, env(db));
  assert.equal(res.status, 400);
  res = await signedPost("/v1/payments/request",
    { ...baseReq, integrator_fee_bps: 100, integrator_wallet: "notanaddress" }, env(db));
  assert.equal(res.status, 400);
});

test("integrator: omitted → backward compatible (0 bps, null wallet)", async () => {
  const { db, inserts } = makeDb();
  const res = await signedPost("/v1/payments/request", baseReq, env(db));
  assert.equal(res.status, 201);
  const j = await res.json() as any;
  assert.equal(j.lock.integrator, null);
  assert.equal(j.lock.integrator_fee_bps, 0);
  const ins = inserts.find(i => i.sql.includes("INSERT INTO certificates"))!;
  assert.equal(ins.args[ins.args.length - 2], 0);
  assert.equal(ins.args[ins.args.length - 1], null);
});

const mkCert = (over: any) => ({
  id: "cert_x", agent_id: "agt_ew", parent_id: null,
  status: "completed", settled_at: null, amount_micro_usdc: 100_000,
  currency: "USDC", job_type: "light", parent_instruction_hash: "ih",
  payload_hash: "ph", trace_id: "tr", created_at: Math.floor(Date.now() / 1000) - 3600,
  completed_at: Math.floor(Date.now() / 1000) - 3000, payee_norm: PAYEE,
  strict_audit: 0, request_key: null, score_at_issue: 50, guarantee: 0,
  payment_fee_micro_usdc: 800, sla_deadline: null, settle_after: null,
  dispute_until: null, ...over,
});

test("verify: escrow_state protected during 0-6h window", async () => {
  const now = Math.floor(Date.now() / 1000);
  const { db } = makeDb(mkCert({ status: "issued", settle_after: now + 3600, dispute_until: now + 48 * 3600 }));
  const res = await req(`/v1/certificates/cert_x/verify`, {}, env(db));
  const j = await res.json() as any;
  assert.equal(j.escrow_state, "protected");
  assert.equal(j.credit_tier, "standard");
  assert.ok(j.escrow_seconds_remaining > 0);
});

test("verify: escrow_state claimable 6-48h, final after 48h", async () => {
  const now = Math.floor(Date.now() / 1000);
  let { db } = makeDb(mkCert({ settle_after: now - 60, dispute_until: now + 3600 }));
  let j = await (await req("/v1/certificates/cert_x/verify", {}, env(db))).json() as any;
  assert.equal(j.escrow_state, "claimable");
  ({ db } = makeDb(mkCert({ settle_after: now - 49 * 3600, dispute_until: now - 60 })));
  j = await (await req("/v1/certificates/cert_x/verify", {}, env(db))).json() as any;
  assert.equal(j.escrow_state, "final");
});
