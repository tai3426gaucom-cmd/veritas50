"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  Home, Users, ArrowLeftRight, ShieldCheck, Settings as SettingsIcon,
  Copy, Check, ShieldAlert, Sun, Moon, Wallet, Search, Plus,
} from "lucide-react";
import {
  LANGS, DEFAULT_LANG, tk, localizeAlert, localizeReason, summarizeLogL,
  TIER_KEY, JOB_KEY, CS_KEY, ST_KEY, SLA_KEY_BY_STATUS,
  type Lang,
} from "@/lib/i18n";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";

type Tab = "home" | "payments" | "balance" | "agents" | "search" | "security" | "settings";

interface Agent {
  id: string; name: string; parent_id: string | null; score: number; violations: number;
  status: string; tier: string; policy: { spending_limit_micro: number | null; whitelist_only: number } | null;
}
interface Alert { id: number; agent_id: string; kind: string; message: string; read: number; created_at: number }
interface Cert { id: string; agent_id: string; status: string; amount_micro_usdc: number; job_type: string; sla_deadline: number | null; created_at: number; completed_at?: number | null; settled_at?: number | null; payment_fee_micro_usdc?: number; strict_audit?: number; trace_id?: string; settle_after?: number | null; dispute_until?: number | null }
interface Log { seq: number; agent_id: string; kind: string; hash: string; created_at: number; summary?: string; detail?: any }

const TABS: { id: Tab; icon: any; key: string }[] = [
  { id: "home", icon: Home, key: "tabHome" },
  { id: "payments", icon: ArrowLeftRight, key: "tabPayments" },
  { id: "balance", icon: Wallet, key: "tabBalance" },
  { id: "agents", icon: Users, key: "tabAgents" },
  { id: "search", icon: Search, key: "tabSearch" },
];

// micro-USDC -> "$2.50 USDC"
const fmtUsdc = (micro: number) =>
  `$${(micro / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })} USDC`;

// Japanese fragments inside audit detail -> English when UI language is English
// Lightweight SVG area/line chart (no external deps)
const AreaChart = ({ idp, series, h = 96, fmt }: {
  idp: string;
  series: { data: number[]; color: string; fill: string }[];
  h?: number; fmt?: (v: number) => string;
}) => {
  const W = 600, H = h, pad = 8;
  const max = Math.max(1, ...series.flatMap(s => s.data));
  const n = Math.max(2, ...series.map(s => s.data.length));
  const x = (i: number) => pad + (i / (n - 1)) * (W - 2 * pad);
  const y = (v: number) => H - pad - (v / max) * (H - 2 * pad);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: "100%", height: h, display: "block" }}>
        <defs>
          {series.map((s, i) => (
            <linearGradient key={i} id={`${idp}-g${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity="0.35" />
              <stop offset="100%" stopColor={s.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {[0.25, 0.5, 0.75].map(g => (
          <line key={g} x1={pad} x2={W - pad} y1={H * g} y2={H * g} stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
        ))}
        {series.map((s, i) => {
          const pts = s.data.map((v, j) => `${x(j).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
          const area = `${pad},${H - pad} ${pts} ${x(s.data.length - 1).toFixed(1)},${H - pad}`;
          return (
            <g key={i}>
              <polygon points={area} fill={`url(#${idp}-g${i})`} />
              <polyline points={pts} fill="none" stroke={s.color} strokeWidth="2"
                vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
            </g>
          );
        })}
      </svg>
      <div className="chart-axis muted">
        <span>{fmt ? fmt(0) : "0"}</span>
        <span>{fmt ? fmt(max) : max}</span>
      </div>
    </div>
  );
};

const JA2EN: [RegExp, string][] = [
  [/証明書/g, "certificate"], [/エージェント/g, "agent"], [/決済/g, "payment"],
  [/承認/g, "approved"], [/却下/g, "rejected"], [/凍結/g, "frozen"],
  [/発行/g, "issued"], [/完了/g, "completed"], [/期限切れ/g, "expired"],
  [/キャンセル/g, "cancelled"], [/違反/g, "violation"], [/レート/g, "rate"],
  [/ブラックリスト/g, "blacklist"], [/監査/g, "audit"], [/保証/g, "guarantee"],
];
const enDetail = (detail: any, lang: Lang) => {
  let s = JSON.stringify(detail, null, 2);
  if (lang === "en") for (const [re, en] of JA2EN) s = s.replace(re, en);
  return s;
};

export default function Dashboard() {
  const [lang, setLang] = useState<Lang>(DEFAULT_LANG);
  const [tab, setTab] = useState<Tab>("home");
  const [token, setToken] = useState("");
  const [masterToken, setMasterToken] = useState("");
  const [flags, setFlags] = useState<{ guarantee_enabled: boolean; guarantee_label: string } | null>(null);
  const [evalAgent, setEvalAgent] = useState("");
  const [history, setHistory] = useState<any[]>([]);
  const [txs, setTxs] = useState<any[]>([]);
  const [usage, setUsage] = useState<any>(null);
  const [openLog, setOpenLog] = useState<number | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [certs, setCerts] = useState<Cert[]>([]);
  const [logs, setLogs] = useState<Log[]>([]);
  const [pub, setPub] = useState<any>(null);
  const [chain, setChain] = useState<any>(null);
  const [apiState, setApiState] = useState<"wait" | "ok" | "err">("wait");
  const [apiMs, setApiMs] = useState<number | null>(null);
  const [msg, setMsg] = useState("");
  const [policyAgent, setPolicyAgent] = useState("");
  const [policyLimit, setPolicyLimit] = useState("");
  const [policyWl, setPolicyWl] = useState(false);
  const [evReport, setEvReport] = useState<{ id: string; data: any } | null>(null);
  const [traceQ, setTraceQ] = useState("");
  const [traceResults, setTraceResults] = useState<any[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [showConnect, setShowConnect] = useState(false);
  const [ciTab, setCiTab] = useState<"mcp" | "sdk" | "plugin" | "register">("mcp");
  const [regName, setRegName] = useState("");
  const [regEndpoint, setRegEndpoint] = useState("");
  const [regWallet, setRegWallet] = useState("");
  const [regDone, setRegDone] = useState(false);
  const [tour, setTour] = useState(false);
  const [tourSub, setTourSub] = useState("");
  const tourTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [copiedKey, setCopiedKey] = useState("");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [period, setPeriod] = useState<"week" | "month" | "year" | "all">("month");
  const [paySub, setPaySub] = useState<"all" | "protected" | "claimable" | "final" | "disputed">("all");
  const [qaOpen, setQaOpen] = useState(false);

  const t = (k: string) => tk(lang, k);

  useEffect(() => {
    setLang((localStorage.getItem("veritas_lang") as Lang) ?? DEFAULT_LANG);
    setToken(localStorage.getItem("veritas_token") ?? "");
    // Master token is never persisted — session memory only. Remove any
    // stale value written by older builds.
    localStorage.removeItem("veritas_master_token");
    setMasterToken("");
    setTheme((localStorage.getItem("veritas_theme") as "dark" | "light") ?? "dark");
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const toggleTheme = () => {
    setTheme(th => {
      const next = th === "dark" ? "light" : "dark";
      localStorage.setItem("veritas_theme", next);
      return next;
    });
  };

  const changeLang = (l: Lang) => {
    setLang(l);
    localStorage.setItem("veritas_lang", l);
  };

  const headers = useCallback(
    () => ({ "content-type": "application/json", "x-veritas-parent-token": token }),
    [token]
  );

  const get = useCallback(async (path: string) => {
    const r = await fetch(API + path, { headers: headers() });
    if (!r.ok) throw new Error(`${path} → HTTP ${r.status}`);
    return r.json();
  }, [headers]);

  const refresh = useCallback(async () => {
    const t0 = performance.now();
    // Public mode: no parent token → aggregate-only overview endpoint.
    if (!token) {
      try {
        const r = await fetch(`${API}/v1/public/overview`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        setPub(await r.json());
        setApiState("ok"); setApiMs(Math.round(performance.now() - t0));
      } catch (e) { setApiState("err"); setMsg(t("apiConnErr") + ": " + String(e)); }
      return;
    }
    setPub(null);
    try {
      // phase 1: status-critical endpoints — resolve fast so the API pill and
      // audit-chain badge render immediately; phase 2 fills in the rest.
      const [v, l, a] = await Promise.all([
        get("/v1/parent/audit/verify"), get("/v1/parent/audit/logs"), get("/v1/parent/agents"),
      ]);
      const arr = (x: any) => (Array.isArray(x) ? x : []);
      setAgents(arr(a)); setLogs(arr(l));
      setChain(v && typeof v === "object" ? v : null);
      setApiState("ok"); setApiMs(Math.round(performance.now() - t0));
    } catch (e) { setApiState("err"); setMsg(t("apiConnErr") + ": " + String(e)); return; }
    try {
      const [al, c, f] = await Promise.all([
        get("/v1/parent/alerts"), get("/v1/parent/certificates"), get("/v1/parent/feature-flags"),
      ]);
      const arr = (x: any) => (Array.isArray(x) ? x : []);
      setAlerts(arr(al)); setCerts(arr(c));
      setFlags(f && typeof f === "object" ? f : null);
    } catch { /* non-critical panels keep previous data */ }
  }, [get, token]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { refresh(); const iv = setInterval(refresh, 10000); return () => clearInterval(iv); }, [refresh]);

  const loadEval = useCallback(async (id: string) => {
    if (!id) { setHistory([]); setTxs([]); setUsage(null); return; }
    try {
      const [h, tx, us] = await Promise.all([
        get(`/v1/parent/agents/${id}/score-history`),
        get(`/v1/parent/agents/${id}/transactions`),
        get(`/v1/parent/agents/${id}/usage`),
      ]);
      setHistory(h.history ?? []); setTxs(tx.transactions ?? []); setUsage(us);
    } catch { setHistory([]); setTxs([]); setUsage(null); }
  }, [get]);

  useEffect(() => { loadEval(evalAgent); }, [evalAgent, loadEval]);

  const post = async (path: string, body: unknown, done?: string) => {
    const r = await fetch(API + path, { method: "POST", headers: headers(), body: JSON.stringify(body) });
    setMsg(done ? `${done}: ${r.status}` : `status ${r.status}`);
    refresh();
  };

  const copyText = async (key: string, text: string) => {
    try { await navigator.clipboard.writeText(text); } catch { /* clipboard unavailable */ }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(k => (k === key ? "" : k)), 1500);
  };
  const CopyBtn = ({ text, k }: { text: string; k: string }) => (
    <button
      className={`copy-btn ${copiedKey === k ? "copied" : ""}`}
      title={copiedKey === k ? tk(lang, "copied") : tk(lang, "copyBtn")}
      onClick={(e) => { e.stopPropagation(); copyText(k, text); }}
    >
      {copiedKey === k ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
  const shortId = (id: string) => (id.length > 18 ? `${id.slice(0, 12)}…${id.slice(-4)}` : id);

  const loadTrace = async (id: string) => {
    try { setEvReport({ id, data: await get(`/v1/parent/traces/${id}`) }); }
    catch { setMsg("trace not found"); }
  };

  const searchTraces = async () => {
    if (!traceQ.trim()) { setTraceResults(null); return; }
    setTraceResults(await get(`/v1/parent/traces?q=${encodeURIComponent(traceQ)}`));
  };

  const downloadJson = (id: string) => {
    if (!evReport) return;
    const blob = new Blob([JSON.stringify(evReport.data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `veritas50-evidence-${id}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const evSummary = (r: any) => {
    const c = r?.certificate ?? {};
    const amt = ((c.amount_micro_usdc ?? 0) / 1e6).toFixed(2);
    const kinds = new Set((r?.events ?? []).map((e: any) => e.kind));
    const moved = kinds.has("fund_movement") || !!c.settled_at_utc;
    const status = String(c.status ?? "");
    const cap = status ? status[0].toUpperCase() + status.slice(1) : "";
    const okey = ["Issued", "Completed", "Frozen", "Expired", "Cancelled"].includes(cap)
      ? `evOutcome${cap}` : "evOutcomeOther";
    const strict = c.strict_audit ? tk(lang, "evStrictNote") : "";
    let outcome = tk(lang, okey)
      .replace("{amt}", amt).replace("{status}", status).replace("{strict}", strict);
    if (kinds.has("blacklist")) outcome += tk(lang, "evBlacklistNote");
    if (kinds.has("fund_movement")) outcome += tk(lang, "evFundMoveNote");
    const integrityOk = r?.chain_integrity?.ok === true;
    const integrity = (integrityOk ? tk(lang, "evIntegrityOk") : tk(lang, "evIntegrityFail"))
      .replace("{n}", String(r?.chain_integrity?.checked ?? "?"));
    const pkey = ["Issued", "Completed", "Frozen", "Expired", "Cancelled"].includes(cap)
      ? `evProtection${cap}` : "evProtectionOther";
    return {
      outcome, amt, integrity, integrityOk, moved,
      protection: tk(lang, pkey),
      traceId: r?.trace_id, reportHash: r?.report_hash, events: (r?.events ?? []).length,
    };
  };

  const saveToken = () => { localStorage.setItem("veritas_token", token); refresh(); };

  const toggleGuarantee = async () => {
    if (!masterToken) { setMsg(t("enterMaster")); return; }
    const r = await fetch(`${API}/v1/admin/feature-flags`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-veritas-master-token": masterToken },
      body: JSON.stringify({ key: "guarantee_enabled", enabled: !flags?.guarantee_enabled }),
    });
    setMsg(`${t("flagUpdated")}: ${r.status}`);
    refresh();
  };

  const TOUR_SUBS = [
    "1. Veritas50: Non-Custodial Payment & Trust Layer for AI Agents on Base",
    "2. Verified Agents earn on-chain reputation toward the 85+ Trust Badge",
    "3. Real-time Firewall blocks prompt injections & delays with tamper-evident logs",
    "4. 30-second integration via MCP, SDK, or Coinbase AgentKit plugins",
  ];
  const TOUR_TABS = ["mcp", "sdk", "plugin", "register"] as const;

  const startTour = () => {
    tourTimers.current.forEach(clearTimeout);
    tourTimers.current = [];
    const later = (ms: number, fn: () => void) => tourTimers.current.push(setTimeout(fn, ms));
    changeLang("en");
    setTheme("dark"); localStorage.setItem("veritas_theme", "dark");
    setShowConnect(false); setCiTab("mcp"); setTab("home"); setEvReport(null); setTraceResults(null);
    setTour(true); setTourSub(TOUR_SUBS[0]);
    later(15000, () => { setTab("agents"); setTourSub(TOUR_SUBS[1]); });
    later(30000, () => { setTab("security"); setTourSub(TOUR_SUBS[2]); });
    later(45000, () => { setShowConnect(true); setCiTab("mcp"); setTourSub(TOUR_SUBS[3]); });
    TOUR_TABS.forEach((tb, i) => later(48000 + i * 3000, () => setCiTab(tb)));
    later(60000, () => { setShowConnect(false); setTourSub(""); setTour(false); });
  };

  useEffect(() => () => tourTimers.current.forEach(clearTimeout), []);

  const registerAgent = async () => {
    if (!regName.trim()) { setMsg(t("regNamePh")); return; }
    const r = await fetch(`${API}/v1/agents/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: regName.trim(), endpoint: regEndpoint.trim() || null, wallet_address: regWallet.trim() || null }),
    });
    if (r.ok) {
      setRegDone(true);
      setRegName(""); setRegEndpoint(""); setRegWallet("");
      setTimeout(() => setRegDone(false), 4000);
      refresh();
    } else {
      setMsg(`register failed: ${r.status}`);
    }
  };

  const copyIt = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(""), 2000);
    } catch { setMsg("clipboard unavailable"); }
  };

  const mcpJson = JSON.stringify({
    mcpServers: {
      veritas50: {
        command: "npx",
        args: ["-y", "veritas50-mcp"],
        env: { VERITAS50_API_URL: API, VERITAS50_PARENT_TOKEN: token },
      },
    },
  }, null, 2);
  const cliCmd = `npx -y @veritas50/mcp-server init`;
  const nodeCode = `import { v50 } from '@veritas50/sdk';
await v50.pay({ to: 'agt_worker', amount: 1.50 });`;
  const pluginCode = `agentKit.use(veritas50Plugin({ key: '${token}' }));`;

  const copyMcp = async () => {
    const cfg = {
      mcpServers: {
        veritas50: {
          command: "npx",
          args: ["-y", "veritas50-mcp"],
          env: { VERITAS50_API_URL: API, VERITAS50_PARENT_TOKEN: token },
        },
      },
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(cfg, null, 2));
      setCopied(true); setTimeout(() => setCopied(false), 2000);
    } catch { setMsg("clipboard unavailable"); }
  };

  // ---- derived KPIs ----
  const totalSettled = certs
    .filter(c => ["issued", "completed", "settled"].includes(c.status))
    .reduce((s, c) => s + c.amount_micro_usdc, 0);
  const blockedAnomalies = alerts.filter(a => !a.read).length;
  const verifiedAgents = agents.filter(a => a.score >= 85).length;
  const queue = certs.filter(c => c.status === "frozen" || c.status === "issued");
  const settledCount = certs.filter(c => !!c.settled_at).length;
  const issuedCount = certs.filter(c => ["issued", "completed", "settled"].includes(c.status)).length;
  const scoreColor = (s: number) => (s >= 85 ? "var(--emerald)" : s >= 50 ? "var(--amber)" : "var(--red)");

  // ---- Stripe-style period comparison (home) ----
  const PERIOD_SEC: Record<string, number> = { week: 7 * 86400, month: 30 * 86400, year: 365 * 86400, all: Infinity };
  const periodWindow = (() => {
    const span = PERIOD_SEC[period];
    if (!isFinite(span)) return { cur: 0, prev: Infinity };
    const end = Math.floor(Date.now() / 1000);
    return { cur: end - span, prev: end - 2 * span };
  })();
  const inWin = (ts: number | null | undefined, lo: number, hi = Infinity) =>
    !!ts && ts >= lo && ts < hi;
  const curCerts = certs.filter(c => inWin(c.created_at, periodWindow.cur));
  const prevCerts = certs.filter(c => inWin(c.created_at, periodWindow.prev, periodWindow.cur));
  const volOf = (list: Cert[]) => list.filter(c => ["issued", "completed", "settled"].includes(c.status))
    .reduce((a, c) => a + c.amount_micro_usdc, 0) / 1e6;
  const volCur = volOf(curCerts), volPrev = volOf(prevCerts);
  const volAgentsCur = new Set(curCerts.map(c => c.agent_id)).size || agents.length || 1;
  const avgCur = volCur / volAgentsCur, avgPrev = volPrev / (new Set(prevCerts.map(c => c.agent_id)).size || agents.length || 1);
  const RISK_KINDS = new Set(["audit_fail", "rate_limit_freeze", "rate_limit_flag", "ai_fraud_flag", "blacklist", "settlement_reject", "state_guard_rollback"]);
  const riskIn = (lo: number, hi = Infinity) => logs.filter(l => RISK_KINDS.has(l.kind) && inWin(l.created_at, lo, hi)).length;
  const riskCur = riskIn(periodWindow.cur), riskPrev = riskIn(periodWindow.prev, periodWindow.cur);
  const disputeIn = (lo: number, hi = Infinity) => logs.filter(l => l.kind === "dispute" && inWin(l.created_at, lo, hi)).length;
  const dispCur = disputeIn(periodWindow.cur), dispPrev = disputeIn(periodWindow.prev, periodWindow.cur);
  const certsInCur = curCerts.filter(c => ["issued", "completed", "settled"].includes(c.status)).length || 1;
  const disputeRateCur = (dispCur / certsInCur) * 100, disputeRatePrev = (dispPrev / (prevCerts.filter(c => ["issued", "completed", "settled"].includes(c.status)).length || 1)) * 100;
  // TVL: USDC currently locked in escrow (awaiting_lock/issued/completed, unsettled)
  const lockedMicro = certs.filter(c => !c.settled_at && ["awaiting_lock", "issued", "completed"].includes(c.status))
    .reduce((a, c) => a + c.amount_micro_usdc, 0);
  const TVL_CAP_MICRO = 100_000_000; // $100 safety cap
  const withdrawnMicro = certs.filter(c => !!c.settled_at).reduce((a, c) => a + c.amount_micro_usdc, 0);

  // Public mode (no parent token): home metrics come from the aggregate
  // /v1/public/overview endpoint instead of the private parent APIs.
  const pm = !token && pub ? pub.periods?.[period] : null;
  const mVolCur = pm ? pm.vol_usd : volCur, mVolPrev = pm ? pm.vol_prev_usd : volPrev;
  const mAvgCur = pm ? pm.avg_usd : avgCur, mAvgPrev = pm ? pm.avg_prev_usd : avgPrev;
  const mRiskCur = pm ? pm.risk : riskCur, mRiskPrev = pm ? pm.risk_prev : riskPrev;
  const mDispCur = pm ? pm.dispute_rate : disputeRateCur, mDispPrev = pm ? pm.dispute_rate_prev : disputeRatePrev;
  const mLockedMicro = pm ? (pub.tvl?.locked_micro ?? 0) : lockedMicro;
  const mLineData = pm ? (pub.series ?? []).map((s: any) => s.volume_usd) : curCerts.map(c => c.amount_micro_usdc / 1e6);
  const mLineFrom = pm ? (pub.series?.[0]?.day ?? null) : null;
  const effChain = !token && pub?.chain ? pub.chain : chain;
  const pubMode = !token && !!pub;
  const fAgents = pubMode ? (pub.agents?.total ?? 0) : agents.length;
  const fVerified = pubMode ? (pub.agents?.verified ?? 0) : verifiedAgents;
  const fIssued = pubMode ? ["issued", "completed", "settled"].reduce((a, k) => a + (pub.status_counts?.[k] ?? 0), 0) : issuedCount;
  const fSettled = pubMode ? (pub.settled_count ?? 0) : settledCount;
  const fChainOk = pubMode ? effChain?.ok === true : chain?.ok === true;

  const pctChange = (cur: number, prev: number) => {
    if (prev === 0) return cur === 0 ? 0 : 100;
    return Math.round(((cur - prev) / prev) * 1000) / 10;
  };
  const CompareCard = ({ title, prev, cur, fmt, invert = false }: {
    title: string; prev: number; cur: number; fmt: (v: number) => string; invert?: boolean;
  }) => {
    const d = pctChange(cur, prev);
    const cls = d === 0 ? "flat" : (d > 0) !== invert ? "up" : "down";
    return (
      <div className="cmp-card">
        <div className="cmp-head">
          <span className="cmp-title">{title}</span>
          <span className={`cmp-badge ${cls}`}>{d > 0 ? "+" : ""}{d}%</span>
        </div>
        <div className="cmp-vals">
          <div className="cmp-side"><div className="lbl">{t("prevVs")}</div><div className="cmp-num muted">{fmt(prev)}</div></div>
          <div className="cmp-side"><div className="lbl">{period === "all" ? t("periodAll") : t(period === "week" ? "periodWeek" : period === "month" ? "periodMonth" : "periodYear")}</div><div className="cmp-num cur">{fmt(cur)}</div></div>
        </div>
      </div>
    );
  };

  // Stripe-style line chart: always renders (zero → flat #635BFF line + pill)
  const MiniLine = ({ data, h = 72, from }: { data: number[]; h?: number; from?: string | null }) => {
    const W = 600, H = h, pad = 10;
    const max = Math.max(1, ...data);
    const n = Math.max(2, data.length);
    const x = (i: number) => pad + (i / (n - 1)) * (W - 2 * pad);
    const y = (v: number) => H - pad - (v / max) * (H - 2 * pad);
    const pts = data.map((v, j) => `${x(j).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    return (
      <div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="line-chart" style={{ height: h }}>
          {[0.33, 0.66].map(g => (
            <line key={g} x1={pad} x2={W - pad} y1={H * g} y2={H * g} stroke="#262630" strokeWidth="1" />
          ))}
          {n >= 2 && [0.25, 0.5, 0.75].map(g => (
            <line key={"v" + g} x1={W * g} x2={W * g} y1={pad} y2={H - pad} stroke="#262630" strokeWidth="1" strokeDasharray="3 4" />
          ))}
          <polyline points={pts} fill="none" stroke="#635BFF" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(0)} cy={y(data[0] ?? 0)} r="3.5" fill="#635BFF" />
        </svg>
        <div className="chart-date-labels"><span>{from ?? new Date((curCerts[0]?.created_at ?? Date.now() / 1000) * 1000).toLocaleDateString()}</span><span>{new Date().toLocaleDateString()}</span></div>
      </div>
    );
  };

  // payments sub-tab bucketing (mirrors worker escrow_state)
  const escrowBucket = (c: Cert): "protected" | "claimable" | "final" | "disputed" | "other" => {
    const t = Math.floor(Date.now() / 1000);
    if (["rejected", "frozen", "cancelled", "expired"].includes(c.status)) return "disputed";
    if (c.settled_at) return "final";
    if (c.status === "awaiting_lock" || c.status === "pending_review") return "protected";
    if (c.status !== "issued" && c.status !== "completed") return "other";
    if (!c.settle_after || t < c.settle_after) return "protected";
    if (c.dispute_until && t < c.dispute_until) return "claimable";
    return "final";
  };
  const payList = certs
    .filter(c => paySub === "all" || escrowBucket(c) === paySub)
    .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0));


  // ---- defense feed: security-relevant audit events, newest first ----
  const DEF_KINDS = new Set(["audit_fail", "rate_limit_freeze", "rate_limit_flag", "strict_audit", "ai_fraud_flag", "blacklist", "settlement_reject", "violation", "violation_cascade"]);
  const BLOCK_KINDS = new Set(["audit_fail", "rate_limit_freeze", "rate_limit_flag", "ai_fraud_flag", "blacklist", "settlement_reject"]);
  const defenseEvents = logs.filter(l => DEF_KINDS.has(l.kind))
    .slice(-60).reverse().slice(0, 8);

  // ---- Home charts: cumulative settled USDC + verified/blocked counts over certificate history ----
  const sortedCerts = [...certs].sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
  let cumUsd = 0, cumGood = 0, cumBad = 0;
  const settledData: number[] = [], goodData: number[] = [], badData: number[] = [];
  for (const c of sortedCerts) {
    const ok = ["issued", "completed", "settled"].includes(c.status);
    if (ok) { cumUsd += c.amount_micro_usdc; cumGood += 1; }
    if (c.status === "frozen") cumBad += 1;
    settledData.push(cumUsd / 1e6); goodData.push(cumGood); badData.push(cumBad);
  }
  const usdFmt = (v: number) => `$${v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : v.toFixed(2)}`;
  const ScoreBar = ({ score }: { score: number }) => (
    <div className="scorebar"><div className="scorebar-fill" style={{ width: `${Math.min(100, Math.max(0, score))}%`, background: scoreColor(score) }} /></div>
  );
  const AgentCard = ({ a }: { a: Agent }) => (
    <div className="agent-card">
      <div className="agent-card-top">
        <div><b>{a.name}</b><div className="mono muted id-line">{a.id}<CopyBtn text={a.id} k={`agt-${a.id}`} /></div></div>
        <b style={{ color: scoreColor(a.score) }}>{a.score}</b>
      </div>
      <ScoreBar score={a.score} />
      <div className="row" style={{ marginTop: 8 }}>
        <span className={`badge b-${a.tier}`}>{tk(lang, TIER_KEY[a.tier] ?? a.tier)}</span>
        <span className="muted">{tk(lang, ST_KEY[a.status] ?? a.status)}</span>
        <span style={{ flex: 1 }} />
        <button className="secondary" onClick={() => { setPolicyAgent(a.id); }}>{t("setBtn")}</button>
        <button className="secondary" onClick={() => setEvalAgent(evalAgent === a.id ? "" : a.id)}>{t("evalBtn")}</button>
      </div>
    </div>
  );

  // Non-custodial LI.FI bridge card: builds a transactionRequest the payer's
  // own wallet signs — Veritas50 never custodies funds.
  const BridgeCard = () => {
    const [src, setSrc] = useState("ethereum");
    const [amt, setAmt] = useState("10");
    const [payer, setPayer] = useState("");
    const [txHash, setTxHash] = useState("");
    const [out, setOut] = useState("");
    const call = async (path: string, body?: unknown) => {
      const r = await fetch(API + path, body
        ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
        : {});
      setOut(JSON.stringify(await r.json(), null, 2).slice(0, 3000));
    };
    return (
      <div className="card">
        <b>{t("bridgeTitle")}</b>
        <div className="muted" style={{ fontSize: 12, margin: "6px 0" }}>{t("bridgeNonCustodial")}</div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <select value={src} onChange={e => setSrc(e.target.value)}>
            {["ethereum", "arbitrum", "optimism", "polygon", "solana"].map(c => <option key={c}>{c}</option>)}
          </select>
          <input value={amt} onChange={e => setAmt(e.target.value)} placeholder={t("bridgeAmount")} style={{ width: 110 }} />
          <input value={payer} onChange={e => setPayer(e.target.value)} placeholder={t("bridgePayer")} style={{ flex: 1, minWidth: 200 }} />
          <button className="secondary" onClick={() => call("/v1/deposits/tx", { source_chain: src, amount_micro_usdc: Math.round(parseFloat(amt || "0") * 1e6), payer_address: payer })}>{t("bridgeBuild")}</button>
        </div>
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          <input value={txHash} onChange={e => setTxHash(e.target.value)} placeholder="0x… tx hash" style={{ flex: 1 }} />
          <button className="secondary" onClick={() => call(`/v1/deposits/status?txHash=${encodeURIComponent(txHash)}`)}>{t("bridgeCheck")}</button>
        </div>
        {out && <pre className="mono" style={{ fontSize: 11, marginTop: 8, whiteSpace: "pre-wrap", maxHeight: 220, overflow: "auto" }}>{out}</pre>}
      </div>
    );
  };

  // Core-flow stepper (Home): Register → Score → Cert → Settlement → Audit
  const FLOW_STEPS: { tab: Tab; icon: any; key: string; count: number; sub: string }[] = [
    { tab: "agents", icon: Users, key: "flowStepRegister", count: fAgents, sub: "flowSubAgents" },
    { tab: "agents", icon: ShieldCheck, key: "flowStepScore", count: fVerified, sub: "flowSubVerified" },
    { tab: "payments", icon: ArrowLeftRight, key: "flowStepPayment", count: fIssued, sub: "flowSubCerts" },
    { tab: "payments", icon: ArrowLeftRight, key: "flowStepSettle", count: fSettled, sub: "flowSubSettled" },
    { tab: "security", icon: ShieldCheck, key: "flowStepAudit", count: fChainOk ? 1 : 0, sub: "flowSubChain" },
  ];
  const FlowBar = () => (
    <div className="flow-bar card">
      {FLOW_STEPS.map((s, i) => (
        <Fragment key={s.key}>
          {i > 0 && <div className="flow-arrow">→</div>}
          <button className="flow-step" onClick={() => setTab(s.tab)}>
            <s.icon size={16} />
            <span className="flow-step-label">{t(s.key)}</span>
            <b className="flow-step-count">{s.count}</b>
            <span className="flow-step-sub muted">{t(s.sub)}</span>
          </button>
        </Fragment>
      ))}
    </div>
  );

  // Certificate lifecycle stepper: issued → completed → settled (frozen/etc = red)
  const CertStepper = ({ c }: { c: Cert }) => {
    const special = ["frozen", "cancelled", "rejected", "expired"].includes(c.status);
    if (special) return <span className={`badge b-${c.status === "frozen" ? "restricted" : "probation"}`}>{tk(lang, CS_KEY[c.status] ?? c.status)}</span>;
    const stage = c.settled_at ? 3 : c.completed_at || c.status === "completed" ? 2 : 1;
    const labels = ["stIssued", "stCompleted", "stSettled"];
    return (
      <span className="cert-stepper">
        {labels.map((k, i) => (
          <Fragment key={k}>
            {i > 0 && <span className={`cert-step-line ${i < stage ? "on" : ""}`} />}
            <span className={`cert-step-dot ${i < stage ? "on" : i === stage - 1 ? "cur" : ""}`} />
          </Fragment>
        ))}
        <span className="cert-step-label">{t(labels[stage - 1])}</span>
      </span>
    );
  };

  const navBtn = (n: (typeof TABS)[number]) => (
    <button key={n.id} className={`nav-btn ${tab === n.id ? "active" : ""}`} onClick={() => setTab(n.id)}>
      <n.icon size={18} /><span>{t(n.key)}</span>
    </button>
  );

  return (
    <div className="shell">
      <aside className="side">
        <div className="side-logo"><span className="grad-text">Veritas50</span></div>
        <nav className="side-nav">{TABS.map(navBtn)}</nav>
      </aside>

      <main className="content">
        <div className="topbar">
          <span className="topbar-title">{t(TABS.find(n => n.id === tab)?.key ?? "tabHome")}</span>
          <span className={`api-pill ${apiState}`} title={API}>
            <span className="api-dot" />
            {apiState === "ok" ? `${t("apiConnected")}${apiMs != null ? ` · ${apiMs}ms` : ""}` : apiState === "err" ? t("apiError") : t("apiConnecting")}
          </span>
          <div className="fab-wrap">
            <button className="fab" onClick={() => setQaOpen(o => !o)} aria-label="Quick actions"><Plus size={20} /></button>
            {qaOpen && (
              <div className="fab-menu">
                <button onClick={() => { setQaOpen(false); setTab("payments"); }}><ArrowLeftRight size={15} />{t("qaTestPay")}</button>
                <button onClick={() => { setQaOpen(false); setCiTab("register"); setShowConnect(true); }}><Users size={15} />{t("qaRegister")}</button>
                <button onClick={() => { setQaOpen(false); setTab("balance"); }}><Wallet size={15} />{t("qaBridge")}</button>
                <button onClick={() => { setQaOpen(false); setTab("security"); }}><ShieldCheck size={15} />{t("qaSecurity")}</button>
                <button onClick={() => { setQaOpen(false); setTab("settings"); }}><SettingsIcon size={15} />{t("qaSettings")}</button>
              </div>
            )}
          </div>
          <button className="connect-btn" onClick={() => setShowConnect(true)}>{t("connectIntegrate")}</button>
          <button className="theme-btn secondary" onClick={toggleTheme} aria-label="Toggle theme">
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <select value={lang} onChange={e => changeLang(e.target.value as Lang)} aria-label="Language">
            {LANGS.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
        </div>
        {msg && <div className="card muted">{msg}</div>}

        {!token && !["home", "settings"].includes(tab) && (
          <div className="card">
            <b>{t("publicViewTitle")}</b>
            <div className="muted" style={{ marginTop: 8, lineHeight: 1.7 }}>{t("publicViewNote")}</div>
            <button className="secondary" style={{ marginTop: 12 }} onClick={() => setTab("settings")}>{t("publicViewCta")}</button>
          </div>
        )}

        {/* ============ HOME ============ */}
        {tab === "home" && (
          <>
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
              <div className="period-pills">
                {([["week", "periodWeek"], ["month", "periodMonth"], ["year", "periodYear"], ["all", "periodAll"]] as const).map(([k, key]) => (
                  <button key={k} className={`period-pill ${period === k ? "active" : ""}`} onClick={() => setPeriod(k)}>{t(key)}</button>
                ))}
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button className="secondary" onClick={copyMcp}>{copied ? <Check size={14} /> : <Copy size={14} />} {copied ? t("mcpCopied") : t("copyMcp")}</button>
                <button className="secondary" onClick={refresh}>{t("refresh")}</button>
              </div>
            </div>

            <div className="cmp-grid">
              <CompareCard title={t("kpiVolume")} prev={mVolPrev} cur={mVolCur} fmt={v => `$${v.toFixed(2)}`} />
              <div className="cmp-card">
                <div className="cmp-head"><span className="cmp-title">{t("kpiTvl")}</span></div>
                <div className="cmp-vals" style={{ display: "block" }}>
                  <div className="bal-num">${(mLockedMicro / 1e6).toFixed(2)}</div>
                  <div className="bal-sub">{t("balTvlNote")}</div>
                  <div className="tvl-track"><div className="tvl-fill" style={{ width: `${Math.min(100, (mLockedMicro / TVL_CAP_MICRO) * 100)}%` }} /></div>
                  <div className="bal-sub">cap ${TVL_CAP_MICRO / 1e6}.00 USDC</div>
                </div>
              </div>
              <CompareCard title={t("kpiAvg")} prev={mAvgPrev} cur={mAvgCur} fmt={v => `$${v.toFixed(2)}`} />
              <CompareCard title={t("kpiRisk")} prev={mRiskPrev} cur={mRiskCur} fmt={v => String(Math.round(v))} invert />
              <CompareCard title={t("kpiDispute")} prev={mDispPrev} cur={mDispCur} fmt={v => `${v.toFixed(2)}%`} invert />
            </div>

            <div className="card" style={{ marginTop: 14 }}>
              <div className="cmp-title" style={{ marginBottom: 8 }}>{t("kpiVolume")} — USDC</div>
              <MiniLine data={mLineData} from={mLineFrom ? new Date(mLineFrom).toLocaleDateString() : null} />
            </div>

            <FlowBar />

            {(() => {
              const chainState = effChain?.ok === true ? "ok" : (effChain?.ok === false ? "bad" : "wait");
              return (
                <div className={`card chain-badge ${chainState}`}>
                  <ShieldAlert size={16} />
                  {chainState === "ok" ? t("auditOk")
                    : chainState === "wait" ? t("chainAwaiting")
                    : t("chainBroken").replace("{n}", String(effChain?.brokenAtSeq))}
                </div>
              );
            })()}

            <div className="card">
              <b>{t("feesTitle")}</b>
              <div className="muted" style={{ marginTop: 8 }}>
                • {t("feeStd")}<br />
                • {t("feeGuaranteeOpt")}<br />
                • {t("linkOwnerNote")}<br />
                • {t("feeApi")}<br />
                • {t("feeStateGuard")}<br />
                • {t("feeEscrowWindow")}<br />
                • {t("feeIntegrator")}
              </div>
            </div>

            <div className="card" style={{ borderColor: "rgba(148,163,184,0.25)" }}>
              <div className="muted" style={{ fontSize: 12, lineHeight: 1.7 }}>{t("disclaimer")}</div>
            </div>
          </>
        )}

        {/* ============ AGENTS ============ */}
        {tab === "agents" && token && (
          <>
            <h2>{t("agentsTitle")}</h2>
            <p className="muted" style={{ marginTop: -6, marginBottom: 10, fontSize: 13 }}>{t("scoreRuleNote")}</p>
            <div className="agent-cards">{agents.map(a => <AgentCard key={a.id} a={a} />)}</div>
            <div className="table-wrap desktop-only">
              <table>
                <thead><tr><th>{t("thId")}</th><th>{t("thName")}</th><th>{t("thScore")}</th><th>{t("thTier")}</th><th>{t("thViolations")}</th><th>{t("thStatus")}</th><th>{t("thPolicy")}</th><th>{t("thActions")}</th></tr></thead>
                <tbody>
                  {agents.map(a => (
                    <tr key={a.id}>
                      <td className="mono"><span className="cert-id" title={a.id}>{shortId(a.id)}</span><CopyBtn text={a.id} k={`agt-${a.id}`} /></td><td>{a.name}</td>
                      <td><b>{a.score}</b><ScoreBar score={a.score} /></td>
                      <td><span className={`badge b-${a.tier}`}>{tk(lang, TIER_KEY[a.tier] ?? a.tier)}</span></td>
                      <td>{a.violations}</td><td>{tk(lang, ST_KEY[a.status] ?? a.status)}</td>
                      <td className="muted">{a.policy ? `limit:${a.policy.spending_limit_micro ?? t("limitInf")} WL:${a.policy.whitelist_only ? t("wlOn") : t("wlOff")}` : t("policyNone")}</td>
                      <td>
                        <button className="secondary" onClick={() => { setPolicyAgent(a.id); }}>{t("setBtn")}</button>
                        <button className="secondary" onClick={() => setEvalAgent(evalAgent === a.id ? "" : a.id)}>{t("evalBtn")}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {policyAgent && (
              <div className="card">
                <b>{t("policyFor")} {policyAgent}</b>
                <div className="row">
                  <label className="muted">{t("limitLabel")}</label>
                  <input value={policyLimit} onChange={e => setPolicyLimit(e.target.value)} placeholder="例: 1000000" style={{ width: 160 }} />
                  <label><input type="checkbox" checked={policyWl} onChange={e => setPolicyWl(e.target.checked)} /> {t("wlLabel")}</label>
                  <button onClick={() => post("/v1/parent/policies", {
                    agent_id: policyAgent,
                    spending_limit_micro: policyLimit ? Number(policyLimit) : undefined,
                    whitelist_only: policyWl,
                  }, t("policySaved"))}>{t("save")}</button>
                  <button className="secondary" onClick={() => setPolicyAgent("")}>{t("close")}</button>
                </div>
              </div>
            )}

            {evalAgent && (
              <>
                <h2>{t("evalTitle")}</h2>
                <div className="row">
                  <span className="muted">{t("evalTarget")}</span>
                  <select value={evalAgent} onChange={e => setEvalAgent(e.target.value)}>
                    {agents.map(a => <option key={a.id} value={a.id}>{a.name} ({a.id})</option>)}
                  </select>
                </div>
                {usage && (
                  <div className="card">
                    <b>{t("usageTitle")}</b>
                    <div className="row" style={{ marginTop: 6 }}>
                      <span className="muted">{t("usageMonth")}</span><span className="mono">{usage.month}</span>
                      <span className="muted">{t("usageCalls")}</span><b>{usage.calls}</b>
                      <span className="muted">{t("usageFree")}</span><span>{usage.free_tier_calls?.toLocaleString()}</span>
                      <span className="muted">{t("usageBillable")}</span><b>{usage.billable_calls}</b>
                      <span className="muted">{t("usageRate")}</span><span className="mono">{usage.rate_micro_usdc_per_call} µUSDC</span>
                      <span className="muted">{t("usageAccrued")}</span><b>{fmtUsdc(usage.accrued_fee_micro_usdc)}</b>
                    </div>
                  </div>
                )}
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>{t("thTimeUtc")}</th><th>{t("thKind")}</th><th>{t("thTxId")}</th><th>{t("thDelta")}</th><th>{t("thReason")}</th><th>{t("thScoreAfter")}</th></tr></thead>
                    <tbody>
                      {history.map(h => (
                        <tr key={h.seq}>
                          <td className="mono">{h.at_utc}</td><td>{tk(lang, ({ score_change: "skScoreChange", violation: "skViolation", violation_cascade: "skCascade", lock: "skLock" } as Record<string, string>)[h.kind] ?? h.kind)}</td>
                          <td className="mono">{h.certificate_id ?? "-"}</td>
                          <td>{h.delta != null ? (h.delta > 0 ? `+${h.delta}` : h.delta) : "-"}</td>
                          <td>{localizeReason(h.reason, lang)}</td><td><b>{h.score_after ?? "-"}</b></td>
                        </tr>
                      ))}
                      {history.length === 0 && <tr><td colSpan={6} className="muted">{t("emptyHistory")}</td></tr>}
                    </tbody>
                  </table>
                </div>

                <h2>{t("txTitle")}</h2>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>{t("thCertId")}</th><th>{t("thTimeUtc")}</th><th>{t("thSig")}</th><th>{t("thAmount")}</th><th>{t("thCertStatus")}</th><th>{t("thSlaJudge")}</th><th>{t("thCounterparty")}</th><th>{t("thEvidenceHash")}</th></tr></thead>
                    <tbody>
                      {txs.map(tx => (
                        <tr key={tx.certificate_id}>
                          <td className="mono">{tx.certificate_id}</td>
                          <td className="mono">{tx.created_at_utc}</td>
                          <td>{tx.timestamp_verified}</td>
                          <td>{fmtUsdc(tx.amount_micro_usdc)} {tx.currency}</td>
                          <td>{tk(lang, CS_KEY[tx.status] ?? tx.status)}{tx.guarantee ? " 🛡" : ""}</td>
                          <td>{tk(lang, SLA_KEY_BY_STATUS[tx.status] ?? tx.status)}</td>
                          <td className="mono">{tx.payee_masked ?? "-"}</td>
                          <td className="mono" title={`payload:${tx.evidence.payload_hash}\ninstruction:${tx.evidence.instruction_hash}\naudit:${tx.evidence.audit_log_hash}`}>
                            {tx.evidence.audit_log_hash?.slice(0, 12)}…
                          </td>
                        </tr>
                      ))}
                      {txs.length === 0 && <tr><td colSpan={8} className="muted">{t("emptyTx")}</td></tr>}
                    </tbody>
                  </table>
                </div>
                <p className="muted">{t("maskedNote")}</p>
              </>
            )}
          </>
        )}

        {/* ============ SETTLEMENTS ============ */}
        {tab === "payments" && token && (
          <>
            <h2>{t("certsTitle")}</h2>
            <div className="subtabs">
              {([["all","subAll"],["protected","subProtected"],["claimable","subClaimable"],["final","subFinal"],["disputed","subDisputed"]] as const).map(([k,key]) => (
                <button key={k} className={`subtab ${paySub === k ? "active" : ""}`} onClick={() => setPaySub(k)}>{t(key)}</button>
              ))}
            </div>
            {payList.length === 0 ? (
              <div className="empty-state">
                <Wallet size={40} strokeWidth={1.2} />
                <b>{t("emptyTitle")}</b>
                <div className="muted" style={{ fontSize: 13, maxWidth: 380 }}>{t("emptyDesc")}</div>
                <button className="secondary" onClick={copyMcp}>{t("emptyAction")}</button>
              </div>
            ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t("thId")}</th><th>{t("thAgent")}</th><th>{t("thAmount")}</th><th>{t("thCertStatus")}</th><th>{t("thTimeUtc")}</th><th>{t("thActions")}</th></tr></thead>
                <tbody>
                  {payList.map(c => (
                    <tr key={c.id}>
                      <td className="mono">
                        <span className="cert-id" title={c.id}>{shortId(c.id)}</span>
                        <CopyBtn text={c.id} k={`cert-${c.id}`} />
                      </td><td className="mono"><span className="cert-id" title={c.agent_id}>{shortId(c.agent_id)}</span><CopyBtn text={c.agent_id} k={`agt-${c.agent_id}`} /></td>
                      <td><b>{fmtUsdc(c.amount_micro_usdc)}</b></td>
                      <td>
                        {tk(lang, CS_KEY[c.status] ?? c.status)}{c.strict_audit ? ` · ${t("strictBadge")}` : ""}
                        <div style={{ marginTop: 6 }}><CertStepper c={c} /></div>
                      </td>
                      <td className="mono">{c.created_at ? new Date(c.created_at * 1000).toLocaleString() : "-"}</td>
                      <td>
                        {c.status === "frozen" && <>
                          <button onClick={() => post(`/v1/parent/certificates/${c.id}/release`, { approve: true }, t("approve"))}>{t("approve")}</button>
                          <button className="danger" onClick={() => post(`/v1/parent/certificates/${c.id}/release`, { approve: false }, t("reject"))}>{t("reject")}</button>
                        </>}
                        <button className="secondary" onClick={() => loadTrace(c.id)}>{t("evBtn")}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}

          </>
        )}

        {/* ============ BALANCE ============ */}
        {tab === "balance" && token && (
          <>
            <h2>{t("tabBalance")}</h2>
            <div className="bal-grid">
              <div className="bal-card">
                <div className="cmp-title">{t("balLocked")}</div>
                <div className="bal-num">${(lockedMicro / 1e6).toFixed(2)}</div>
                <div className="bal-sub">{t("balTvlNote")}</div>
                <div className="tvl-track"><div className="tvl-fill" style={{ width: `${Math.min(100, (lockedMicro / TVL_CAP_MICRO) * 100)}%` }} /></div>
              </div>
              <div className="bal-card">
                <div className="cmp-title">{t("balWithdrawable")}</div>
                <div className="bal-num">${(withdrawnMicro / 1e6).toFixed(2)}</div>
                <div className="bal-sub">{t("balSettledTotal")}</div>
              </div>
            </div>
            <BridgeCard />
          </>
        )}

        {/* ============ SEARCH ============ */}
        {tab === "search" && token && (
          <>
            <h2>{t("searchTitle")}</h2>
<div className="row" style={{ marginTop: 16 }}>
              <input value={traceQ} onChange={e => setTraceQ(e.target.value)}
                onKeyDown={e => e.key === "Enter" && searchTraces()}
                placeholder={t("traceSearchPh")} style={{ width: 340, maxWidth: "100%" }} />
              <button className="secondary" onClick={searchTraces}>{t("traceGo")}</button>
            </div>
            {traceResults && (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t("thCertId")}</th><th>trace_id</th><th>{t("thAgent")}</th><th>{t("thCertStatus")}</th><th>{t("thAmount")}</th><th>{t("thTimeUtc")}</th><th></th></tr></thead>
                  <tbody>
                    {traceResults.map((c: any) => (
                      <tr key={c.certificate_id}>
                        <td className="mono"><span className="cert-id" title={c.certificate_id}>{shortId(c.certificate_id)}</span><CopyBtn text={c.certificate_id} k={`cert-${c.certificate_id}`} /></td>
                        <td className="mono">{c.trace_id}</td>
                        <td className="mono"><span className="cert-id" title={c.agent_id}>{shortId(c.agent_id)}</span><CopyBtn text={c.agent_id} k={`agt-${c.agent_id}`} /></td>
                        <td>{tk(lang, CS_KEY[c.status] ?? c.status)}{c.strict_audit ? ` · ${t("strictBadge")}` : ""}</td>
                        <td>{fmtUsdc(c.amount_micro_usdc)}</td>
                        <td className="mono">{c.created_at_utc}</td>
                        <td><button className="secondary" onClick={() => loadTrace(c.certificate_id)}>{t("evBtn")}</button></td>
                      </tr>
                    ))}
                    {traceResults.length === 0 && <tr><td colSpan={7} className="muted">{t("evNoResult")}</td></tr>}
                  </tbody>
                </table>
              </div>
            )}

          </>
        )}

        {/* ============ SECURITY ============ */}
        {tab === "security" && token && (
          <>
            <h2>{t("alertsTitle")}</h2>
            {defenseEvents.length > 0 && (
              <div className="def-feed">
                <div className="def-feed-title">{t("defFeedTitle")}</div>
                {defenseEvents.map(l => {
                  const blocked = BLOCK_KINDS.has(l.kind);
                  return (
                    <div key={l.seq} className={`def-card ${blocked ? "blocked" : "flagged"}`}>
                      <span className={`def-badge ${blocked ? "b-restricted" : "b-probation"}`}>
                        {blocked ? t("defBlocked") : t("defFlagged")}
                      </span>
                      <div className="def-body">
                        <b>{l.kind}</b>
                        <span className="muted"> · {summarizeLogL(l.kind, l.detail?.payload, l.detail?.ref_id ?? null, lang)}</span>
                        <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>
                          <span className="cert-id" title={l.agent_id}>{shortId(l.agent_id)}</span><CopyBtn text={l.agent_id} k={`agt-${l.agent_id}`} /> · {l.created_at ? new Date(l.created_at * 1000).toLocaleString() : "-"}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t("thId")}</th><th>{t("thKind")}</th><th>{t("thAgent")}</th><th>{t("thMessage")}</th><th>{t("thRead")}</th></tr></thead>
                <tbody>
                  {alerts.map(a => (
                    <tr key={a.id}>
                      <td>{a.id}</td><td>{tk(lang, ({ rate_limit: "akRateLimit", violation: "akViolation", score_drop: "akScoreDrop", sla_expired: "akSlaExpired" } as Record<string, string>)[a.kind] ?? a.kind)}</td><td className="mono"><span className="cert-id" title={a.agent_id}>{shortId(a.agent_id)}</span><CopyBtn text={a.agent_id} k={`agt-${a.agent_id}`} /></td>
                      <td>{localizeAlert(a.kind, a.message, lang)}</td>
                      <td>{a.read ? t("readDone") : <button className="secondary" onClick={() => post(`/v1/parent/alerts/${a.id}/read`, {})}>{t("readBtn")}</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h2>{t("auditTitle")}</h2>
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t("thSeq")}</th><th>{t("thAgent")}</th><th>{t("thKind")}</th><th>{t("thEvidenceSummary")}</th><th>{t("thHash")}</th><th>{t("thTime")}</th></tr></thead>
                <tbody>
                  {logs.map(l => (
                    <Fragment key={l.seq}>
                      <tr onClick={() => setOpenLog(openLog === l.seq ? null : l.seq)} style={{ cursor: "pointer" }}>
                        <td>{l.seq}</td><td className="mono"><span className="cert-id" title={l.agent_id}>{shortId(l.agent_id)}</span><CopyBtn text={l.agent_id} k={`agt-${l.agent_id}`} /></td><td>{l.kind}</td>
                        <td>{summarizeLogL(l.kind, l.detail?.payload, l.detail?.ref_id ?? null, lang)}</td>
                        <td className="mono">{l.hash?.slice(0, 16)}…</td>
                        <td className="mono">{l.created_at ? new Date(l.created_at * 1000).toLocaleString() : "-"}</td>
                      </tr>
                      {openLog === l.seq && l.detail && (
                        <tr>
                          <td colSpan={6}>
                            <div className="card" style={{ margin: "4px 0" }}>
                              <div className="mono" style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>
{enDetail(l.detail, lang)}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* ============ SETTINGS ============ */}
        {tab === "settings" && (
          <>
            <h2>{t("settingsTitle")}</h2>
            <div className="card">
              <b>{t("apiConnTitle")}</b>
              <div className="row">
                <span className="muted">{t("api")}</span><code className="mono">{API}</code>
              </div>
              <div className="row">
                <input value={token} onChange={e => setToken(e.target.value)} placeholder={t("tokenPh")} style={{ width: 260, maxWidth: "100%" }} />
                <button onClick={saveToken}>{t("connect")}</button>
                <button className="secondary" onClick={refresh}>{t("refresh")}</button>
              </div>
            </div>

            <div className="card">
              <b>{t("setLangLabel")}</b>
              <div className="row">
                <select value={lang} onChange={e => changeLang(e.target.value as Lang)} aria-label="Language">
                  {LANGS.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
                </select>
              </div>
            </div>

            <div className="card">
              <b>{t("guaranteeTitle")}</b>{" "}
              <span className={`badge ${flags?.guarantee_enabled ? "b-verified" : "b-restricted"}`}>
                {flags?.guarantee_enabled ? t("guaranteeEnabledLabel") : t("guaranteeLocked")}
              </span>
              <div className="muted" style={{ marginTop: 6 }}>{t("guaranteeNote")}</div>
              <div className="row">
                <input value={masterToken} onChange={e => setMasterToken(e.target.value)}
                  placeholder={t("masterPh")} style={{ width: 260, maxWidth: "100%" }} />
                <button className={flags?.guarantee_enabled ? "danger" : "secondary"} onClick={toggleGuarantee}>
                  {flags?.guarantee_enabled ? t("relock") : t("unlock")}
                </button>
              </div>
            </div>

            <div className="card">
              <b>{t("feesTitle")}</b>
              <div className="muted" style={{ marginTop: 8 }}>
                • {t("feeStd")}<br />
                • {t("feeGuaranteeOpt")}<br />
                • {t("linkOwnerNote")}<br />
                • {t("feeApi")}<br />
                • {t("feeStateGuard")}
              </div>
              <div className="muted" style={{ fontSize: 12, lineHeight: 1.7, marginTop: 10 }}>{t("disclaimer")}</div>
            </div>
          </>
        )}
        <footer style={{ borderTop: "1px solid rgba(148,163,184,0.15)", marginTop: 32, padding: "20px 4px 8px", display: "flex", gap: 18, justifyContent: "center", fontSize: 13 }}>
          <a href="/terms" style={{ color: "#94a3b8", textDecoration: "none" }}>{t("footerTerms")}</a>
          <span style={{ color: "#475569" }}>·</span>
          <a href="/privacy" style={{ color: "#94a3b8", textDecoration: "none" }}>{t("footerPrivacy")}</a>
        </footer>
      </main>

      <nav className="tabbar">{TABS.map(navBtn)}</nav>

      {tourSub && <div className="tour-caption">{tourSub}</div>}
      {!tour && (
        <button className="tour-btn" onClick={startTour}>▶ {t("tourBtn")}</button>
      )}

      {evReport && (() => {
        const r = evReport.data ?? {};
        const cert = r.certificate ?? {};
        const status = String(cert.status ?? "");
        const row = certs.find(c => c.id === cert.id || c.id === evReport.id || c.trace_id === evReport.id);
        const now = Math.floor(Date.now() / 1000);
        const settleAfter = row?.settle_after ?? (cert.settle_after_utc ? Date.parse(cert.settle_after_utc) / 1000 : null);
        const disputeUntil = row?.dispute_until ?? (cert.dispute_until_utc ? Date.parse(cert.dispute_until_utc) / 1000 : null);
        const BLOCKED = new Set(["cancelled", "frozen", "rejected", "expired"]);
        const sumKey = BLOCKED.has(status) ? "sumBlocked"
          : status === "settled" || cert.settled_at_utc ? "sumCompleted"
          : status === "completed"
            ? (settleAfter && now < settleAfter ? "sumProtected" : disputeUntil && now < disputeUntil ? "sumClaimable" : "sumFinal")
            : "sumProtected";
        const KIND_LABEL: Record<string, string> = {
          issue: "tlReq", request: "tlReq", onchain_lock: "tlLock", lock: "tlLock",
          complete: "tlVerify", reject: "tlBlocked", audit_fail: "tlBlocked",
          rate_limit_flag: "tlBlocked", ai_fraud_flag: "tlBlocked", blacklist: "tlBlocked",
          dispute: "tlVerify", fund_movement: "tlSettle", settled: "tlSettle", settlement: "tlSettle",
        };
        const KIND_STEP: Record<string, number> = { issue: 1, request: 1, onchain_lock: 2, lock: 2, complete: 3, reject: 3, audit_fail: 3, rate_limit_flag: 3, ai_fraud_flag: 3, blacklist: 3, dispute: 3, fund_movement: 4, settled: 4, settlement: 4 };
        const events = (r.events ?? []) as any[];
        const txHash = cert.onchain_lock_tx ?? cert.chain_tx_hash ?? null;
        const fmtT = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString() : "-";
        const techRow = (label: string, value: string | null | undefined) => value ? (
          <div className="ev-tech-row">
            <span className="ev-tech-label">{label}</span>
            <span className="mono ev-tech-val">{shortId(value)}</span>
            <CopyBtn text={value} k={`tech-${label}-${value.slice(-8)}`} />
          </div>
        ) : null;
        return (
          <div className="modal-overlay" onClick={() => setEvReport(null)}>
            <div className="modal ev-modal" onClick={e => e.stopPropagation()}>
              <div className="modal-head">
                <b>{t("traceTitle")} — <span className="mono">{shortId(cert.id ?? evReport.id)}</span></b>
                <span style={{ display: "flex", gap: 8 }}>
                  <button className="secondary" onClick={() => downloadJson(evReport.id)}>{t("downloadJson")}</button>
                  <button className="secondary" onClick={() => setEvReport(null)}>{t("evClose")}</button>
                </span>
              </div>
              <div className="modal-body" style={{ display: "grid", gap: 14 }}>
                <div className={`ev-summary ${BLOCKED.has(status) ? "bad" : "good"}`}>
                  <div className="ev-sec-label">{t("evSummaryTitle")}</div>
                  <div style={{ fontSize: 14, lineHeight: 1.6 }}>{t(sumKey)}</div>
                  <div style={{ marginTop: 8, fontSize: 13 }} className="muted">
                    {fmtUsdc(cert.amount_micro_usdc ?? 0)} USDC · {tk(lang, CS_KEY[status] ?? status)}
                    {cert.settled_at_utc ? ` · ${t("evSettled")}` : ""}
                  </div>
                </div>

                <div>
                  <div className="ev-sec-label">{t("evTimelineTitle")}</div>
                  <div className="tl-list">
                    {events.length === 0 && <div className="muted" style={{ fontSize: 13 }}>-</div>}
                    {events.map((e, i) => {
                      const lk = KIND_LABEL[e.kind] ?? "tlGeneric";
                      const step = KIND_STEP[e.kind] ?? 0;
                      return (
                        <div className="tl-item" key={e.seq ?? i}>
                          <span className={`tl-step s${step}`}>{step || "·"}</span>
                          <div>
                            <div className="tl-name">{t(lk)}{step ? "" : ` — ${e.kind}`}</div>
                            <div className="tl-time mono">{fmtT(e.at_utc)}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="ev-sec-label">{t("evTechTitle")}</div>
                  <div className="ev-tech">
                    {techRow(t("certIdLabel"), cert.id)}
                    {techRow(t("shaLabel"), cert.evidence?.payload_hash)}
                    {techRow(t("instrLabel"), cert.evidence?.instruction_hash)}
                    {techRow(t("reportHashLabel"), r.report_hash)}
                  </div>
                  {txHash && (
                    <a className="secondary ev-basescan" href={`https://sepolia.basescan.org/tx/${txHash}`} target="_blank" rel="noreferrer">
                      {t("basescanBtn")} ↗
                    </a>
                  )}
                  <details style={{ marginTop: 10 }}>
                    <summary style={{ cursor: "pointer", fontSize: 13, color: "#93c5fd" }}>{t("evRawJson")}</summary>
                    <div className="mono" style={{ whiteSpace: "pre-wrap", fontSize: 12, marginTop: 8, maxHeight: 300, overflow: "auto" }}>
{JSON.stringify(r, null, 2)}
                    </div>
                  </details>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {showConnect && (
        <div className="modal-overlay" onClick={() => setShowConnect(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <b>{t("connectIntegrate")}</b>
              <button className="secondary" onClick={() => setShowConnect(false)}>✕</button>
            </div>
            <div className="modal-tabs">
              <button className={ciTab === "mcp" ? "active" : ""} onClick={() => setCiTab("mcp")}>{t("ciTabMcp")}</button>
              <button className={ciTab === "sdk" ? "active" : ""} onClick={() => setCiTab("sdk")}>{t("ciTabSdk")}</button>
              <button className={ciTab === "plugin" ? "active" : ""} onClick={() => setCiTab("plugin")}>{t("ciTabPlugin")}</button>
              <button className={ciTab === "register" ? "active" : ""} onClick={() => setCiTab("register")}>{t("ciTabRegister")}</button>
            </div>
            <div className="modal-body">
              <div className="conn-chips">
                <span className={`conn-chip ${agents.length > 0 ? "on" : ""}`}>● {t("connApi")}</span>
                <span className="conn-chip on">{agents.length} {t("connAgents")}</span>
                <span className={`conn-chip ${chain?.ok === true ? "on" : ""}`}>{t("connChain")}</span>
              </div>
              {ciTab === "mcp" ? (
                <>
                  <div className="ci-block">
                    <div className="ci-label">{t("ciAutoInstall")}</div>
                    <div className="code-row">
                      <code className="mono code-block">{cliCmd}</code>
                      <button className="secondary" onClick={() => copyIt(cliCmd, "cli")}>
                        {copiedKey === "cli" ? t("mcpCopied") : "Copy"}
                      </button>
                    </div>
                  </div>
                  <details className="ci-json">
                    <summary>{t("showJson")}</summary>
                    <div className="code-row" style={{ marginTop: 6 }}>
                      <code className="mono code-block">{mcpJson}</code>
                      <button className="secondary" onClick={() => copyIt(mcpJson, "json")}>
                        {copiedKey === "json" ? t("mcpCopied") : "Copy"}
                      </button>
                    </div>
                  </details>
                </>
              ) : ciTab === "sdk" ? (
                <>
                  <div className="muted" style={{ marginBottom: 10 }}>{t("ciNote")}</div>
                  <div className="ci-block">
                    <div className="ci-label">{t("ciNodeSdk")}</div>
                    <div className="code-row">
                      <code className="mono code-block">{nodeCode}</code>
                      <button className="secondary" onClick={() => copyIt(nodeCode, "node")}>
                        {copiedKey === "node" ? t("mcpCopied") : "Copy"}
                      </button>
                    </div>
                  </div>
                </>
              ) : ciTab === "plugin" ? (
                <>
                  <div className="muted" style={{ marginBottom: 10 }}>{t("ciPluginNote")}</div>
                  <div className="ci-block">
                    <div className="ci-label">{t("ciPluginSdk")}</div>
                    <div className="code-row">
                      <code className="mono code-block">{pluginCode}</code>
                      <button className="secondary" onClick={() => copyIt(pluginCode, "plugin")}>
                        {copiedKey === "plugin" ? t("mcpCopied") : "Copy"}
                      </button>
                    </div>
                  </div>
                </>
              ) : null}
              {ciTab === "register" && (
                <div className="ci-block" style={{ display: "grid", gap: 10 }}>
                  <div className="muted">{t("ciRegisterNote")}</div>
                  <input value={regName} onChange={e => setRegName(e.target.value)} placeholder={t("regNamePh")} />
                  <input value={regEndpoint} onChange={e => setRegEndpoint(e.target.value)} placeholder={t("regEndpointPh")} />
                  <input value={regWallet} onChange={e => setRegWallet(e.target.value)} placeholder={t("regWalletPh")} />
                  <div className="row" style={{ marginTop: 4 }}>
                    <button onClick={registerAgent}>{t("regConnectBtn")}</button>
                    {regDone && <span className="badge b-verified">{t("regConnected")}</span>}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
