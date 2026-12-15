// On-chain escrow (v3) flow tests — awaiting_lock status, payer_address
// requirement, and /v1/payments/:id/lock guards. Run in-process with a
// stubbed D1; no wrangler needed.
//   npx tsx --test test/onchain.test.ts   (from apps/worker)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash, randomUUID } from "node:crypto";
// @ts-expect-error TS import executed by tsx
import worker from "../src/index.ts";

const AGENT = {
  id: "agt_oc", parent_id: null, developer_id: null, pubkey: null,
  name: "oc-agent", hmac_secret: "ocsecret", score: 50, violations: 0,
  status: "active", created_at: 1_700_000_000,
};
const PAYER = "0x1111111111111111111111111111111111111111";
const PAYEE = "0x2222222222222222222222222222222222222222";

// awaiting_lock certificate owned by AGENT
const AWAITING = {
  id: "cert_await", agent_id: "agt_oc", parent_id: null,
  status: "awaiting_lock", settled_at: null, amount_micro_usdc: 100_000,
  currency: "USDC", job_type: "light", parent_instruction_hash: "ih",
  payload_hash: "ph", trace_id: "trc", created_at: 1_700_000_000,
  completed_at: null, payee_norm: PAYEE.toLowerCase(), strict_audit: 0,
  request_key: null, payer_address: PAYER, payee_address: PAYEE,
};
const ISSUED = { ...AWAITING, id: "cert_issued", status: "issued" };

const makeDb = (cert: any = AWAITING): any => {
  const stmt = (sql: string): any => {
    const s: any = { _args: [] as unknown[],
      bind(...a: unknown[]) { s._args = a; return s; },
      first: async () => {
        if (sql.includes("FROM certificates WHERE id")) return cert;
        if (sql.includes("FROM agents")) return AGENT;
        if (sql.includes("COUNT(*)") && sql.includes("status = 'issued'")) return { c: 0 };
        return null;
      },
      all: async () => ({ results: [] }),
      run: async () => ({ success: true, meta: { changes: 1 } }),
    };
    return s;
  };
  return { prepare: (sql: string) => stmt(sql) };
};

const env = (cert: any = AWAITING): any => ({
  DB: makeDb(cert),
  PARENT_TOKEN: "p", MASTER_TOKEN: "m",
  ONCHAIN_ESCROW: "1",
  ESCROW_ADDRESS: "0x3333333333333333333333333333333333333333",
  USDC_ADDRESS: "0x4444444444444444444444444444444444444444",
  // No BASE_RPC_URL → verifyOnchainLock would hit the real network; tests
  // below only exercise pre-RPC guards (400/404/409).
});

const req = (path: string, init: RequestInit = {}, e: any = env()) =>
  worker.fetch(new Request(`http://test${path}`, init), e, {} as any);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");
const hmacHex = (sec: string, s: string) => createHmac("sha256", sec).update(s).digest("hex");
const signedPost = (path: string, body: unknown, e?: any) => {
  const t = Math.floor(Date.now() / 1000), n = randomUUID(), bs = JSON.stringify(body);
  return req(path, post(path, body, {
    "x-veritas-agent-id": AGENT.id,
    "x-veritas-timestamp": String(t),
    "x-veritas-nonce": n,
    "x-veritas-signature": hmacHex(AGENT.hmac_secret, `${t}.${n}.POST.${path}.${sha256hex(bs)}`),
  }), e);
};

test("onchain mode: request without payer_address → 400", async () => {
  const res = await signedPost("/v1/payments/request",
    { amount_micro_usdc: 100_000, job_type: "light", payee: PAYEE });
  assert.equal(res.status, 400);
  const j = await res.json() as any;
  assert.match(j.error, /payer_address/);
});

test("onchain mode: request with payer_address → 201 awaiting_lock + lock params", async () => {
  const res = await signedPost("/v1/payments/request",
    { amount_micro_usdc: 100_000, job_type: "light", payee: PAYEE, payer_address: PAYER });
  assert.equal(res.status, 201);
  const j = await res.json() as any;
  assert.equal(j.status, "awaiting_lock");
  assert.equal(j.lock.payer, PAYER.toLowerCase());
  assert.equal(j.lock.payee, PAYEE);
  assert.equal(j.lock.escrow, env().ESCROW_ADDRESS);
  assert.match(j.lock.cert_id, /^0x[0-9a-f]{64}$/);
  assert.equal(j.lock.fee_bps, 80);
  assert.ok(j.lock.deadline > Math.floor(Date.now() / 1000));
});

test("lock endpoint: bad tx_hash format → 400", async () => {
  const res = await signedPost("/v1/payments/cert_await/lock", { tx_hash: "0x1234" });
  assert.equal(res.status, 400);
});

test("lock endpoint: missing tx_hash → 400", async () => {
  const res = await signedPost("/v1/payments/cert_await/lock", {});
  assert.equal(res.status, 400);
});

test("lock endpoint: already-issued cert is idempotent", async () => {
  const res = await signedPost("/v1/payments/cert_issued/lock",
    { tx_hash: "0x" + "ab".repeat(32) }, env(ISSUED));
  assert.equal(res.status, 200);
  const j = await res.json() as any;
  assert.equal(j.status, "issued");
  assert.equal(j.idempotent, true);
});

test("lock endpoint: unknown cert → 404", async () => {
  // Stub returns AWAITING only for cert_await; other ids still return it via
  // the stub's blanket match — use a DB whose cert lookup misses.
  const missDb: any = {
    prepare: (sql: string): any => {
      const s: any = { _args: [] as unknown[],
        bind(...a: unknown[]) { s._args = a; return s; },
        first: async () => {
          if (sql.includes("FROM agents")) return AGENT;
          return null;
        },
        all: async () => ({ results: [] }),
        run: async () => ({ success: true, meta: { changes: 1 } }),
      };
      return s;
    },
  };
  const e = { ...env(), DB: missDb };
  const res = await signedPost("/v1/payments/cert_nope/lock",
    { tx_hash: "0x" + "ab".repeat(32) }, e);
  assert.equal(res.status, 404);
});
