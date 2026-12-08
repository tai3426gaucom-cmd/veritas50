import type { DB } from "./db.js";
import { appendLog } from "./audit.js";
import { sha256Hex, randomSecret, newId } from "./crypto.js";
import { slaDeadline } from "./sla.js";
import { paymentFeeMicro, currentMonth } from "./fees.js";

const nowSec = () => Math.floor(Date.now() / 1000);
const DAY = 86_400;

/**
 * Demo dataset seeding (direct DB inserts — no HTTP round-trips, so it is
 * instant and works offline). Runs automatically on first boot when the
 * agents table is empty. Mirrors the flows a reviewer sees in the console:
 *   - parent AI + 3 child AIs (one Verified 85pt, two at the initial 50pt)
 *   - certificates in every status (issued / completed / settled-ready /
 *     frozen-by-rate-limit / expired-by-SLA)
 *   - hash-chained audit logs, unread alerts, API usage counters
 * The audit hash chain stays valid because every entry goes through
 * appendLog(), exactly like the live API paths.
 */
export function seedDemoIfEmpty(db: DB): boolean {
  const count = (db.prepare("SELECT COUNT(*) c FROM agents").get() as { c: number }).c;
  if (count > 0) return false;

  const t = nowSec();
  const insAgent = db.prepare(
    "INSERT INTO agents (id, parent_id, name, hmac_secret, score, violations, status, created_at) VALUES (?, ?, ?, ?, ?, 0, 'active', ?)"
  );
  const insCert = db.prepare(
    `INSERT INTO certificates
     (id, agent_id, parent_id, amount_micro_usdc, currency, job_type, status,
      sla_deadline, parent_instruction_hash, payload_hash, score_at_issue, guarantee,
      payment_fee_micro_usdc, created_at, completed_at, settled_at)
     VALUES (?, ?, ?, ?, 'USDC', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
  );
  const insAlert = db.prepare(
    "INSERT INTO alerts (agent_id, parent_id, kind, message, read, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  );

  // ---------- agents ----------
  const parentId = newId("agt");
  const parentSecret = randomSecret();
  insAgent.run(parentId, null, "demo-parent", parentSecret, 50, t - 3 * DAY);
  appendLog(db, { agentId: parentId, kind: "register", payload: { name: "demo-parent" } });

  const mkChild = (name: string, score: number, scoreHistory: Array<{ score: number; delta: number; reason: string }>) => {
    const id = newId("agt");
    const secret = randomSecret();
    insAgent.run(id, parentId, name, secret, score, t - 3 * DAY);
    appendLog(db, { agentId: id, parentId, kind: "register", payload: { name } });
    for (const h of scoreHistory) {
      appendLog(db, { agentId: id, parentId, kind: "score_change", payload: { score: h.score, delta: h.delta, reason: h.reason } });
    }
    return { id, secret };
  };

  const workerA = mkChild("demo-worker-a (85pt Verified)", 85, [
    { score: 60, delta: 10, reason: "正常完了・時間差監査パス（累積）" },
    { score: 72, delta: 12, reason: "正常完了・時間差監査パス（累積）" },
    { score: 85, delta: 13, reason: "Veritas Verified（85点）へ昇格" },
  ]);
  const workerB = mkChild("demo-worker-b (50pt)", 50, []);
  const auditor = mkChild("demo-auditor", 50, []);

  // parent policy example: spending cap on worker-b
  db.prepare(
    `INSERT INTO agent_policies (agent_id, spending_limit_micro, whitelist_only, updated_at)
     VALUES (?, ?, 0, ?)`
  ).run(workerB.id, 500_000, t - 2 * DAY);
  appendLog(db, { agentId: workerB.id, parentId, kind: "policy", payload: { spending_limit_micro: 500_000, whitelist_only: false } });

  // ---------- certificates ----------
  const mkCert = (
    agent: { id: string },
    opts: {
      amount: number; job: "light" | "medium" | "heavy";
      status: string; createdAt: number; completedAt?: number | null; settledAt?: number | null;
      deadline?: number | null; guarantee?: boolean; scoreAtIssue?: number;
    }
  ) => {
    const id = newId("cert");
    const instructionHash = sha256Hex(`demo-instruction|${agent.id}|${opts.createdAt}`);
    const payloadHash = sha256Hex(JSON.stringify({ demo: true, cert: id }));
    insCert.run(
      id, agent.id, parentId, opts.amount, opts.job, opts.status,
      opts.deadline === undefined ? slaDeadline(opts.job, opts.createdAt) : opts.deadline,
      instructionHash, payloadHash, opts.scoreAtIssue ?? 50,
      paymentFeeMicro(opts.amount), opts.createdAt, opts.completedAt ?? null, opts.settledAt ?? null
    );
    return { id, instructionHash };
  };

  // 1) settled payment (audit_pass already recorded) — 2.5 USDC medium job
  const c1 = mkCert(workerA, { amount: 2_500_000, job: "medium", status: "completed", createdAt: t - 2 * DAY, completedAt: t - 2 * DAY + 700, settledAt: t - 2 * DAY + 800, scoreAtIssue: 72 });
  appendLog(db, { agentId: workerA.id, parentId, kind: "issue", refId: c1.id,
    payload: { amount_micro_usdc: 2_500_000, job_type: "medium", payee: "0x1234...abcd", memo_hash: null, instruction_hash: c1.instructionHash } });
  appendLog(db, { agentId: workerA.id, parentId, kind: "complete", refId: c1.id,
    payload: { execution_hash: sha256Hex(`${c1.instructionHash}|{"delivered":true}`), result_hash: sha256Hex('{"delivered":true}') } });
  appendLog(db, { agentId: workerA.id, parentId, kind: "score_change", refId: c1.id, payload: { score: 85, delta: 13, reason: "正常完了・時間差監査パス" } });
  appendLog(db, { agentId: workerA.id, parentId, kind: "audit_pass", refId: c1.id, payload: { stage: "settlement" } });

  // 2) completed but NOT yet settled → appears in the settlement queue
  const c2 = mkCert(workerA, { amount: 1_200_000, job: "light", status: "completed", createdAt: t - 3600, completedAt: t - 3500, scoreAtIssue: 85 });
  appendLog(db, { agentId: workerA.id, parentId, kind: "issue", refId: c2.id,
    payload: { amount_micro_usdc: 1_200_000, job_type: "light", payee: "vendor-demo", memo_hash: null, instruction_hash: c2.instructionHash } });
  appendLog(db, { agentId: workerA.id, parentId, kind: "complete", refId: c2.id,
    payload: { execution_hash: sha256Hex(`${c2.instructionHash}|{"ok":true}`), result_hash: sha256Hex('{"ok":true}') } });

  // 3) issued & in-flight (SLA deadline still in the future)
  const c3 = mkCert(workerA, { amount: 800_000, job: "medium", status: "issued", createdAt: t - 600, scoreAtIssue: 85 });
  appendLog(db, { agentId: workerA.id, parentId, kind: "issue", refId: c3.id,
    payload: { amount_micro_usdc: 800_000, job_type: "medium", payee: "vendor-demo-2", memo_hash: null, instruction_hash: c3.instructionHash } });

  // 4) frozen by consecutive-transaction detection → parent must approve/reject
  const c4 = mkCert(workerB, { amount: 640_000, job: "light", status: "frozen", createdAt: t - 7200, deadline: null, scoreAtIssue: 50 });
  appendLog(db, { agentId: workerB.id, parentId, kind: "rate_limit_freeze", refId: c4.id,
    payload: { amount_micro_usdc: 640_000, job_type: "light", payee: "vendor-b", memo_hash: null, instruction_hash: c4.instructionHash } });
  db.prepare("INSERT INTO rate_events (scope, agent_id, created_at) VALUES (?, ?, ?)").run(`parent:${parentId}`, workerB.id, t - 7200);
  db.prepare("INSERT INTO rate_events (scope, agent_id, created_at) VALUES (?, ?, ?)").run(`agent:${workerB.id}`, workerB.id, t - 7199);

  // 5) expired by SLA timeout (deadline passed while still 'issued')
  const c5 = mkCert(workerB, { amount: 300_000, job: "light", status: "expired", createdAt: t - 2 * DAY, completedAt: null, scoreAtIssue: 50 });
  appendLog(db, { agentId: workerB.id, parentId, kind: "issue", refId: c5.id,
    payload: { amount_micro_usdc: 300_000, job_type: "light", payee: "vendor-b", memo_hash: null, instruction_hash: c5.instructionHash } });
  appendLog(db, { agentId: workerB.id, parentId, kind: "expire", refId: c5.id, payload: { sla_deadline: t - 2 * DAY + 210 } });

  // ---------- alerts (unread, for the parent console) ----------
  insAlert.run(workerB.id, parentId, "rate_limit",
    `10秒以内の連続リクエストを検知し証明書 ${c4.id} をフリーズしました`, 0, t - 7200);
  insAlert.run(workerB.id, parentId, "sla_expired",
    `証明書 ${c5.id} が納期タイムアウトで自動無効化されました`, 0, t - 2 * DAY + 300);
  insAlert.run(workerA.id, parentId, "score_drop",
    `スコア変動通知：worker-a が Veritas Verified（85点）に到達しました`, 1, t - DAY);

  // ---------- standalone API usage counters (current month) ----------
  const month = currentMonth(t);
  const insUsage = db.prepare(
    "INSERT INTO api_usage (agent_id, month, calls) VALUES (?, ?, ?) ON CONFLICT(agent_id, month) DO UPDATE SET calls = excluded.calls"
  );
  insUsage.run(workerA.id, month, 342);
  insUsage.run(workerB.id, month, 1_214);   // exceeds the 1,000-call free tier → billable overage
  insUsage.run(auditor.id, month, 87);

  // ---------- feature flag: guarantee stays locked (default) ----------
  db.prepare("INSERT OR IGNORE INTO system_flags (key, enabled, updated_at) VALUES ('guarantee_enabled', 0, ?)").run(t);

  console.log("[seed] demo dataset created:");
  console.log(`  parent : ${parentId} (demo-parent, score 50)`);
  console.log(`  workerA: ${workerA.id} (85pt Verified — public badge)`);
  console.log(`  workerB: ${workerB.id} (50pt)`);
  console.log(`  auditor: ${auditor.id} (50pt)`);
  console.log(`  certs  : issued / completed×2 (1 settled-ready) / frozen / expired`);
  console.log(`  alerts : 2 unread (rate_limit freeze + SLA expiry)`);
  return true;
}
