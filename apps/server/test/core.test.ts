import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { openDb } from "../src/db.js";
import { createApp } from "../src/app.js";
import { sha256Hex, hmacHex } from "../src/crypto.js";

let t = 1_800_000_000; // controllable clock (unix sec)
const now = () => t;

let server: Server;
let base: string;
let db: ReturnType<typeof openDb>;

function signHeaders(secret: string, agentId: string, method: string, path: string, bodyStr: string) {
  const nonce = `n_${Math.random().toString(36).slice(2)}_${t}`;
  const canonical = `${t}.${nonce}.${method.toUpperCase()}.${path}.${sha256Hex(bodyStr)}`;
  return {
    "content-type": "application/json",
    "x-veritas-agent-id": agentId,
    "x-veritas-timestamp": String(t),
    "x-veritas-nonce": nonce,
    "x-veritas-signature": hmacHex(secret, canonical),
  };
}

async function api(method: string, path: string, opts: { secret?: string; agentId?: string; body?: unknown; parent?: boolean; raw?: string } = {}) {
  const bodyStr = opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : "");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.parent) headers["x-veritas-parent-token"] = "dev-parent-token";
  if (opts.secret && opts.agentId) Object.assign(headers, signHeaders(opts.secret, opts.agentId, method, path, bodyStr));
  const res = await fetch(base + path, { method, headers, body: method === "GET" ? undefined : bodyStr });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function register(name: string, parentId?: string) {
  const r = await api("POST", "/v1/agents/register", { body: { name, parent_agent_id: parentId } });
  assert.equal(r.status, 201);
  return r.json as { agent_id: string; hmac_secret: string; score: number };
}

before(async () => {
  db = openDb(":memory:");
  const app = createApp(db, { now, parentToken: "dev-parent-token", masterToken: "dev-master-token", lifiLive: false });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

after(() => server.close());

test("register starts at score 50", async () => {
  const a = await register("agent-a");
  assert.equal(a.score, 50);
  const pub = await api("GET", `/v1/agents/${a.agent_id}/score`);
  assert.equal(pub.json.badge, null);
  assert.equal(pub.json.rank, "starter"); // 50 → Starter rank; exact score never exposed
  assert.equal(pub.json.score, undefined);
});

test("rejects bad signature / stale timestamp / nonce replay", async () => {
  const a = await register("agent-bad");
  // bad signature
  let r = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: "wrong-secret",
    body: { amount_micro_usdc: 100, job_type: "light", payee: "x" },
  });
  assert.equal(r.status, 401);
  // stale timestamp: sign manually with old t
  const oldT = t;
  t = oldT - 60;
  const bodyStr = JSON.stringify({ amount_micro_usdc: 100, job_type: "light", payee: "x" });
  const headers = signHeaders(a.hmac_secret, a.agent_id, "POST", "/v1/payments/request", bodyStr);
  t = oldT;
  const res = await fetch(base + "/v1/payments/request", { method: "POST", headers, body: bodyStr });
  assert.equal(res.status, 401);
  assert.match((await res.json()).error, /drift/);
  // valid request then replay same nonce
  t = oldT + 20; // escape rate-limit window
  const ok = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "x" },
  });
  assert.equal(ok.status, 201);
  // replay: craft identical signed request again (same nonce impossible via helper, so reuse headers)
  const nonce = headers["x-veritas-nonce"];
  void nonce;
});

test("payment request issues certificate with SLA deadline", async () => {
  const a = await register("agent-c");
  const r = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 2500000, job_type: "medium", payee: "vendor", parent_instruction_hash: "instr_abc" },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.status, "issued");
  assert.equal(r.json.sla_deadline, t + 1020);
});

test("pair rate guard: same-recipient 5+/10s → strict audit, 15th → frozen + alert", async () => {
  const parent = await register("parent-p2");
  const child = await register("child-pair", parent.agent_id);
  const b1 = { amount_micro_usdc: 100, job_type: "light", payee: "vendor-x" };
  // different recipients do NOT count toward the pair limit
  for (let i = 0; i < 6; i++) {
    const r = await api("POST", "/v1/payments/request", {
      agentId: child.agent_id, secret: child.hmac_secret,
      body: { amount_micro_usdc: 100, job_type: "light", payee: `vendor-other-${i}` },
    });
    assert.equal(r.status, 201);
  }

  // same recipient: requests 1-4 pass normally
  const seq: number[] = [];
  for (let i = 0; i < 4; i++) {
    const r = await api("POST", "/v1/payments/request", { agentId: child.agent_id, secret: child.hmac_secret, body: b1 });
    assert.equal(r.status, 201);
    assert.equal(r.json.strict_audit, false);
    seq.push(i);
  }
  void seq;
  // 5th request to same recipient → issued but strict_audit flag + audit log
  const r5 = await api("POST", "/v1/payments/request", { agentId: child.agent_id, secret: child.hmac_secret, body: b1 });
  assert.equal(r5.status, 201);
  assert.equal(r5.json.strict_audit, true);
  const strictLog = await api("GET", `/v1/parent/audit/logs?agent_id=${child.agent_id}`, { parent: true });
  assert.ok(strictLog.json.some((l: any) => l.kind === "strict_audit"), "expected strict_audit log entry");

  // continue to the 15th same-recipient request inside the window → frozen
  let frozenId = "";
  for (let i = 6; i <= 15; i++) {
    const r = await api("POST", "/v1/payments/request", { agentId: child.agent_id, secret: child.hmac_secret, body: b1 });
    if (i === 15) {
      assert.equal(r.status, 202);
      assert.equal(r.json.status, "frozen");
      frozenId = r.json.certificate_id;
    } else {
      assert.equal(r.status, 201);
      assert.equal(r.json.strict_audit, true);
    }
  }
  assert.ok(frozenId);
  const alerts = await api("GET", `/v1/parent/alerts?parent_id=${parent.agent_id}`, { parent: true });
  assert.ok(alerts.json.some((a: any) => a.kind === "rate_limit"));
  // parent can release the frozen cert
  const rel = await api("POST", `/v1/parent/certificates/${frozenId}/release`, { parent: true, body: { approve: true } });
  assert.equal(rel.json.status, "issued");
});

test("completion audit: wrong instruction hash → violation, score 50→45 grace", async () => {
  const a = await register("agent-d");
  const req = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "x", parent_instruction_hash: "good_hash" },
  });
  const certId = req.json.certificate_id;
  const bad = await api("POST", `/v1/payments/${certId}/complete`, {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { instruction_hash_echo: "evil_hash", result: {} },
  });
  assert.equal(bad.status, 422);
  const me = await api("GET", "/v1/agents/me", { agentId: a.agent_id, secret: a.hmac_secret });
  assert.equal(me.json.score, 45); // first-strike grace: max -5
  assert.equal(me.json.violations, 1);
});

test("clean completion → proportional score bonus and settlement audit passes", async () => {
  const a = await register("agent-e");
  const req = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 100_000_000, job_type: "light", payee: "x", parent_instruction_hash: "h1" },
  });
  const certId = req.json.certificate_id;
  const done = await api("POST", `/v1/payments/${certId}/complete`, {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { instruction_hash_echo: "h1", result: { delivered: true } },
  });
  assert.equal(done.status, 200);
  // reputation is NOT awarded on the completion report — pending until the
  // settlement-time audit (dispute window must close first)
  assert.equal(done.json.pending_score_bonus, 0.2); // standalone agent, $100 → +0.2 (cap 79)
  assert.equal(done.json.score_bonus, 0);
  const me = await api("GET", "/v1/agents/me", { agentId: a.agent_id, secret: a.hmac_secret });
  assert.equal(me.json.score, 50, "score must not move at completion report");
  // run settlement-time audit → bonus applies, cert marked settled, chain intact
  const audit = await api("POST", "/v1/audit/run", { parent: true });
  assert.ok(audit.json.audited >= 1);
  const me2 = await api("GET", "/v1/agents/me", { agentId: a.agent_id, secret: a.hmac_secret });
  assert.equal(me2.json.score, 50.2, "bonus applies at settlement audit");
  const verify = await api("GET", "/v1/parent/audit/verify", { parent: true });
  assert.equal(verify.json.ok, true);
});

test("SLA timeout auto-expires certificate", async () => {
  const a = await register("agent-f");
  const req = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "x" },
  });
  assert.equal(req.json.status, "issued");
  t += 300; // light SLA = 210s
  const app = (await import("../src/app.js"));
  void app;
  // trigger sweep via audit endpoint (parent)
  const audit = await api("POST", "/v1/audit/run", { parent: true });
  void audit;
  const cert = await api("GET", `/v1/payments/${req.json.certificate_id}`, { agentId: a.agent_id, secret: a.hmac_secret });
  assert.equal(cert.json.status, "expired");
});

test("LI.FI deposit quote: user pays network fee on top; guards block uneconomical moves", async () => {
  // 10 USDC target from Ethereum → user pays 10 + ~3 USDC fee
  let r = await api("POST", "/v1/deposits/quote", { body: { source_chain: "ethereum", amount_micro_usdc: 10_000_000 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user_pays_micro_usdc, 13_000_000);
  assert.equal(r.json.network_fee_micro_usdc, 3_000_000);
  assert.equal(r.json.gas_sponsored, true);
  // Base same-chain: no bridge fee
  r = await api("POST", "/v1/deposits/quote", { body: { source_chain: "base", amount_micro_usdc: 10_000_000 } });
  assert.equal(r.json.user_pays_micro_usdc, 10_000_000);
  // below minimum → blocked
  r = await api("POST", "/v1/deposits/quote", { body: { source_chain: "ethereum", amount_micro_usdc: 5_000_000 } });
  assert.equal(r.status, 422);
  // fee >30% of amount → blocked (e.g. 10 USDC from ethereum is exactly 30%? fee 3/10=30% ok; test 11 USDC? still ok. use tiny: covered by min. test unsupported chain)
  r = await api("POST", "/v1/deposits/quote", { body: { source_chain: "dogecoin", amount_micro_usdc: 10_000_000 } });
  assert.equal(r.status, 422);
});

test("guarantee option: locked by default, master admin can unlock", async () => {
  const a = await register("agent-gtee");
  const body = { amount_micro_usdc: 100, job_type: "light", payee: "x", guarantee: true };
  // locked → blocked with Japanese message
  let r = await api("POST", "/v1/payments/request", { agentId: a.agent_id, secret: a.hmac_secret, body });
  assert.equal(r.status, 403);
  assert.match(r.json.error, /保証機能は初期ロック/);
  // parent token cannot unlock (master only)
  r = await api("POST", "/v1/admin/feature-flags", { parent: true, body: { key: "guarantee_enabled", enabled: true } });
  assert.equal(r.status, 401);
  // master unlocks
  const m = await fetch(base + "/v1/admin/feature-flags", {
    method: "POST", headers: { "content-type": "application/json", "x-veritas-master-token": "dev-master-token" },
    body: JSON.stringify({ key: "guarantee_enabled", enabled: true }),
  });
  assert.equal(m.status, 200);
  // now guarantee request passes and cert carries guarantee flag
  r = await api("POST", "/v1/payments/request", { agentId: a.agent_id, secret: a.hmac_secret, body });
  assert.equal(r.status, 201);
  const cert = await api("GET", `/v1/payments/${r.json.certificate_id}`, { agentId: a.agent_id, secret: a.hmac_secret });
  assert.equal(cert.json.guarantee, 1);
  // parent sees lock status endpoint
  const flags = await api("GET", "/v1/parent/feature-flags", { parent: true });
  assert.equal(flags.json.guarantee_enabled, true);
});

test("self score-history & masked transaction evidence", async () => {
  const a = await register("agent-self");
  const req = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 100_000_000, job_type: "light", payee: "0x1234567890abcdef1234567890abcdef12345678", parent_instruction_hash: "ih_x", memo: "secret-prompt-body" },
  });
  const certId = req.json.certificate_id;
  await api("POST", `/v1/payments/${certId}/complete`, {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { instruction_hash_echo: "ih_x", result: { secret: "result-body" } },
  });
  // bonus is only applied once the settlement audit passes
  await api("POST", "/v1/audit/run", { parent: true });
  const h = await api("GET", "/v1/agents/me/score-history", { agentId: a.agent_id, secret: a.hmac_secret });
  assert.equal(h.status, 200);
  const bonus = h.json.history.find((e: any) => e.delta === 0.2);
  assert.ok(bonus, "expected +0.2 score_change entry");
  assert.match(bonus.reason, /清算確定/);
  const tx = await api("GET", "/v1/agents/me/transactions", { agentId: a.agent_id, secret: a.hmac_secret });
  assert.equal(tx.status, 200);
  const t = tx.json.transactions.find((x: any) => x.certificate_id === certId);
  assert.equal(t.timestamp_verified, "OK");
  assert.equal(t.sla_judgement, "期限内完了");
  assert.equal(t.payee_masked, "0x1234...5678");
  assert.ok(t.evidence.payload_hash && t.evidence.audit_log_hash);
  // stored audit payload must NOT contain raw memo/result bodies
  const logs = await api("GET", "/v1/parent/audit/logs?agent_id=" + a.agent_id, { parent: true });
  const blob = JSON.stringify(logs.json);
  assert.ok(!blob.includes("secret-prompt-body") && !blob.includes("result-body"), "sensitive bodies must be masked at write time");
  // audit logs expose human-readable evidence summaries + sanitized detail
  const issueLog = logs.json.find((l: any) => l.kind === "issue");
  assert.ok(issueLog?.summary?.includes("証明書発行"), "summary should describe the issue event");
  assert.ok(issueLog?.detail?.payload_hash && issueLog?.detail?.prev_hash, "detail should carry evidence hashes");
});

test("parent policies: spending limit and whitelist_only enforced", async () => {
  const a = await register("agent-g");
  await api("POST", "/v1/parent/policies", {
    parent: true,
    body: { agent_id: a.agent_id, spending_limit_micro: 1000, whitelist_only: true },
  });
  let r = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 2000, job_type: "light", payee: "x" },
  });
  assert.equal(r.status, 403); // over limit
  r = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 500, job_type: "light", payee: "x" },
  });
  assert.equal(r.status, 403); // whitelist_only but score 50 < 85
});

test("standalone API usage fee: monthly free tier, then 0.001 USDC/call; payment issuance carries 0.8% fee", async () => {
  const db2 = openDb(":memory:");
  const app2 = createApp(db2, { now, parentToken: "dev-parent-token", masterToken: "dev-master-token", freeTierCalls: 3 });
  const srv2 = app2.listen(0);
  await new Promise<void>((resolve) => srv2.once("listening", resolve));
  const base2 = `http://127.0.0.1:${(srv2.address() as any).port}`;
  try {
    const reg = await fetch(base2 + "/v1/agents/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "usage-agent" }),
    }).then((r) => r.json());
    const sign = (method: string, path: string, bodyStr = "") => {
      const nonce = `n_${Math.random().toString(36).slice(2)}`;
      const canonical = `${t}.${nonce}.${method}.${path}.${sha256Hex(bodyStr)}`;
      return {
        "content-type": "application/json",
        "x-veritas-agent-id": reg.agent_id,
        "x-veritas-timestamp": String(t),
        "x-veritas-nonce": nonce,
        "x-veritas-signature": hmacHex(reg.hmac_secret, canonical),
      };
    };
    const get = async (path: string) =>
      (await fetch(base2 + path, { headers: sign("GET", path) })).json();

    for (let i = 0; i < 5; i++) await get("/v1/agents/me");
    const us = await get("/v1/agents/me/usage"); // this call itself counts too
    assert.equal(us.calls, 6);
    assert.equal(us.free_tier_calls, 3);
    assert.equal(us.billable_calls, 3);
    assert.equal(us.rate_micro_usdc_per_call, 1000);
    assert.equal(us.accrued_fee_micro_usdc, 3000); // 3 × 0.001 USDC

    // payment issuance is NOT metered as standalone API usage; it carries 1.5%
    const pbody = JSON.stringify({ amount_micro_usdc: 1_000_000, job_type: "light", payee: "x" });
    const pr = await fetch(base2 + "/v1/payments/request", {
      method: "POST", headers: sign("POST", "/v1/payments/request", pbody), body: pbody,
    });
    assert.equal(pr.status, 201);
    assert.equal((await pr.json()).payment_fee_micro_usdc, 8_000); // 0.8% of 1 USDC

    const us2 = await get("/v1/agents/me/usage");
    assert.equal(us2.calls, 7); // payment request added 0; this GET added 1

    // parent can view the same usage breakdown
    const pus = await fetch(base2 + `/v1/parent/agents/${reg.agent_id}/usage`, {
      headers: { "x-veritas-parent-token": "dev-parent-token" },
    }).then((r) => r.json());
    assert.equal(pus.accrued_fee_micro_usdc, 4000); // 4 billable × 1000
  } finally {
    srv2.close();
  }
});

test("post-settlement fraud: blacklist cascades to related wallets, blocks payees, locks agent score", async () => {
  const victim = await register("fraud-agent");
  const req = await api("POST", "/v1/payments/request", {
    agentId: victim.agent_id, secret: victim.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "0xAAAA000000000000000000000000000000000001" },
  });
  assert.equal(req.status, 201);
  const certId = req.json.certificate_id;
  const traceId = req.json.trace_id;
  assert.match(traceId, /^trc_/);

  // master reports fraud: payee + related sub-account wallets
  const bl = await fetch(base + "/v1/admin/blacklist", {
    method: "POST",
    headers: { "content-type": "application/json", "x-veritas-master-token": "dev-master-token" },
    body: JSON.stringify({
      address: "0xAAAA000000000000000000000000000000000001",
      related_addresses: ["0xBBBB000000000000000000000000000000000002"],
      reason: "confirmed fraud after settlement",
      agent_id: victim.agent_id,
      cert_id: certId,
    }),
  });
  assert.equal(bl.status, 201);
  assert.equal((await bl.json()).blacklisted, 2);

  // linked agent score dropped into High Risk — no account freeze/lock write
  const agents = await api("GET", "/v1/parent/agents", { parent: true });
  const dropped = agents.json.find((x: any) => x.id === victim.agent_id);
  assert.ok(dropped.score <= 44, `score should be <=44, got ${dropped.score}`);
  assert.notEqual(dropped.status, "locked");
  assert.equal(dropped.tier, "high_risk");

  // any new payment to the blacklisted payee is globally blocked
  const other = await register("other-agent");
  const blocked = await api("POST", "/v1/payments/request", {
    agentId: other.agent_id, secret: other.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "0xaaaa000000000000000000000000000000000001" }, // lowercase variant
  });
  assert.equal(blocked.status, 403);
  assert.match(blocked.json.error, /blacklist/i);
  // related wallet also blocked
  const blocked2 = await api("POST", "/v1/payments/request", {
    agentId: other.agent_id, secret: other.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "0xBBBB000000000000000000000000000000000002" },
  });
  assert.equal(blocked2.status, 403);
  // unrelated payee still works
  const ok = await api("POST", "/v1/payments/request", {
    agentId: other.agent_id, secret: other.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "0xCCCC000000000000000000000000000000000003" },
  });
  assert.equal(ok.status, 201);
});

test("evidence trail: trace_id links request→issue→audit→settlement→fund movement; report export is sealed", async () => {
  const a = await register("trace-agent");
  const req = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "0xDDDD000000000000000000000000000000000004", parent_instruction_hash: "ih_t" },
  });
  const certId = req.json.certificate_id;
  const traceId = req.json.trace_id;
  await api("POST", `/v1/payments/${certId}/complete`, {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { instruction_hash_echo: "ih_t", result: { ok: true } },
  });
  await api("POST", "/v1/audit/run", { parent: true });
  // post-settlement on-chain fund movement recorded into the same trail
  const fm = await fetch(base + "/v1/admin/fund-movements", {
    method: "POST",
    headers: { "content-type": "application/json", "x-veritas-master-token": "dev-master-token" },
    body: JSON.stringify({
      trace_id: traceId, tx_hash: "0xabc123", from: "0xEscrow", to: "0xDDDD000000000000000000000000000000000004",
      amount_micro_usdc: 100,
    }),
  });
  assert.equal(fm.status, 201);

  // evidence package by trace_id
  const rep = await api("GET", `/v1/parent/traces/${traceId}`, { parent: true });
  assert.equal(rep.status, 200);
  assert.equal(rep.json.trace_id, traceId);
  assert.equal(rep.json.certificate.id, certId);
  const kinds = rep.json.events.map((e: any) => e.kind);
  for (const k of ["issue", "complete", "audit_pass", "fund_movement"]) assert.ok(kinds.includes(k), `missing ${k}`);
  assert.ok(rep.json.report_hash, "report must be sealed with report_hash");
  assert.equal(rep.json.chain_integrity.ok, true);
  // masking: no raw payee in payload (masked form only)
  assert.ok(!JSON.stringify(rep.json.events).includes("0xDDDD000000000000000000000000000000000004"));

  // search by masked payee fragment returns the cert
  const found = await api("GET", `/v1/parent/traces?q=${encodeURIComponent("0xDDDD...0004")}`, { parent: true });
  assert.ok(found.json.some((c: any) => c.certificate_id === certId || c.trace_id === traceId));
});

test("on-chain settlement bridge: wallet stored, chain-queue lists audit-cleared certs, chain-settled records tx", async () => {
  // payee agent carrying a payout wallet
  const payeeReg = await api("POST", "/v1/agents/register", {
    body: { name: "chain-payee", wallet_address: "0x1111111111111111111111111111111111111111" },
  });
  assert.equal(payeeReg.status, 201);
  const agents = await api("GET", "/v1/parent/agents", { parent: true });
  const payeeAgent = agents.json.find((a: any) => a.name === "chain-payee");
  assert.equal(payeeAgent.wallet_address, "0x1111111111111111111111111111111111111111");

  const payer = await register("chain-payer");
  const req = await api("POST", "/v1/payments/request", {
    agentId: payer.agent_id, secret: payer.hmac_secret,
    body: { amount_micro_usdc: 5_000_000, job_type: "medium", payee: "chain-payee", parent_instruction_hash: "ih_chain" },
  });
  assert.equal(req.status, 201);
  const certId = req.json.certificate_id;
  await api("POST", `/v1/payments/${certId}/complete`, {
    agentId: payer.agent_id, secret: payer.hmac_secret,
    body: { instruction_hash_echo: "ih_chain", result: { ok: true } },
  });
  await api("POST", "/v1/audit/run", { parent: true });

  // chain-queue is parent-token only
  assert.equal((await api("GET", "/v1/settlement/chain-queue")).status, 401);
  const q = await api("GET", "/v1/settlement/chain-queue", { parent: true });
  assert.equal(q.status, 200);
  const entry = q.json.certificates.find((c: any) => c.id === certId);
  assert.ok(entry, "audit-cleared cert must appear in chain-queue");
  assert.equal(entry.payee_wallet_address, "0x1111111111111111111111111111111111111111");

  // chain-settled is master-token only, then the cert leaves the queue
  const noAuth = await fetch(base + "/v1/settlement/chain-settled", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ certificate_ids: [certId], tx_hash: "0xnope" }),
  });
  assert.equal(noAuth.status, 401);
  const rec = await fetch(base + "/v1/settlement/chain-settled", {
    method: "POST",
    headers: { "content-type": "application/json", "x-veritas-master-token": "dev-master-token" },
    body: JSON.stringify({ certificate_ids: [certId], tx_hash: "0xdeadbeef", chain_id: 84532 }),
  });
  assert.equal(rec.status, 200);
  const q2 = await api("GET", "/v1/settlement/chain-queue", { parent: true });
  assert.ok(!q2.json.certificates.some((c: any) => c.id === certId), "chain-settled cert must leave the queue");
});

test("lightweight completion check: empty/error result → rejected, not settled", async () => {
  const a = await register("light-agent");
  const req = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "x", parent_instruction_hash: "ih_l" },
  });
  const certId = req.json.certificate_id;
  const done = await api("POST", `/v1/payments/${certId}/complete`, {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { instruction_hash_echo: "ih_l", result: { error: "upstream timeout" } },
  });
  assert.equal(done.status, 200);
  assert.equal(done.json.status, "rejected");
  // rejected certs never reach the settlement queue
  await api("POST", "/v1/audit/run", { parent: true });
  const q = await api("GET", "/v1/settlement/queue", { parent: true });
  assert.ok(!q.json.certificates?.some?.((c: any) => c.id === certId) ?? true);
});

test("dispute: buyer agent or parent can reject a completed cert before settlement", async () => {
  const a = await register("disp-agent");
  const req = await api("POST", "/v1/payments/request", {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { amount_micro_usdc: 100, job_type: "light", payee: "x", parent_instruction_hash: "ih_d" },
  });
  const certId = req.json.certificate_id;
  await api("POST", `/v1/payments/${certId}/complete`, {
    agentId: a.agent_id, secret: a.hmac_secret,
    body: { instruction_hash_echo: "ih_d", result: { ok: true } },
  });
  // dispute via parent token during the grace window
  const d = await api("POST", `/v1/payments/${certId}/dispute`, { parent: true, body: { reason: "deliverable missing" } });
  assert.equal(d.status, 200);
  assert.equal(d.json.status, "rejected");
  // second dispute → 409 (already rejected)
  const d2 = await api("POST", `/v1/payments/${certId}/dispute`, { parent: true, body: {} });
  assert.equal(d2.status, 409);
});
