import express, { type Request, type Response, type NextFunction } from "express";
import type { DB } from "./db.js";
import { appendLog, verifyChain } from "./audit.js";
import {
  sha256Hex, hmacHex, randomSecret, newId, verifySignature,
  RATE_LIMIT_WINDOW_SEC, RATE_LIMIT_MAX,
} from "./crypto.js";
import { slaDeadline } from "./sla.js";
import {
  quoteDeposit,
  paymentFeeMicro,
  MICRO_USAGE_FEE_MICRO_USDC,
  FREE_TIER_MONTHLY_CALLS,
  currentMonth,
} from "./fees.js";
import { tierOf, publicView, cleanBonus, applyViolation } from "./score.js";

export interface AppOptions {
  now?: () => number; // unix seconds, injectable for tests
  parentToken?: string;
  masterToken?: string;
  /** Monthly free-tier size for the standalone API usage fee (tests may lower it). */
  freeTierCalls?: number;
}

interface AgentRow {
  id: string; parent_id: string | null; name: string; hmac_secret: string;
  score: number; violations: number; status: string; created_at: number;
}

interface CertRow {
  id: string; agent_id: string; parent_id: string | null;
  amount_micro_usdc: number; currency: string; job_type: string; status: string;
  sla_deadline: number | null; parent_instruction_hash: string; payload_hash: string;
  score_at_issue: number; guarantee: number; created_at: number; completed_at: number | null; settled_at: number | null;
  payment_fee_micro_usdc: number;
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
  const parentToken = opts.parentToken ?? process.env.VERITAS_PARENT_TOKEN ?? "dev-parent-token";
  const masterToken = opts.masterToken ?? process.env.VERITAS_MASTER_TOKEN ?? "dev-master-token";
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

  const alert = (agentId: string, parentId: string | null, kind: string, message: string) => {
    db.prepare(
      "INSERT INTO alerts (agent_id, parent_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(agentId, parentId ?? null, kind, message, now());
  };

  const setScore = (agentId: string, newScore: number, kind: string, refId?: string, extra?: Record<string, unknown>) => {
    const clamped = Math.max(1, Math.min(100, Math.round(newScore)));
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
      // propagate to parent + sibling AIs (連帯責任)
      const family = db.prepare(
        `SELECT id, score FROM agents WHERE id = ? OR parent_id = ?`
      ).all(agent.parent_id ?? "", agent.parent_id ?? "") as Array<{ id: string; score: number }>;
      for (const m of family) {
        if (m.id === agent.id) continue;
        const dropped = Math.max(1, m.score - 10);
        setScore(m.id, dropped, "violation_cascade", refId, { delta: dropped - m.score, reason: `連座（${agent.id}が44点以下へ転落）` });
        alert(m.id, agent.parent_id, "score_drop", `連座スコア低下: ${m.score} → ${dropped} (cause: ${agent.id})`);
      }
      db.prepare("UPDATE agents SET status = 'locked' WHERE id = ?").run(agent.id);
      appendLog(db, { agentId: agent.id, kind: "lock", refId, payload: { reason: "score <= 44" } });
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
    if (req.header("x-veritas-master-token") !== masterToken) {
      res.status(401).json({ error: "invalid master token" });
      return false;
    }
    return true;
  };

  const requireParent = (req: Request, res: Response): boolean => {
    if (req.header("x-veritas-parent-token") !== parentToken) {
      res.status(401).json({ error: "invalid parent token" });
      return false;
    }
    return true;
  };

  // ---------- public ----------

  /** Public score view — only Verified tier exposes badge/score (privacy rules). */
  app.get("/v1/agents/:id/score", (req, res) => {
    const agent = getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: "not found" });
    const view = publicView(agent.score);
    res.json({
      agent_id: agent.id,
      badge: view.badge ? "Veritas Verified" : null,
      score: view.scoreVisible ? agent.score : null,
      tier_visible: view.scoreVisible ? tierOf(agent.score) : "hidden",
    });
  });

  // ---------- agent self-service (signed) ----------

  app.post("/v1/agents/register", (req, res) => {
    const { name, parent_agent_id } = req.body ?? {};
    if (!name || typeof name !== "string") return res.status(400).json({ error: "name required" });
    let parentId: string | null = null;
    if (parent_agent_id) {
      const p = getAgent(parent_agent_id);
      if (!p) return res.status(400).json({ error: "parent_agent_id not found" });
      parentId = p.id;
    }
    const id = newId("agt");
    const secret = randomSecret();
    db.prepare(
      "INSERT INTO agents (id, parent_id, name, hmac_secret, score, created_at) VALUES (?, ?, ?, ?, 50, ?)"
    ).run(id, parentId, name, secret, now());
    appendLog(db, { agentId: id, parentId, kind: "register", payload: { name } });
    res.status(201).json({ agent_id: id, hmac_secret: secret, score: 50, tier: tierOf(50) });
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
    const { amount_micro_usdc, job_type, payee, memo, parent_instruction_hash, guarantee } = req.body ?? {};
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

    const t = now();
    const payloadHash = sha256Hex(JSON.stringify(req.body));
    const instructionHash =
      typeof parent_instruction_hash === "string" && parent_instruction_hash
        ? parent_instruction_hash
        : sha256Hex(`implicit-instruction|${agent.id}|${t}`);

    // ---- consecutive-transaction detection (rate limit) ----
    const scopes = [`agent:${agent.id}`];
    if (agent.parent_id) scopes.push(`parent:${agent.parent_id}`);
    let rateHit = false;
    for (const scope of scopes) {
      const cnt = db.prepare(
        "SELECT COUNT(*) c FROM rate_events WHERE scope = ? AND created_at > ?"
      ).get(scope, t - RATE_LIMIT_WINDOW_SEC) as { c: number };
      if (cnt.c >= RATE_LIMIT_MAX) rateHit = true;
      db.prepare("INSERT INTO rate_events (scope, agent_id, created_at) VALUES (?, ?, ?)").run(scope, agent.id, t);
    }

    const certId = newId("cert");
    const status = rateHit ? "frozen" : "issued";
    const deadline = rateHit ? null : slaDeadline(job_type, t);

    // ① payment/certificate fee: 1.5% of the amount (special audit fee 30–50%
    // is charged separately on anomalous certificates at settlement).
    const feeMicro = paymentFeeMicro(amount_micro_usdc);
    db.prepare(
      `INSERT INTO certificates
       (id, agent_id, parent_id, amount_micro_usdc, currency, job_type, status,
        sla_deadline, parent_instruction_hash, payload_hash, score_at_issue, guarantee,
        payment_fee_micro_usdc, created_at)
       VALUES (?, ?, ?, ?, 'USDC', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(certId, agent.id, agent.parent_id, amount_micro_usdc, job_type, status,
      deadline, instructionHash, payloadHash, agent.score, wantsGuarantee ? 1 : 0,
      feeMicro, t);

    appendLog(db, {
      agentId: agent.id, parentId: agent.parent_id, kind: rateHit ? "rate_limit_freeze" : "issue",
      refId: certId,
      // masking: memo body is never stored — only its hash for tamper evidence
      payload: { amount_micro_usdc, job_type, payee: maskPayee(String(payee)), memo_hash: memo ? sha256Hex(String(memo)) : null, instruction_hash: instructionHash },
    });

    if (rateHit) {
      alert(agent.id, agent.parent_id, "rate_limit",
        `10秒以内の連続リクエストを検知し証明書 ${certId} をフリーズしました`);
      return res.status(202).json({ certificate_id: certId, status: "frozen", reason: "rate_limit", message: "parent approval required" });
    }
    res.status(201).json({
      certificate_id: certId, status: "issued",
      sla_deadline: deadline, expires_at: deadline,
      amount_micro_usdc, job_type, score_at_issue: agent.score,
      payment_fee_micro_usdc: feeMicro,
      platform_fee_bps: 150,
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

    const executionHash = sha256Hex(`${cert.parent_instruction_hash}|${JSON.stringify(result ?? {})}`);
    db.prepare("UPDATE certificates SET status = 'completed', completed_at = ? WHERE id = ?").run(t, cert.id);
    // masking: result body is never stored — only its hash for tamper evidence
    appendLog(db, { agentId: agent.id, parentId: agent.parent_id, kind: "complete", refId: cert.id,
      payload: { execution_hash: executionHash, result_hash: sha256Hex(JSON.stringify(result ?? {})) } });

    // Time-diff audit #2 (settlement-time re-check happens in /v1/audit/run before batch settle).
    // Clean completion → score bonus (max +5).
    const bonus = cleanBonus(agent.score);
    setScore(agent.id, agent.score + bonus, "score_change", cert.id, { delta: bonus, reason: "正常完了・時間差監査パス" });

    res.json({ ok: true, certificate_id: cert.id, status: "completed", execution_hash: executionHash, score_bonus: bonus });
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
        payload: { sla_deadline: c.sla_deadline } });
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
        appendLog(db, { agentId: c.agent_id, parentId: c.parent_id, kind: "audit_pass", refId: c.id,
          payload: { stage: "settlement" } });
      }
    }
    return { audited: pending.length, violations };
  }

  // expose sweep for tests / interval
  (app as any).engine = { sweepExpired, runAudit };

  // ---------- LI.FI cross-chain deposit quote (fee rules) ----------
  // Base-internal settlement gas = platform-sponsored (gasless).
  // Other chains → LI.FI bridge/swap fees are charged ON TOP to the user.
  app.post("/v1/deposits/quote", (req, res) => {
    const { source_chain, amount_micro_usdc } = req.body ?? {};
    const q = quoteDeposit(source_chain, amount_micro_usdc);
    if ("error" in q) return res.status(422).json(q);
    res.json(q);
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

  return app;
}
