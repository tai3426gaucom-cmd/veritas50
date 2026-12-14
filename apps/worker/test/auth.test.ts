// Fail-closed auth tests — run the real worker app in-process with a stubbed
// D1. No wrangler/miniflare needed: every assertion here resolves before or
// without real database state.
//   npm run test:auth   (from apps/worker)
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error TS import executed by tsx
import worker from "../src/index.ts";

const CERT = {
  id: "cert_auth_test", agent_id: "agt_x", parent_id: null,
  status: "issued", settled_at: null, amount_micro_usdc: 100_000,
};

// Minimal D1 stub: cert lookups return CERT, everything else empty/success.
const stmt = (sql: string): any => {
  const s: any = {
    bind: () => s,
    first: async () => (sql.includes("FROM certificates WHERE id") ? CERT : null),
    all: async () => ({ results: [] }),
    run: async () => ({ success: true }),
  };
  return s;
};
const mockDb = { prepare: (sql: string) => stmt(sql) } as any;

const envNoTokens = { DB: mockDb } as any;
const envTokens = {
  DB: mockDb,
  PARENT_TOKEN: "real-parent-secret",
  MASTER_TOKEN: "real-master-secret",
} as any;
const envSeedOff = { ...envTokens } as any; // SEED_DEMO intentionally absent
const envSeedOn = { ...envTokens, SEED_DEMO: "1" } as any;

const req = (path: string, init: RequestInit = {}, env: any = envTokens) =>
  worker.fetch(new Request(`http://test${path}`, init), env, {} as any);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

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
  // dev-token string must not authenticate; falls through to agent auth → 401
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
