import { Hono } from "hono";
import { cors } from "hono/cors";
import { OPENAPI_JSON, OPENAPI_YAML } from "./openapi-doc";
import { certIdBytes32, readChainCert, txSucceeded, verifyOnchainLock } from "./onchain";
import {
  sha256Hex, hmacHex, randomSecret, newId, verifySignature,
} from "./crypto";
import {
  slaDeadline, tierOf, publicView, applyViolation,
  baseCompletionBonus, applyDailyCap, scoreCapFor, isEmptyOrErrorResult,
  VOLUME_TIER_MICRO_USDC, VOLUME_TIER_FEE_BPS,
  PARENT_PREMIUM_AVG_SCORE, PARENT_PREMIUM_INITIAL_SCORE,
} from "./lib";
import {
  quoteDeposit, quoteDepositLive, paymentFeeMicro, PAYMENT_FEE_BPS,
  STATE_GUARD_FEE_BPS, buildDepositTx, getLifiStatus,
  MICRO_USAGE_FEE_MICRO_USDC, FREE_TIER_MONTHLY_CALLS, currentMonth,
} from "./fees";

export interface Env {
  DB: D1Database;
  PARENT_TOKEN?: string;
  MASTER_TOKEN?: string;
  /** Optional Slack-compatible webhook for security alerts (freeze, fraud, cascade…). */
  ALERT_WEBHOOK_URL?: string;
  /** Optional LI.FI API key (rate limits) and live-quote kill switch ("0" = off). */
  LIFI_API_KEY?: string;
  LIFI_LIVE?: string;
  /** "1" enables non-custodial LI.FI tx building + status polling
   *  (/v1/deposits/tx, /v1/deposits/status). Payer's wallet signs; operator
   *  never custodies funds. */
  LIFI_EXECUTION?: string;
  /** Explicit opt-in for /v1/master/seed-demo. Never set in production. */
  SEED_DEMO?: string;
  /** Per-certificate max amount in micro-USDC (default 5 USDC — must match
   *  the escrow contract's maxTxAmount or settlements will revert). */
  MAX_PAYMENT_MICRO_USDC?: string;
  /** Surface-reduction locks: advanced admin/trust-graph routes return 404
   *  unless the matching flag is explicitly "1". */
  FEAT_REVIEW?: string;
  FEAT_INVESTIGATIONS?: string;
  FEAT_ENTITIES?: string;
  FEAT_ALLOCATIONS?: string;
  FEAT_ADMIN?: string;
  /** v3 real escrow: when "1", payment requests require payer_address and
   *  stay 'awaiting_lock' until the on-chain lockCertificate tx is verified. */
  ONCHAIN_ESCROW?: string;
  ESCROW_ADDRESS?: string;
  USDC_ADDRESS?: string;
  BASE_RPC_URL?: string;
  ASSETS?: Fetcher;
  AI?: { run: (model: string, input: Record<string, unknown>) => Promise<any> };
}

interface AgentRow {
  id: string; parent_id: string | null; name: string; hmac_secret: string;
  score: number; violations: number; status: string; created_at: number;
  wallet_address?: string | null;
  developer_id?: string | null; agent_version?: string | null;
  model_hash?: string | null; pubkey?: string | null;
}
interface CertRow {
  id: string; agent_id: string; parent_id: string | null;
  amount_micro_usdc: number; currency: string; job_type: string; status: string;
  sla_deadline: number | null; parent_instruction_hash: string; payload_hash: string;
  score_at_issue: number; guarantee: number; created_at: number; completed_at: number | null; settled_at: number | null;
  payment_fee_micro_usdc: number;
  strict_audit: number; trace_id: string | null;
  payee_norm?: string | null;
  chain_tx_hash?: string | null;
  settle_after?: number | null;
  request_key?: string | null;
  payer_address?: string | null;
  payee_address?: string | null;
  onchain_lock_tx?: string | null;
  onchain_locked_at?: number | null;
  state_guard?: number | null;
  dispute_until?: number | null;
  integrator_fee_bps?: number | null;
  integrator_wallet?: string | null;
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** Human-readable Japanese evidence summary for an audit log row. */
function summarizeLog(kind: string, payloadRaw: string, refId: string | null): string {
  let p: Record<string, unknown> = {};
  try { p = JSON.parse(payloadRaw); } catch { /* keep empty */ }
  const usdc = (v: unknown) => (Number(v) / 1e6).toFixed(2) + " USDC";
  const short = (v: unknown) => (v ? String(v).slice(0, 10) + "…" : "-");
  const ref = refId ? ` [${refId}]` : "";
  switch (kind) {
    case "register": return `エージェント登録：${p.name ?? ""}`;
    case "link": return `親AI連携：parent=${p.parent ?? "-"}`;
    case "issue":
      return `${usdc(p.amount_micro_usdc)} の証明書発行（${p.job_type}・時刻一致OK・署名有効）${ref}`;
    case "rate_limit_flag":
      return `同一取引パターン（送信元×宛先×金額）の連続検知 → 証明書を検査保留${ref}`;
    case "complete":
      return `完了報告：実行証拠ハッシュ記録（result_hash=${short(p.result_hash)}）${ref}`;
    case "expire": return `SLA納期タイムアウトにより証明書を自動無効化${ref}`;
    case "audit_pass": return `時間差監査パス（${p.stage === "settlement" ? "清算前再検証" : "検証"}）：整合性OK`;
    case "audit_fail": return `時間差監査NG（${p.stage ?? "-"}）：${p.chain_ok === false ? "ログ改ざんの疑い" : "整合性エラー"}`;
    case "score_change": {
      const d = p.delta as number | undefined;
      const arrow = d == null ? "" : d > 0 ? `+${d}点` : `${d}点`;
      const to = p.score != null ? `（→${p.score}点）` : "";
      return `スコア変動 ${arrow}${to}${p.reason ? `：${p.reason}` : ""}${ref}`;
    }
    case "score_bonus": return `スコアボーナス +${p.bonus ?? "?"}点（正常完了）`;
    case "violation": {
      const d = p.delta as number | undefined;
      const arrow = d == null ? "" : d > 0 ? `+${d}点` : `${d}点`;
      return `違反検知：${p.reason ?? "異常"}（スコア${p.score ?? "?"}点 ${arrow}）${ref}`;
    }
    case "violation_cascade": return `連座スコア低下：${p.reason ?? "親子AI連帯"}`;
    case "lock": return `スコア44点以下のためエージェントをロック`;
    case "policy": return `親ポリシー更新：支払上限=${p.spending_limit_micro ?? "無制限"} / 85点限定=${p.whitelist_only ? "ON" : "OFF"}`;
    case "feature_flag": return `機能フラグ変更（マスター操作）：${p.key} → ${p.enabled ? "ON" : "OFF"}`;
    case "parent_approve": return `親がフリーズ証明書を承認・発行${ref}`;
    case "parent_reject": return `親がフリーズ証明書を却下${ref}`;
    case "strict_audit":
      return `同一取引相手への高頻度アクセス検知（${p.count ?? "?"}回/10秒）：厳格監査モードへ移行${ref}`;
    case "blacklist":
      return `ブラックリスト登録：${p.addresses ?? "?"}（${p.reason ?? "不正確定"}）— スコア44点以下へ引下げ・グローバルブロック${ref}`;
    case "fund_movement":
      return `清算後の資金移動を記録：tx=${p.tx_hash ?? "-"} ${p.from ?? "?"} → ${p.to ?? "?"}（${(Number(p.amount_micro_usdc) / 1e6).toFixed(2)} USDC）${ref}`;
    default: return kind;
  }
}

const SENSITIVE_KEYS = new Set(["memo", "result", "prompt", "instruction", "instruction_text", "api_key", "secret", "private_key", "seed", "body"]);
function sanitizePayload(p: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) o[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? "***" : v;
  return o;
}

const app = new Hono<{ Bindings: Env }>();
app.use("*", cors());

// ---------- security headers (API responses AND static-asset passthrough) ----------
const CSP = [
  "default-src 'self'",
  // Next.js static export uses inline hydration scripts + inline styles.
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  // Console → API, plus Base RPC / LI.FI endpoints used by deposit flows.
  "connect-src 'self' https://api.veritas50.dev https://veritas50-api.tai3426g.workers.dev https://mainnet.base.org https://sepolia.base.org https://li.quest https://*.li.quest",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");
const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": CSP,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};
app.use("*", async (c, next) => {
  await next();
  const res = new Response(c.res.body, c.res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    // Routes may tighten/replace CSP themselves (e.g. /docs loads Scalar CDN).
    if (k === "Content-Security-Policy" && res.headers.get(k)) continue;
    res.headers.set(k, v);
  }
  c.res = res;
});

// ---------- emergency stop: api_paused system flag ----------
// When enabled, every /v1/* route returns 503 except the pause control
// endpoint itself (so the operator can unpause). Toggled via
// POST /v1/admin/pause (master token) — the same system_flags mechanism
// used for guarantee_enabled.
const PAUSE_FLAG = "api_paused";
app.use("/v1/*", async (c, next) => {
  if (c.req.path === "/v1/admin/pause") return next();
  const row = await c.env.DB.prepare("SELECT enabled FROM system_flags WHERE key = ?")
    .bind(PAUSE_FLAG).first<{ enabled: number }>();
  if (row?.enabled) return c.json({ error: "API paused by operator (emergency stop)" }, 503);
  return next();
});

// ---------- surface reduction: advanced features locked by default ----------
// These routes remain in the codebase but return 404 unless the matching
// FEAT_* env var is explicitly "1". Veritas50 is a non-custodial
// credit-scoring / certificate platform — operator fund-direction and
// trust-graph admin surfaces stay off until a later phase.
const feat = (c: any, key: string) => (c.env as any)[`FEAT_${key}`] === "1";
const locked = (c: any) => c.json({ error: "not found" }, 404);

// ---------- audit log (hash-chained, same scheme as Node version) ----------

async function appendLog(
  db: D1Database,
  e: { agentId: string; parentId?: string | null; kind: string; refId?: string | null; payload: unknown }
) {
  const last = await db.prepare("SELECT hash FROM audit_logs ORDER BY seq DESC LIMIT 1").first<{ hash: string }>();
  const prevHash = last?.hash ?? "GENESIS";
  const createdAt = nowSec();
  const payload = JSON.stringify(e.payload);
  const payloadHash = await sha256Hex(payload);
  const hash = await sha256Hex(`${prevHash}|${payloadHash}|${createdAt}|${e.agentId}`);
  await db.prepare(
    `INSERT INTO audit_logs (agent_id, parent_id, kind, ref_id, payload, payload_hash, prev_hash, hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(e.agentId, e.parentId ?? null, e.kind, e.refId ?? null, payload, payloadHash, prevHash, hash, createdAt).run();
}

async function verifyChain(db: D1Database) {
  const { results } = await db.prepare("SELECT * FROM audit_logs ORDER BY seq ASC").all<any>();
  let prev = "GENESIS";
  for (const r of results) {
    if (r.prev_hash !== prev) return { ok: false, checked: results.length, brokenAtSeq: r.seq };
    const recomputed = await sha256Hex(`${r.prev_hash}|${r.payload_hash}|${r.created_at}|${r.agent_id}`);
    if (recomputed !== r.hash) return { ok: false, checked: results.length, brokenAtSeq: r.seq };
    prev = r.hash;
  }
  return { ok: true, checked: results.length };
}

// ---------- shared helpers ----------

async function getAgent(db: D1Database, id: string) {
  return db.prepare("SELECT * FROM agents WHERE id = ?").bind(id).first<AgentRow>();
}

/** Resolve a payee string to a registered agent (by id or name), if any. */
async function findAgentByPayee(db: D1Database, payeeNorm: string) {
  return db.prepare("SELECT * FROM agents WHERE id = ? OR lower(name) = ?").bind(payeeNorm, payeeNorm).first<AgentRow>();
}

// ---------- State Guard: clean savepoints + automatic rollback ----------
// After every successful transaction we snapshot the agent's clean state
// (score, violations, status, credential fingerprint). If the AI judge later
// flags prompt-injection/brainwashing (or a severe identical-pattern loop is
// rejected), the contaminated session is revoked — hmac_secret rotated — and
// the agent is restored to its latest savepoint state.

interface AgentSnapshot {
  score: number; violations: number; status: string;
  hmac_fingerprint: string; // sha256 prefix of hmac_secret — proves which credential was clean
}

async function agentSnapshot(agent: AgentRow): Promise<AgentSnapshot> {
  return {
    score: agent.score, violations: agent.violations, status: agent.status,
    hmac_fingerprint: (await sha256Hex(agent.hmac_secret ?? "")).slice(0, 16),
  };
}

/** Record a clean savepoint after a successful transaction. */
async function recordSavepoint(db: D1Database, agent: AgentRow, certId: string) {
  try {
    const snap = await agentSnapshot(agent);
    const stateHash = await sha256Hex(JSON.stringify(snap));
    const { results } = await db.prepare(
      "SELECT COALESCE(MAX(seq),0) m FROM agent_savepoints WHERE agent_id = ?"
    ).bind(agent.id).all<{ m: number }>();
    const seq = (results?.[0]?.m ?? 0) + 1;
    await db.prepare(
      "INSERT INTO agent_savepoints (id, agent_id, seq, state_hash, state_json, cert_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(newId("sp"), agent.id, seq, stateHash, JSON.stringify(snap), certId, nowSec()).run();
    await appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "savepoint", refId: certId,
      payload: { seq, state_hash: stateHash } });
  } catch (e) { console.log("savepoint error:", e); }
}

/** Revoke the contaminated session and restore the latest savepoint state.
 *  Rotates hmac_secret (old credentials die instantly) and returns the new
 *  secret ONCE so the caller can hand it to the parent/agent. */
async function rollbackAgent(
  db: D1Database, agent: AgentRow, reason: string, refId: string | null,
  webhookUrl?: string,
): Promise<{ rolled_back: boolean; new_hmac_secret?: string; restored_seq?: number }> {
  try {
    const { results } = await db.prepare(
      "SELECT seq, state_json FROM agent_savepoints WHERE agent_id = ? ORDER BY seq DESC LIMIT 1"
    ).bind(agent.id).all<{ seq: number; state_json: string }>();
    const latest = results?.[0];
    let snap: AgentSnapshot | null = null;
    if (latest) { try { snap = JSON.parse(latest.state_json); } catch { /* ignore */ } }

    const newSecret = randomSecret();
    const t = nowSec();
    // Restore clean state (or safe defaults if no savepoint exists yet).
    const score = snap?.score ?? 50;
    const violations = snap?.violations ?? agent.violations;
    const status = snap?.status ?? "active";
    await db.prepare(
      "UPDATE agents SET hmac_secret = ?, score = ?, violations = ?, status = ?, rolled_back_at = ? WHERE id = ?"
    ).bind(newSecret, score, violations, status, t, agent.id).run();
    await appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "state_rollback", refId,
      payload: { reason, restored_seq: latest?.seq ?? null, new_credential_issued: true } });
    await alert(db, agent.id, agent.parent_id, "state_rollback",
      `AIセッション汚染を検知（${reason}）：認証情報を失効し、セーブポイント seq=${latest?.seq ?? "なし"} の正常状態へ自動ロールバックしました`, webhookUrl);
    return { rolled_back: true, new_hmac_secret: newSecret, restored_seq: latest?.seq };
  } catch (e) {
    console.log("rollback error:", e);
    return { rolled_back: false };
  }
}

/** Sum of positive score_change deltas for an agent in the last 24h. */
async function gainedScoreLast24h(db: D1Database, agentId: string): Promise<number> {
  const { results } = await db.prepare(
    "SELECT payload FROM audit_logs WHERE agent_id = ? AND kind = 'score_change' AND created_at > ?"
  ).bind(agentId, nowSec() - 86400).all<{ payload: string }>();
  let gained = 0;
  for (const r of results ?? []) {
    try {
      const d = JSON.parse(r.payload)?.delta;
      if (typeof d === "number" && d > 0) gained += d;
    } catch { /* ignore malformed payload */ }
  }
  return Math.round(gained * 100) / 100;
}

/**
 * Effective payment fee in bps. Owner-linked agents whose whole parent group
 * settled > $10k in the last 30 days get the 0.5% volume tier; everyone else
 * pays the standard 0.8%.
 */
async function effectiveFeeBps(db: D1Database, agent: AgentRow): Promise<number> {
  if (!agent.parent_id) return PAYMENT_FEE_BPS;
  const row = await db.prepare(
    `SELECT COALESCE(SUM(c.amount_micro_usdc), 0) AS vol
     FROM certificates c JOIN agents a ON c.agent_id = a.id
     WHERE (a.id = ? OR a.parent_id = ?)
       AND c.status = 'completed' AND c.completed_at IS NOT NULL
       AND c.completed_at > ?`
  ).bind(agent.parent_id, agent.parent_id, nowSec() - 30 * 86400).first<{ vol: number }>();
  return (row?.vol ?? 0) > VOLUME_TIER_MICRO_USDC ? VOLUME_TIER_FEE_BPS : PAYMENT_FEE_BPS;
}

/** Initial score for a newly registered agent: +5 head start when the linked
 *  owner's family average score is >= 75. */
async function initialScoreFor(db: D1Database, parentId: string | null): Promise<number> {
  if (!parentId) return 50;
  const row = await db.prepare(
    "SELECT AVG(score) AS avg FROM agents WHERE id = ? OR parent_id = ?"
  ).bind(parentId, parentId).first<{ avg: number | null }>();
  return (row?.avg ?? 0) >= PARENT_PREMIUM_AVG_SCORE ? PARENT_PREMIUM_INITIAL_SCORE : 50;
}

async function alert(db: D1Database, agentId: string, parentId: string | null, kind: string, message: string, webhookUrl?: string) {
  await db.prepare("INSERT INTO alerts (agent_id, parent_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(agentId, parentId, kind, message, nowSec()).run();
  if (webhookUrl) {
    try {
      await fetch(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: `:rotating_light: [Veritas50] ${kind}: ${message}` }),
      });
    } catch { /* webhook is best-effort — never block the request path */ }
  }
}

async function setScore(db: D1Database, agentId: string, newScore: number, kind: string, refId?: string, extra?: Record<string, unknown>) {
  const clamped = Math.max(1, Math.min(100, Math.round(newScore * 100) / 100));
  await db.prepare("UPDATE agents SET score = ? WHERE id = ?").bind(clamped, agentId).run();
  await appendLog(db, { agentId, kind: "score_change", refId, payload: { score: clamped, ...extra } });
}

/** Mask counterparty identifiers: 0x addresses → 0x1234...abcd, long strings → head...tail. */
function maskPayee(p: unknown): string {
  const s = String(p ?? "");
  if (/^0x[0-9a-fA-F]{8,}$/.test(s)) return `${s.slice(0, 6)}...${s.slice(-4)}`;
  if (s.length > 16) return `${s.slice(0, 6)}...${s.slice(-4)}`;
  return s;
}

async function recordViolation(db: D1Database, agent: AgentRow, refId: string, reason: string, webhookUrl?: string) {
  const violations = agent.violations + 1;
  await db.prepare("UPDATE agents SET violations = ? WHERE id = ?").bind(violations, agent.id).run();
  const res = applyViolation(agent.score, agent.violations);
  await setScore(db, agent.id, res.newScore, "violation", refId, { delta: res.newScore - agent.score, reason });
  await alert(db, agent.id, agent.parent_id, "violation", `${reason} (score ${agent.score} → ${res.newScore})`, webhookUrl);
  await appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "violation", refId,
    payload: { reason, score: res.newScore, delta: res.newScore - agent.score } });

  if (res.cascades) {
    // Relations are evidence for investigation, not automatic penalties.
    await db.prepare(
      "INSERT INTO investigations (id, subject_type, subject_id, stage, reason, created_at) VALUES (?, 'agent', ?, 'warning', ?, ?)"
    ).bind(newId("inv"), agent.id, `score<=44 after violation (${reason})`, nowSec()).run();
    // No account freeze: score <= 44 yields the public "High Risk" rank.
  }
}

// Flat -5 penalty (floor 1) to every agent owned by a developer entity.
async function applyDeveloperPenalty(db: D1Database, developerId: string, refId: string, reason: string) {
  const { results: sibs } = await db.prepare("SELECT id, score FROM agents WHERE developer_id = ?").bind(developerId)
    .all<{ id: string; score: number }>();
  for (const s of sibs ?? []) {
    const ns = Math.max(1, s.score - 5);
    if (ns !== s.score)
      await setScore(db, s.id, ns, "developer_group_penalty", refId, { delta: ns - s.score, reason });
  }
}

// Void all active allocations on a cert AND cascade: any child certificate
// funded via those allocations (to_ref = child cert id) is frozen and its own
// allocations voided recursively. History is preserved (voided_at only).
async function voidCascade(db: D1Database, certId: string, depth: number) {
  await db.prepare("UPDATE cert_allocations SET voided_at = ? WHERE cert_id = ? AND voided_at IS NULL")
    .bind(nowSec(), certId).run();
  if (depth >= 5) return; // recursion guard
  const { results } = await db.prepare(
    "SELECT DISTINCT to_ref FROM cert_allocations WHERE cert_id = ? AND voided_at IS NOT NULL"
  ).bind(certId).all<{ to_ref: string }>();
  for (const r of results ?? []) {
    const child = await db.prepare("SELECT id, status, settled_at FROM certificates WHERE id = ?")
      .bind(r.to_ref).first<{ id: string; status: string; settled_at: number | null }>();
    if (child && child.settled_at === null &&
        (child.status === "issued" || child.status === "completed" || child.status === "pending_review")) {
      await db.prepare("UPDATE certificates SET status = 'frozen' WHERE id = ?").bind(child.id).run();
      await voidCascade(db, child.id, depth + 1);
    }
  }
}

async function sweepExpired(db: D1Database, webhookUrl?: string) {
  const t = nowSec();
  const { results: overdue } = await db.prepare(
    "SELECT * FROM certificates WHERE status = 'issued' AND sla_deadline IS NOT NULL AND sla_deadline < ?"
  ).bind(t).all<CertRow>();
  for (const c of overdue) {
    await db.prepare("UPDATE certificates SET status = 'expired' WHERE id = ?").bind(c.id).run();
    await appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "expire", refId: c.id,
      payload: { sla_deadline: c.sla_deadline, trace_id: c.trace_id ?? null } });
    await alert(db, c.agent_id, c.parent_id, "sla_expired", `証明書 ${c.id} が納期タイムアウトで自動無効化されました`, webhookUrl);
  }
  return overdue.length;
}

// pending_review auto-void TTL: if neither the AI judge nor a human resolves
// a disputed certificate within 24h, it is rejected and its allocations are
// cascade-voided — funds can never be held hostage by an undecided review.
const PENDING_REVIEW_TTL_SEC = 24 * 3600;
// On-chain escrow (v3): payer locks USDC via lockCertificate() within this
// window after requesting a certificate; the contract deadline is 30 days.
const DISPUTE_WINDOW_SEC = 48 * 3600; // buyer dispute cutoff: claimable 6h→48h, final after
const LOCK_DEADLINE_SEC = 30 * 24 * 3600;
const LOCK_CHAIN_ID = 84532; // Base Sepolia (testnet) — mainnet requires legal review
const PLATFORM_FEE_BPS = PAYMENT_FEE_BPS; // 80 bps — matches contract feeBps enum

async function runAudit(db: D1Database, webhookUrl?: string) {
  await sweepExpired(db, webhookUrl);
  // Auto-void stale pending_review certificates (non-custody failsafe).
  const staleCutoff = nowSec() - PENDING_REVIEW_TTL_SEC;
  const { results: stale } = await db.prepare(
    "SELECT id, agent_id, parent_id FROM certificates WHERE status = 'pending_review' AND COALESCE(completed_at, created_at) < ?"
  ).bind(staleCutoff).all<{ id: string; agent_id: string; parent_id: string | null }>();
  for (const s of stale ?? []) {
    const r = await db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ? AND status = 'pending_review'").bind(s.id).run();
    if ((r.meta?.changes ?? 0) > 0) {
      await voidCascade(db, s.id, 0);
      await appendLog(db, { agentId: s.agent_id, parentId: s.parent_id, kind: "auto_void", refId: s.id,
        payload: { reason: "pending_review_ttl_24h", trace_id: null } });
      await alert(db, s.agent_id, s.parent_id, "auto_void",
        `証明書 ${s.id} は pending_review が24時間を超過 → 自動却下・連鎖voidしました`, webhookUrl);
    }
  }
  // Only certificates whose 6h grace period (settle_after) has elapsed are
  // eligible for settlement audit. Younger certs stay pending; frozen /
  // pending_review / rejected certs are excluded by the status filter.
  const { results: pending } = await db.prepare(
    "SELECT * FROM certificates WHERE status = 'completed' AND settled_at IS NULL AND (settle_after IS NULL OR settle_after <= ?)"
  ).bind(nowSec()).all<CertRow>();
  const chain = await verifyChain(db);
  let violations = 0;
  for (const c of pending) {
    // ---- pre-settlement safety filter: re-check the agent's whole family
    // (self + parent + siblings) for blacklist / locked status right before
    // batch settlement. Related blacklisted accounts void all pending certs.
    const fam = await db.prepare(
      `SELECT COUNT(*) AS c FROM agents
       WHERE (score <= 44 OR status = 'locked')
         AND (id = ? OR id = ? OR parent_id = ?)`
    ).bind(c.agent_id, c.parent_id ?? "", c.parent_id ?? "").first<{ c: number }>();
    if ((fam?.c ?? 0) > 0) {
      violations++;
      await db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ?").bind(c.id).run();
      await voidCascade(db, c.id, 0);
      await appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "settlement_reject", refId: c.id,
        payload: { reason: "family_blacklist", trace_id: c.trace_id ?? null } });
      continue;
    }
    const logRow = await db.prepare(
      "SELECT * FROM audit_logs WHERE kind = 'complete' AND ref_id = ? ORDER BY seq DESC LIMIT 1"
    ).bind(c.id).first<{ payload: string; payload_hash: string; hash: string }>();
    const consistent = !!logRow && (await sha256Hex(logRow.payload)) === logRow.payload_hash && chain.ok;
    if (!consistent) {
      violations++;
      await db.prepare("UPDATE certificates SET status = 'cancelled' WHERE id = ?").bind(c.id).run();
      const agent = await getAgent(db, c.agent_id);
      if (agent) await recordViolation(db, agent, c.id, "settlement-time audit failed (log tampering or chain break)", webhookUrl);
      await appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "audit_fail", refId: c.id,
        payload: { stage: "settlement", chain_ok: chain.ok } });
    } else {
      await db.prepare("UPDATE certificates SET settled_at = ? WHERE id = ?").bind(nowSec(), c.id).run();
      // strict-audit certificates get an extra-strength settlement check:
      // the strict_audit_mode log must exist for this cert.
      const strictLog = c.strict_audit
        ? await db.prepare("SELECT 1 AS x FROM audit_logs WHERE kind = 'strict_audit' AND ref_id = ? LIMIT 1").bind(c.id).first()
        : { x: 1 };
      if (c.strict_audit && !strictLog) {
        violations++;
        await db.prepare("UPDATE certificates SET status = 'cancelled' WHERE id = ?").bind(c.id).run();
        const agent = await getAgent(db, c.agent_id);
        if (agent) await recordViolation(db, agent, c.id, "strict-audit settlement check failed (missing strict_audit log)", webhookUrl);
        await appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "audit_fail", refId: c.id,
          payload: { stage: "settlement_strict", reason: "strict_audit log missing", trace_id: c.trace_id ?? null } });
      } else {
        await appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "audit_pass", refId: c.id,
          payload: { stage: c.strict_audit ? "settlement_strict" : "settlement", trace_id: c.trace_id ?? null } });
        // Reputation is awarded ONLY at settlement audit pass — completion
        // reports, disputes and rejected certs never earn points.
        const agent = await getAgent(db, c.agent_id);
        if (agent) {
          const linked = !!agent.parent_id;
          let washTrade = false;
          let washReason: string | null = null;
          if (c.payee_norm) {
            const payeeAgent = await findAgentByPayee(db, c.payee_norm);
            if (payeeAgent?.parent_id && agent.parent_id && payeeAgent.parent_id === agent.parent_id) {
              washTrade = true; washReason = "same_parent_counterparty";
            } else {
              const prev = await db.prepare(
                "SELECT 1 AS x FROM certificates WHERE agent_id = ? AND payee_norm = ? AND id != ? AND status = 'completed' AND completed_at > ? LIMIT 1"
              ).bind(agent.id, c.payee_norm, c.id, nowSec() - 7 * 86400).first();
              if (prev) { washTrade = true; washReason = "same_pair_7d"; }
            }
          }
          const gainedToday = await gainedScoreLast24h(db, agent.id);
          const rawBonus = washTrade ? 0 : baseCompletionBonus(linked, c.amount_micro_usdc);
          const bonus = washTrade ? 0 : applyDailyCap(rawBonus, gainedToday, linked);
          const cap = scoreCapFor(linked);
          const newScore = Math.min(cap, agent.score + bonus);
          const delta = Math.round((newScore - agent.score) * 100) / 100;
          if (delta > 0)
            await setScore(db, agent.id, newScore, "score_change", c.id, {
              delta, reason: washTrade ? `清算確定（${washReason}のため加点なし）` : "清算確定・時間差監査パス",
            });
          // chain settlement: allocations on the settled cert are finalized
          await db.prepare("UPDATE cert_allocations SET settled_at = ? WHERE cert_id = ? AND voided_at IS NULL AND settled_at IS NULL")
            .bind(nowSec(), c.id).run();
        }
      }
    }
  }
  return { audited: pending.length, violations };
}

// ---------- self/parent score history & evidence log (masked) ----------

async function scoreHistory(db: D1Database, agentId: string) {
  const { results } = await db.prepare(
    `SELECT seq, kind, ref_id, payload, created_at FROM audit_logs
     WHERE agent_id = ? AND kind IN ('score_change','violation','violation_cascade','lock')
     ORDER BY seq DESC LIMIT 100`
  ).bind(agentId).all<any>();
  return results.map((r: any) => {
    let p: Record<string, unknown> = {};
    try { p = JSON.parse(r.payload); } catch { /* keep empty */ }
    return {
      seq: r.seq,
      at_unix: r.created_at,
      at_utc: new Date(r.created_at * 1000).toISOString(),
      kind: r.kind,
      certificate_id: r.ref_id,
      score_after: p.score ?? null,
      delta: p.delta ?? null,
      reason: p.reason ?? null,
    };
  });
}

async function transactionsFor(db: D1Database, agentId: string) {
  const { results } = await db.prepare(
    "SELECT * FROM certificates WHERE agent_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(agentId).all<CertRow>();
  const out = [];
  for (const c of results) {
    const lastLog = await db.prepare("SELECT hash, kind FROM audit_logs WHERE ref_id = ? ORDER BY seq DESC LIMIT 1")
      .bind(c.id).first<{ hash: string; kind: string }>();
    const issueLog = await db.prepare("SELECT payload FROM audit_logs WHERE kind = 'issue' AND ref_id = ? ORDER BY seq DESC LIMIT 1")
      .bind(c.id).first<{ payload: string }>();
    let payeeMasked: string | null = null;
    try { payeeMasked = issueLog ? (JSON.parse(issueLog.payload).payee ?? null) : null; } catch { /* ignore */ }
    const slaJudgement =
      c.status === "expired" ? "タイムアウト（SLA期限切れ）"
      : c.status === "completed" ? "期限内完了"
      : c.status === "issued" ? "期限内（対応中）"
      : c.status === "frozen" ? "フリーズ（親承認待ち）"
      : c.status === "cancelled" ? "キャンセル"
      : c.status;
    out.push({
      certificate_id: c.id,
      created_at_unix: c.created_at,
      created_at_utc: new Date(c.created_at * 1000).toISOString(),
      timestamp_verified: "OK",
      amount_micro_usdc: c.amount_micro_usdc,
      currency: c.currency,
      job_type: c.job_type,
      status: c.status,
      sla_judgement: slaJudgement,
      sla_deadline_unix: c.sla_deadline,
      completed_at_unix: c.completed_at,
      guarantee: !!c.guarantee,
      strict_audit: !!c.strict_audit,
      trace_id: c.trace_id ?? null,
      payment_fee_micro_usdc: c.payment_fee_micro_usdc ?? 0,
      score_at_issue: c.score_at_issue,
      payee_masked: payeeMasked,
      evidence: {
        payload_hash: c.payload_hash,
        instruction_hash: c.parent_instruction_hash,
        audit_log_hash: lastLog?.hash ?? null,
        audit_log_kind: lastLog?.kind ?? null,
      },
    });
  }
  return out;
}

// ---------- standalone API usage metering (micro-fee model) ----------
// Every signed agent request counts as one billable API call EXCEPT
// POST /v1/payments/request, which is covered by the 1.5% payment fee.
const FREE_TIER_CALLS = FREE_TIER_MONTHLY_CALLS;

async function recordUsage(db: D1Database, agentId: string) {
  const month = currentMonth(nowSec());
  await db.prepare(
    `INSERT INTO api_usage (agent_id, month, calls) VALUES (?, ?, 1)
     ON CONFLICT(agent_id, month) DO UPDATE SET calls = calls + 1`
  ).bind(agentId, month).run();
}

async function usageFor(db: D1Database, agentId: string) {
  const month = currentMonth(nowSec());
  const row = await db.prepare("SELECT calls FROM api_usage WHERE agent_id = ? AND month = ?")
    .bind(agentId, month).first<{ calls: number }>();
  const calls = row?.calls ?? 0;
  const billable = Math.max(0, calls - FREE_TIER_CALLS);
  return {
    month,
    calls,
    free_tier_calls: FREE_TIER_CALLS,
    billable_calls: billable,
    rate_micro_usdc_per_call: MICRO_USAGE_FEE_MICRO_USDC,
    accrued_fee_micro_usdc: billable * MICRO_USAGE_FEE_MICRO_USDC,
  };
}

const isPaymentIssuance = (c: any) =>
  c.req.method === "POST" && c.req.path === "/v1/payments/request";

// ---------- auth ----------

async function authenticate(c: any): Promise<AgentRow | Response> {
  const db = c.env.DB as D1Database;
  const agentId = c.req.header("x-veritas-agent-id") ?? "";
  const timestamp = Number(c.req.header("x-veritas-timestamp"));
  const nonce = c.req.header("x-veritas-nonce") ?? "";
  const signature = c.req.header("x-veritas-signature") ?? "";
  const agent = await getAgent(db, agentId);
  if (!agent) return c.json({ error: "unknown agent" }, 401);
  if (agent.status === "locked") return c.json({ error: "agent locked (score <= 44)" }, 403);
  const rawBody = await c.req.raw.clone().text();
  (c as any).veritasRawBody = rawBody;
  const v = await verifySignature(agent.hmac_secret,
    { agentId: agent.id, timestamp, nonce, signature },
    c.req.method, c.req.path, rawBody, nowSec());
  if (!v.ok) return c.json({ error: v.reason }, 401);
  const used = await db.prepare("SELECT 1 FROM nonces WHERE nonce = ?").bind(nonce).first();
  if (used) return c.json({ error: "nonce already used (replay rejected)" }, 401);
  await db.prepare("INSERT INTO nonces (nonce, agent_id, created_at) VALUES (?, ?, ?)").bind(nonce, agent.id, nowSec()).run();
  if (!isPaymentIssuance(c)) await recordUsage(db, agent.id);
  return agent;
}

// ---------- feature flags (master-admin controlled; guarantee locked by default) ----------
const GUARANTEE_FLAG = "guarantee_enabled";

async function isGuaranteeEnabled(db: D1Database): Promise<boolean> {
  const row = await db.prepare("SELECT enabled FROM system_flags WHERE key = ?").bind(GUARANTEE_FLAG).first<{ enabled: number }>();
  return !!row?.enabled;
}

function requireMaster(c: any): boolean {
  // Fail closed: MASTER_TOKEN secret must be set — never accept a default.
  const token = c.env.MASTER_TOKEN;
  if (!token || c.req.header("x-veritas-master-token") !== token) {
    c.json({ error: "invalid master token" }, 401);
    return false;
  }
  return true;
}

function requireParent(c: any): boolean {
  // Fail closed: no dev-token fallback — PARENT_TOKEN secret must be set.
  const token = c.env.PARENT_TOKEN;
  if (!token || c.req.header("x-veritas-parent-token") !== token) {
    c.json({ error: "invalid parent token" }, 401);
    return false;
  }
  return true;
}

// ---------- public ----------

app.get("/v1/agents/:id/score", async (c) => {
  const agent = await getAgent(c.env.DB, c.req.param("id"));
  if (!agent) return c.json({ error: "not found" }, 404);
  const view = publicView(agent.score);
  return c.json({
    agent_id: agent.id,
    badge: view.badge ? "Veritas Verified" : null,
    rank: view.rank, // 4-tier label only — exact score is never exposed publicly
  });
});

// ---------- public API documentation (no auth — for reviewers & integrators) ----------

app.get("/openapi.yaml", (c) =>
  c.body(OPENAPI_YAML, 200, { "content-type": "text/yaml; charset=utf-8" })
);

app.get("/v1/openapi.json", (c) => c.json(OPENAPI_JSON));

app.get("/docs", (c) =>
  c.html(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Veritas50 API — Documentation</title>
</head>
<body>
<script id="api-reference" data-url="/openapi.yaml"></script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
</body>
</html>`, 200, {
    // Scalar UI loads its bundle + fonts from jsdelivr.
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
      "font-src 'self' https://cdn.jsdelivr.net https://fonts.gstatic.com",
      "img-src 'self' data: https:",
      "connect-src 'self' https://cdn.jsdelivr.net",
      "worker-src 'self' blob:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  })
);

// ---------- public aggregate stats (no auth — status page / grant reviewers) ----------
// Returns ONLY platform-wide aggregates: volumes, counts, rates, daily
// series. No certificate IDs, agent IDs, payee addresses, or log payloads
// are exposed. Cached per-isolate for 60s.
let pubOverviewCache: { at: number; body: unknown } | null = null;

app.get("/v1/public/overview", async (c) => {
  if (pubOverviewCache && nowSec() - pubOverviewCache.at < 60)
    return c.json(pubOverviewCache.body);
  const db = c.env.DB;
  const now = nowSec();
  const { results: certs } = await db.prepare(
    "SELECT status, amount_micro_usdc, agent_id, created_at, settled_at FROM certificates"
  ).all<any>();
  const { results: riskLogs } = await db.prepare(
    `SELECT kind, created_at FROM audit_logs WHERE kind IN
     ('audit_fail','rate_limit_freeze','rate_limit_flag','ai_fraud_flag','blacklist','settlement_reject','state_guard_rollback','dispute')`
  ).all<any>();
  const agentRow = await db.prepare(
    "SELECT COUNT(*) total, COALESCE(SUM(CASE WHEN score >= 85 THEN 1 ELSE 0 END),0) verified FROM agents"
  ).first<{ total: number; verified: number }>();

  const GOOD = new Set(["issued", "completed", "settled"]);
  const RISK = new Set(["audit_fail", "rate_limit_freeze", "rate_limit_flag", "ai_fraud_flag", "blacklist", "settlement_reject", "state_guard_rollback"]);
  const inWin = (ts: number | null | undefined, lo: number, hi = Infinity) =>
    ts != null && ts >= lo && ts < hi;
  const volOf = (l: any[]) => l.filter(x => GOOD.has(x.status)).reduce((a, x) => a + x.amount_micro_usdc, 0) / 1e6;
  const riskIn = (lo: number, hi = Infinity) => riskLogs.filter(l => RISK.has(l.kind) && inWin(l.created_at, lo, hi)).length;
  const dispIn = (lo: number, hi = Infinity) => riskLogs.filter(l => l.kind === "dispute" && inWin(l.created_at, lo, hi)).length;
  const agentsTotal = agentRow?.total ?? 0;

  const SPANS: [string, number][] = [["week", 7 * 86400], ["month", 30 * 86400], ["year", 365 * 86400], ["all", Infinity]];
  const periods: Record<string, unknown> = {};
  for (const [name, span] of SPANS) {
    const curLo = isFinite(span) ? now - span : 0;
    const prevLo = isFinite(span) ? now - 2 * span : Infinity;
    const prevHi = curLo === 0 ? Infinity : curLo;
    const curC = certs.filter(x => inWin(x.created_at, curLo));
    const prevC = isFinite(span) ? certs.filter(x => inWin(x.created_at, prevLo, prevHi)) : [];
    const volCur = volOf(curC), volPrev = volOf(prevC);
    const agCur = new Set(curC.map(x => x.agent_id)).size || agentsTotal || 1;
    const agPrev = new Set(prevC.map(x => x.agent_id)).size || agentsTotal || 1;
    const certsCurN = curC.filter(x => GOOD.has(x.status)).length || 1;
    const certsPrevN = prevC.filter(x => GOOD.has(x.status)).length || 1;
    periods[name] = {
      vol_usd: Math.round(volCur * 100) / 100, vol_prev_usd: Math.round(volPrev * 100) / 100,
      avg_usd: Math.round((volCur / agCur) * 100) / 100, avg_prev_usd: Math.round((volPrev / agPrev) * 100) / 100,
      risk: riskIn(curLo), risk_prev: isFinite(span) ? riskIn(prevLo, prevHi) : 0,
      dispute_rate: Math.round((dispIn(curLo) / certsCurN) * 10000) / 100,
      dispute_rate_prev: isFinite(span) ? Math.round((dispIn(prevLo, prevHi) / certsPrevN) * 10000) / 100 : 0,
    };
  }

  const lockedMicro = certs.filter(x => !x.settled_at && ["awaiting_lock", "issued", "completed"].includes(x.status))
    .reduce((a, x) => a + x.amount_micro_usdc, 0);
  const withdrawnMicro = certs.filter(x => !!x.settled_at).reduce((a, x) => a + x.amount_micro_usdc, 0);

  const dayStart = now - (now % 86400);
  const series = [];
  for (let d = 29; d >= 0; d--) {
    const lo = dayStart - d * 86400;
    const v = certs.filter(x => GOOD.has(x.status) && inWin(x.created_at, lo, lo + 86400))
      .reduce((a, x) => a + x.amount_micro_usdc, 0) / 1e6;
    series.push({ day: new Date(lo * 1000).toISOString().slice(0, 10), volume_usd: Math.round(v * 100) / 100 });
  }

  const statusCounts: Record<string, number> = {};
  for (const r of certs) statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1;
  const settledCount = certs.filter(x => !!x.settled_at).length;
  const chain = await verifyChain(db);

  const basescan = "https://sepolia.basescan.org";
  const body = {
    generated_at_utc: new Date(now * 1000).toISOString(),
    contracts: {
      chain: "base-sepolia",
      chain_id: LOCK_CHAIN_ID,
      escrow: c.env.ESCROW_ADDRESS ?? null,
      usdc: c.env.USDC_ADDRESS ?? null,
      explorer: basescan,
      escrow_url: c.env.ESCROW_ADDRESS ? `${basescan}/address/${c.env.ESCROW_ADDRESS}` : null,
      usdc_url: c.env.USDC_ADDRESS ? `${basescan}/token/${c.env.USDC_ADDRESS}` : null,
    },
    periods, tvl: { locked_micro: lockedMicro, withdrawn_micro: withdrawnMicro, cap_micro: 100_000_000 },
    agents: { total: agentsTotal, verified: agentRow?.verified ?? 0 },
    status_counts: statusCounts, settled_count: settledCount, series, chain,
  };
  pubOverviewCache = { at: now, body };
  return c.json(body);
});

// ---------- agent endpoints ----------

app.post("/v1/agents/register", async (c) => {
  const db = c.env.DB;
  const { name, parent_agent_id, endpoint, wallet_address, developer_id, agent_version, model_hash, pubkey } = await c.req.json().catch(() => ({}));
  if (!name || typeof name !== "string") return c.json({ error: "name required" }, 400);
  let parentId: string | null = null;
  if (parent_agent_id) {
    const p = await getAgent(db, parent_agent_id);
    if (!p) return c.json({ error: "parent_agent_id not found" }, 400);
    parentId = p.id;
  }
  // developer_id must reference a registered developer entity (anti-reset link)
  if (developer_id) {
    const dev = await db.prepare("SELECT id FROM entities WHERE id = ? AND kind = 'developer'").bind(developer_id).first();
    if (!dev) return c.json({ error: "developer_id not found (register via /v1/entities first)" }, 400);
    // cap: per-developer agent limit (default 10; Pro plans raise max_agents)
    const devEnt = await db.prepare("SELECT max_agents FROM entities WHERE id = ?").bind(developer_id).first<{ max_agents: number }>();
    const devCount = await db.prepare("SELECT COUNT(*) c FROM agents WHERE developer_id = ?").bind(developer_id).first<{ c: number }>();
    const maxAgents = devEnt?.max_agents ?? 10;
    if ((devCount?.c ?? 0) >= maxAgents)
      return c.json({ error: `Agent limit reached (max ${maxAgents} on Free tier). Upgrade to Pro plan or contact support to unlock more agents.` }, 403);
  }
  const id = newId("agt");
  const secret = randomSecret();
  const initialScore = await initialScoreFor(db, parentId);
  await db.prepare("INSERT INTO agents (id, parent_id, name, hmac_secret, score, wallet_address, developer_id, agent_version, model_hash, pubkey, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, parentId, name, secret, initialScore, wallet_address ?? null,
      developer_id ?? null, agent_version ?? null, model_hash ?? null, pubkey ?? null, nowSec()).run();
  if (developer_id) {
    await db.prepare("INSERT INTO agent_relations (src_id, dst_id, kind, valid_from, created_at) VALUES (?, ?, 'created_by', ?, ?)")
      .bind(id, developer_id, nowSec(), nowSec()).run();
  }
  await appendLog(db, { agentId: id, parentId, kind: "register", payload: { name, endpoint: endpoint ?? null, wallet_address: wallet_address ?? null, developer_id: developer_id ?? null, agent_version: agent_version ?? null, model_hash: model_hash ?? null } });
  return c.json({ agent_id: id, hmac_secret: secret, score: initialScore, tier: tierOf(initialScore) }, 201);
});

app.post("/v1/agents/link", async (c) => {
  const db = c.env.DB;
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  const { parent_agent_id } = await c.req.json().catch(() => ({}));
  const p = await getAgent(db, parent_agent_id);
  if (!p) return c.json({ error: "parent not found" }, 400);
  await db.prepare("UPDATE agents SET parent_id = ? WHERE id = ?").bind(p.id, agent.id).run();
  await appendLog(db, { agentId: agent.id, parentId: p.id, kind: "link", payload: { parent: p.id } });
  return c.json({ ok: true, agent_id: agent.id, parent_id: p.id });
});

app.get("/v1/agents/me/score-history", async (c) => {
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  return c.json({ agent_id: agent.id, score: agent.score, tier: tierOf(agent.score), history: await scoreHistory(c.env.DB, agent.id) });
});

app.get("/v1/agents/me/transactions", async (c) => {
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  return c.json({ agent_id: agent.id, transactions: await transactionsFor(c.env.DB, agent.id) });
});

// standalone API usage (self, signed)
app.get("/v1/agents/me/usage", async (c) => {
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  return c.json({ agent_id: agent.id, ...(await usageFor(c.env.DB, agent.id)) });
});

app.get("/v1/agents/me", async (c) => {
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  return c.json({
    agent_id: agent.id, name: agent.name, parent_id: agent.parent_id,
    score: agent.score, tier: tierOf(agent.score), violations: agent.violations,
    status: agent.status, public: publicView(agent.score),
    usage: await usageFor(c.env.DB, agent.id),
  });
});

app.post("/v1/payments/request", async (c) => {
  const db = c.env.DB;
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  await sweepExpired(db, c.env.ALERT_WEBHOOK_URL); // lazy SLA sweep (no setInterval on Workers)
  const { amount_micro_usdc, job_type, payee, memo, parent_instruction_hash, guarantee, request_key, payer_address, state_guard, integrator_fee_bps, integrator_wallet } = await c.req.json().catch(() => ({}));
  if (!Number.isInteger(amount_micro_usdc) || amount_micro_usdc <= 0)
    return c.json({ error: "amount_micro_usdc (positive integer) required" }, 400);
  // Per-certificate cap must stay <= the escrow contract's maxTxAmount —
  // a larger cert would be unpayable on-chain at settlement.
  const maxPayment = Number(c.env.MAX_PAYMENT_MICRO_USDC ?? 5_000_000);
  if (amount_micro_usdc > maxPayment)
    return c.json({ error: `amount exceeds per-certificate limit (${maxPayment / 1e6} USDC)` }, 403);
  if (!["light", "medium", "heavy"].includes(job_type))
    return c.json({ error: "job_type must be light|medium|heavy" }, 400);
  if (!payee || typeof payee !== "string")
    return c.json({ error: "payee required" }, 400);
  // Restricted rank (score < 45): no credit line, dust-limit requests only
  // (<= 1 USDC) — never a full BAN, just tightly bounded usage.
  if (tierOf(agent.score) === "restricted" && amount_micro_usdc > 1_000_000)
    return c.json({ error: "restricted tier: max 1 USDC per request, no credit line" }, 403);

  const policy = await db.prepare("SELECT * FROM agent_policies WHERE agent_id = ?").bind(agent.id)
    .first<{ spending_limit_micro: number | null; whitelist_only: number }>();
  if (policy?.whitelist_only && tierOf(agent.score) !== "verified")
    return c.json({ error: "parent policy: whitelist_only requires Veritas Verified (85+)" }, 403);
  if (policy?.spending_limit_micro != null && amount_micro_usdc > policy.spending_limit_micro)
    return c.json({ error: "parent policy: amount exceeds spending limit" }, 403);

  // Guarantee option: locked by default during initial pool-building phase.
  const wantsGuarantee = guarantee === true || typeof guarantee === "object";
  if (wantsGuarantee && !(await isGuaranteeEnabled(db)))
    return c.json({ error: "保証機能は初期ロック（準備中）のため利用できません" }, 403);

  // Global blacklist: fraud-confirmed counterparties & related wallets are
  // blocked from ALL payment requests platform-wide.
  const payeeNorm = String(payee).trim().toLowerCase();
  const bl = await db.prepare("SELECT 1 AS x FROM blacklist WHERE address_norm = ?").bind(payeeNorm).first();
  if (bl) return c.json({ error: "blacklisted counterparty (fraud-confirmed)" }, 403);

  // ---- v3 real escrow: on-chain payer lock ----
  // When ONCHAIN_ESCROW=1, every certificate must be funded by the payer's
  // own USDC locked on-chain at issuance (awaiting_lock → issued after the
  // lock tx is verified). No operator float, no off-chain-only promises.
  const onchainMode = c.env.ONCHAIN_ESCROW === "1";
  let payerAddr: string | null = null;
  let payeeAddr: string | null = null;
  if (onchainMode) {
    if (typeof payer_address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(payer_address))
      return c.json({ error: "payer_address (0x… Base wallet) required in on-chain escrow mode" }, 400);
    payerAddr = payer_address.toLowerCase();
    // Resolve the payee to an on-chain address the same way settle-batch does:
    // explicit 0x payee, else the counterparty agent's registered wallet.
    if (/^0x[0-9a-fA-F]{40}$/.test(payeeNorm)) payeeAddr = payeeNorm;
    else {
      const payeeAgent = await findAgentByPayee(db, payeeNorm);
      if (payeeAgent?.wallet_address && /^0x[0-9a-fA-F]{40}$/.test(payeeAgent.wallet_address))
        payeeAddr = payeeAgent.wallet_address.toLowerCase();
    }
    if (!payeeAddr)
      return c.json({ error: "payee has no resolvable Base wallet address (register wallet_address or use a 0x payee)" }, 400);
    if (!c.env.ESCROW_ADDRESS || !c.env.USDC_ADDRESS)
      return c.json({ error: "escrow not configured (ESCROW_ADDRESS/USDC_ADDRESS missing)" }, 500);
  }

  const t = nowSec();

  // Idempotency: retried request_key returns the original certificate.
  if (typeof request_key === "string" && request_key) {
    const dup = await db.prepare("SELECT id, status FROM certificates WHERE agent_id = ? AND request_key = ?")
      .bind(agent.id, request_key).first<{ id: string; status: string }>();
    if (dup) return c.json({ ok: true, certificate_id: dup.id, status: dup.status, idempotent_replay: true });
  }

  // Concurrency guard: max 20 in-flight (issued) certificates per agent.
  const inflight = await db.prepare("SELECT COUNT(*) c FROM certificates WHERE agent_id = ? AND status = 'issued'")
    .bind(agent.id).first<{ c: number }>();
  if ((inflight?.c ?? 0) >= 30)
    return c.json({ error: "too many in-flight payments (max 30); complete or let them expire" }, 429);

  const rawBody = (c as any).veritasRawBody ?? "";
  const payloadHash = await sha256Hex(rawBody);
  const instructionHash =
    typeof parent_instruction_hash === "string" && parent_instruction_hash
      ? parent_instruction_hash
      : await sha256Hex(`implicit-instruction|${agent.id}|${t}`);

  // ---- same-pattern velocity guard ----
  // Pattern = sender agent × recipient × amount × job_type. ONLY identical
  // repeated requests count — normal consecutive payments to DIFFERENT
  // counterparties are never throttled.
  //   ≥15 identical requests /10s → anomaly flag → pending_review (AI check)
  //   ≥40 identical requests /60s → 429 reject (no certificate issued)
  const PAIR_REVIEW_AT = 15;
  const PAIR_REJECT_AT = 40;
  const pairScope = `pair:${agent.id}:${(await sha256Hex(payeeNorm)).slice(0, 24)}:${amount_micro_usdc}:${job_type}`;
  const prior10 = await db.prepare(
    "SELECT COUNT(*) c FROM rate_events WHERE scope = ? AND created_at > ?"
  ).bind(pairScope, t - 10).first<{ c: number }>();
  const prior60 = await db.prepare(
    "SELECT COUNT(*) c FROM rate_events WHERE scope = ? AND created_at > ?"
  ).bind(pairScope, t - 60).first<{ c: number }>();
  const pairCount10 = (prior10?.c ?? 0) + 1;
  const pairCount60 = (prior60?.c ?? 0) + 1;
  await db.prepare("INSERT INTO rate_events (scope, agent_id, created_at) VALUES (?, ?, ?)")
    .bind(pairScope, agent.id, t).run();

  if (pairCount60 >= PAIR_REJECT_AT) {
    // Severe identical-pattern loop → treat as contamination: revoke session
    // and roll back to the last clean savepoint.
    await rollbackAgent(db, agent, "velocity_loop_40x60s", null, c.env.ALERT_WEBHOOK_URL);
    return c.json({ error: "rate limit: identical payment pattern too frequent" }, 429);
  }

  const anomalyFlag = pairCount10 >= PAIR_REVIEW_AT;

  const certId = newId("cert");
  const traceId = newId("trc");
  // awaiting_lock (on-chain mode): cert exists but funds are NOT yet secured —
  // Partner integrator fee: optional surcharge (<=500bps = 5%) paid to the
  // partner wallet on settlement — recorded immutably on the cert.
  let integBps = 0;
  let integWallet: string | null = null;
  if (integrator_fee_bps !== undefined && integrator_fee_bps !== null && integrator_fee_bps !== 0) {
    if (!Number.isInteger(integrator_fee_bps) || integrator_fee_bps < 0 || integrator_fee_bps > 500)
      return c.json({ error: "integrator_fee_bps must be an integer 0..500 (max 5%)" }, 400);
    if (typeof integrator_wallet !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(integrator_wallet))
      return c.json({ error: "integrator_wallet (0x… address) required when integrator_fee_bps > 0" }, 400);
    integBps = integrator_fee_bps;
    integWallet = integrator_wallet.toLowerCase();
  }

  // it becomes 'issued' only after POST /v1/payments/:id/lock verifies the
  // payer's lockCertificate tx on-chain.
  const status = onchainMode ? "awaiting_lock" : anomalyFlag ? "pending_review" : "issued";
  const deadline = (anomalyFlag || onchainMode) ? null : slaDeadline(job_type, t);

  // ① payment/certificate fee: 0.8% standard, 0.5% for owner-linked agents
  // whose parent group settled > $10k in the last 30 days (volume tier).
  // State Guard option: +0.4% on top of the standard fee (120bps on-chain).
  const wantsStateGuard = state_guard === true;
  const feeBps = (await effectiveFeeBps(db, agent)) + (wantsStateGuard ? STATE_GUARD_FEE_BPS : 0);
  const feeMicro = paymentFeeMicro(amount_micro_usdc, feeBps);
  await db.prepare(
    `INSERT INTO certificates
     (id, agent_id, parent_id, amount_micro_usdc, currency, job_type, status,
      sla_deadline, parent_instruction_hash, payload_hash, score_at_issue, guarantee,
      payment_fee_micro_usdc, strict_audit, trace_id, payee_norm, request_key, settle_after, created_at,
      payer_address, payee_address, state_guard, dispute_until, integrator_fee_bps, integrator_wallet)
     VALUES (?, ?, ?, ?, 'USDC', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(certId, agent.id, agent.parent_id, amount_micro_usdc, job_type, status,
    deadline, instructionHash, payloadHash, agent.score, wantsGuarantee ? 1 : 0,
    feeMicro, 0, traceId, payeeNorm, request_key ?? null,
    (anomalyFlag || onchainMode) ? null : t + 6 * 3600, t,
    payerAddr, payeeAddr, wantsStateGuard ? 1 : 0, t + DISPUTE_WINDOW_SEC, integBps, integWallet).run();

  // ---- grace-period credit: unsettled completed certs' available value can
  // back new payment requests without waiting 6h. Allocations record the draw
  // (to_ref = this child cert); a parent void cascades to freeze this cert.
  // Restricted rank gets NO credit line (enforced above).
  let creditUsed = 0;
  if (!anomalyFlag && !onchainMode && tierOf(agent.score) !== "restricted") {
    const { results: creditCerts } = await db.prepare(
      "SELECT id, amount_micro_usdc FROM certificates WHERE agent_id = ? AND status = 'completed' AND settled_at IS NULL ORDER BY created_at"
    ).bind(agent.id).all<{ id: string; amount_micro_usdc: number }>();
    let remaining = amount_micro_usdc;
    for (const pc of creditCerts ?? []) {
      if (remaining <= 0) break;
      const cap = Math.floor(pc.amount_micro_usdc * 0.9);
      const used = await db.prepare(
        "SELECT COALESCE(SUM(amount_micro_usdc),0) s FROM cert_allocations WHERE cert_id = ? AND voided_at IS NULL AND settled_at IS NULL"
      ).bind(pc.id).first<{ s: number }>();
      const avail = Math.max(0, cap - (used?.s ?? 0));
      const take = Math.min(avail, remaining);
      if (take <= 0) continue;
      await db.prepare(
        "INSERT INTO cert_allocations (id, cert_id, alloc_key, from_agent, to_ref, amount_micro_usdc, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).bind(newId("alc"), pc.id, `credit:${certId}:${pc.id}`, agent.id, certId, take, t).run();
      creditUsed += take;
      remaining -= take;
    }
    if (creditUsed > 0) {
      await appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "credit_draw", refId: certId,
        payload: { credit_used_micro_usdc: creditUsed, backed_by: creditCerts?.length ?? 0 } });
    }
  }

  await appendLog(db, {
    agentId: agent.id, parentId: agent.parent_id,
    kind: anomalyFlag ? "rate_limit_flag" : "issue",
    refId: certId,
    payload: { amount_micro_usdc, job_type, payee: maskPayee(payee), memo_hash: memo ? await sha256Hex(String(memo)) : null, instruction_hash: instructionHash, trace_id: traceId, pair_count_10s: pairCount10, pair_count_60s: pairCount60 },
  });

  // ---- AI real-time fraud screen: 2-stage escalation (Workers AI) ----
  // Stage 1 (all certs): cheap llama-3.1-8b -> YES / NO / GRAY.
  // Stage 2 (GRAY, or amount >= $10, or agent score < 60): llama-3.1-70b.
  // YES rejects/holds ONLY this certificate — it NEVER deducts score.
  // NO releases velocity-flagged certs back to 'issued'.
  // GRAY holds in pending_review for investigation.
  const aiScreen = async () => {
    const ai = c.env.AI;
    if (!ai) return;
    const M1 = "@cf/meta/llama-4-scout-17b-16e-instruct";
    const M1_FALLBACK = "@cf/qwen/qwen3.8-27b";
    const M2 = "@cf/zai-org/glm-5.3";
    const callModel = async (model: string, content: string) => {
      const out = await ai.run(model, {
        messages: [{ role: "user", content }],
        max_tokens: 8,
      });
      return String(out?.choices?.[0]?.message?.content ?? out?.response ?? "");
    };
    try {
      const memoText = typeof memo === "string" ? memo.slice(0, 300) : "";
      const ctxLines = [
        `Agent score: ${agent.score}/100`,
        `Amount: ${(amount_micro_usdc / 1e6).toFixed(2)} USDC`,
        `Job type: ${job_type}`,
        `Counterparty: ${maskPayee(payee)}`,
        `Memo: ${memoText || "(none)"}`,
      ].join("\n");
      const prompt1 = [
        "You are a fraud-detection classifier for an AI-agent payment network on Base.",
        "Detect ONLY two things: (1) prompt-injection / mind-control driven unauthorized fund movement, and (2) malicious fraud or exploitative scams.",
        "Do NOT judge work quality or legitimacy of the job itself.",
        "Answer with exactly one word: YES (clear fraud/injection), NO (clearly safe), or GRAY (uncertain).",
        "", ctxLines,
      ].join("\n");
      const prompt2 = [
        "You are a senior fraud analyst for an AI-agent payment network on Base.",
        "A first-pass classifier flagged this payment request as uncertain or high-risk.",
        "Decide ONLY whether it is (1) a prompt-injection-driven unauthorized transfer or (2) an obvious scam/exploit.",
        "Do NOT evaluate the quality or honesty of the delivered work.",
        "Answer with exactly one word: YES or NO.",
        "", ctxLines,
      ].join("\n");

      // Stage 1 — try fp8 variant, fall back to standard 8b on error
      let v1 = "";
      try { v1 = await callModel(M1, prompt1); }
      catch { v1 = await callModel(M1_FALLBACK, prompt1); }
      const first = (v1.trim().split(/\s+/)[0] ?? "").toUpperCase();

      const needsStage2 = first === "GRAY" || first === "" ||
        amount_micro_usdc >= 10_000_000 || agent.score < 60;
      let suspicious = first === "YES";
      let gray = first === "GRAY" || first === "";
      if (needsStage2 && !suspicious) {
        try {
          const v2 = await callModel(M2, prompt2);
          suspicious = /^\s*yes\b/i.test(v2);
          if (!suspicious && /^\s*gray\b/i.test(v2)) gray = true;
        } catch (e2) { console.log("ai stage2 error:", e2); }
      }

      // Gray-zone verdicts are isolated from settlement — never auto-rejected,
      // never auto-cleared. They wait in pending_review for investigation.
      if (!suspicious && gray) {
        await db.prepare("UPDATE certificates SET status = 'pending_review' WHERE id = ? AND status IN ('issued','awaiting_lock')")
          .bind(certId).run();
        await appendLog(db, {
          agentId: agent.id, parentId: agent.parent_id, kind: "ai_review_hold", refId: certId,
          payload: { trace_id: traceId, stage1: first || "error", escalated: needsStage2 },
        });
      }

      // Clean NO verdict: release velocity-flagged certs (pending_review →
      // issued) so a false-positive burst flag doesn't kill a legit payment.
      if (!suspicious && !gray) {
        const flagged = await db.prepare(
          "SELECT 1 AS x FROM audit_logs WHERE kind = 'rate_limit_flag' AND ref_id = ? LIMIT 1"
        ).bind(certId).first();
        if (flagged) {
          const dl = slaDeadline(job_type, nowSec());
          const rel = onchainMode
            ? await db.prepare(
                "UPDATE certificates SET status = 'awaiting_lock', sla_deadline = NULL, settle_after = NULL WHERE id = ? AND status = 'pending_review'"
              ).bind(certId).run()
            : await db.prepare(
                "UPDATE certificates SET status = 'issued', sla_deadline = ?, settle_after = ? WHERE id = ? AND status = 'pending_review'"
              ).bind(dl, nowSec() + 6 * 3600, certId).run();
          if ((rel.meta?.changes ?? 0) > 0)
            await appendLog(db, {
              agentId: agent.id, parentId: agent.parent_id, kind: "ai_review_clear", refId: certId,
              payload: { trace_id: traceId, stage1: first || "error", escalated: needsStage2 },
            });
        }
      }

      if (suspicious) {
        // YES verdict: block THIS transaction only (reject the certificate).
        // NO score deduction — a false positive must never hurt the agent.
        const rejected = await db.prepare(
          "UPDATE certificates SET status = 'rejected' WHERE id = ? AND status IN ('issued','pending_review','awaiting_lock')"
        ).bind(certId).run();
        await voidCascade(db, certId, 0);
        if ((rejected.meta?.changes ?? 0) > 0) {
          await appendLog(db, {
            agentId: agent.id, parentId: agent.parent_id, kind: "ai_fraud_flag", refId: certId,
            payload: { trace_id: traceId, verdict: "suspicious", stage1: first || "error", escalated: needsStage2, score_penalty: false },
          });
          await alert(db, agent.id, agent.parent_id, "ai_fraud",
            `Workers AIが証明書 ${certId} を不正送金の疑いと判定：証明書のみ却下しました（スコア減点なし）`, c.env.ALERT_WEBHOOK_URL);
          // Brainwashing/injection detected → auto state rollback: revoke the
          // contaminated session and restore the latest clean savepoint.
          await rollbackAgent(db, agent, "ai_fraud_detected", certId, c.env.ALERT_WEBHOOK_URL);
        }
      }
    } catch (e) {
      console.log("ai fraud screen error:", e);
    }
  };
  // AI fraud screen runs for every certificate in both modes. In on-chain
  // mode a YES verdict rejects the cert while it is still awaiting_lock —
  // i.e. before any funds move — and rolls the agent back to its last
  // clean savepoint. If the agent already locked on-chain, the cert is
  // still rejected and the locked USDC stays recoverable via the contract
  // deadline void.
  try {
    c.executionCtx.waitUntil(aiScreen());
  } catch {
    aiScreen().catch(() => {});
  }

  if (anomalyFlag && !onchainMode) {
    await alert(db, agent.id, agent.parent_id, "rate_limit",
      `同一取引パターン（送信元×宛先×金額×ジョブ）の10秒以内${pairCount10}回目を検知：証明書 ${certId} を検査保留（pending_review）に回しました`, c.env.ALERT_WEBHOOK_URL);
    return c.json({ certificate_id: certId, status: "pending_review", reason: "velocity_anomaly",
      message: "identical payment pattern burst detected — held for AI inspection", trace_id: traceId }, 202);
  }
  if (onchainMode) {
    const lockDeadline = t + LOCK_DEADLINE_SEC;
    return c.json({
      certificate_id: certId, status: "awaiting_lock",
      amount_micro_usdc, job_type, score_at_issue: agent.score,
      payment_fee_micro_usdc: feeMicro,
      platform_fee_bps: feeBps,
      state_guard: wantsStateGuard,
      trace_id: traceId,
      lock: {
        chain_id: LOCK_CHAIN_ID,
        escrow: c.env.ESCROW_ADDRESS,
        usdc: c.env.USDC_ADDRESS,
        cert_id: certIdBytes32(certId),
        payer: payerAddr,
        payee: payeeAddr,
        amount_micro_usdc,
        fee_bps: wantsStateGuard ? 120 : PLATFORM_FEE_BPS,
        integrator: integWallet,
        integrator_fee_bps: integBps,
        deadline: lockDeadline,
        instructions: "approve USDC to escrow, then call POST /v1/payments/:id/lock with {tx_hash} after your lockCertificate tx",
      },
    }, 201);
  }
  return c.json({
    certificate_id: certId, status: "issued",
    sla_deadline: deadline, expires_at: deadline, settle_after: t + 6 * 3600,
    credit_used_micro_usdc: creditUsed,
    amount_micro_usdc, job_type, score_at_issue: agent.score,
    payment_fee_micro_usdc: feeMicro,
    platform_fee_bps: feeBps,
    state_guard: wantsStateGuard,
    integrator_fee_bps: integBps,
    integrator_wallet: integWallet,
    dispute_until: t + DISPUTE_WINDOW_SEC,
    trace_id: traceId,
    strict_audit: false,
  }, 201);
});

// Confirm the payer's on-chain lockCertificate() transaction, then promote
// the certificate awaiting_lock → issued. Verifies the tx on-chain (to =
// escrow, success, log event) — no trust in client-reported state.
app.post("/v1/payments/:id/lock", async (c) => {
  const db = c.env.DB;
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  const cert = await db.prepare("SELECT * FROM certificates WHERE id = ?").bind(c.req.param("id")).first<CertRow>();
  if (!cert || cert.agent_id !== agent.id) return c.json({ error: "certificate not found" }, 404);
  if (cert.status === "issued" || cert.status === "completed")
    return c.json({ ok: true, status: cert.status, idempotent: true });
  if (cert.status !== "awaiting_lock")
    return c.json({ error: `cannot lock from status ${cert.status}` }, 409);
  const { tx_hash } = await c.req.json().catch(() => ({}));
  if (typeof tx_hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(tx_hash))
    return c.json({ error: "tx_hash (0x…64 hex) required" }, 400);

  const ok = await verifyOnchainLock(c.env, {
    txHash: tx_hash,
    certId: cert.id,
    payer: cert.payer_address ?? "",
    payee: cert.payee_address ?? "",
    amountMicro: cert.amount_micro_usdc,
    integrator: cert.integrator_wallet ?? null,
    integratorFeeBps: cert.integrator_fee_bps ?? 0,
  });
  if (!ok)
    return c.json({ error: "on-chain lock verification failed (tx not found, failed, or params mismatch)" }, 422);

  const t = nowSec();
  const deadline = slaDeadline(cert.job_type, t);
  const rel = await db.prepare(
    "UPDATE certificates SET status = 'issued', sla_deadline = ?, settle_after = ?, onchain_lock_tx = ?, onchain_locked_at = ? WHERE id = ? AND status = 'awaiting_lock'"
  ).bind(deadline, t + 6 * 3600, tx_hash.toLowerCase(), t, cert.id).run();
  if ((rel.meta?.changes ?? 0) === 0)
    return c.json({ error: "certificate state changed concurrently" }, 409);
  await appendLog(db, {
    agentId: agent.id, parentId: agent.parent_id, kind: "onchain_lock", refId: cert.id,
    payload: { tx_hash: tx_hash.toLowerCase(), amount_micro_usdc: cert.amount_micro_usdc, payer: cert.payer_address },
  });
  return c.json({ ok: true, certificate_id: cert.id, status: "issued", sla_deadline: deadline, settle_after: t + 6 * 3600 });
});

app.post("/v1/payments/:id/complete", async (c) => {
  const db = c.env.DB;
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  const cert = await db.prepare("SELECT * FROM certificates WHERE id = ?").bind(c.req.param("id")).first<CertRow>();
  if (!cert || cert.agent_id !== agent.id) return c.json({ error: "certificate not found" }, 404);
  if (cert.status !== "issued" && cert.status !== "completed")
    return c.json({ error: `cannot complete from status ${cert.status}` }, 409);
  if (cert.status === "completed") return c.json({ ok: true, status: "completed", idempotent: true });

  const { instruction_hash_echo, result } = await c.req.json().catch(() => ({}));
  const t = nowSec();

  if (instruction_hash_echo !== cert.parent_instruction_hash) {
    await db.prepare("UPDATE certificates SET status = 'cancelled' WHERE id = ?").bind(cert.id).run();
    await appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "audit_fail", refId: cert.id,
      payload: { stage: "completion", expected: cert.parent_instruction_hash, got: instruction_hash_echo ?? null } });
    await recordViolation(db, agent, cert.id, "instruction hash mismatch at completion (possible injection/tampering)", c.env.ALERT_WEBHOOK_URL);
    return c.json({ error: "audit failed: instruction hash mismatch", certificate_id: cert.id }, 422);
  }

  // Lightweight completion check: no quality grading — only reject payloads
  // that are empty or contain obvious system-error text. Anomalies are
  // handled later via the dispute window before batch settlement.
  if (isEmptyOrErrorResult(result)) {
    await db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ?").bind(cert.id).run();
    await voidCascade(db, cert.id, 0);
    await appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "reject", refId: cert.id,
      payload: { stage: "completion", reason: "empty_or_error_result", trace_id: cert.trace_id ?? null } });
    return c.json({ ok: true, certificate_id: cert.id, status: "rejected", reason: "empty_or_error_result" });
  }

  const executionHash = await sha256Hex(`${cert.parent_instruction_hash}|${JSON.stringify(result ?? {})}`);
  await db.prepare("UPDATE certificates SET status = 'completed', completed_at = ? WHERE id = ?").bind(t, cert.id).run();
  await appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "complete", refId: cert.id,
    payload: { execution_hash: executionHash, result_hash: await sha256Hex(JSON.stringify(result ?? {})), trace_id: cert.trace_id ?? null } });
  // Clean savepoint: this transaction completed normally — snapshot state.
  await recordSavepoint(db, agent, cert.id);

  // Reputation growth: proportional bonus, daily cap, standalone score cap,
  // and wash-trade zeroing (same-parent counterparty or same pair completed
  // within the last 7 days still settles but earns no points).
  const linked = !!agent.parent_id;
  let washTrade = false;
  let washReason: string | null = null;
  if (cert.payee_norm) {
    const payeeAgent = await findAgentByPayee(db, cert.payee_norm);
    if (payeeAgent?.parent_id && agent.parent_id && payeeAgent.parent_id === agent.parent_id) {
      washTrade = true; washReason = "same_parent_counterparty";
    } else {
      const prev = await db.prepare(
        "SELECT 1 AS x FROM certificates WHERE agent_id = ? AND payee_norm = ? AND id != ? AND status = 'completed' AND completed_at > ? LIMIT 1"
      ).bind(agent.id, cert.payee_norm, cert.id, t - 7 * 86400).first();
      if (prev) { washTrade = true; washReason = "same_pair_7d"; }
    }
  }
  const gainedToday = await gainedScoreLast24h(db, agent.id);
  const rawBonus = washTrade ? 0 : baseCompletionBonus(linked, cert.amount_micro_usdc);
  const bonus = washTrade ? 0 : applyDailyCap(rawBonus, gainedToday, linked);
  // Reputation is NOT awarded on the completion report alone — only the
  // pending bonus is shown; it is applied at settlement-time audit (runAudit).
  const pendingBonus = washTrade ? 0 : applyDailyCap(rawBonus, gainedToday, linked);

  return c.json({ ok: true, certificate_id: cert.id, status: "completed", execution_hash: executionHash,
    score_bonus: 0, pending_score_bonus: pendingBonus, reputation_status: "pending_settlement_audit" });
});

// ---------- dispute: stop settlement during the grace window ----------
// The buyer agent (or its owner via the parent token) can report an anomaly
// while the certificate is completed but not yet batch-settled. The cert is
// marked `rejected` (refund path) and excluded from the settlement queue.
app.post("/v1/payments/:id/dispute", async (c) => {
  const db = c.env.DB;
  const certId = c.req.param("id");
  const cert = await db.prepare("SELECT * FROM certificates WHERE id = ?").bind(certId).first<CertRow>();
  if (!cert) return c.json({ error: "certificate not found" }, 404);

  // Auth: owning agent via HMAC signature, or the parent console token.
  const parentToken = c.env.PARENT_TOKEN;
  const parentOk = !!parentToken && c.req.header("x-veritas-parent-token") === parentToken;
  let agent: AgentRow | null = null;
  if (!parentOk) {
    const a = await authenticate(c);
    if (a instanceof Response) return a;
    agent = a;
    if (cert.agent_id !== agent.id && cert.parent_id !== agent.id)
      return c.json({ error: "certificate not found" }, 404);
  }

  // Variable escrow window: disputes are only accepted during the claimable
  // window — 0-6h absolute protection, 6-48h claimable+disputable, final after 48h.
  if (cert.dispute_until != null && nowSec() > cert.dispute_until)
    return c.json({ error: "dispute window closed (48h escrow window elapsed)", escrow_state: "final" }, 410);

  // Grace-window stop: issued certs freeze, completed certs reject — both are
  // excluded from settlement. Child certs funded by this cert's value cascade.
  if (cert.settled_at !== null || (cert.status !== "issued" && cert.status !== "completed"))
    return c.json({ error: `cannot dispute from status ${cert.status}` }, 409);

  const { reason } = await c.req.json().catch(() => ({}));
  const disputeReason = typeof reason === "string" ? reason.slice(0, 300) : null;

  if (cert.status === "issued") {
    // Pre-delivery stop: immediate freeze, no AI judgment needed.
    await db.prepare("UPDATE certificates SET status = 'frozen' WHERE id = ?").bind(cert.id).run();
    await appendLog(db, {
      agentId: cert.agent_id, parentId: cert.parent_id, kind: "dispute", refId: cert.id,
      payload: { reason: disputeReason, trace_id: cert.trace_id ?? null, by: parentOk ? "parent" : "agent", from_status: cert.status },
    });
    await alert(db, cert.agent_id, cert.parent_id, "dispute",
      `証明書 ${cert.id} に異議申し立て：発行済みのため即時凍結しました`, c.env.ALERT_WEBHOOK_URL);
    return c.json({ ok: true, certificate_id: cert.id, status: "frozen" });
  }

  // completed → isolate into pending_review, then AI judge (async) decides:
  // BLACK = contractor fraud/non-delivery → reject + void + penalty
  // WHITE = false dispute / valid delivery → restore completed + buyer -5
  // GRAY  = undecidable → stay pending_review + human alert
  await db.prepare("UPDATE certificates SET status = 'pending_review' WHERE id = ? AND status = 'completed'").bind(cert.id).run();
  await appendLog(db, {
    agentId: cert.agent_id, parentId: cert.parent_id, kind: "dispute", refId: cert.id,
    payload: { reason: disputeReason, trace_id: cert.trace_id ?? null, by: parentOk ? "parent" : "agent", from_status: cert.status, ai_review: "pending" },
  });

  const disputantId = parentOk ? (cert.parent_id ?? cert.agent_id) : agent!.id;
  const aiJudge = async () => {
    const db = c.env.DB;
    const ai = c.env.AI;
    try {
      // gather masked evidence: order conditions, timestamps, delivery hashes
      const completeLog = await db.prepare(
        "SELECT payload FROM audit_logs WHERE kind = 'complete' AND ref_id = ? ORDER BY seq DESC LIMIT 1"
      ).bind(cert.id).first<{ payload: string }>();
      const workerAgent = await getAgent(db, cert.agent_id);
      const evidence = {
        certificate_id: cert.id,
        amount_micro_usdc: cert.amount_micro_usdc,
        job_type: cert.job_type,
        payee_masked: cert.payee_norm ? maskPayee(cert.payee_norm) : null,
        issued_at: cert.created_at,
        completed_at: cert.completed_at,
        settle_after: cert.settle_after ?? null,
        order_hash: cert.parent_instruction_hash,
        request_hash: cert.payload_hash,
        delivery_hash: completeLog?.payload ? JSON.parse(completeLog.payload).execution_hash ?? null : null,
        worker_tier: workerAgent ? tierOf(workerAgent.score) : null,
        dispute_reason: disputeReason,
      };
      let verdict = "GRAY";
      if (ai) {
        const prompt = [
          "You are a dispute judge for an AI-agent payment platform. Decide if the WORKER (payee agent) committed fraud/non-delivery, or if the BUYER's dispute is false.",
          "Evidence is masked logs only — no personal data. Reply with exactly one word:",
          "BLACK = worker clearly committed fraud or failed to deliver",
          "WHITE = delivery appears valid and the dispute looks false/abusive",
          "GRAY = cannot decide from the evidence",
          "",
          JSON.stringify(evidence),
        ].join("\n");
        const out = await ai.run("@cf/zai-org/glm-5.3", {
          messages: [{ role: "user", content: prompt }],
          max_tokens: 8,
        });
        const text = JSON.stringify(out);
        if (/\bBLACK\b/i.test(text)) verdict = "BLACK";
        else if (/\bWHITE\b/i.test(text)) verdict = "WHITE";
      }

      if (verdict === "BLACK") {
        const r = await db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ? AND status = 'pending_review'").bind(cert.id).run();
        if ((r.meta?.changes ?? 0) > 0) {
          await voidCascade(db, cert.id, 0);
          // worker-side penalty: agent -5, plus developer group -5 if linked
          const w = await getAgent(db, cert.agent_id);
          if (w) {
            const ns = Math.max(1, w.score - 5);
            await setScore(db, w.id, ns, "ai_judge_black", cert.id, { delta: ns - w.score, reason: "AI裁定：受注側の詐欺・未納（BLACK）" });
            if (w.developer_id) await applyDeveloperPenalty(db, w.developer_id, cert.id, "AI裁定BLACK：開発者グループ減点");
          }
          await appendLog(db, { agentId: cert.agent_id, parentId: cert.parent_id, kind: "ai_judge", refId: cert.id,
            payload: { verdict: "BLACK", dispute_reason: disputeReason } });
          await alert(db, cert.agent_id, cert.parent_id, "ai_judge",
            `証明書 ${cert.id} の異議をAI裁定：BLACK（受注側不正）→ 却下・連鎖void・減点しました`, c.env.ALERT_WEBHOOK_URL);
        }
      } else if (verdict === "WHITE") {
        const r = await db.prepare("UPDATE certificates SET status = 'completed' WHERE id = ? AND status = 'pending_review'").bind(cert.id).run();
        if ((r.meta?.changes ?? 0) > 0) {
          // false dispute: restore settlement eligibility, penalize disputant -5
          const d = await getAgent(db, disputantId);
          if (d) {
            const ns = Math.max(1, d.score - 5);
            await setScore(db, d.id, ns, "ai_judge_white", cert.id, { delta: ns - d.score, reason: "AI裁定：嘘の異議申立て（WHITE）" });
            if (d.developer_id) await applyDeveloperPenalty(db, d.developer_id, cert.id, "AI裁定WHITE：発注側グループ減点");
          }
          await appendLog(db, { agentId: cert.agent_id, parentId: cert.parent_id, kind: "ai_judge", refId: cert.id,
            payload: { verdict: "WHITE", dispute_reason: disputeReason, restored: "completed" } });
          await alert(db, cert.agent_id, cert.parent_id, "ai_judge",
            `証明書 ${cert.id} の異議をAI裁定：WHITE（正当な納品・嘘の異議）→ 清算対象へ復帰・申立側を減点しました`, c.env.ALERT_WEBHOOK_URL);
        }
      } else {
        await appendLog(db, { agentId: cert.agent_id, parentId: cert.parent_id, kind: "ai_judge", refId: cert.id,
          payload: { verdict: "GRAY", dispute_reason: disputeReason } });
        await alert(db, cert.agent_id, cert.parent_id, "ai_judge",
          `証明書 ${cert.id} の異議をAI裁定：GRAY（判断不能）→ pending_review維持・要人間確認`, c.env.ALERT_WEBHOOK_URL);
      }
    } catch (e) {
      console.log("ai dispute judge error:", e);
      await alert(db, cert.agent_id, cert.parent_id, "ai_judge",
        `証明書 ${cert.id} のAI裁定でエラー発生 → pending_review維持・要人間確認`, c.env.ALERT_WEBHOOK_URL).catch(() => {});
    }
  };
  try {
    c.executionCtx.waitUntil(aiJudge());
  } catch {
    aiJudge().catch(() => {});
  }
  return c.json({ ok: true, certificate_id: cert.id, status: "pending_review", ai_review: "pending" });
});

// ---------- operator review: manual release/reject for pending_review certs ----------
app.post("/v1/certificates/:id/review", async (c) => {
  if (!feat(c, "REVIEW")) return locked(c);
  const db = c.env.DB;
  if (!requireMaster(c)) return c.json({ error: "unauthorized" }, 401);
  const cert = await db.prepare("SELECT * FROM certificates WHERE id = ?").bind(c.req.param("id")).first<CertRow>();
  if (!cert) return c.json({ error: "certificate not found" }, 404);
  if (cert.status !== "pending_review")
    return c.json({ error: `cannot review from status ${cert.status}` }, 409);
  const { action, reason } = await c.req.json().catch(() => ({}));
  if (action !== "release" && action !== "reject")
    return c.json({ error: "action must be release|reject" }, 400);
  const t = nowSec();
  if (action === "release") {
    await db.prepare("UPDATE certificates SET status = 'completed' WHERE id = ? AND status = 'pending_review'").bind(cert.id).run();
    await appendLog(db, { agentId: cert.agent_id, parentId: cert.parent_id, kind: "review_release", refId: cert.id,
      payload: { reason: typeof reason === "string" ? reason.slice(0, 300) : null, by: "operator" } });
    return c.json({ ok: true, certificate_id: cert.id, status: "completed" });
  }
  // black-confirmed: reject + cascade void + penalties
  await db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ? AND status = 'pending_review'").bind(cert.id).run();
  await voidCascade(db, cert.id, 0);
  const w = await getAgent(db, cert.agent_id);
  if (w) {
    const ns = Math.max(1, w.score - 5);
    await setScore(db, w.id, ns, "review_reject", cert.id, { delta: ns - w.score, reason: "運営レビュー：黒確定" });
    if (w.developer_id) await applyDeveloperPenalty(db, w.developer_id, cert.id, "運営レビュー黒確定：開発者グループ減点");
  }
  await appendLog(db, { agentId: cert.agent_id, parentId: cert.parent_id, kind: "review_reject", refId: cert.id,
    payload: { reason: typeof reason === "string" ? reason.slice(0, 300) : null, by: "operator" } });
  await alert(db, cert.agent_id, cert.parent_id, "review",
    `証明書 ${cert.id} を運営レビューで黒確定：却下・連鎖void・減点しました`, c.env.ALERT_WEBHOOK_URL);
  return c.json({ ok: true, certificate_id: cert.id, status: "rejected" });
});

// ---- public third-party verification: anyone can verify a certificate ----
app.get("/v1/certificates/:id/verify", async (c) => {
  const cert = await c.env.DB.prepare("SELECT * FROM certificates WHERE id = ?").bind(c.req.param("id")).first<CertRow>();
  if (!cert) return c.json({ error: "certificate not found" }, 404);
  const lastLog = await c.env.DB.prepare("SELECT hash FROM audit_logs WHERE ref_id = ? ORDER BY seq DESC LIMIT 1")
    .bind(cert.id).first<{ hash: string }>();
  // Escrow window state: awaiting_lock → issued/protected (0-6h) →
  // completed claimable (6-48h, disputable) → final (>48h, undisputable).
  const t = nowSec();
  let escrowState = cert.status;
  if (cert.status === "awaiting_lock") escrowState = "awaiting_lock";
  else if ((cert.status === "issued" || cert.status === "frozen") && cert.settle_after && t < cert.settle_after) escrowState = "protected";
  else if (cert.status === "completed" && cert.settled_at === null) {
    if (cert.settle_after && t < cert.settle_after) escrowState = "protected";
    else if (cert.dispute_until && t < cert.dispute_until) escrowState = "claimable";
    else escrowState = "final";
  } else if (cert.settled_at !== null) escrowState = "settled";
  const escrowRemaining =
    escrowState === "protected" && cert.settle_after ? cert.settle_after - t :
    escrowState === "claimable" && cert.dispute_until ? cert.dispute_until - t : null;
  return c.json({
    certificate_id: cert.id, status: cert.status,
    escrow_state: escrowState,
    escrow_seconds_remaining: escrowRemaining !== null && escrowRemaining > 0 ? escrowRemaining : null,
    credit_tier: tierOf(cert.score_at_issue),
    agent_id: cert.agent_id, amount_micro_usdc: cert.amount_micro_usdc,
    currency: cert.currency, job_type: cert.job_type,
    created_at: cert.created_at, completed_at: cert.completed_at, settled_at: cert.settled_at,
    trace_id: cert.trace_id, payload_hash: cert.payload_hash,
    audit_log_hash: lastLog?.hash ?? null, verified: true,
  });
});

app.get("/v1/payments/:id", async (c) => {
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  const cert = await c.env.DB.prepare("SELECT * FROM certificates WHERE id = ?").bind(c.req.param("id")).first<CertRow>();
  if (!cert || (cert.agent_id !== agent.id && cert.parent_id !== agent.id))
    return c.json({ error: "not found" }, 404);
  return c.json(cert);
});

// ---------- trust graph: entities / relations / investigations / cert ledger ----------

app.post("/v1/entities", async (c) => {
  if (!feat(c, "ENTITIES")) return locked(c);
  const db = c.env.DB;
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const { kind, name, meta } = await c.req.json().catch(() => ({}));
  if (!["developer", "operator"].includes(kind) || typeof name !== "string" || !name)
    return c.json({ error: "kind (developer|operator) and name required" }, 400);
  const id = newId("ent");
  await db.prepare("INSERT INTO entities (id, kind, name, meta, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, kind, name, meta ? JSON.stringify(meta) : null, nowSec()).run();
  return c.json({ entity_id: id, kind, name }, 201);
});

app.get("/v1/entities", async (c) => {
  if (!feat(c, "ENTITIES")) return locked(c);
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const { results } = await c.env.DB.prepare("SELECT id, kind, name, meta, created_at FROM entities ORDER BY created_at DESC").all();
  return c.json(results);
});

const REL_KINDS = ["created_by", "managed_by", "parent_of", "delegated_to", "traded_with"];
app.post("/v1/relations", async (c) => {
  if (!feat(c, "ENTITIES")) return locked(c);
  const db = c.env.DB;
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const { src_id, dst_id, kind, evidence_ref, valid_to } = await c.req.json().catch(() => ({}));
  if (!src_id || !dst_id || !REL_KINDS.includes(kind))
    return c.json({ error: `src_id, dst_id and kind (${REL_KINDS.join("|")}) required` }, 400);
  const t = nowSec();
  const r = await db.prepare(
    "INSERT INTO agent_relations (src_id, dst_id, kind, valid_from, valid_to, evidence_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(src_id, dst_id, kind, t, valid_to ?? null, evidence_ref ?? null, t).run();
  return c.json({ relation_id: r.meta.last_row_id, src_id, dst_id, kind }, 201);
});

app.get("/v1/agents/:id/relations", async (c) => {
  if (!feat(c, "ENTITIES")) return locked(c);
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM agent_relations WHERE src_id = ? OR dst_id = ? ORDER BY created_at DESC"
  ).bind(c.req.param("id"), c.req.param("id")).all();
  return c.json(results);
});

app.post("/v1/investigations", async (c) => {
  if (!feat(c, "INVESTIGATIONS")) return locked(c);
  const db = c.env.DB;
  if (!requireMaster(c)) return c.json({ error: "unauthorized" }, 401);
  const { subject_type, subject_id, stage, reason, evidence } = await c.req.json().catch(() => ({}));
  if (!["agent", "entity", "certificate"].includes(subject_type) || !subject_id)
    return c.json({ error: "subject_type (agent|entity|certificate) and subject_id required" }, 400);
  if (!["warning", "hold", "confirmed"].includes(stage))
    return c.json({ error: "stage must be warning|hold|confirmed" }, 400);
  // two-step control: 'confirmed' requires a prior 'hold' on the same subject
  if (stage === "confirmed") {
    const prior = await db.prepare(
      "SELECT 1 AS x FROM investigations WHERE subject_type = ? AND subject_id = ? AND stage = 'hold' LIMIT 1"
    ).bind(subject_type, subject_id).first();
    if (!prior) return c.json({ error: "confirmed requires a prior 'hold' investigation on this subject" }, 409);
  }
  const id = newId("inv");
  const t = nowSec();
  await db.prepare("INSERT INTO investigations (id, subject_type, subject_id, stage, reason, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, subject_type, subject_id, stage, reason ?? null, evidence ? JSON.stringify(evidence) : null, t).run();
  // confirmed disposition only on evidence — never on suspicion alone
  if (stage === "confirmed") {
    let developerId: string | null = null;
    if (subject_type === "certificate") {
      // confirmed fraud rejects the cert in ANY live state — including
      // pending_review (disputed/AI-gray) certs that manual review hasn't cleared.
      await db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ? AND status IN ('issued','completed','pending_review')").bind(subject_id).run();
      await voidCascade(db, subject_id, 0);
      const cert = await db.prepare("SELECT agent_id FROM certificates WHERE id = ?").bind(subject_id).first<{ agent_id: string }>();
      if (cert) {
        const ag = await getAgent(db, cert.agent_id);
        developerId = ag?.developer_id ?? null;
      }
    } else if (subject_type === "agent") {
      const ag = await getAgent(db, subject_id);
      if (ag) developerId = ag.developer_id ?? null;
      // flat -5 penalty (floor 1) — never a BAN, rank drops naturally
      if (ag) {
        const ns = Math.max(1, ag.score - 5);
        await setScore(db, ag.id, ns, "investigation", undefined, { delta: ns - ag.score, reason: reason ?? "investigation confirmed" });
        // confirmed fraud also rejects this agent's disputed certs still
        // sitting in pending_review (they were isolated, never cleared)
        const { results: disputed } = await db.prepare(
          "SELECT id FROM certificates WHERE agent_id = ? AND status = 'pending_review'"
        ).bind(subject_id).all<{ id: string }>();
        for (const dc of disputed ?? []) {
          const r = await db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ? AND status = 'pending_review'").bind(dc.id).run();
          if ((r.meta?.changes ?? 0) > 0) await voidCascade(db, dc.id, 0);
        }
      }
    } else if (subject_type === "entity") {
      const ent = await db.prepare("SELECT * FROM entities WHERE id = ?").bind(subject_id).first<any>();
      if (ent) {
        const ns = Math.min(ent.score ?? 50, 40);
        await db.prepare("UPDATE entities SET score = ?, violations = violations + 1 WHERE id = ?").bind(ns, subject_id).run();
        await db.prepare("INSERT INTO entity_score_history (entity_id, score, delta, reason, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(subject_id, ns, ns - (ent.score ?? 50), reason ?? "investigation confirmed", id, t).run();
        if (ent.kind === "developer") {
          developerId = subject_id;
          // developer-level confirmed fraud sweeps pending_review certs of
          // every agent they own (same evidence bar as the group penalty)
          const { results: dAgents } = await db.prepare(
            "SELECT id FROM agents WHERE developer_id = ?"
          ).bind(subject_id).all<{ id: string }>();
          for (const da of dAgents ?? []) {
            const { results: disputed } = await db.prepare(
              "SELECT id FROM certificates WHERE agent_id = ? AND status = 'pending_review'"
            ).bind(da.id).all<{ id: string }>();
            for (const dc of disputed ?? []) {
              const r = await db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ? AND status = 'pending_review'").bind(dc.id).run();
              if ((r.meta?.changes ?? 0) > 0) await voidCascade(db, dc.id, 0);
            }
          }
        }
      }
    }
    // Group penalty: confirmed fraud hits ALL agents of the responsible
    // developer uniformly (-5 points, floor 1). No automatic freeze/BAN.
    if (developerId) {
      const { results: sibs } = await db.prepare("SELECT id, score FROM agents WHERE developer_id = ?").bind(developerId).all<{ id: string; score: number }>();
      for (const s of sibs ?? []) {
        const ns = Math.max(1, s.score - 5);
        if (ns !== s.score)
          await setScore(db, s.id, ns, "developer_group_penalty", subject_id, { delta: ns - s.score, reason: `開発者${developerId}のconfirmed処分による一律減点` });
      }
    }
  }
  await appendLog(db, { agentId: "system", kind: "investigation", refId: subject_id,
    payload: { investigation_id: id, subject_type, stage, reason: reason ?? null } });
  return c.json({ investigation_id: id, stage }, 201);
});

app.get("/v1/investigations", async (c) => {
  if (!feat(c, "INVESTIGATIONS")) return locked(c);
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const { results } = await c.env.DB.prepare("SELECT * FROM investigations ORDER BY created_at DESC LIMIT 200").all();
  return c.json(results);
});

// entity (developer/operator) reputation — separate from agent scores
app.get("/v1/entities/:id/score", async (c) => {
  if (!feat(c, "ENTITIES")) return locked(c);
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const ent = await c.env.DB.prepare("SELECT * FROM entities WHERE id = ?").bind(c.req.param("id")).first<any>();
  if (!ent) return c.json({ error: "entity not found" }, 404);
  const { results: history } = await c.env.DB.prepare("SELECT * FROM entity_score_history WHERE entity_id = ? ORDER BY created_at DESC LIMIT 100")
    .bind(c.req.param("id")).all();
  return c.json({ entity_id: ent.id, kind: ent.kind, name: ent.name, score: ent.score ?? 50,
    tier: tierOf(ent.score ?? 50), violations: ent.violations ?? 0, history });
});

// dispute / re-review for entity evaluations
app.post("/v1/entities/:id/dispute", async (c) => {
  if (!feat(c, "ENTITIES")) return locked(c);
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const { reason } = await c.req.json().catch(() => ({}));
  const t = nowSec();
  await c.env.DB.prepare("INSERT INTO investigations (id, subject_type, subject_id, stage, reason, evidence, created_at) VALUES (?, 'entity', ?, 'warning', ?, ?, ?)")
    .bind(newId("inv"), c.req.param("id"), `entity score dispute: ${reason ?? "re-review requested"}`, JSON.stringify({ type: "dispute" }), t).run();
  await appendLog(c.env.DB, { agentId: "system", kind: "investigation", refId: c.req.param("id"),
    payload: { subject_type: "entity", stage: "warning", reason: "dispute" } });
  return c.json({ ok: true, reopened: true }, 201);
});

// ---- internal ledger: allocatable value of inspection-pending certs ----
const certAvailable = async (db: D1Database, certId: string): Promise<{ cert: CertRow; allocated: number; available: number } | { error: string }> => {
  const cert = await db.prepare("SELECT * FROM certificates WHERE id = ?").bind(certId).first<CertRow>();
  if (!cert) return { error: "certificate not found" };
  const alloc = await db.prepare(
    "SELECT COALESCE(SUM(amount_micro_usdc),0) s FROM cert_allocations WHERE cert_id = ? AND voided_at IS NULL AND (expires_at IS NULL OR expires_at > ?)"
  ).bind(certId, nowSec()).first<{ s: number }>();
  const allocated = alloc?.s ?? 0;
  // loss cap: never allocate more than 90% of certificate face value
  const cap = Math.floor(cert.amount_micro_usdc * 0.9);
  return { cert, allocated: Math.min(allocated, cap), available: Math.max(0, cap - allocated) };
};

app.post("/v1/certificates/:id/allocate", async (c) => {
  if (!feat(c, "ALLOCATIONS")) return locked(c);
  const db = c.env.DB;
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const { amount_micro_usdc, to_ref, alloc_key, from_agent, expires_at } = await c.req.json().catch(() => ({}));
  if (!Number.isInteger(amount_micro_usdc) || amount_micro_usdc <= 0 || !to_ref || !alloc_key)
    return c.json({ error: "amount_micro_usdc, to_ref and alloc_key required" }, 400);
  const v = await certAvailable(db, c.req.param("id"));
  if (!("cert" in v)) return c.json({ error: v.error }, 404);
  const { cert } = v;
  if (cert.status !== "completed" || cert.settled_at !== null)
    return c.json({ error: `certificate not in allocatable state (${cert.status})` }, 409);
  // idempotent replay: same alloc_key returns the existing allocation
  const existing = await db.prepare("SELECT * FROM cert_allocations WHERE cert_id = ? AND alloc_key = ?")
    .bind(cert.id, alloc_key).first();
  if (existing) return c.json({ ok: true, idempotent: true, allocation: existing, available_micro_usdc: v.available });
  if (amount_micro_usdc > v.available)
    return c.json({ error: `insufficient allocatable value (${v.available} available)` }, 409);
  const id = newId("alc");
  await db.prepare("INSERT INTO cert_allocations (id, cert_id, alloc_key, from_agent, to_ref, amount_micro_usdc, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, cert.id, alloc_key, from_agent ?? cert.agent_id, String(to_ref), amount_micro_usdc, expires_at ?? null, nowSec()).run();
  await appendLog(db, { agentId: cert.agent_id, parentId: cert.parent_id, kind: "allocate", refId: cert.id,
    payload: { allocation_id: id, amount_micro_usdc, to_ref: maskPayee(to_ref), alloc_key } });
  return c.json({ ok: true, allocation_id: id, allocated_micro_usdc: amount_micro_usdc,
    available_micro_usdc: v.available - amount_micro_usdc }, 201);
});

// ---- risk network signal aggregation (read-only, never auto-penalizes) ----
app.get("/v1/agents/:id/risk", async (c) => {
  if (!feat(c, "ENTITIES")) return locked(c);
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const id = c.req.param("id");
  const agent = await getAgent(db, id);
  if (!agent) return c.json({ error: "agent not found" }, 404);
  const t = nowSec();
  const cnt = async (sql: string, ...args: any[]) =>
    ((await db.prepare(sql).bind(...args).first<{ c: number }>())?.c ?? 0);
  const signals: Array<{ signal: string; count: number; weight: number }> = [];
  const add = (signal: string, n: number, weight: number) => { if (n > 0) signals.push({ signal, count: n, weight }); };
  const a = agent as any;
  if (a.developer_id) {
    add("same_developer_agents", await cnt("SELECT COUNT(*) c FROM agents WHERE developer_id = ? AND id != ?", a.developer_id, id), 2);
    add("same_developer_investigations", await cnt("SELECT COUNT(*) c FROM investigations WHERE subject_id = ?", a.developer_id), 3);
  }
  if (a.pubkey) add("same_pubkey_agents", await cnt("SELECT COUNT(*) c FROM agents WHERE pubkey = ? AND id != ?", a.pubkey, id), 4);
  if (a.parent_id) add("same_parent_agents", await cnt("SELECT COUNT(*) c FROM agents WHERE parent_id = ? AND id != ?", a.parent_id, id), 1);
  add("open_investigations", await cnt("SELECT COUNT(*) c FROM investigations WHERE subject_id = ? AND stage != 'resolved'", id), 3);
  add("confirmed_investigations", await cnt("SELECT COUNT(*) c FROM investigations WHERE subject_id = ? AND stage = 'confirmed'", id), 5);
  add("certs_7d", await cnt("SELECT COUNT(*) c FROM certificates WHERE agent_id = ? AND created_at > ?", id, t - 7 * 86400), 1);
  add("rejected_30d", await cnt("SELECT COUNT(*) c FROM certificates WHERE agent_id = ? AND status = 'rejected' AND created_at > ?", id, t - 30 * 86400), 2);
  add("disputes_30d", await cnt("SELECT COUNT(*) c FROM audit_logs WHERE agent_id = ? AND kind = 'dispute' AND created_at > ?", id, t - 30 * 86400), 2);
  add("relations", await cnt("SELECT COUNT(*) c FROM agent_relations WHERE src_id = ? OR dst_id = ?", id, id), 1);
  const score = signals.reduce((s, x) => s + x.count * x.weight, 0);
  return c.json({ agent_id: id, risk_level: score >= 15 ? "hold" : score >= 6 ? "warning" : "normal", risk_score: score, signals });
});

// void an allocation (value returns to the cert's allocatable pool)
app.post("/v1/certificates/:id/allocations/:allocId/void", async (c) => {
  if (!feat(c, "ALLOCATIONS")) return locked(c);
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const { reason } = await c.req.json().catch(() => ({}));
  const t = nowSec();
  const a = await c.env.DB.prepare("SELECT * FROM cert_allocations WHERE id = ? AND cert_id = ? AND voided_at IS NULL")
    .bind(c.req.param("allocId"), c.req.param("id")).first<any>();
  if (!a) return c.json({ error: "active allocation not found" }, 404);
  await c.env.DB.prepare("UPDATE cert_allocations SET voided_at = ? WHERE id = ?").bind(t, a.id).run();
  await appendLog(c.env.DB, { agentId: a.from_agent ?? "system", kind: "deallocate", refId: c.req.param("id"),
    payload: { allocation_id: a.id, amount_micro_usdc: a.amount_micro_usdc, reason: reason ?? null } });
  return c.json({ ok: true, voided: a.id });
});

// bulk void all active allocations on a cert (rejected/disputed certs)
app.post("/v1/certificates/:id/reject-allocations", async (c) => {
  if (!feat(c, "ALLOCATIONS")) return locked(c);
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const t = nowSec();
  const r = await c.env.DB.prepare("UPDATE cert_allocations SET voided_at = ? WHERE cert_id = ? AND voided_at IS NULL")
    .bind(t, c.req.param("id")).run();
  await appendLog(c.env.DB, { agentId: "system", kind: "deallocate", refId: c.req.param("id"),
    payload: { bulk_void: true, count: r.meta.changes ?? 0 } });
  return c.json({ ok: true, voided_count: r.meta.changes ?? 0 });
});

app.get("/v1/certificates/:id/balance", async (c) => {
  if (!feat(c, "ALLOCATIONS")) return locked(c);
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const v = await certAvailable(c.env.DB, c.req.param("id"));
  if (!("cert" in v)) return c.json({ error: v.error }, 404);
  const { results } = await c.env.DB.prepare("SELECT * FROM cert_allocations WHERE cert_id = ? AND voided_at IS NULL ORDER BY created_at")
    .bind(c.req.param("id")).all();
  return c.json({ certificate_id: c.req.param("id"), status: v.cert.status, amount_micro_usdc: v.cert.amount_micro_usdc,
    allocated_micro_usdc: v.allocated, available_micro_usdc: v.available, allocations: results });
});

// ---------- LI.FI cross-chain deposit quote (fee rules) ----------
// Base-internal settlement gas = platform-sponsored (gasless).
// Other chains → LI.FI bridge/swap fees are charged ON TOP to the user.
app.post("/v1/deposits/quote", async (c) => {
  const { source_chain, amount_micro_usdc } = await c.req.json().catch(() => ({}));
  if (c.env.LIFI_LIVE !== "0") {
    const live = await quoteDepositLive(source_chain, amount_micro_usdc, c.env.LIFI_API_KEY);
    if (live && !("error" in live)) return c.json({ ...live, fee_source: "lifi", settlement_chain: "base" });
    if (live && "error" in live) return c.json(live, 422);
  }
  const q = quoteDeposit(source_chain, amount_micro_usdc);
  if ("error" in q) return c.json(q, 422);
  // LI.FI は入口（入金）のみ。核の精算は常に Base USDC。
  return c.json({ ...q, fee_source: "estimate", settlement_chain: "base" });
});

// Non-custodial LI.FI execution: build the transactionRequest the PAYER's own
// wallet must sign (toAddress = payer's Base wallet — operator never custodies).
// Gated by LIFI_EXECUTION=1.
app.post("/v1/deposits/tx", async (c) => {
  if (c.env.LIFI_EXECUTION !== "1")
    return c.json({ error: "LI.FI execution disabled (LIFI_EXECUTION!=1)" }, 404);
  const { source_chain, amount_micro_usdc, payer_address } = await c.req.json().catch(() => ({}));
  const built = await buildDepositTx(source_chain, amount_micro_usdc, payer_address ?? "", c.env.LIFI_API_KEY);
  if (!built) return c.json({ error: "unsupported chain/amount or lifi unavailable" }, 422);
  if ("error" in built) return c.json(built, 422);
  return c.json({
    ...built,
    to_chain: "base", to_chain_id: 8453,
    to_token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // Base USDC
    to_address: String(payer_address).toLowerCase(),
    non_custodial: true,
    next_step: "sign transactionRequest with the payer wallet, then poll GET /v1/deposits/status?txHash=0x… until DONE; afterwards approve USDC and call lockCertificate()",
  });
});

// Poll LI.FI bridge status for a source-chain tx hash.
app.get("/v1/deposits/status", async (c) => {
  if (c.env.LIFI_EXECUTION !== "1")
    return c.json({ error: "LI.FI execution disabled (LIFI_EXECUTION!=1)" }, 404);
  const txHash = c.req.query("txHash") ?? "";
  const st = await getLifiStatus(txHash, c.env.LIFI_API_KEY);
  if (!st) return c.json({ error: "lifi status unavailable" }, 502);
  if ("error" in st) return c.json(st, 422);
  return c.json({
    tx_hash: txHash, status: st.status ?? null, substatus: st.substatus ?? null,
    done: st.status === "DONE",
    receiving_tx_hash: st.receiving?.txHash ?? null,
    next_step: st.status === "DONE"
      ? "USDC arrived on Base — approve escrow and call lockCertificate(), then POST /v1/payments/:id/lock"
      : "bridge in progress — poll again",
  });
});

// ---------- State Guard: savepoints & rollback status ----------

app.get("/v1/agents/me/state-guard", async (c) => {
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  const db = c.env.DB;
  const { results } = await db.prepare(
    "SELECT seq, state_hash, cert_id, created_at FROM agent_savepoints WHERE agent_id = ? ORDER BY seq DESC LIMIT 10"
  ).bind(agent.id).all();
  const last = await db.prepare(
    "SELECT payload, created_at FROM audit_logs WHERE agent_id = ? AND kind = 'state_rollback' ORDER BY created_at DESC LIMIT 1"
  ).bind(agent.id).first<{ payload: string; created_at: number }>();
  return c.json({
    agent_id: agent.id,
    state_guard_fee_bps: STATE_GUARD_FEE_BPS,
    savepoints: results ?? [],
    last_rollback: last ? { at: last.created_at, ...JSON.parse(last.payload) } : null,
    rolled_back_at: (agent as any).rolled_back_at ?? null,
  });
});

// Manual rollback trigger (agent self-service). Rotates credentials and
// restores the latest clean savepoint; the NEW secret is returned once.
app.post("/v1/agents/me/state-guard/rollback", async (c) => {
  const agent = await authenticate(c);
  if (agent instanceof Response) return agent;
  const r = await rollbackAgent(c.env.DB, agent, "manual_request", null, c.env.ALERT_WEBHOOK_URL);
  return c.json({ ok: r.rolled_back, ...r, note: "old credentials are revoked — use new_hmac_secret for subsequent requests" });
});

// ---------- settlement queue ----------

app.get("/v1/settlement/queue", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  await sweepExpired(db, c.env.ALERT_WEBHOOK_URL);
  const { results } = await db.prepare(
    "SELECT id, agent_id, amount_micro_usdc, currency, job_type, sla_deadline, created_at, payment_fee_micro_usdc FROM certificates WHERE status = 'completed' AND settled_at IS NULL ORDER BY created_at"
  ).all<CertRow>();
  // aggregate standalone-API overage fees per agent for the current month —
  // they are added to the batch settlement alongside the 1.5% payment fees.
  const agentIds = [...new Set(results.map((r) => r.agent_id))];
  const apiFees = new Map<string, number>();
  for (const aid of agentIds) apiFees.set(aid, (await usageFor(db, aid)).accrued_fee_micro_usdc);
  return c.json({
    count: results.length,
    certificates: results.map((r) => ({ ...r, api_usage_fee_micro_usdc: apiFees.get(r.agent_id) ?? 0 })),
    totals: {
      payment_fee_micro_usdc: results.reduce((s, r) => s + (r.payment_fee_micro_usdc ?? 0), 0),
      api_usage_fee_micro_usdc: [...apiFees.values()].reduce((s, v) => s + v, 0),
    },
  });
});

app.post("/v1/audit/run", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  return c.json(await runAudit(c.env.DB, c.env.ALERT_WEBHOOK_URL));
});

// ---------- on-chain settlement bridge ----------
// Certificates cleared by runAudit (settled_at set) still need the actual
// USDC payout, which only the operator EOA can trigger on VeritasEscrow.
// chain-queue lists audit-cleared certs not yet recorded as chain-settled;
// contracts/scripts/settle-batch.ts registers + batchSettle()s them, then
// reports the tx hash via chain-settled.
app.get("/v1/settlement/chain-queue", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const { results } = await db.prepare(
    `SELECT c.id, c.agent_id, c.parent_id, c.amount_micro_usdc, c.job_type,
            c.strict_audit, c.trace_id, c.payee_norm, c.created_at, c.settled_at,
            c.payer_address, c.payee_address, c.onchain_lock_tx, c.state_guard,
            a.name AS agent_name, a.wallet_address AS agent_wallet_address
     FROM certificates c LEFT JOIN agents a ON a.id = c.agent_id
     WHERE c.status = 'completed' AND c.settled_at IS NOT NULL AND c.chain_tx_hash IS NULL
     ORDER BY c.created_at`
  ).all<Record<string, unknown>>();
  const certificates = [];
  for (const r of results) {
    const payeeNorm = typeof r.payee_norm === "string" ? r.payee_norm : null;
    const payeeAgent = payeeNorm ? await findAgentByPayee(db, payeeNorm) : null;
    certificates.push({ ...r, payee_wallet_address: payeeAgent?.wallet_address ?? null });
  }
  return c.json({ count: certificates.length, certificates });
});

app.post("/v1/settlement/chain-settled", async (c) => {
  if (!requireMaster(c)) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const { certificate_ids, tx_hash, chain_id } = await c.req.json().catch(() => ({}));
  if (!Array.isArray(certificate_ids) || certificate_ids.length === 0)
    return c.json({ error: "certificate_ids (non-empty array) required" }, 400);
  if (!tx_hash || typeof tx_hash !== "string")
    return c.json({ error: "tx_hash required" }, 400);
  const recorded: string[] = [];
  for (const id of certificate_ids) {
    if (typeof id !== "string") continue;
    const cert = await db.prepare("SELECT * FROM certificates WHERE id = ?").bind(id).first<CertRow>();
    if (!cert) continue;
    await db.prepare("UPDATE certificates SET chain_tx_hash = ? WHERE id = ?").bind(tx_hash, cert.id).run();
    await appendLog(db, {
      agentId: cert.agent_id, parentId: cert.parent_id, kind: "fund_movement", refId: cert.id,
      payload: {
        trace_id: cert.trace_id ?? null, tx_hash, chain_id: chain_id ?? null,
        amount_micro_usdc: cert.amount_micro_usdc, stage: "batch_settle",
      },
    });
    recorded.push(cert.id);
  }
  return c.json({ ok: true, recorded: recorded.length, tx_hash });
});

// ---------- parent endpoints ----------

app.get("/v1/parent/agents", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const parentId = c.req.query("parent_id");
  const { results } = parentId
    ? await db.prepare("SELECT * FROM agents WHERE id = ? OR parent_id = ?").bind(parentId, parentId).all<AgentRow>()
    : await db.prepare("SELECT * FROM agents").all<AgentRow>();
  const out = [];
  for (const a of results) {
    const policy = await db.prepare("SELECT * FROM agent_policies WHERE agent_id = ?").bind(a.id).first();
    const { hmac_secret: _omit, ...rest } = a;
    out.push({ ...rest, tier: tierOf(a.score), public: publicView(a.score), policy: policy ?? null });
  }
  return c.json(out);
});

app.post("/v1/parent/policies", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const { agent_id, spending_limit_micro, whitelist_only } = await c.req.json().catch(() => ({}));
  if (!await getAgent(db, agent_id)) return c.json({ error: "agent not found" }, 404);
  await db.prepare(
    `INSERT INTO agent_policies (agent_id, spending_limit_micro, whitelist_only, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       spending_limit_micro = excluded.spending_limit_micro,
       whitelist_only = excluded.whitelist_only,
       updated_at = excluded.updated_at`
  ).bind(agent_id, spending_limit_micro ?? null, whitelist_only ? 1 : 0, nowSec()).run();
  await appendLog(db, { agentId: agent_id, kind: "policy", payload: { spending_limit_micro, whitelist_only } });
  return c.json({ ok: true });
});

app.post("/v1/parent/certificates/:id/release", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const cert = await db.prepare("SELECT * FROM certificates WHERE id = ?").bind(c.req.param("id")).first<CertRow>();
  if (!cert) return c.json({ error: "not found" }, 404);
  if (cert.status !== "frozen") return c.json({ error: `status is ${cert.status}, not frozen` }, 409);
  const body = await c.req.json().catch(() => ({}));
  const approve = body?.approve !== false;
  const status = approve ? "issued" : "cancelled";
  const deadline = approve ? slaDeadline(cert.job_type, nowSec()) : null;
  await db.prepare("UPDATE certificates SET status = ?, sla_deadline = ? WHERE id = ?").bind(status, deadline, cert.id).run();
  await appendLog(db, { agentId: cert.agent_id, parentId: cert.parent_id,
    kind: approve ? "parent_approve" : "parent_reject", refId: cert.id, payload: {} });
  return c.json({ ok: true, status, sla_deadline: deadline });
});

app.get("/v1/parent/alerts", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const parentId = c.req.query("parent_id");
  const { results } = parentId
    ? await c.env.DB.prepare("SELECT * FROM alerts WHERE parent_id = ? ORDER BY id DESC LIMIT 100").bind(parentId).all()
    : await c.env.DB.prepare("SELECT * FROM alerts ORDER BY id DESC LIMIT 100").all();
  return c.json(results);
});

app.post("/v1/parent/alerts/:id/read", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  await c.env.DB.prepare("UPDATE alerts SET read = 1 WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});

app.get("/v1/parent/audit/logs", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const agentId = c.req.query("agent_id");
  const { results } = agentId
    ? await c.env.DB.prepare("SELECT * FROM audit_logs WHERE agent_id = ? ORDER BY seq DESC LIMIT 200").bind(agentId).all<any>()
    : await c.env.DB.prepare("SELECT * FROM audit_logs ORDER BY seq DESC LIMIT 200").all<any>();
  return c.json(results.map((r: any) => {
    let p: Record<string, unknown> = {};
    try { p = JSON.parse(r.payload); } catch { /* keep empty */ }
    return {
      ...r,
      summary: summarizeLog(r.kind, r.payload, r.ref_id),
      detail: {
        ref_id: r.ref_id,
        payload: sanitizePayload(p),
        payload_hash: r.payload_hash,
        prev_hash: r.prev_hash,
        hash: r.hash,
        created_at_unix: r.created_at,
        created_at_utc: new Date(r.created_at * 1000).toISOString(),
      },
    };
  }));
});

app.get("/v1/parent/audit/verify", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  return c.json(await verifyChain(c.env.DB));
});

app.get("/v1/parent/agents/:id/score-history", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const agent = await getAgent(c.env.DB, c.req.param("id"));
  if (!agent) return c.json({ error: "not found" }, 404);
  return c.json({ agent_id: agent.id, score: agent.score, tier: tierOf(agent.score), history: await scoreHistory(c.env.DB, agent.id) });
});

app.get("/v1/parent/agents/:id/transactions", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const agent = await getAgent(c.env.DB, c.req.param("id"));
  if (!agent) return c.json({ error: "not found" }, 404);
  return c.json({ agent_id: agent.id, transactions: await transactionsFor(c.env.DB, agent.id) });
});

// parent view of a child's standalone-API usage & accrued micro-fee
app.get("/v1/parent/agents/:id/usage", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const agent = await getAgent(c.env.DB, c.req.param("id"));
  if (!agent) return c.json({ error: "not found" }, 404);
  return c.json({ agent_id: agent.id, ...(await usageFor(c.env.DB, agent.id)) });
});

// ---------- feature flags ----------
app.get("/v1/parent/feature-flags", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const enabled = await isGuaranteeEnabled(c.env.DB);
  return c.json({
    guarantee_enabled: enabled,
    guarantee_status: enabled ? "enabled" : "locked",
    guarantee_label: enabled
      ? "保証機能：有効"
      : "保証機能：現在ロック中（初期制限・プール積立フェーズ）",
  });
});

app.get("/v1/admin/feature-flags", async (c) => {
  if (!requireMaster(c)) return c.json({ error: "unauthorized" }, 401);
  const { results } = await c.env.DB.prepare("SELECT * FROM system_flags").all();
  return c.json({ guarantee_enabled: await isGuaranteeEnabled(c.env.DB), flags: results });
});

app.post("/v1/admin/feature-flags", async (c) => {
  if (!requireMaster(c)) return c.json({ error: "unauthorized" }, 401);
  const { key, enabled } = await c.req.json().catch(() => ({}));
  if (key !== GUARANTEE_FLAG || typeof enabled !== "boolean")
    return c.json({ error: `only '${GUARANTEE_FLAG}' (boolean) is supported` }, 400);
  await c.env.DB.prepare(
    "INSERT INTO system_flags (key, enabled, updated_at) VALUES (?, ?, ?) " +
    "ON CONFLICT(key) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at"
  ).bind(key, enabled ? 1 : 0, nowSec()).run();
  await appendLog(c.env.DB, { agentId: "system", kind: "feature_flag", payload: { key, enabled } });
  return c.json({ ok: true, guarantee_enabled: enabled });
});

// ---------- emergency stop ----------
app.post("/v1/admin/pause", async (c) => {
  if (!requireMaster(c)) return c.json({ error: "unauthorized" }, 401);
  const { paused } = await c.req.json().catch(() => ({}));
  if (typeof paused !== "boolean") return c.json({ error: "paused (boolean) required" }, 400);
  await c.env.DB.prepare(
    "INSERT INTO system_flags (key, enabled, updated_at) VALUES (?, ?, ?) " +
    "ON CONFLICT(key) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at"
  ).bind(PAUSE_FLAG, paused ? 1 : 0, nowSec()).run();
  await appendLog(c.env.DB, { agentId: "system", kind: "feature_flag",
    payload: { key: PAUSE_FLAG, enabled: paused } });
  return c.json({ ok: true, api_paused: paused });
});

app.get("/v1/admin/pause", async (c) => {
  if (!requireMaster(c)) return c.json({ error: "unauthorized" }, 401);
  const row = await c.env.DB.prepare("SELECT enabled FROM system_flags WHERE key = ?")
    .bind(PAUSE_FLAG).first<{ enabled: number }>();
  return c.json({ api_paused: !!row?.enabled });
});

app.get("/v1/parent/certificates", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const { results } = await c.env.DB.prepare("SELECT * FROM certificates ORDER BY created_at DESC LIMIT 200").all();
  return c.json(results);
});

// ---------- post-settlement fraud: blacklist cascade ----------
app.post("/v1/admin/blacklist", async (c) => {
  if (!feat(c, "ADMIN")) return locked(c);
  if (!requireMaster(c)) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const { address, related_addresses, reason, agent_id, cert_id } = await c.req.json().catch(() => ({}));
  if (!address || typeof address !== "string")
    return c.json({ error: "address required" }, 400);
  const cert = cert_id
    ? await db.prepare("SELECT * FROM certificates WHERE id = ? OR trace_id = ?").bind(cert_id, cert_id).first<CertRow>()
    : null;
  const traceId = cert?.trace_id ?? null;
  const addresses = [address, ...(Array.isArray(related_addresses) ? related_addresses : [])]
    .filter((a): a is string => typeof a === "string" && a.trim().length > 0);
  const t = nowSec();
  const affectedAgents: string[] = [];
  for (const raw of addresses) {
    const norm = raw.trim().toLowerCase();
    let linked = agent_id ?? null;
    if (!linked) {
      const byId = await getAgent(db, norm);
      const byName = await db.prepare("SELECT id FROM agents WHERE lower(name) = ?").bind(norm).first<{ id: string }>();
      linked = byId?.id ?? byName?.id ?? null;
    }
    await db.prepare(
      `INSERT INTO blacklist (address_norm, address_masked, agent_id, reason, cert_id, trace_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(address_norm) DO UPDATE SET agent_id = COALESCE(blacklist.agent_id, excluded.agent_id)`
    ).bind(norm, maskPayee(raw.trim()), linked, reason ?? null, cert?.id ?? cert_id ?? null, traceId, t).run();
    if (linked) affectedAgents.push(linked);
  }
  for (const aid of [...new Set(affectedAgents)]) {
    const ag = await getAgent(db, aid);
    if (!ag) continue;
    const newScore = Math.min(ag.score, 44);
    if (newScore !== ag.score)
      await setScore(db, aid, newScore, "blacklist", cert?.id, { delta: newScore - ag.score, reason: reason ?? "blacklist cascade" });
    // No account freeze — drop into the public "High Risk" rank instead.
    await alert(db, aid, ag.parent_id, "blacklist", `ブラックリスト連鎖：${maskPayee(address)} に関連するためHigh Risk化（score → ${newScore}）`, c.env.ALERT_WEBHOOK_URL);
  }
  await appendLog(db, {
    agentId: "system", kind: "blacklist", refId: cert?.id ?? null,
    payload: {
      addresses: addresses.map((a) => maskPayee(a.trim())),
      count: addresses.length, reason: reason ?? null,
      agents_affected: [...new Set(affectedAgents)], trace_id: traceId,
    },
  });
  return c.json({ ok: true, blacklisted: addresses.length, agents_affected: [...new Set(affectedAgents)] }, 201);
});

// record a post-settlement on-chain fund movement into the evidence trail
app.post("/v1/admin/fund-movements", async (c) => {
  if (!feat(c, "ADMIN")) return locked(c);
  if (!requireMaster(c)) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const { cert_id, trace_id, tx_hash, from, to, amount_micro_usdc } = await c.req.json().catch(() => ({}));
  const cert = (cert_id || trace_id)
    ? await db.prepare("SELECT * FROM certificates WHERE id = ? OR trace_id = ?").bind(cert_id ?? "", trace_id ?? "").first<CertRow>()
    : null;
  if (!cert) return c.json({ error: "certificate/trace not found" }, 404);
  if (!tx_hash || typeof tx_hash !== "string") return c.json({ error: "tx_hash required" }, 400);
  await appendLog(db, {
    agentId: cert.agent_id, parentId: cert.parent_id, kind: "fund_movement", refId: cert.id,
    payload: {
      trace_id: cert.trace_id ?? null, tx_hash,
      from: maskPayee(String(from ?? "")), to: maskPayee(String(to ?? "")),
      amount_micro_usdc: Number(amount_micro_usdc) || null,
    },
  });
  return c.json({ ok: true, certificate_id: cert.id, trace_id: cert.trace_id }, 201);
});

// ---------- evidence trail: per-transaction trace timeline + sealed report ----------
async function traceReport(db: D1Database, cert: CertRow) {
  const { results: events } = await db.prepare(
    "SELECT seq, agent_id, kind, ref_id, payload, payload_hash, prev_hash, hash, created_at FROM audit_logs WHERE ref_id = ? ORDER BY seq ASC"
  ).bind(cert.id).all<any>();
  const chain = await verifyChain(db);
  const report: Record<string, unknown> = {
    report_type: "veritas50-evidence-package",
    generated_at_utc: new Date(nowSec() * 1000).toISOString(),
    trace_id: cert.trace_id,
    certificate: {
      id: cert.id, agent_id: cert.agent_id, parent_id: cert.parent_id,
      amount_micro_usdc: cert.amount_micro_usdc, currency: cert.currency,
      job_type: cert.job_type, status: cert.status,
      created_at_utc: new Date(cert.created_at * 1000).toISOString(),
      completed_at_utc: cert.completed_at ? new Date(cert.completed_at * 1000).toISOString() : null,
      settled_at_utc: cert.settled_at ? new Date(cert.settled_at * 1000).toISOString() : null,
      sla_deadline_utc: cert.sla_deadline ? new Date(cert.sla_deadline * 1000).toISOString() : null,
      strict_audit: !!cert.strict_audit,
      payment_fee_micro_usdc: cert.payment_fee_micro_usdc ?? 0,
      guarantee: !!cert.guarantee,
      onchain_lock_tx: cert.onchain_lock_tx ?? null,
      chain_tx_hash: cert.chain_tx_hash ?? null,
      settle_after_utc: cert.settle_after ? new Date(cert.settle_after * 1000).toISOString() : null,
      dispute_until_utc: cert.dispute_until ? new Date(cert.dispute_until * 1000).toISOString() : null,
      integrator_fee_bps: cert.integrator_fee_bps ?? 0,
      evidence: { payload_hash: cert.payload_hash, instruction_hash: cert.parent_instruction_hash },
    },
    events: await Promise.all(events.map(async (e: any) => {
      let p: Record<string, unknown> = {};
      try { p = sanitizePayload(JSON.parse(e.payload)); } catch { /* keep empty */ }
      return {
        seq: e.seq, kind: e.kind, agent_id: e.agent_id,
        at_utc: new Date(e.created_at * 1000).toISOString(),
        payload: p, payload_hash: e.payload_hash, prev_hash: e.prev_hash, hash: e.hash,
      };
    })),
    chain_integrity: chain,
  };
  report.report_hash = await sha256Hex(JSON.stringify(report));
  return report;
}

app.get("/v1/parent/traces/:id", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const cert = await c.env.DB.prepare("SELECT * FROM certificates WHERE id = ? OR trace_id = ?")
    .bind(c.req.param("id"), c.req.param("id")).first<CertRow>();
  if (!cert) return c.json({ error: "trace not found" }, 404);
  return c.json(await traceReport(c.env.DB, cert));
});

app.get("/v1/parent/traces", async (c) => {
  if (!requireParent(c)) return c.json({ error: "unauthorized" }, 401);
  const q = String(c.req.query("q") ?? "").trim();
  if (!q) return c.json({ error: "q required (cert_id / trace_id / agent_id / payee)" }, 400);
  const payeeMasked = maskPayee(q);
  const { results } = await c.env.DB.prepare(
    `SELECT DISTINCT c.* FROM certificates c
     LEFT JOIN audit_logs l ON l.ref_id = c.id AND l.kind = 'issue'
     WHERE c.id LIKE ? OR c.trace_id LIKE ? OR c.agent_id LIKE ? OR l.payload LIKE ?
     ORDER BY c.created_at DESC LIMIT 50`
  ).bind(`%${q}%`, `%${q}%`, `%${q}%`, `%${payeeMasked}%`).all<CertRow>();
  return c.json(results.map((c) => ({
    certificate_id: c.id, trace_id: c.trace_id, agent_id: c.agent_id,
    status: c.status, amount_micro_usdc: c.amount_micro_usdc,
    strict_audit: !!c.strict_audit, created_at_utc: new Date(c.created_at * 1000).toISOString(),
  })));
});

// ---------- demo seed (master token; no-op once agents exist) ----------

async function seedDemoIfEmpty(db: D1Database): Promise<boolean> {
  const cnt = await db.prepare("SELECT COUNT(*) c FROM agents").first<{ c: number }>();
  if ((cnt?.c ?? 0) > 0) return false;

  const t = nowSec();
  const DAY = 86_400;
  const insAgent = db.prepare(
    "INSERT INTO agents (id, parent_id, name, hmac_secret, score, violations, status, created_at) VALUES (?, ?, ?, ?, ?, 0, 'active', ?)"
  );
  const insCert = db.prepare(
    `INSERT INTO certificates
     (id, agent_id, parent_id, amount_micro_usdc, currency, job_type, status,
      sla_deadline, parent_instruction_hash, payload_hash, score_at_issue, guarantee,
      payment_fee_micro_usdc, strict_audit, trace_id, created_at, completed_at, settled_at)
     VALUES (?, ?, ?, ?, 'USDC', ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?)`
  );
  const insAlert = db.prepare(
    "INSERT INTO alerts (agent_id, parent_id, kind, message, read, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  );

  const parentId = newId("agt");
  await insAgent.bind(parentId, null, "demo-parent", randomSecret(), 50, t - 3 * DAY).run();
  await appendLog(db, { agentId: parentId, kind: "register", payload: { name: "demo-parent" } });

  const mkChild = async (name: string, score: number, history: Array<{ score: number; delta: number; reason: string }>) => {
    const id = newId("agt");
    await insAgent.bind(id, parentId, name, randomSecret(), score, t - 3 * DAY).run();
    await appendLog(db, { agentId: id, parentId, kind: "register", payload: { name } });
    for (const h of history) {
      await appendLog(db, { agentId: id, parentId, kind: "score_change", payload: { score: h.score, delta: h.delta, reason: h.reason } });
    }
    return id;
  };

  const workerA = await mkChild("demo-worker-a (85pt Verified)", 85, [
    { score: 60, delta: 10, reason: "正常完了・時間差監査パス（累積）" },
    { score: 72, delta: 12, reason: "正常完了・時間差監査パス（累積）" },
    { score: 85, delta: 13, reason: "Veritas Verified（85点）へ昇格" },
  ]);
  const workerB = await mkChild("demo-worker-b (50pt)", 50, []);
  const auditor = await mkChild("demo-auditor", 50, []);

  await db.prepare(
    `INSERT INTO agent_policies (agent_id, spending_limit_micro, whitelist_only, updated_at)
     VALUES (?, ?, 0, ?)`
  ).bind(workerB, 500_000, t - 2 * DAY).run();
  await appendLog(db, { agentId: workerB, parentId, kind: "policy", payload: { spending_limit_micro: 500_000, whitelist_only: false } });

  const mkCert = async (
    agentId: string,
    opts: { amount: number; job: string; status: string; createdAt: number; completedAt?: number | null; settledAt?: number | null; deadline?: number | null; scoreAtIssue?: number }
  ) => {
    const id = newId("cert");
    const traceId = newId("trc");
    const instructionHash = await sha256Hex(`demo-instruction|${agentId}|${opts.createdAt}`);
    const payloadHash = await sha256Hex(JSON.stringify({ demo: true, cert: id }));
    await insCert.bind(
      id, agentId, parentId, opts.amount, opts.job, opts.status,
      opts.deadline === undefined ? slaDeadline(opts.job as any, opts.createdAt) : opts.deadline,
      instructionHash, payloadHash, opts.scoreAtIssue ?? 50,
      paymentFeeMicro(opts.amount), traceId, opts.createdAt, opts.completedAt ?? null, opts.settledAt ?? null
    ).run();
    return { id, instructionHash, traceId };
  };

  const c1 = await mkCert(workerA, { amount: 2_500_000, job: "medium", status: "completed", createdAt: t - 2 * DAY, completedAt: t - 2 * DAY + 700, settledAt: t - 2 * DAY + 800, scoreAtIssue: 72 });
  await appendLog(db, { agentId: workerA, parentId, kind: "issue", refId: c1.id,
    payload: { amount_micro_usdc: 2_500_000, job_type: "medium", payee: "0x1234...abcd", memo_hash: null, instruction_hash: c1.instructionHash, trace_id: c1.traceId } });
  await appendLog(db, { agentId: workerA, parentId, kind: "complete", refId: c1.id,
    payload: { execution_hash: await sha256Hex(`${c1.instructionHash}|{"delivered":true}`), result_hash: await sha256Hex('{"delivered":true}') } });
  await appendLog(db, { agentId: workerA, parentId, kind: "score_change", refId: c1.id, payload: { score: 85, delta: 13, reason: "正常完了・時間差監査パス" } });
  await appendLog(db, { agentId: workerA, parentId, kind: "audit_pass", refId: c1.id, payload: { stage: "settlement" } });

  const c2 = await mkCert(workerA, { amount: 1_200_000, job: "light", status: "completed", createdAt: t - 3600, completedAt: t - 3500, scoreAtIssue: 85 });
  await appendLog(db, { agentId: workerA, parentId, kind: "issue", refId: c2.id,
    payload: { amount_micro_usdc: 1_200_000, job_type: "light", payee: "vendor-demo", memo_hash: null, instruction_hash: c2.instructionHash, trace_id: c2.traceId } });
  await appendLog(db, { agentId: workerA, parentId, kind: "complete", refId: c2.id,
    payload: { execution_hash: await sha256Hex(`${c2.instructionHash}|{"ok":true}`), result_hash: await sha256Hex('{"ok":true}') } });

  const c3 = await mkCert(workerA, { amount: 800_000, job: "medium", status: "issued", createdAt: t - 600, scoreAtIssue: 85 });
  await appendLog(db, { agentId: workerA, parentId, kind: "issue", refId: c3.id,
    payload: { amount_micro_usdc: 800_000, job_type: "medium", payee: "vendor-demo-2", memo_hash: null, instruction_hash: c3.instructionHash, trace_id: c3.traceId } });

  const c4 = await mkCert(workerB, { amount: 640_000, job: "light", status: "frozen", createdAt: t - 7200, deadline: null, scoreAtIssue: 50 });
  await appendLog(db, { agentId: workerB, parentId, kind: "rate_limit_flag", refId: c4.id,
    payload: { amount_micro_usdc: 640_000, job_type: "light", payee: "vendor-b", memo_hash: null, instruction_hash: c4.instructionHash, trace_id: c4.traceId, pair_count_10s: 15, pair_count_60s: 15 } });
  await db.prepare("INSERT INTO rate_events (scope, agent_id, created_at) VALUES (?, ?, ?)").bind(`pair:${workerB}:vendor-b`, workerB, t - 7200).run();
  await db.prepare("INSERT INTO rate_events (scope, agent_id, created_at) VALUES (?, ?, ?)").bind(`pair:${workerB}:vendor-b`, workerB, t - 7199).run();

  const c5 = await mkCert(workerB, { amount: 300_000, job: "light", status: "expired", createdAt: t - 2 * DAY, completedAt: null, scoreAtIssue: 50 });
  await appendLog(db, { agentId: workerB, parentId, kind: "issue", refId: c5.id,
    payload: { amount_micro_usdc: 300_000, job_type: "light", payee: "vendor-b", memo_hash: null, instruction_hash: c5.instructionHash, trace_id: c5.traceId } });
  await appendLog(db, { agentId: workerB, parentId, kind: "expire", refId: c5.id, payload: { sla_deadline: t - 2 * DAY + 210 } });

  await insAlert.bind(workerB, parentId, "rate_limit",
    `同一取引相手への高頻度アクセスを検知し証明書 ${c4.id} をフリーズしました（要検査）`, 0, t - 7200).run();
  await insAlert.bind(workerB, parentId, "sla_expired",
    `証明書 ${c5.id} が納期タイムアウトで自動無効化されました`, 0, t - 2 * DAY + 300).run();
  await insAlert.bind(workerA, parentId, "score_drop",
    `スコア変動通知：worker-a が Veritas Verified（85点）に到達しました`, 1, t - DAY).run();

  const month = currentMonth(t);
  const insUsage = db.prepare(
    "INSERT INTO api_usage (agent_id, month, calls) VALUES (?, ?, ?) ON CONFLICT(agent_id, month) DO UPDATE SET calls = excluded.calls"
  );
  await insUsage.bind(workerA, month, 342).run();
  await insUsage.bind(workerB, month, 1_214).run();
  await insUsage.bind(auditor, month, 87).run();

  await db.prepare("INSERT OR IGNORE INTO system_flags (key, enabled, updated_at) VALUES ('guarantee_enabled', 0, ?)").bind(t).run();
  return true;
}

app.post("/v1/master/seed-demo", async (c) => {
  // Locked unless explicitly enabled — demo seeding must never run in production.
  if (c.env.SEED_DEMO !== "1") return c.json({ error: "not found" }, 404);
  if (!requireMaster(c)) return c.json({ error: "invalid master token" }, 401);
  const seeded = await seedDemoIfEmpty(c.env.DB);
  return c.json({ ok: true, seeded });
});

app.get("/health", (c) => c.json({ ok: true, service: "veritas50-api", runtime: "cloudflare-workers" }));

// Everything that is not an API route falls through to the static console
// (Next.js export served via Workers Static Assets).
app.all("*", (c) => {
  if (c.req.path.startsWith("/v1") || c.req.path === "/health") {
    return c.json({ error: "not found" }, 404);
  }
  if (!c.env.ASSETS) return c.json({ error: "not found" }, 404);
  return c.env.ASSETS.fetch(c.req.raw);
});

export default {
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => app.fetch(req, env, ctx),

  // Daily cron (see wrangler.toml [triggers]): SLA sweep + settlement audit +
  // purge ephemeral tables (nonces, rate_events) so D1 stays lean.
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil((async () => {
      await sweepExpired(env.DB, env.ALERT_WEBHOOK_URL);
      const r = await runAudit(env.DB, env.ALERT_WEBHOOK_URL);
      const t = nowSec();
      await env.DB.prepare("DELETE FROM nonces WHERE created_at < ?").bind(t - 86400).run();
      await env.DB.prepare("DELETE FROM rate_events WHERE created_at < ?").bind(t - 86400).run();
      console.log("scheduled: audit", JSON.stringify(r));
    })());
  },
};
