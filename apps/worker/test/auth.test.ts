// Fail-closed auth + core-flow tests — run the real worker app in-process
// with a stubbed D1. No wrangler/miniflare needed.
//   npm run test:auth   (from apps/worker)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash, randomUUID } from "node:crypto";
// @ts-expect-error TS import executed by tsx
import worker from "../src/index.ts";

const AGENT = {
  id: "agt_test", parent_id: null, developer_id: null, pubkey: null,
  name: "test-agent", hmac_secret: "testsecret", score: 50, violations: 0,
  status: "active", created_at: 1_700_000_000,
};
const CERT = {
  id: "cert_auth_test", agent_id: "agt_test", parent_id: null,
  status: "issued", settled_at: null, amount_micro_usdc: 100_000,
  currency: "USDC", job_type: "light", parent_instruction_hash: "ih_test",
  payload_hash: "ph", trace_id: "trc_test", created_at: 1_700_000_000,
  completed_at: null, payee_norm: null, strict_audit: 0, request_key: null,
};

// Minimal D1 stub factory. `paused` simulates the api_paused system flag.
const makeDb = (opts: { paused?: boolean } = {}): any => {
  const stmt = (sql: string): any => {
    const s: any = { _args: [] as unknown[],
      bind(...a: unknown[]) { s._args = a; return s; },
      first: async () => {
        if (sql.includes("system_flags") && s._args[0] === "api_paused")
          return opts.paused ? { enabled: 1 } : null;
        if (sql.includes("FROM certificates WHERE id")) return CERT;
        if (sql.includes("FROM agents")) return AGENT;
        return null;
      },
      all: async () => ({ results: [] }),
      run: async () => ({ success: true, meta: { changes: 1 } }),
    };
    return s;
  };
  return { prepare: (sql: string) => stmt(sql) };
};

const envNoTokens = { DB: makeDb() } as any;
const envTokens = {
  DB: makeDb(),
  PARENT_TOKEN: "real-parent-secret",
  MASTER_TOKEN: "real-master-secret",
} as any;
const envSeedOff = { ...envTokens } as any; // SEED_DEMO intentionally absent
const envSeedOn = { ...envTokens, SEED_DEMO: "1" } as any;
const envPaused = {
  DB: makeDb({ paused: true }),
  PARENT_TOKEN: "real-parent-secret",
  MASTER_TOKEN: "real-master-secret",
} as any;
const envFeatAll = {
  DB: makeDb(),
  PARENT_TOKEN: "real-parent-secret",
  MASTER_TOKEN: "real-master-secret",
  FEAT_REVIEW: "1", FEAT_INVESTIGATIONS: "1", FEAT_ENTITIES: "1",
  FEAT_ALLOCATIONS: "1", FEAT_ADMIN: "1",
} as any;

const req = (path: string, init: RequestInit = {}, env: any = envTokens) =>
  worker.fetch(new Request(`http://test${path}`, init), env, {} as any);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

// HMAC-signed agent request (same canonical string as the API)
const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");
const hmacHex = (sec: string, s: string) => createHmac("sha256", sec).update(s).digest("hex");
const signedPost = (path: string, body: unknown) => {
  const t = Math.floor(Date.now() / 1000), n = randomUUID(), bs = JSON.stringify(body);
  return post(path, body, {
    "x-veritas-agent-id": AGENT.id,
    "x-veritas-timestamp": String(t),
    "x-veritas-nonce": n,
    "x-veritas-signature": hmacHex(AGENT.hmac_secret, `${t}.${n}.POST.${path}.${sha256hex(bs)}`),
  });
};
const signedGet = (path: string) => {
  const t = Math.floor(Date.now() / 1000), n = randomUUID();
  return { headers: {
    "x-veritas-agent-id": AGENT.id,
    "x-veritas-timestamp": String(t),
    "x-veritas-nonce": n,
    "x-veritas-signature": hmacHex(AGENT.hmac_secret, `${t}.${n}.GET.${path}.${sha256hex("")}`),
  } };
};

// ---------- fail-closed auth ----------

test("parent API: 401 when PARENT_TOKEN unset, regardless of header", async () => {
  for (const headers of [{}, { "x-veritas-parent-token": "dev-parent-token" }, { "x-veritas-parent-token": "anything" }]) {
    const res = await req("/v1/parent/agents", { headers }, envNoTokens);
    assert.equal(res.status, 401);
  }
});

test("parent API: real token required — 'dev-parent-token' rejected", async () => {
  const bad = await req("/v1/parent/agents", {}, envTokens);
  assert.equal(bad.status, 401);
  const devStr = await req("/v1/parent/agents",
    { headers: { "x-veritas-parent-token": "dev-parent-token" } }, envTokens);
  assert.equal(devStr.status, 401);
  const good = await req("/v1/parent/agents",
    { headers: { "x-veritas-parent-token": "real-parent-secret" } }, envTokens);
  assert.equal(good.status, 200);
});

test("master API: 401 when MASTER_TOKEN unset; dev string rejected when set", async () => {
  const unset = await req("/v1/admin/feature-flags", {}, envNoTokens);
  assert.equal(unset.status, 401);
  const devStr = await req("/v1/admin/feature-flags",
    { headers: { "x-veritas-master-token": "dev-master-token" } }, envTokens);
  assert.equal(devStr.status, 401);
  const good = await req("/v1/admin/feature-flags",
    { headers: { "x-veritas-master-token": "real-master-secret" } }, envTokens);
  assert.equal(good.status, 200);
});

test("dispute: parent-token auth fails closed when PARENT_TOKEN unset", async () => {
  const res = await req("/v1/payments/cert_auth_test/dispute",
    post("/v1/payments/cert_auth_test/dispute", { reason: "x" },
      { "x-veritas-parent-token": "dev-parent-token" }), envNoTokens);
  assert.equal(res.status, 401);
});

test("dispute: real parent token still works (issued → frozen)", async () => {
  const res = await req("/v1/payments/cert_auth_test/dispute",
    post("/v1/payments/cert_auth_test/dispute", { reason: "x" },
      { "x-veritas-parent-token": "real-parent-secret" }), envTokens);
  assert.equal(res.status, 200);
  const json = await res.json() as any;
  assert.equal(json.status, "frozen");
});

test("seed-demo: 404 without SEED_DEMO even with valid master token", async () => {
  const res = await req("/v1/master/seed-demo",
    post("/v1/master/seed-demo", {}, { "x-veritas-master-token": "real-master-secret" }), envSeedOff);
  assert.equal(res.status, 404);
});

test("seed-demo: runs only when SEED_DEMO=1 AND master token valid", async () => {
  const noMaster = await req("/v1/master/seed-demo",
    post("/v1/master/seed-demo", {}, { "x-veritas-master-token": "wrong" }), envSeedOn);
  assert.equal(noMaster.status, 401);
  const ok = await req("/v1/master/seed-demo",
    post("/v1/master/seed-demo", {}, { "x-veritas-master-token": "real-master-secret" }), envSeedOn);
  assert.equal(ok.status, 200);
  const json = await ok.json() as any;
  assert.equal(json.ok, true);
});

// ---------- per-certificate amount cap (sync with contract maxTxAmount) ----------

test("payments/request: rejects amount above per-cert cap", async () => {
  const res = await req("/v1/payments/request",
    signedPost("/v1/payments/request", {
      amount_micro_usdc: 6_000_000, job_type: "light", payee: "0xabc",
      parent_instruction_hash: "ih",
    }), envTokens);
  assert.equal(res.status, 403);
  const json = await res.json() as any;
  assert.match(json.error ?? "", /per-certificate limit/);
});

// ---------- emergency stop ----------

test("api_paused: all /v1/* return 503, pause endpoint stays reachable", async () => {
  const agents = await req("/v1/parent/agents",
    { headers: { "x-veritas-parent-token": "real-parent-secret" } }, envPaused);
  assert.equal(agents.status, 503);
  const score = await req("/v1/agents/agt_test/score", {}, envPaused);
  assert.equal(score.status, 503);
  const status = await req("/v1/admin/pause",
    { headers: { "x-veritas-master-token": "real-master-secret" } }, envPaused);
  assert.equal(status.status, 200);
  const json = await status.json() as any;
  assert.equal(json.api_paused, true);
});

// ---------- surface reduction: advanced features locked by default ----------

test("locked features return 404 without FEAT_* flags (review/investigations/entities/allocations/admin)", async () => {
  const cases: Array<[string, RequestInit]> = [
    ["/v1/certificates/cert_auth_test/review", post("/v1/certificates/cert_auth_test/review", { action: "release" }, { "x-veritas-master-token": "real-master-secret" })],
    ["/v1/investigations", post("/v1/investigations", { subject_type: "agent", subject_id: "x", stage: "warning" }, { "x-veritas-master-token": "real-master-secret" })],
    ["/v1/entities", post("/v1/entities", { kind: "developer", name: "x" }, { "x-veritas-parent-token": "real-parent-secret" })],
    ["/v1/certificates/cert_auth_test/allocate", post("/v1/certificates/cert_auth_test/allocate", { amount_micro_usdc: 1, to_ref: "x", alloc_key: "k" }, { "x-veritas-parent-token": "real-parent-secret" })],
    ["/v1/admin/blacklist", post("/v1/admin/blacklist", { addresses: ["0x1"] }, { "x-veritas-master-token": "real-master-secret" })],
    ["/v1/admin/fund-movements", post("/v1/admin/fund-movements", {}, { "x-veritas-master-token": "real-master-secret" })],
  ];
  for (const [path, init] of cases) {
    const res = await req(path, init, envTokens);
    assert.equal(res.status, 404, `${path} should be locked (404), got ${res.status}`);
  }
});

test("locked features reachable when FEAT_* flags enabled", async () => {
  // review reaches the handler → cert exists but status isn't pending_review → 409
  const rev = await req("/v1/certificates/cert_auth_test/review",
    post("/v1/certificates/cert_auth_test/review", { action: "release" }, { "x-veritas-master-token": "real-master-secret" }), envFeatAll);
  assert.equal(rev.status, 409);
  // investigations POST reaches handler → stub DB accepts insert → 200/201
  const inv = await req("/v1/investigations",
    post("/v1/investigations", { subject_type: "agent", subject_id: "agt_x", stage: "warning" }, { "x-veritas-master-token": "real-master-secret" }), envFeatAll);
  assert.ok([200, 201].includes(inv.status), `investigations should reach handler, got ${inv.status}`);
});

// ---------- security headers ----------

test("security headers present on API and asset-fallback responses", async () => {
  const api = await req("/health", {}, envTokens);
  assert.equal(api.headers.get("x-frame-options"), "DENY");
  assert.equal(api.headers.get("x-content-type-options"), "nosniff");
  assert.equal(api.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(api.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
  const csp = api.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  // asset passthrough path (non-/v1 route) also carries the headers
  const asset = await req("/", {}, envTokens);
  assert.equal(asset.headers.get("x-frame-options"), "DENY");
  assert.ok(asset.headers.get("content-security-policy"));
});

// ---------- core flow smoke (issue → complete → score → verify) ----------

test("core flow: register-independent request → complete → score → verify", async () => {
  const pay = await req("/v1/payments/request", signedPost("/v1/payments/request", {
    amount_micro_usdc: 500_000, job_type: "light", payee: "0xpayee",
    parent_instruction_hash: "ih_test", request_key: "rk-1",
  }), envTokens);
  const payJson = await pay.json() as any;
  assert.equal(pay.status, 201, JSON.stringify(payJson).slice(0, 200));

  const comp = await req("/v1/payments/cert_auth_test/complete",
    signedPost("/v1/payments/cert_auth_test/complete", {
      instruction_hash_echo: "ih_test", result: { ok: true },
    }), envTokens);
  const compJson = await comp.json() as any;
  assert.equal(comp.status, 200, JSON.stringify(compJson).slice(0, 200));

  const me = await req("/v1/agents/me", signedGet("/v1/agents/me"), envTokens);
  const meJson = await me.json() as any;
  assert.equal(me.status, 200, JSON.stringify(meJson).slice(0, 200));
  assert.equal(meJson.agent_id, AGENT.id);

  const ver = await req("/v1/certificates/cert_auth_test/verify", {}, envTokens);
  assert.equal(ver.status, 200);
  const vj = await ver.json() as any;
  assert.equal(vj.certificate_id, "cert_auth_test");
  assert.equal(vj.verified, true);
});
