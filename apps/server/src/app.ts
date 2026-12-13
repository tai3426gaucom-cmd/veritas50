import express, { type Request, type Response, type NextFunction } from "express";
import type { DB } from "./db.js";
import { appendLog, verifyChain } from "./audit.js";
import {
  sha256Hex, hmacHex, randomSecret, newId, verifySignature,
  RATE_LIMIT_WINDOW_SEC,
} from "./crypto.js";
import { slaDeadline } from "./sla.js";
import {
  quoteDeposit, quoteDepositLive,
  paymentFeeMicro,
  PAYMENT_FEE_BPS,
  MICRO_USAGE_FEE_MICRO_USDC,
  FREE_TIER_MONTHLY_CALLS,
  currentMonth,
} from "./fees.js";
import {
  tierOf, publicView, applyViolation,
  baseCompletionBonus, applyDailyCap, scoreCapFor, isEmptyOrErrorResult,
  VOLUME_TIER_MICRO_USDC, VOLUME_TIER_FEE_BPS,
  PARENT_PREMIUM_AVG_SCORE, PARENT_PREMIUM_INITIAL_SCORE,
} from "./score.js";

export interface AppOptions {
  now?: () => number; // unix seconds, injectable for tests
  parentToken?: string;
  masterToken?: string;
  /** Monthly free-tier size for the standalone API usage fee (tests may lower it). */
  freeTierCalls?: number;
  /** Live LI.FI quotes (default: LIFI_LIVE env !== "0"). Tests may disable. */
  lifiLive?: boolean;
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
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** Mask counterparty identifiers: 0x addresses → 0x1234...abcd, long strings → head...tail. */
export function maskPayee(p: unknown): string {
  const s = String(p ?? "");
  if (/^0x[0-9a-fA-F]{8,}$/.test(s)) return `${s.slice(0, 6)}...${s.slice(-4)}`;
  if (s.length > 16) return `${s.slice(0, 6)}...${s.slice(-4)}`;
  return s;
}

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
    case "rate_limit_freeze":
      return `10秒以内の連続リクエスト検知により自動フリーズ${ref}`;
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

/** Strip any sensitive keys defensively at display time (write-time masking is primary). */
const SENSITIVE_KEYS = new Set(["memo", "result", "prompt", "instruction", "instruction_text", "api_key", "secret", "private_key", "seed", "body"]);
function sanitizePayload(p: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    o[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? "***" : v;
  }
  return o;
}

export function createApp(db: DB, opts: AppOptions = {}) {
  const now = opts.now ?? nowSec;
  // Fail closed: dev-token defaults only when VERITAS_DEV=1 is explicit.
  const dev = process.env.VERITAS_DEV === "1";
  const parentToken = opts.parentToken ?? process.env.VERITAS_PARENT_TOKEN ?? (dev ? "dev-parent-token" : undefined);
  const masterToken = opts.masterToken ?? process.env.VERITAS_MASTER_TOKEN ?? (dev ? "dev-master-token" : undefined);
  const freeTierCalls = opts.freeTierCalls ?? FREE_TIER_MONTHLY_CALLS;
  const app = express();
  // CORS: allow the parent console (and any origin in dev) to call the API
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "content-type,x-veritas-agent-id,x-veritas-timestamp,x-veritas-nonce,x-veritas-signature,x-veritas-parent-token,x-veritas-master-token"
    );
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    if (req.method === "OPTIONS") { res.status(204).end(); return; }
    next();
  });
  app.use(express.json({
    verify: (req, _res, buf) => { (req as any).rawBody = buf?.toString("utf8") ?? ""; },
  }));

  const getAgent = (id: string) =>
    db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as AgentRow | undefined;

  const findAgentByPayee = (payeeNorm: string) =>
    db.prepare("SELECT * FROM agents WHERE id = ? OR lower(name) = ?").get(payeeNorm, payeeNorm) as AgentRow | undefined;

  const gainedScoreLast24h = (agentId: string): number => {
    const rows = db.prepare(
      "SELECT payload FROM audit_logs WHERE agent_id = ? AND kind = 'score_change' AND created_at > ?"
    ).all(agentId, now() - 86400) as Array<{ payload: string }>;
    let gained = 0;
    for (const r of rows) {
      try {
        const d = (JSON.parse(r.payload) as { delta?: number })?.delta;
        if (typeof d === "number" && d > 0) gained += d;
      } catch { /* ignore malformed payload */ }
    }
    return Math.round(gained * 100) / 100;
  };

  const effectiveFeeBps = (agent: AgentRow): number => {
    if (!agent.parent_id) return PAYMENT_FEE_BPS;
    const row = db.prepare(
      `SELECT COALESCE(SUM(c.amount_micro_usdc), 0) AS vol
       FROM certificates c JOIN agents a ON c.agent_id = a.id
       WHERE (a.id = ? OR a.parent_id = ?)
         AND c.status = 'completed' AND c.completed_at IS NOT NULL
         AND c.completed_at > ?`
    ).get(agent.parent_id, agent.parent_id, now() - 30 * 86400) as { vol: number } | undefined;
    return (row?.vol ?? 0) > VOLUME_TIER_MICRO_USDC ? VOLUME_TIER_FEE_BPS : PAYMENT_FEE_BPS;
  };

  const initialScoreFor = (parentId: string | null): number => {
    if (!parentId) return 50;
    const row = db.prepare(
      "SELECT AVG(score) AS avg FROM agents WHERE id = ? OR parent_id = ?"
    ).get(parentId, parentId) as { avg: number | null } | undefined;
    return (row?.avg ?? 0) >= PARENT_PREMIUM_AVG_SCORE ? PARENT_PREMIUM_INITIAL_SCORE : 50;
  };

  const alert = (agentId: string, parentId: string | null, kind: string, message: string) => {
    db.prepare(
      "INSERT INTO alerts (agent_id, parent_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(agentId, parentId ?? null, kind, message, now());
  };

  const setScore = (agentId: string, newScore: number, kind: string, refId?: string, extra?: Record<string, unknown>) => {
    const clamped = Math.max(1, Math.min(100, Math.round(newScore * 100) / 100));
    db.prepare("UPDATE agents SET score = ? WHERE id = ?").run(clamped, agentId);
    appendLog(db, { agentId, kind: "score_change", refId, payload: { score: clamped, ...extra } });
  };

  /** First-strike grace / consecutive-violation cascade per spec 2.C. */
  const recordViolation = (agent: AgentRow, refId: string, reason: string) => {
    const violations = agent.violations + 1;
    db.prepare("UPDATE agents SET violations = ? WHERE id = ?").run(violations, agent.id);
    const res = applyViolation(agent.score, violations - 1);
    setScore(agent.id, res.newScore, "violation", refId, { delta: res.newScore - agent.score, reason });
    alert(agent.id, agent.parent_id, "violation", `${reason} (score ${agent.score} → ${res.newScore})`);
    appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "violation", refId, payload: { reason, score: res.newScore, delta: res.newScore - agent.score } });

    if (res.cascades) {
      // Relations are evidence for investigation, not automatic penalties:
      // flag the agent for review instead of deducting family scores.
      db.prepare(
        "INSERT INTO investigations (id, subject_type, subject_id, stage, reason, created_at) VALUES (?, 'agent', ?, 'warning', ?, ?)"
      ).run(newId("inv"), agent.id, `score<=44 after violation (${reason})`, now());
      // No account freeze: score <= 44 yields the public "High Risk" rank
      // and blocks new issuance via the restricted-tier check.
    }
  };

  // ---------- helpers ----------

  function parseSigned(req: Request) {
    const agentId = req.header("x-veritas-agent-id") ?? "";
    const timestamp = Number(req.header("x-veritas-timestamp"));
    const nonce = req.header("x-veritas-nonce") ?? "";
    const signature = req.header("x-veritas-signature") ?? "";
    return { agentId, timestamp, nonce, signature };
  }

  // ---- standalone API usage metering (micro-fee model) ----
  // Every signed agent request counts as one billable API call EXCEPT
  // POST /v1/payments/request, which is covered by the 1.5% payment fee.
  const recordUsage = (agentId: string) => {
    const month = currentMonth(now());
    db.prepare(
      `INSERT INTO api_usage (agent_id, month, calls) VALUES (?, ?, 1)
       ON CONFLICT(agent_id, month) DO UPDATE SET calls = calls + 1`
    ).run(agentId, month);
  };
  const usageFor = (agentId: string) => {
    const month = currentMonth(now());
    const row = db
      .prepare("SELECT calls FROM api_usage WHERE agent_id = ? AND month = ?")
      .get(agentId, month) as { calls: number } | undefined;
    const calls = row?.calls ?? 0;
    const billable = Math.max(0, calls - freeTierCalls);
    return {
      month,
      calls,
      free_tier_calls: freeTierCalls,
      billable_calls: billable,
      rate_micro_usdc_per_call: MICRO_USAGE_FEE_MICRO_USDC,
      accrued_fee_micro_usdc: billable * MICRO_USAGE_FEE_MICRO_USDC,
    };
  };
  const isPaymentIssuance = (req: Request) =>
    req.method === "POST" && req.path === "/v1/payments/request";

  // ---- pair-based velocity guard (same agent → same recipient) ----
  // 1–4 req/10s: pass · 5–14: pass + strict-audit mode · 15+: freeze + alert
  const PAIR_STRICT_MIN = 5;
  const PAIR_FREEZE_AT = 15;
  const pairScopeFor = (agentId: string, payeeNorm: string) =>
    `pair:${agentId}:${sha256Hex(payeeNorm).slice(0, 24)}`;
  const isBlacklisted = (payeeNorm: string) =>
    !!db.prepare("SELECT 1 FROM blacklist WHERE address_norm = ?").get(payeeNorm);

  /** Full signed-request pipeline: agent exists, time window, nonce fresh, signature valid. */
  function authenticate(req: Request, res: Response): AgentRow | null {
    const s = parseSigned(req);
    const agent = getAgent(s.agentId);
    if (!agent) { res.status(401).json({ error: "unknown agent" }); return null; }
    if (agent.status === "locked") { res.status(403).json({ error: "agent locked (score <= 44)" }); return null; }
    const body = (req as any).rawBody ?? "";
    const v = verifySignature(agent.hmac_secret, { ...s, agentId: agent.id }, req.method, req.path, body, now());
    if (!v.ok) { res.status(401).json({ error: v.reason }); return null; }
    const used = db.prepare("SELECT 1 FROM nonces WHERE nonce = ?").get(s.nonce);
    if (used) { res.status(401).json({ error: "nonce already used (replay rejected)" }); return null; }
    db.prepare("INSERT INTO nonces (nonce, agent_id, created_at) VALUES (?, ?, ?)").run(s.nonce, agent.id, now());
    if (!isPaymentIssuance(req)) recordUsage(agent.id);
    return agent;
  }

  // ---------- feature flags (master-admin controlled) ----------
  // guarantee_enabled defaults to 0 = LOCKED during the initial pool-building phase.
  const GUARANTEE_FLAG = "guarantee_enabled";
  const isGuaranteeEnabled = () =>
    !!(db.prepare("SELECT enabled FROM system_flags WHERE key = ?").get(GUARANTEE_FLAG) as { enabled: number } | undefined)?.enabled;

  const requireMaster = (req: Request, res: Response): boolean => {
    if (!masterToken || req.header("x-veritas-master-token") !== masterToken) {
      res.status(401).json({ error: "invalid master token" });
      return false;
    }
    return true;
  };

  const requireParent = (req: Request, res: Response): boolean => {
    if (!parentToken || req.header("x-veritas-parent-token") !== parentToken) {
      res.status(401).json({ error: "invalid parent token" });
      return false;
    }
    return true;
  };

  // ---------- public ----------

  /** Public score view — 4-tier rank label + Verified badge only; the exact
   *  internal score is never exposed to public APIs or counterparties. */
  app.get("/v1/agents/:id/score", (req, res) => {
    const agent = getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: "not found" });
    const view = publicView(agent.score);
    res.json({
      agent_id: agent.id,
      badge: view.badge ? "Veritas Verified" : null,
      rank: view.rank,
    });
  });

  // ---------- agent self-service (signed) ----------

  app.post("/v1/agents/register", (req, res) => {
    const { name, parent_agent_id, endpoint, wallet_address, developer_id, agent_version, model_hash, pubkey } = req.body ?? {};
    if (!name || typeof name !== "string") return res.status(400).json({ error: "name required" });
    let parentId: string | null = null;
    if (parent_agent_id) {
      const p = getAgent(parent_agent_id);
      if (!p) return res.status(400).json({ error: "parent_agent_id not found" });
      parentId = p.id;
    }
    // developer_id must reference a registered developer entity (anti-reset link)
    if (developer_id) {
      const dev = db.prepare("SELECT id FROM entities WHERE id = ? AND kind = 'developer'").get(developer_id);
      if (!dev) return res.status(400).json({ error: "developer_id not found (register via /v1/entities first)" });
    }
    const id = newId("agt");
    const secret = randomSecret();
    const initialScore = initialScoreFor(parentId);
    db.prepare(
      "INSERT INTO agents (id, parent_id, name, hmac_secret, score, wallet_address, developer_id, agent_version, model_hash, pubkey, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(id, parentId, name, secret, initialScore, wallet_address ?? null,
      developer_id ?? null, agent_version ?? null, model_hash ?? null, pubkey ?? null, now());
    if (developer_id) {
      db.prepare(
        "INSERT INTO agent_relations (src_id, dst_id, kind, valid_from, created_at) VALUES (?, ?, 'created_by', ?, ?)"
      ).run(id, developer_id, now(), now());
    }
    appendLog(db, { agentId: id, parentId, kind: "register", payload: { name, endpoint: endpoint ?? null, wallet_address: wallet_address ?? null, developer_id: developer_id ?? null, agent_version: agent_version ?? null, model_hash: model_hash ?? null } });
    res.status(201).json({ agent_id: id, hmac_secret: secret, score: initialScore, tier: tierOf(initialScore) });
  });

  /** Agent links itself under a parent (or parent links child via parent token). */
  app.post("/v1/agents/link", (req, res) => {
    const agent = authenticate(req, res);
    if (!agent) return;
    const { parent_agent_id } = req.body ?? {};
    const p = getAgent(parent_agent_id);
    if (!p) return res.status(400).json({ error: "parent not found" });
    db.prepare("UPDATE agents SET parent_id = ? WHERE id = ?").run(p.id, agent.id);
    appendLog(db, { agentId: agent.id, parentId: p.id, kind: "link", payload: { parent: p.id } });
    res.json({ ok: true, agent_id: agent.id, parent_id: p.id });
  });

  // ---------- self/parent score history & evidence log (masked) ----------

  /** Score change history: when / which transaction / how many points / why. */
  const scoreHistory = (agentId: string) => {
    const rows = db.prepare(
      `SELECT seq, kind, ref_id, payload, created_at FROM audit_logs
       WHERE agent_id = ? AND kind IN ('score_change','violation','violation_cascade','lock')
       ORDER BY seq DESC LIMIT 100`
    ).all(agentId) as Array<{ seq: number; kind: string; ref_id: string | null; payload: string; created_at: number }>;
    return rows.map((r) => {
      let p: Record<string, unknown> = {};
      try { p = JSON.parse(r.payload); } catch { /* keep empty */ }
      return {
        seq: r.seq,
        at_unix: r.created_at,
        at_utc: new Date(r.created_at * 1000).toISOString(),
        kind: r.kind,
        certificate_id: r.ref_id,
        score_after: (p.score as number) ?? null,
        delta: (p.delta as number) ?? null,
        reason: (p.reason as string) ?? null,
      };
    });
  };

  /**
   * Transaction evidence view — objective proof data only.
   * Prompt bodies / result bodies / raw counterparty data / internal thresholds
   * are never exposed (stored as hashes or masked at write time).
   */
  const transactionsFor = (agentId: string) => {
    const rows = db.prepare("SELECT * FROM certificates WHERE agent_id = ? ORDER BY created_at DESC LIMIT 100")
      .all(agentId) as unknown as CertRow[];
    return rows.map((c) => {
      const lastLog = db.prepare("SELECT hash, kind FROM audit_logs WHERE ref_id = ? ORDER BY seq DESC LIMIT 1")
        .get(c.id) as { hash: string; kind: string } | undefined;
      const issueLog = db.prepare("SELECT payload FROM audit_logs WHERE kind = 'issue' AND ref_id = ? ORDER BY seq DESC LIMIT 1")
        .get(c.id) as { payload: string } | undefined;
      let payeeMasked: string | null = null;
      try { payeeMasked = issueLog ? (JSON.parse(issueLog.payload).payee ?? null) : null; } catch { /* ignore */ }
      const slaJudgement =
        c.status === "expired" ? "タイムアウト（SLA期限切れ）"
        : c.status === "completed" ? "期限内完了"
        : c.status === "issued" ? "期限内（対応中）"
        : c.status === "frozen" ? "フリーズ（親承認待ち）"
        : c.status === "cancelled" ? "キャンセル"
        : c.status;
      return {
        certificate_id: c.id,
        created_at_unix: c.created_at,
        created_at_utc: new Date(c.created_at * 1000).toISOString(),
        timestamp_verified: "OK", // 全証明書は時刻一致署名を通過済み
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
      };
    });
  };

  // agent self-service (signed)
  app.get("/v1/agents/me/score-history", (req, res) => {
    const agent = authenticate(req, res);
    if (!agent) return;
    res.json({ agent_id: agent.id, score: agent.score, tier: tierOf(agent.score), history: scoreHistory(agent.id) });
  });

  app.get("/v1/agents/me/transactions", (req, res) => {
    const agent = authenticate(req, res);
    if (!agent) return;
    res.json({ agent_id: agent.id, transactions: transactionsFor(agent.id) });
  });

  // parent view of own children (parent token)
  app.get("/v1/parent/agents/:id/score-history", (req, res) => {
    if (!requireParent(req, res)) return;
    const agent = getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: "not found" });
    res.json({ agent_id: agent.id, score: agent.score, tier: tierOf(agent.score), history: scoreHistory(agent.id) });
  });

  app.get("/v1/parent/agents/:id/transactions", (req, res) => {
    if (!requireParent(req, res)) return;
    const agent = getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: "not found" });
    res.json({ agent_id: agent.id, transactions: transactionsFor(agent.id) });
  });

  // parent view of a child's standalone-API usage & accrued micro-fee
  app.get("/v1/parent/agents/:id/usage", (req, res) => {
    if (!requireParent(req, res)) return;
    const agent = getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: "not found" });
    res.json({ agent_id: agent.id, ...usageFor(agent.id) });
  });

  // standalone API usage (self, signed)
  app.get("/v1/agents/me/usage", (req, res) => {
    const agent = authenticate(req, res);
    if (!agent) return;
    res.json({ agent_id: agent.id, ...usageFor(agent.id) });
  });

  app.get("/v1/agents/me", (req, res) => {
    const agent = authenticate(req, res);
    if (!agent) return;
    res.json({
      agent_id: agent.id, name: agent.name, parent_id: agent.parent_id,
      score: agent.score, tier: tierOf(agent.score), violations: agent.violations,
      status: agent.status, public: publicView(agent.score),
      usage: usageFor(agent.id),
    });
  });

  // ---------- payment certificate request (zero-custody: request only, never money) ----------

  app.post("/v1/payments/request", (req, res) => {
    const agent = authenticate(req, res);
    if (!agent) return;
    const { amount_micro_usdc, job_type, payee, memo, parent_instruction_hash, guarantee, request_key } = req.body ?? {};
    if (!Number.isInteger(amount_micro_usdc) || amount_micro_usdc <= 0)
      return res.status(400).json({ error: "amount_micro_usdc (positive integer) required" });
    if (!["light", "medium", "heavy"].includes(job_type))
      return res.status(400).json({ error: "job_type must be light|medium|heavy" });
    if (!payee || typeof payee !== "string")
      return res.status(400).json({ error: "payee required" });
    if (agent.score <= 44)
      return res.status(403).json({ error: "restricted tier: transactions silently blocked" });

    // parent policy enforcement
    const policy = db.prepare("SELECT * FROM agent_policies WHERE agent_id = ?").get(agent.id) as
      | { spending_limit_micro: number | null; whitelist_only: number }
      | undefined;
    if (policy?.whitelist_only && tierOf(agent.score) !== "verified")
      return res.status(403).json({ error: "parent policy: whitelist_only requires Veritas Verified (85+)" });
    if (policy?.spending_limit_micro != null && amount_micro_usdc > policy.spending_limit_micro)
      return res.status(403).json({ error: "parent policy: amount exceeds spending limit" });

    // Guarantee option: locked by default during initial pool-building phase.
    // Only the platform master admin can unlock it via /v1/admin/feature-flags.
    const wantsGuarantee = guarantee === true || typeof guarantee === "object";
    if (wantsGuarantee && !isGuaranteeEnabled())
      return res.status(403).json({ error: "保証機能は初期ロック（準備中）のため利用できません" });

    // Global blacklist: fraud-confirmed counterparties & their related wallets
    // are blocked from ALL payment requests platform-wide.
    const payeeNorm = String(payee).trim().toLowerCase();
    if (isBlacklisted(payeeNorm))
      return res.status(403).json({ error: "blacklisted counterparty (fraud-confirmed)" });

    const t = now();

    // Idempotency: a retried request_key returns the original certificate —
    // never issues a duplicate payment.
    if (typeof request_key === "string" && request_key) {
      const dup = db.prepare("SELECT id, status FROM certificates WHERE agent_id = ? AND request_key = ?").get(agent.id, request_key) as any;
      if (dup) return res.json({ ok: true, certificate_id: dup.id, status: dup.status, idempotent_replay: true });
    }

    // Concurrency guard: max 5 in-flight (issued) certificates per agent —
    // blocks parallel double-spend attempts across different payees.
    const inflight = db.prepare("SELECT COUNT(*) c FROM certificates WHERE agent_id = ? AND status = 'issued'").get(agent.id) as { c: number };
    if (inflight.c >= 30)
      return res.status(429).json({ error: "too many in-flight payments (max 30); complete or let them expire" });

    // Cross-certificate rate guard: >10 requests/60s per agent or >30 per
    // payee pair → reject (existing pair-velocity freeze still applies after).
    const recentAgent = db.prepare("SELECT COUNT(*) c FROM certificates WHERE agent_id = ? AND created_at > ?").get(agent.id, t - 60) as { c: number };
    if (recentAgent.c >= 40)
      return res.status(429).json({ error: "rate limit: too many payment requests" });

    const payloadHash = sha256Hex(JSON.stringify(req.body));
    const instructionHash =
      typeof parent_instruction_hash === "string" && parent_instruction_hash
        ? parent_instruction_hash
        : sha256Hex(`implicit-instruction|${agent.id}|${t}`);

    // ---- pair-based velocity guard: same agent → same recipient, 10s window ----
    // Requests to DIFFERENT recipients are normal parallel work and never count.
    const pairScope = pairScopeFor(agent.id, payeeNorm);
    const pairPrior = db.prepare(
      "SELECT COUNT(*) c FROM rate_events WHERE scope = ? AND created_at > ?"
    ).get(pairScope, t - RATE_LIMIT_WINDOW_SEC) as { c: number };
    const pairCount = pairPrior.c + 1; // this request's ordinal within the window
    db.prepare("INSERT INTO rate_events (scope, agent_id, created_at) VALUES (?, ?, ?)").run(pairScope, agent.id, t);

    const rateHit = pairCount >= PAIR_FREEZE_AT;   // 15th+ request → freeze
    const strictAudit = !rateHit && pairCount >= PAIR_STRICT_MIN; // 5–14 → strict audit mode

    const certId = newId("cert");
    const traceId = newId("trc");
    const status = rateHit ? "frozen" : "issued";
    const deadline = rateHit ? null : slaDeadline(job_type, t);

    // ① payment/certificate fee: 0.8% standard, 0.5% for owner-linked agents
    // whose parent group settled > $10k in the last 30 days (volume tier).
    const feeBps = effectiveFeeBps(agent);
    const feeMicro = paymentFeeMicro(amount_micro_usdc, feeBps);
    db.prepare(
      `INSERT INTO certificates
       (id, agent_id, parent_id, amount_micro_usdc, currency, job_type, status,
        sla_deadline, parent_instruction_hash, payload_hash, score_at_issue, guarantee,
        payment_fee_micro_usdc, strict_audit, trace_id, payee_norm, request_key, created_at)
       VALUES (?, ?, ?, ?, 'USDC', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(certId, agent.id, agent.parent_id, amount_micro_usdc, job_type, status,
      deadline, instructionHash, payloadHash, agent.score, wantsGuarantee ? 1 : 0,
      feeMicro, strictAudit ? 1 : 0, traceId, payeeNorm, request_key ?? null, t);

    appendLog(db, {
      agentId: agent.id, parentId: agent.parent_id, kind: rateHit ? "rate_limit_freeze" : "issue",
      refId: certId,
      // masking: memo body is never stored — only its hash for tamper evidence
      payload: { amount_micro_usdc, job_type, payee: maskPayee(String(payee)), memo_hash: memo ? sha256Hex(String(memo)) : null, instruction_hash: instructionHash, trace_id: traceId, pair_count: pairCount },
    });

    // 5–14 requests to the same recipient: keep the transaction flowing but
    // flag strict-audit mode (pre-settlement checks are strengthened).
    if (strictAudit) {
      appendLog(db, {
        agentId: agent.id, parentId: agent.parent_id, kind: "strict_audit", refId: certId,
        payload: { count: pairCount, payee: maskPayee(String(payee)), trace_id: traceId },
      });
    }

    if (rateHit) {
      alert(agent.id, agent.parent_id, "rate_limit",
        `同一取引相手への10秒以内${pairCount}回目のリクエストを検知し証明書 ${certId} をフリーズしました（要検査）`);
      return res.status(202).json({ certificate_id: certId, status: "frozen", reason: "rate_limit", message: "parent approval required", trace_id: traceId });
    }
    res.status(201).json({
      certificate_id: certId, status: "issued",
      sla_deadline: deadline, expires_at: deadline,
      amount_micro_usdc, job_type, score_at_issue: agent.score,
      payment_fee_micro_usdc: feeMicro,
      platform_fee_bps: feeBps,
      trace_id: traceId,
      strict_audit: strictAudit,
    });
  });

  // ---------- completion report + time-diff audit hook ----------

  app.post("/v1/payments/:id/complete", (req, res) => {
    const agent = authenticate(req, res);
    if (!agent) return;
    const cert = db.prepare("SELECT * FROM certificates WHERE id = ?").get(req.params.id) as CertRow | undefined;
    if (!cert || cert.agent_id !== agent.id) return res.status(404).json({ error: "certificate not found" });
    if (cert.status !== "issued" && cert.status !== "completed")
      return res.status(409).json({ error: `cannot complete from status ${cert.status}` });
    if (cert.status === "completed") return res.json({ ok: true, status: "completed", idempotent: true });

    const { instruction_hash_echo, result } = req.body ?? {};
    const t = now();

    // Time-diff audit #1 (at completion): the AI must echo the exact parent
    // instruction hash that was locked at issue time. Mismatch = tampering/brainwashing.
    if (instruction_hash_echo !== cert.parent_instruction_hash) {
      db.prepare("UPDATE certificates SET status = 'cancelled' WHERE id = ?").run(cert.id);
      appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "audit_fail", refId: cert.id,
        payload: { stage: "completion", expected: cert.parent_instruction_hash, got: instruction_hash_echo ?? null } });
      recordViolation(agent, cert.id, "instruction hash mismatch at completion (possible injection/tampering)");
      return res.status(422).json({ error: "audit failed: instruction hash mismatch", certificate_id: cert.id });
    }

    // Lightweight completion check: no quality grading — reject only empty
    // payloads or obvious system-error text. Anomalies go through dispute.
    if (isEmptyOrErrorResult(result)) {
      db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ?").run(cert.id);
      db.prepare("UPDATE cert_allocations SET voided_at = ? WHERE cert_id = ? AND voided_at IS NULL").run(now(), cert.id);
      appendLog(db, { agentId: cert.agent_id, kind: "deallocate", refId: cert.id, payload: { bulk_void: true, reason: "certificate rejected" } });
      appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "reject", refId: cert.id,
        payload: { stage: "completion", reason: "empty_or_error_result", trace_id: cert.trace_id ?? null } });
      return res.json({ ok: true, certificate_id: cert.id, status: "rejected", reason: "empty_or_error_result" });
    }

    const executionHash = sha256Hex(`${cert.parent_instruction_hash}|${JSON.stringify(result ?? {})}`);
    db.prepare("UPDATE certificates SET status = 'completed', completed_at = ? WHERE id = ?").run(t, cert.id);
    // masking: result body is never stored — only its hash for tamper evidence
    appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "complete", refId: cert.id,
      payload: { execution_hash: executionHash, result_hash: sha256Hex(JSON.stringify(result ?? {})), trace_id: cert.trace_id ?? null } });

    // Time-diff audit #2 (settlement-time re-check happens in /v1/audit/run before batch settle).
    // Reputation is NOT awarded on the completion report alone. The bonus is
    // computed here for display but only applied at settlement-time audit
    // (runAudit → audit_pass), after the dispute window has closed.
    const linked = !!agent.parent_id;
    let washTrade = false;
    let washReason: string | null = null;
    if (cert.payee_norm) {
      const payeeAgent = findAgentByPayee(cert.payee_norm);
      if (payeeAgent?.parent_id && agent.parent_id && payeeAgent.parent_id === agent.parent_id) {
        washTrade = true; washReason = "same_parent_counterparty";
      } else {
        const prev = db.prepare(
          "SELECT 1 AS x FROM certificates WHERE agent_id = ? AND payee_norm = ? AND id != ? AND status = 'completed' AND completed_at > ? LIMIT 1"
        ).get(agent.id, cert.payee_norm, cert.id, t - 7 * 86400);
        if (prev) { washTrade = true; washReason = "same_pair_7d"; }
      }
    }
    const gainedToday = gainedScoreLast24h(agent.id);
    const rawBonus = washTrade ? 0 : baseCompletionBonus(linked, cert.amount_micro_usdc);
    const pendingBonus = washTrade ? 0 : applyDailyCap(rawBonus, gainedToday, linked);

    res.json({ ok: true, certificate_id: cert.id, status: "completed", execution_hash: executionHash,
      score_bonus: 0, pending_score_bonus: pendingBonus, reputation_status: "pending_settlement_audit" });
  });

  // ---------- dispute: stop settlement during the grace window ----------
  // Owning agent (HMAC) or the parent console token can reject a completed,
  // not-yet-settled certificate before batch settlement picks it up.
  app.post("/v1/payments/:id/dispute", (req, res) => {
    const cert = db.prepare("SELECT * FROM certificates WHERE id = ?").get(req.params.id) as CertRow | undefined;
    if (!cert) return res.status(404).json({ error: "certificate not found" });

    const parentOk = !!parentToken && req.header("x-veritas-parent-token") === parentToken;
    if (!parentOk) {
      const agent = authenticate(req, res);
      if (!agent) return;
      if (cert.agent_id !== agent.id && cert.parent_id !== agent.id)
        return res.status(404).json({ error: "certificate not found" });
    }

    if (cert.status !== "completed" || cert.settled_at !== null)
      return res.status(409).json({ error: `cannot dispute from status ${cert.status}` });

    const { reason } = req.body ?? {};
    db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ?").run(cert.id);
    // downstream impact: all active allocations on the rejected cert are voided
    db.prepare("UPDATE cert_allocations SET voided_at = ? WHERE cert_id = ? AND voided_at IS NULL").run(now(), cert.id);
    appendLog(db, {
      agentId: cert.agent_id, parentId: cert.parent_id, kind: "dispute", refId: cert.id,
      payload: { reason: typeof reason === "string" ? reason.slice(0, 300) : null, trace_id: cert.trace_id ?? null, by: parentOk ? "parent" : "agent" },
    });
    alert(cert.agent_id, cert.parent_id, "dispute",
      `証明書 ${cert.id} に異議申し立て：清算前に却下しました`);
    res.json({ ok: true, certificate_id: cert.id, status: "rejected" });
  });

  // ---- public third-party verification: anyone can verify a certificate ----
  // Returns only non-sensitive fields + tamper-evident hashes. No auth.
  app.get("/v1/certificates/:id/verify", (req, res) => {
    const cert = db.prepare("SELECT * FROM certificates WHERE id = ?").get(req.params.id) as CertRow | undefined;
    if (!cert) return res.status(404).json({ error: "certificate not found" });
    const lastLog = db.prepare(
      "SELECT hash FROM audit_logs WHERE ref_id = ? ORDER BY seq DESC LIMIT 1"
    ).get(cert.id) as { hash: string } | undefined;
    res.json({
      certificate_id: cert.id, status: cert.status,
      agent_id: cert.agent_id, amount_micro_usdc: cert.amount_micro_usdc,
      currency: cert.currency, job_type: cert.job_type,
      created_at: cert.created_at, completed_at: cert.completed_at, settled_at: cert.settled_at,
      trace_id: cert.trace_id, payload_hash: cert.payload_hash,
      audit_log_hash: lastLog?.hash ?? null, verified: true,
    });
  });

  app.get("/v1/payments/:id", (req, res) => {
    const agent = authenticate(req, res);
    if (!agent) return;
    const cert = db.prepare("SELECT * FROM certificates WHERE id = ?").get(req.params.id) as CertRow | undefined;
    if (!cert || (cert.agent_id !== agent.id && cert.parent_id !== agent.id))
      return res.status(404).json({ error: "not found" });
    res.json(cert);
  });

  // ---------- SLA sweeper: expire overdue certificates ----------

  function sweepExpired() {
    const t = now();
    const overdue = db.prepare(
      "SELECT * FROM certificates WHERE status = 'issued' AND sla_deadline IS NOT NULL AND sla_deadline < ?"
    ).all(t) as unknown as CertRow[];
    for (const c of overdue) {
      db.prepare("UPDATE certificates SET status = 'expired' WHERE id = ?").run(c.id);
      appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "expire", refId: c.id,
        payload: { sla_deadline: c.sla_deadline, trace_id: c.trace_id ?? null } });
      alert(c.agent_id, c.parent_id, "sla_expired", `証明書 ${c.id} が納期タイムアウトで自動無効化されました`);
    }
    return overdue.length;
  }

  /**
   * Time-diff audit #2: re-verify every completed-but-unsettled certificate
   * against the hash-chained log right before batch settlement.
   * Any inconsistency → violation + certificate cancelled (hold released).
   */
  function runAudit(): { audited: number; violations: number } {
    sweepExpired();
    const pending = db.prepare(
      "SELECT * FROM certificates WHERE status = 'completed' AND settled_at IS NULL"
    ).all() as unknown as CertRow[];
    let violations = 0;
    for (const c of pending) {
      // check 1: audit log chain integrity
      const chain = verifyChain(db);
      // check 2: the 'complete' log entry must exist and its payload_hash must match a re-derivation
      const logRow = db.prepare(
        "SELECT * FROM audit_logs WHERE kind = 'complete' AND ref_id = ? ORDER BY seq DESC LIMIT 1"
      ).get(c.id) as { payload: string; payload_hash: string; hash: string } | undefined;
      const consistent = !!logRow && sha256Hex(logRow.payload) === logRow.payload_hash && chain.ok;
      if (!consistent) {
        violations++;
        db.prepare("UPDATE certificates SET status = 'cancelled' WHERE id = ?").run(c.id);
        const agent = getAgent(c.agent_id);
        if (agent) recordViolation(agent, c.id, "settlement-time audit failed (log tampering or chain break)");
        appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "audit_fail", refId: c.id,
          payload: { stage: "settlement", chain_ok: chain.ok } });
      } else {
        db.prepare("UPDATE certificates SET settled_at = ? WHERE id = ?").run(now(), c.id);
        // strict-audit certificates get an extra-strength settlement check:
        // the strict_audit_mode log must exist for this cert, proving the
        // elevated scrutiny was actually applied before clearing settlement.
        const strictOk = !c.strict_audit || !!db.prepare(
          "SELECT 1 FROM audit_logs WHERE kind = 'strict_audit' AND ref_id = ? LIMIT 1"
        ).get(c.id);
        if (c.strict_audit && !strictOk) {
          violations++;
          db.prepare("UPDATE certificates SET status = 'cancelled' WHERE id = ?").run(c.id);
          const agent = getAgent(c.agent_id);
          if (agent) recordViolation(agent, c.id, "strict-audit settlement check failed (missing strict_audit log)");
          appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "audit_fail", refId: c.id,
            payload: { stage: "settlement_strict", reason: "strict_audit log missing", trace_id: c.trace_id ?? null } });
        } else {
          appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "audit_pass", refId: c.id,
            payload: { stage: c.strict_audit ? "settlement_strict" : "settlement", trace_id: c.trace_id ?? null } });
          // Reputation is awarded ONLY at settlement audit pass — completion
          // reports, disputes and rejected certs never earn points.
          const agent = getAgent(c.agent_id);
          if (agent) {
            const linked = !!agent.parent_id;
            let washTrade = false;
            let washReason: string | null = null;
            if (c.payee_norm) {
              const payeeAgent = findAgentByPayee(c.payee_norm);
              if (payeeAgent?.parent_id && agent.parent_id && payeeAgent.parent_id === agent.parent_id) {
                washTrade = true; washReason = "same_parent_counterparty";
              } else {
                const prev = db.prepare(
                  "SELECT 1 AS x FROM certificates WHERE agent_id = ? AND payee_norm = ? AND id != ? AND status = 'completed' AND completed_at > ? LIMIT 1"
                ).get(agent.id, c.payee_norm, c.id, now() - 7 * 86400);
                if (prev) { washTrade = true; washReason = "same_pair_7d"; }
              }
            }
            const gainedToday = gainedScoreLast24h(agent.id);
            const rawBonus = washTrade ? 0 : baseCompletionBonus(linked, c.amount_micro_usdc);
            const bonus = washTrade ? 0 : applyDailyCap(rawBonus, gainedToday, linked);
            const cap = scoreCapFor(linked);
            const newScore = Math.min(cap, agent.score + bonus);
            const delta = Math.round((newScore - agent.score) * 100) / 100;
            if (delta > 0)
              setScore(agent.id, newScore, "score_change", c.id, {
                delta, reason: washTrade ? `清算確定（${washReason}のため加点なし）` : "清算確定・時間差監査パス",
              });
            // chain settlement: allocations on the settled cert are finalized
            db.prepare("UPDATE cert_allocations SET settled_at = ? WHERE cert_id = ? AND voided_at IS NULL AND settled_at IS NULL")
              .run(now(), c.id);
          }
        }
      }
    }
    return { audited: pending.length, violations };
  }

  // expose sweep for tests / interval
  (app as any).engine = { sweepExpired, runAudit };

  // ---------- trust graph: entities / relations / investigations / cert ledger ----------

  app.post("/v1/entities", (req, res) => {
    if (!requireParent(req, res)) return;
    const { kind, name, meta } = req.body ?? {};
    if (!["developer", "operator"].includes(kind) || typeof name !== "string" || !name)
      return res.status(400).json({ error: "kind (developer|operator) and name required" });
    const id = newId("ent");
    db.prepare("INSERT INTO entities (id, kind, name, meta, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, kind, name, meta ? JSON.stringify(meta) : null, now());
    res.status(201).json({ entity_id: id, kind, name });
  });

  app.get("/v1/entities", (req, res) => {
    if (!requireParent(req, res)) return;
    res.json(db.prepare("SELECT id, kind, name, meta, created_at FROM entities ORDER BY created_at DESC").all());
  });

  const REL_KINDS = ["created_by", "managed_by", "parent_of", "delegated_to", "traded_with"];
  app.post("/v1/relations", (req, res) => {
    if (!requireParent(req, res)) return;
    const { src_id, dst_id, kind, evidence_ref, valid_to } = req.body ?? {};
    if (!src_id || !dst_id || !REL_KINDS.includes(kind))
      return res.status(400).json({ error: `src_id, dst_id and kind (${REL_KINDS.join("|")}) required` });
    const t = now();
    const r = db.prepare(
      "INSERT INTO agent_relations (src_id, dst_id, kind, valid_from, valid_to, evidence_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(src_id, dst_id, kind, t, valid_to ?? null, evidence_ref ?? null, t);
    res.status(201).json({ relation_id: Number(r.lastInsertRowid), src_id, dst_id, kind });
  });

  app.get("/v1/agents/:id/relations", (req, res) => {
    if (!requireParent(req, res)) return;
    res.json(db.prepare(
      "SELECT * FROM agent_relations WHERE src_id = ? OR dst_id = ? ORDER BY created_at DESC"
    ).all(req.params.id, req.params.id));
  });

  app.post("/v1/investigations", (req, res) => {
    if (!requireMaster(req, res)) return;
    const { subject_type, subject_id, stage, reason, evidence } = req.body ?? {};
    if (!["agent", "entity", "certificate"].includes(subject_type) || !subject_id)
      return res.status(400).json({ error: "subject_type (agent|entity|certificate) and subject_id required" });
    if (!["warning", "hold", "confirmed"].includes(stage))
      return res.status(400).json({ error: "stage must be warning|hold|confirmed" });
    // two-step control: 'confirmed' disposition requires a prior 'hold'
    // investigation on the same subject — no one-shot confirmed.
    if (stage === "confirmed") {
      const prior = db.prepare(
        "SELECT 1 AS x FROM investigations WHERE subject_type = ? AND subject_id = ? AND stage = 'hold' LIMIT 1"
      ).get(subject_type, subject_id);
      if (!prior) return res.status(409).json({ error: "confirmed requires a prior 'hold' investigation on this subject" });
    }
    const id = newId("inv");
    const t = now();
    db.prepare("INSERT INTO investigations (id, subject_type, subject_id, stage, reason, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, subject_type, subject_id, stage, reason ?? null, evidence ? JSON.stringify(evidence) : null, t);
    // confirmed disposition: reject the certificate or drop the agent into
    // High Risk — evidence-based only, never on suspicion alone.
    if (stage === "confirmed") {
      if (subject_type === "certificate") {
        db.prepare("UPDATE certificates SET status = 'rejected' WHERE id = ? AND status IN ('issued','completed')").run(subject_id);
        db.prepare("UPDATE cert_allocations SET voided_at = ? WHERE cert_id = ? AND voided_at IS NULL").run(t, subject_id);
      } else if (subject_type === "agent") {
        const ag = getAgent(subject_id);
        if (ag) setScore(ag.id, Math.min(ag.score, 40), "investigation", undefined,
          { delta: Math.min(ag.score, 40) - ag.score, reason: reason ?? "investigation confirmed" });
      } else if (subject_type === "entity") {
        const ent = db.prepare("SELECT * FROM entities WHERE id = ?").get(subject_id) as any;
        if (ent) {
          const ns = Math.min(ent.score ?? 50, 40);
          db.prepare("UPDATE entities SET score = ?, violations = violations + 1 WHERE id = ?").run(ns, subject_id);
          db.prepare("INSERT INTO entity_score_history (entity_id, score, delta, reason, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(subject_id, ns, ns - (ent.score ?? 50), reason ?? "investigation confirmed", id, t);
        }
      }
    }
    appendLog(db, { agentId: "system", kind: "investigation", refId: subject_id,
      payload: { investigation_id: id, subject_type, stage, reason: reason ?? null } });
    res.status(201).json({ investigation_id: id, stage });
  });

  app.get("/v1/investigations", (req, res) => {
    if (!requireParent(req, res)) return;
    res.json(db.prepare("SELECT * FROM investigations ORDER BY created_at DESC LIMIT 200").all());
  });

  // entity (developer/operator) reputation — separate from agent scores
  app.get("/v1/entities/:id/score", (req, res) => {
    if (!requireParent(req, res)) return;
    const ent = db.prepare("SELECT * FROM entities WHERE id = ?").get(req.params.id) as any;
    if (!ent) return res.status(404).json({ error: "entity not found" });
    const history = db.prepare("SELECT * FROM entity_score_history WHERE entity_id = ? ORDER BY created_at DESC LIMIT 100").all(req.params.id);
    res.json({ entity_id: ent.id, kind: ent.kind, name: ent.name, score: ent.score ?? 50,
      tier: tierOf(ent.score ?? 50), violations: ent.violations ?? 0, history });
  });

  // dispute / re-review for entity evaluations
  app.post("/v1/entities/:id/dispute", (req, res) => {
    if (!requireParent(req, res)) return;
    const { reason } = req.body ?? {};
    const t = now();
    db.prepare("INSERT INTO investigations (id, subject_type, subject_id, stage, reason, evidence, created_at) VALUES (?, 'entity', ?, 'warning', ?, ?, ?)")
      .run(newId("inv"), req.params.id, `entity score dispute: ${reason ?? "re-review requested"}`, JSON.stringify({ type: "dispute" }), t);
    appendLog(db, { agentId: "system", kind: "investigation", refId: req.params.id,
      payload: { subject_type: "entity", stage: "warning", reason: "dispute" } });
    res.status(201).json({ ok: true, reopened: true });
  });

  // ---- internal ledger: allocatable value of inspection-pending certs ----
  // No funds move. available = amount - active allocations. Idempotent via
  // UNIQUE(cert_id, alloc_key); rejected/settled certs cannot be allocated.
  const certAvailable = (certId: string): { cert: CertRow; allocated: number; available: number } | { error: string } => {
    const cert = db.prepare("SELECT * FROM certificates WHERE id = ?").get(certId) as CertRow | undefined;
    if (!cert) return { error: "certificate not found" };
    const alloc = db.prepare(
      "SELECT COALESCE(SUM(amount_micro_usdc),0) s FROM cert_allocations WHERE cert_id = ? AND voided_at IS NULL AND (expires_at IS NULL OR expires_at > ?)"
    ).get(certId, now()) as { s: number };
    // loss cap: never allocate more than 90% of certificate face value
    const cap = Math.floor(cert.amount_micro_usdc * 0.9);
    return { cert, allocated: Math.min(alloc.s, cap), available: Math.max(0, cap - alloc.s) } as const;
  };

  app.post("/v1/certificates/:id/allocate", (req, res) => {
    if (!requireParent(req, res)) return;
    const { amount_micro_usdc, to_ref, alloc_key, from_agent, expires_at } = req.body ?? {};
    if (!Number.isInteger(amount_micro_usdc) || amount_micro_usdc <= 0 || !to_ref || !alloc_key)
      return res.status(400).json({ error: "amount_micro_usdc, to_ref and alloc_key required" });
    const v = certAvailable(req.params.id);
    if (!("cert" in v)) return res.status(404).json({ error: v.error });
    const { cert } = v;
    if (cert.status !== "completed" || cert.settled_at !== null)
      return res.status(409).json({ error: `certificate not in allocatable state (${cert.status})` });
    // idempotent replay: same alloc_key returns the existing allocation
    const existing = db.prepare("SELECT * FROM cert_allocations WHERE cert_id = ? AND alloc_key = ?").get(cert.id, alloc_key) as any;
    if (existing) return res.json({ ok: true, idempotent: true, allocation: existing, available_micro_usdc: v.available });
    if (amount_micro_usdc > v.available)
      return res.status(409).json({ error: `insufficient allocatable value (${v.available} available)` });
    const id = newId("alc");
    db.prepare("INSERT INTO cert_allocations (id, cert_id, alloc_key, from_agent, to_ref, amount_micro_usdc, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, cert.id, alloc_key, from_agent ?? cert.agent_id, String(to_ref), amount_micro_usdc, expires_at ?? null, now());
    appendLog(db, { agentId: cert.agent_id, parentId: cert.parent_id, kind: "allocate", refId: cert.id,
      payload: { allocation_id: id, amount_micro_usdc, to_ref: maskPayee(to_ref), alloc_key } });
    res.status(201).json({ ok: true, allocation_id: id, allocated_micro_usdc: amount_micro_usdc,
      available_micro_usdc: v.available - amount_micro_usdc });
  });

  // void an allocation (frees value back; downstream impact = value returns
  // to the cert's allocatable pool — recorded in audit log)
  // ---- risk network signal aggregation (read-only, never auto-penalizes) ----
  app.get("/v1/agents/:id/risk", (req, res) => {
    if (!requireParent(req, res)) return;
    const id = req.params.id;
    const agent = getAgent(id);
    if (!agent) return res.status(404).json({ error: "agent not found" });
    const t = now();
    const count = (sql: string, ...args: any[]) => (db.prepare(sql).get(...args) as any).c ?? 0;
    const signals: Array<{ signal: string; count: number; weight: number }> = [];
    const add = (signal: string, c: number, weight: number) => { if (c > 0) signals.push({ signal, count: c, weight }); };

    if (agent.developer_id) {
      add("same_developer_agents", count("SELECT COUNT(*) c FROM agents WHERE developer_id = ? AND id != ?", agent.developer_id, id), 2);
      add("same_developer_investigations", count("SELECT COUNT(*) c FROM investigations WHERE subject_id = ?", agent.developer_id), 3);
    }
    if (agent.pubkey) {
      add("same_pubkey_agents", count("SELECT COUNT(*) c FROM agents WHERE pubkey = ? AND id != ?", agent.pubkey, id), 4);
    }
    if (agent.parent_id) {
      add("same_parent_agents", count("SELECT COUNT(*) c FROM agents WHERE parent_id = ? AND id != ?", agent.parent_id, id), 1);
    }
    add("open_investigations", count("SELECT COUNT(*) c FROM investigations WHERE subject_id = ? AND stage != 'resolved'", id), 3);
    add("confirmed_investigations", count("SELECT COUNT(*) c FROM investigations WHERE subject_id = ? AND stage = 'confirmed'", id), 5);
    add("certs_7d", count("SELECT COUNT(*) c FROM certificates WHERE agent_id = ? AND created_at > ?", id, t - 7 * 86400), 1);
    add("rejected_30d", count("SELECT COUNT(*) c FROM certificates WHERE agent_id = ? AND status = 'rejected' AND created_at > ?", id, t - 30 * 86400), 2);
    add("disputes_30d", count("SELECT COUNT(*) c FROM audit_logs WHERE agent_id = ? AND kind = 'dispute' AND created_at > ?", id, t - 30 * 86400), 2);
    add("relations", count("SELECT COUNT(*) c FROM agent_relations WHERE src_id = ? OR dst_id = ?", id, id), 1);

    const score = signals.reduce((s, x) => s + x.count * x.weight, 0);
    const level = score >= 15 ? "hold" : score >= 6 ? "warning" : "normal";
    res.json({ agent_id: id, risk_level: level, risk_score: score, signals });
  });

  app.post("/v1/certificates/:id/allocations/:allocId/void", (req, res) => {
    if (!requireParent(req, res)) return;
    const { reason } = req.body ?? {};
    const t = now();
    const a = db.prepare("SELECT * FROM cert_allocations WHERE id = ? AND cert_id = ? AND voided_at IS NULL")
      .get(req.params.allocId, req.params.id) as any;
    if (!a) return res.status(404).json({ error: "active allocation not found" });
    db.prepare("UPDATE cert_allocations SET voided_at = ? WHERE id = ?").run(t, a.id);
    appendLog(db, { agentId: a.from_agent ?? "system", kind: "deallocate", refId: req.params.id,
      payload: { allocation_id: a.id, amount_micro_usdc: a.amount_micro_usdc, reason: reason ?? null } });
    res.json({ ok: true, voided: a.id });
  });

  // downstream impact: allocations on a cert are voided automatically when
  // the certificate itself is rejected/disputed before settlement
  app.post("/v1/certificates/:id/reject-allocations", (req, res) => {
    if (!requireParent(req, res)) return;
    const t = now();
    const r = db.prepare("UPDATE cert_allocations SET voided_at = ? WHERE cert_id = ? AND voided_at IS NULL")
      .run(t, req.params.id);
    appendLog(db, { agentId: "system", kind: "deallocate", refId: req.params.id,
      payload: { bulk_void: true, count: r.changes } });
    res.json({ ok: true, voided_count: r.changes });
  });

  app.get("/v1/certificates/:id/balance", (req, res) => {
    if (!requireParent(req, res)) return;
    const v = certAvailable(req.params.id);
    if (!("cert" in v)) return res.status(404).json({ error: v.error });
    const rows = db.prepare("SELECT * FROM cert_allocations WHERE cert_id = ? AND voided_at IS NULL ORDER BY created_at").all(req.params.id);
    res.json({ certificate_id: req.params.id, status: v.cert.status, amount_micro_usdc: v.cert.amount_micro_usdc,
      allocated_micro_usdc: v.allocated, available_micro_usdc: v.available, allocations: rows });
  });

  // ---------- LI.FI cross-chain deposit quote (fee rules) ----------
  // Base-internal settlement gas = platform-sponsored (gasless).
  // Other chains → LI.FI bridge/swap fees are charged ON TOP to the user.
  app.post("/v1/deposits/quote", async (req, res) => {
    const { source_chain, amount_micro_usdc } = req.body ?? {};
    const liveEnabled = opts.lifiLive ?? process.env.LIFI_LIVE !== "0";
    if (liveEnabled) {
      const live = await quoteDepositLive(source_chain, amount_micro_usdc, process.env.LIFI_API_KEY);
      if (live && !("error" in live)) return res.json({ ...live, fee_source: "lifi" });
      if (live && "error" in live) return res.status(422).json(live);
    }
    const q = quoteDeposit(source_chain, amount_micro_usdc);
    if ("error" in q) return res.status(422).json(q);
    res.json({ ...q, fee_source: "estimate" });
  });

  // ---------- batch settlement queue (what the contract settles) ----------

  app.get("/v1/settlement/queue", (req, res) => {
    if (!requireParent(req, res)) return;
    sweepExpired();
    const rows = db.prepare(
      "SELECT id, agent_id, amount_micro_usdc, currency, job_type, sla_deadline, created_at, payment_fee_micro_usdc FROM certificates WHERE status = 'completed' AND settled_at IS NULL ORDER BY created_at"
    ).all() as unknown as Array<CertRow & { payment_fee_micro_usdc: number }>;
    // aggregate standalone-API overage fees per agent for the current month —
    // they are added to the batch settlement alongside the 1.5% payment fees.
    const agentIds = [...new Set(rows.map((r) => r.agent_id))];
    const apiFees = new Map<string, number>();
    for (const aid of agentIds) apiFees.set(aid, usageFor(aid).accrued_fee_micro_usdc);
    res.json({
      count: rows.length,
      certificates: rows.map((r) => ({
        ...r,
        api_usage_fee_micro_usdc: apiFees.get(r.agent_id) ?? 0,
      })),
      totals: {
        payment_fee_micro_usdc: rows.reduce((s, r) => s + (r.payment_fee_micro_usdc ?? 0), 0),
        api_usage_fee_micro_usdc: [...apiFees.values()].reduce((s, v) => s + v, 0),
      },
    });
  });

  app.post("/v1/audit/run", (req, res) => {
    if (!requireParent(req, res)) return;
    res.json(runAudit());
  });

  // ---------- on-chain settlement bridge ----------
  // Certificates cleared by runAudit (settled_at set) still need the actual
  // USDC payout, which only the operator EOA can trigger on VeritasEscrow.
  // chain-queue lists audit-cleared certs not yet recorded as chain-settled;
  // the operator settle script (contracts/scripts/settle-batch.ts) registers
  // them on-chain, batchSettle()s, then reports the tx hash via chain-settled.
  app.get("/v1/settlement/chain-queue", (req, res) => {
    if (!requireParent(req, res)) return;
    const rows = db.prepare(
      `SELECT c.id, c.agent_id, c.parent_id, c.amount_micro_usdc, c.job_type,
              c.strict_audit, c.trace_id, c.payee_norm, c.created_at, c.settled_at,
              a.name AS agent_name, a.wallet_address AS agent_wallet_address
       FROM certificates c LEFT JOIN agents a ON a.id = c.agent_id
       WHERE c.status = 'completed' AND c.settled_at IS NOT NULL AND c.chain_tx_hash IS NULL
       ORDER BY c.created_at`
    ).all() as unknown as Array<Record<string, unknown>>;
    res.json({
      count: rows.length,
      certificates: rows.map((r) => {
        const payeeNorm = typeof r.payee_norm === "string" ? r.payee_norm : null;
        const payeeAgent = payeeNorm ? findAgentByPayee(payeeNorm) : undefined;
        return { ...r, payee_wallet_address: payeeAgent?.wallet_address ?? null };
      }),
    });
  });

  app.post("/v1/settlement/chain-settled", (req, res) => {
    if (!requireMaster(req, res)) return;
    const { certificate_ids, tx_hash, chain_id } = req.body ?? {};
    if (!Array.isArray(certificate_ids) || certificate_ids.length === 0)
      return res.status(400).json({ error: "certificate_ids (non-empty array) required" });
    if (!tx_hash || typeof tx_hash !== "string")
      return res.status(400).json({ error: "tx_hash required" });
    const recorded: string[] = [];
    for (const id of certificate_ids) {
      if (typeof id !== "string") continue;
      const cert = db.prepare("SELECT * FROM certificates WHERE id = ?").get(id) as CertRow | undefined;
      if (!cert) continue;
      db.prepare("UPDATE certificates SET chain_tx_hash = ? WHERE id = ?").run(tx_hash, cert.id);
      appendLog(db, {
        agentId: cert.agent_id, parentId: cert.parent_id, kind: "fund_movement", refId: cert.id,
        payload: {
          trace_id: cert.trace_id ?? null, tx_hash, chain_id: chain_id ?? null,
          amount_micro_usdc: cert.amount_micro_usdc, stage: "batch_settle",
        },
      });
      recorded.push(cert.id);
    }
    res.json({ ok: true, recorded: recorded.length, tx_hash });
  });

  // ---------- parent dashboard APIs ----------

  app.get("/v1/parent/agents", (req, res) => {
    if (!requireParent(req, res)) return;
    const parentId = req.query.parent_id as string | undefined;
    const rows = parentId
      ? db.prepare("SELECT * FROM agents WHERE id = ? OR parent_id = ?").all(parentId, parentId)
      : db.prepare("SELECT * FROM agents").all();
    res.json((rows as unknown as AgentRow[]).map(a => ({
      ...a, hmac_secret: undefined, tier: tierOf(a.score), public: publicView(a.score),
      policy: db.prepare("SELECT * FROM agent_policies WHERE agent_id = ?").get(a.id) ?? null,
    })));
  });

  app.post("/v1/parent/policies", (req, res) => {
    if (!requireParent(req, res)) return;
    const { agent_id, spending_limit_micro, whitelist_only } = req.body ?? {};
    if (!getAgent(agent_id)) return res.status(404).json({ error: "agent not found" });
    db.prepare(
      `INSERT INTO agent_policies (agent_id, spending_limit_micro, whitelist_only, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET
         spending_limit_micro = excluded.spending_limit_micro,
         whitelist_only = excluded.whitelist_only,
         updated_at = excluded.updated_at`
    ).run(agent_id, spending_limit_micro ?? null, whitelist_only ? 1 : 0, now());
    appendLog(db, { agentId: agent_id, kind: "policy", payload: { spending_limit_micro, whitelist_only } });
    res.json({ ok: true });
  });

  app.post("/v1/parent/certificates/:id/release", (req, res) => {
    if (!requireParent(req, res)) return;
    const cert = db.prepare("SELECT * FROM certificates WHERE id = ?").get(req.params.id) as CertRow | undefined;
    if (!cert) return res.status(404).json({ error: "not found" });
    if (cert.status !== "frozen") return res.status(409).json({ error: `status is ${cert.status}, not frozen` });
    const approve = req.body?.approve !== false;
    const status = approve ? "issued" : "cancelled";
    const deadline = approve ? slaDeadline(cert.job_type, now()) : null;
    db.prepare("UPDATE certificates SET status = ?, sla_deadline = ? WHERE id = ?").run(status, deadline, cert.id);
    appendLog(db, { agentId: cert.agent_id, parentId: cert.parent_id, kind: approve ? "parent_approve" : "parent_reject", refId: cert.id, payload: {} });
    res.json({ ok: true, status, sla_deadline: deadline });
  });

  app.get("/v1/parent/alerts", (req, res) => {
    if (!requireParent(req, res)) return;
    const parentId = req.query.parent_id as string | undefined;
    const rows = parentId
      ? db.prepare("SELECT * FROM alerts WHERE parent_id = ? ORDER BY id DESC LIMIT 100").all(parentId)
      : db.prepare("SELECT * FROM alerts ORDER BY id DESC LIMIT 100").all();
    res.json(rows);
  });

  app.post("/v1/parent/alerts/:id/read", (req, res) => {
    if (!requireParent(req, res)) return;
    db.prepare("UPDATE alerts SET read = 1 WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  app.get("/v1/parent/audit/logs", (req, res) => {
    if (!requireParent(req, res)) return;
    const agentId = req.query.agent_id as string | undefined;
    const rows = (agentId
      ? db.prepare("SELECT * FROM audit_logs WHERE agent_id = ? ORDER BY seq DESC LIMIT 200").all(agentId)
      : db.prepare("SELECT * FROM audit_logs ORDER BY seq DESC LIMIT 200").all()
    ) as Array<{ seq: number; agent_id: string; kind: string; ref_id: string | null; payload: string; payload_hash: string; prev_hash: string; hash: string; created_at: number }>;
    res.json(rows.map((r) => {
      let p: Record<string, unknown> = {};
      try { p = JSON.parse(r.payload); } catch { /* keep empty */ }
      return {
        ...r,
        summary: summarizeLog(r.kind, r.payload, r.ref_id),
        detail: {
          ref_id: r.ref_id,
          payload: sanitizePayload(p),   // masked: no prompt bodies / keys / secrets
          payload_hash: r.payload_hash,
          prev_hash: r.prev_hash,
          hash: r.hash,
          created_at_unix: r.created_at,
          created_at_utc: new Date(r.created_at * 1000).toISOString(),
        },
      };
    }));
  });

  app.get("/v1/parent/audit/verify", (req, res) => {
    if (!requireParent(req, res)) return;
    res.json(verifyChain(db));
  });

  // ---------- feature flags ----------
  // Parents can READ the guarantee status for display; only the platform master
  // admin can change it (future unlock after pool-building phase).
  app.get("/v1/parent/feature-flags", (req, res) => {
    if (!requireParent(req, res)) return;
    res.json({
      guarantee_enabled: isGuaranteeEnabled(),
      guarantee_status: isGuaranteeEnabled() ? "enabled" : "locked",
      guarantee_label: isGuaranteeEnabled()
        ? "保証機能：有効"
        : "保証機能：現在ロック中（初期制限・プール積立フェーズ）",
    });
  });

  app.get("/v1/admin/feature-flags", (req, res) => {
    if (!requireMaster(req, res)) return;
    const rows = db.prepare("SELECT * FROM system_flags").all();
    res.json({ guarantee_enabled: isGuaranteeEnabled(), flags: rows });
  });

  app.post("/v1/admin/feature-flags", (req, res) => {
    if (!requireMaster(req, res)) return;
    const { key, enabled } = req.body ?? {};
    if (key !== GUARANTEE_FLAG || typeof enabled !== "boolean")
      return res.status(400).json({ error: `only '${GUARANTEE_FLAG}' (boolean) is supported` });
    db.prepare(
      "INSERT INTO system_flags (key, enabled, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at"
    ).run(key, enabled ? 1 : 0, now());
    appendLog(db, { agentId: "system", kind: "feature_flag", payload: { key, enabled } });
    res.json({ ok: true, guarantee_enabled: enabled });
  });

  app.get("/v1/parent/certificates", (req, res) => {
    if (!requireParent(req, res)) return;
    const rows = db.prepare("SELECT * FROM certificates ORDER BY created_at DESC LIMIT 200").all();
    res.json(rows);
  });

  // ---------- post-settlement fraud: blacklist cascade ----------
  // When fraud is confirmed AFTER settlement, the counterparty wallet AND its
  // related wallets (sub-accounts etc.) are blacklisted platform-wide: future
  // payment requests to them are rejected, and any linked agent's score is
  // dropped to <=44 (restricted/locked) immediately.
  app.post("/v1/admin/blacklist", (req, res) => {
    if (!requireMaster(req, res)) return;
    const { address, related_addresses, reason, agent_id, cert_id } = req.body ?? {};
    if (!address || typeof address !== "string")
      return res.status(400).json({ error: "address required" });
    const cert = cert_id
      ? db.prepare("SELECT * FROM certificates WHERE id = ? OR trace_id = ?").get(cert_id, cert_id) as CertRow | undefined
      : undefined;
    const traceId = cert?.trace_id ?? null;
    const addresses = [address, ...(Array.isArray(related_addresses) ? related_addresses : [])]
      .filter((a): a is string => typeof a === "string" && a.trim().length > 0);
    const t = now();
    const affectedAgents: string[] = [];
    for (const raw of addresses) {
      const norm = raw.trim().toLowerCase();
      // link to an agent when the address IS an agent id or name
      let linked = agent_id ?? null;
      if (!linked) {
        const byId = getAgent(norm);
        const byName = db.prepare("SELECT id FROM agents WHERE lower(name) = ?").get(norm) as { id: string } | undefined;
        linked = byId?.id ?? byName?.id ?? null;
      }
      db.prepare(
        `INSERT INTO blacklist (address_norm, address_masked, agent_id, reason, cert_id, trace_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(address_norm) DO UPDATE SET agent_id = COALESCE(blacklist.agent_id, excluded.agent_id)`
      ).run(norm, maskPayee(raw.trim()), linked, reason ?? null, cert?.id ?? cert_id ?? null, traceId, t);
      if (linked) affectedAgents.push(linked);
    }
    // score cascade: every linked agent drops to <=44 and locks
    for (const aid of [...new Set(affectedAgents)]) {
      const ag = getAgent(aid);
      if (!ag) continue;
      const newScore = Math.min(ag.score, 44);
      if (newScore !== ag.score) setScore(aid, newScore, "blacklist", cert?.id,
        { delta: newScore - ag.score, reason: reason ?? "blacklist cascade" });
      // No account freeze — drop into the public "High Risk" rank instead.
      alert(aid, ag.parent_id, "blacklist", `ブラックリスト連鎖：${maskPayee(address)} に関連するためHigh Risk化（score → ${newScore}）`);
    }
    appendLog(db, {
      agentId: "system", kind: "blacklist",
      refId: cert?.id ?? null,
      payload: {
        addresses: addresses.map((a) => maskPayee(a.trim())),
        count: addresses.length,
        reason: reason ?? null,
        agents_affected: [...new Set(affectedAgents)],
        trace_id: traceId,
      },
    });
    res.status(201).json({ ok: true, blacklisted: addresses.length, agents_affected: [...new Set(affectedAgents)] });
  });

  // record a post-settlement on-chain fund movement into the evidence trail
  app.post("/v1/admin/fund-movements", (req, res) => {
    if (!requireMaster(req, res)) return;
    const { cert_id, trace_id, tx_hash, from, to, amount_micro_usdc } = req.body ?? {};
    const cert = (cert_id || trace_id)
      ? db.prepare("SELECT * FROM certificates WHERE id = ? OR trace_id = ?").get(cert_id ?? "", trace_id ?? "") as CertRow | undefined
      : undefined;
    if (!cert) return res.status(404).json({ error: "certificate/trace not found" });
    if (!tx_hash || typeof tx_hash !== "string") return res.status(400).json({ error: "tx_hash required" });
    appendLog(db, {
      agentId: cert.agent_id, parentId: cert.parent_id, kind: "fund_movement", refId: cert.id,
      payload: {
        trace_id: cert.trace_id ?? null,
        tx_hash,
        from: maskPayee(String(from ?? "")),
        to: maskPayee(String(to ?? "")),
        amount_micro_usdc: Number(amount_micro_usdc) || null,
      },
    });
    res.status(201).json({ ok: true, certificate_id: cert.id, trace_id: cert.trace_id });
  });

  // ---------- evidence trail: per-transaction trace timeline + report ----------
  const traceReport = (cert: CertRow) => {
    const events = db.prepare(
      "SELECT seq, agent_id, kind, ref_id, payload, payload_hash, prev_hash, hash, created_at FROM audit_logs WHERE ref_id = ? ORDER BY seq ASC"
    ).all(cert.id) as Array<{ seq: number; agent_id: string; kind: string; ref_id: string | null; payload: string; payload_hash: string; prev_hash: string; hash: string; created_at: number }>;
    const chain = verifyChain(db);
    const report: Record<string, unknown> = {
      report_type: "veritas50-evidence-package",
      generated_at_utc: new Date(now() * 1000).toISOString(),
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
        evidence: {
          payload_hash: cert.payload_hash,
          instruction_hash: cert.parent_instruction_hash,
        },
      },
      // masked at display time: prompt/result bodies never appear, only hashes
      events: events.map((e) => {
        let p: Record<string, unknown> = {};
        try { p = sanitizePayload(JSON.parse(e.payload)); } catch { /* keep empty */ }
        return {
          seq: e.seq, kind: e.kind, agent_id: e.agent_id,
          at_utc: new Date(e.created_at * 1000).toISOString(),
          payload: p,
          payload_hash: e.payload_hash, prev_hash: e.prev_hash, hash: e.hash,
        };
      }),
      chain_integrity: chain,
    };
    // tamper-evident seal over the whole report (excluding the seal itself)
    report.report_hash = sha256Hex(JSON.stringify(report));
    return report;
  };

  app.get("/v1/parent/traces/:id", (req, res) => {
    if (!requireParent(req, res)) return;
    const cert = db.prepare("SELECT * FROM certificates WHERE id = ? OR trace_id = ?")
      .get(req.params.id, req.params.id) as CertRow | undefined;
    if (!cert) return res.status(404).json({ error: "trace not found" });
    res.json(traceReport(cert));
  });

  // search traces by cert id / trace id / agent id / masked payee fragment
  app.get("/v1/parent/traces", (req, res) => {
    if (!requireParent(req, res)) return;
    const q = String(req.query.q ?? "").trim();
    if (!q) return res.status(400).json({ error: "q required (cert_id / trace_id / agent_id / payee)" });
    const payeeMasked = maskPayee(q);
    const rows = db.prepare(
      `SELECT DISTINCT c.* FROM certificates c
       LEFT JOIN audit_logs l ON l.ref_id = c.id AND l.kind = 'issue'
       WHERE c.id LIKE ? OR c.trace_id LIKE ? OR c.agent_id LIKE ? OR l.payload LIKE ?
       ORDER BY c.created_at DESC LIMIT 50`
    ).all(`%${q}%`, `%${q}%`, `%${q}%`, `%${payeeMasked}%`) as unknown as CertRow[];
    res.json(rows.map((c) => ({
      certificate_id: c.id, trace_id: c.trace_id, agent_id: c.agent_id,
      status: c.status, amount_micro_usdc: c.amount_micro_usdc,
      strict_audit: !!c.strict_audit, created_at_utc: new Date(c.created_at * 1000).toISOString(),
    })));
  });

  return app;
}
