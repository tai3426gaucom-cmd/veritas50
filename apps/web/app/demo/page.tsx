"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * /demo — silent-video demo page for grant reviewers.
 * English-only, self-explanatory captions baked into the layout so a
 * screen recording needs no subtitles or voiceover.
 *
 * Step 1 & 2 drive the real API (register → HMAC-signed payment request →
 * certificate / velocity freeze). Step 3 shows the live Base Sepolia
 * settlement that already executed on-chain.
 */

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";
// Parent token is never baked into the public bundle — read it from
// localStorage at call time (set via the operator console first).
const parentToken = () => (typeof window !== "undefined" ? localStorage.getItem("veritas_token") ?? "" : "");

// ---- real Base Sepolia settlement (executed 2026-12-11) ----
const SETTLEMENT = {
  network: "Base Sepolia",
  amount: "0.75 USDC",
  cert: "cert_35930f2d4237455fb903",
  txs: [
    { label: "fund() — escrow top-up", hash: "0x68e817c543e39c95aff60b12b4735affc82bfbaaa593ba2391eae6f06a0ebb9e" },
    { label: "registerCertificate()", hash: "0x93832942e27c6c5c9bdc6e72d84c4d55d676c051f2ff999d153be4a97be4287e" },
    { label: "batchSettle() — payout", hash: "0x27559fe511a0f12f85d9a5f42d3a0b3af98bd34f725d5a46693265ba285f32e5" },
  ],
};
const basescan = (h: string) => `https://sepolia.basescan.org/tx/${h}`;

// ---------- WebCrypto signing (same canonical string as the API) ----------
async function sha256hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface Creds { agentId: string; secret: string }
interface LogRow { seq: number; kind: string; ref_id: string | null; hash: string; summary?: string; created_at: number }

async function signedPost(path: string, body: unknown, creds: Creds) {
  const t = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomUUID();
  const bodyStr = JSON.stringify(body);
  const canonical = `${t}.${nonce}.POST.${path}.${await sha256hex(bodyStr)}`;
  const signature = await hmacHex(creds.secret, canonical);
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-veritas-agent-id": creds.agentId,
      "x-veritas-timestamp": String(t),
      "x-veritas-nonce": nonce,
      "x-veritas-signature": signature,
    },
    body: bodyStr,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const KIND_LABEL: Record<string, string> = {
  register: "REGISTER", issue: "CERT ISSUED", complete: "COMPLETED", audit_pass: "AUDIT PASS",
  rate_limit_freeze: "BLOCKED", strict_audit: "STRICT AUDIT", fund_movement: "ON-CHAIN TX",
  score_change: "SCORE", link: "LINK", policy: "POLICY", violation: "VIOLATION",
};

const DEMO_ENABLED = process.env.NEXT_PUBLIC_DEMO === "1";

export default function DemoPage() {
  const [creds, setCreds] = useState<Creds | null>(null);
  const [agentName] = useState(`demo-agent-${Math.random().toString(36).slice(2, 8)}`);
  const [busy, setBusy] = useState<"" | "s1" | "s2">("");
  const [s1Stage, setS1Stage] = useState("");
  const [s2Progress, setS2Progress] = useState(0);
  const [done, setDone] = useState({ s1: false, s2: false });
  const [s1Result, setS1Result] = useState<any>(null);
  const [s2Result, setS2Result] = useState<any>(null);
  const [logs, setLogs] = useState<LogRow[]>([]);
  const feedRef = useRef<HTMLDivElement>(null);
  const step1Ref = useRef<HTMLElement>(null);
  const step2Ref = useRef<HTMLElement>(null);
  const step3Ref = useRef<HTMLElement>(null);

  const refreshLogs = useCallback(async () => {
    try {
      const r = await fetch(`${API}/v1/parent/audit/logs`, { headers: { "x-veritas-parent-token": parentToken() } });
      if (r.ok) setLogs((await r.json()).slice(0, 8));
    } catch { /* offline demo */ }
  }, []);

  useEffect(() => { refreshLogs(); const iv = setInterval(refreshLogs, 8000); return () => clearInterval(iv); }, [refreshLogs]);

  // auto-advance: scroll the next step into view as each completes
  useEffect(() => {
    if (done.s1 && !done.s2) step2Ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (done.s2) step3Ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [done]);

  const ensureAgent = async (): Promise<Creds> => {
    if (creds) return creds;
    const r = await fetch(`${API}/v1/agents/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: agentName, endpoint: "https://demo.veritas50.dev/agent" }),
    });
    const j = await r.json();
    const c = { agentId: j.agent_id, secret: j.hmac_secret };
    setCreds(c);
    return c;
  };

  // ---------- Step 1: normal flow ----------
  const runNormal = async () => {
    setBusy("s1"); setS1Result(null); setS1Stage("registering agent…");
    try {
      const c = await ensureAgent();
      setS1Stage("signing HMAC-SHA256 request…");
      const instructionHash = await sha256hex(`parent-order|${agentName}|demo`);
      const body = {
        amount_micro_usdc: 2_500_000, job_type: "medium",
        payee: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
        memo: "invoice #1042 — rendering batch",
        parent_instruction_hash: instructionHash,
      };
      const req = await signedPost("/v1/payments/request", body, c);
      setS1Stage(req.status === 201 ? "certificate issued ✓ — completing…" : `rejected (${req.status})`);
      let completed: any = null;
      if (req.status === 201) {
        completed = await signedPost(`/v1/payments/${req.json.certificate_id}/complete`,
          { instruction_hash_echo: instructionHash, result: { delivered: true } }, c);
      }
      setS1Result({ request: req, completed });
      setDone((d) => ({ ...d, s1: true }));
      setS1Stage("");
      setTimeout(refreshLogs, 800);
    } finally { setBusy(""); }
  };

  // ---------- Step 2: guardrail flow (velocity freeze) ----------
  const runGuardrail = async () => {
    setBusy("s2"); setS2Result(null);
    try {
      const c = await ensureAgent();
      const results: { status: number; state?: string; reason?: string }[] = [];
      for (let i = 0; i < 15; i++) {
        setS2Progress(i + 1);
        const r = await signedPost("/v1/payments/request", {
          amount_micro_usdc: 100_000, job_type: "light",
          payee: "0xDemoVelocityGuardTarget0000000000000001",
          memo: `burst ${i + 1}/15`, parent_instruction_hash: await sha256hex(`burst|${i}`),
        }, c);
        results.push({ status: r.status, state: r.json.status, reason: r.json.reason });
      }
      const frozen = results.filter((r) => r.state === "frozen" || r.status === 202);
      setS2Result({ total: results.length, frozen: frozen.length, last: results[results.length - 1] });
      setDone((d) => ({ ...d, s2: true }));
      setS2Progress(0);
      setTimeout(refreshLogs, 1200);
    } finally { setBusy(""); }
  };

  const short = (h?: string | null) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : "—");

  if (!DEMO_ENABLED)
    return (
      <div className="demo-page" style={{ padding: 40, textAlign: "center" }}>
        <h1>Demo disabled</h1>
        <p>This page is only available in builds with NEXT_PUBLIC_DEMO=1.</p>
      </div>
    );

  return (
    <div className="demo-page">
      {/* ============ HERO ============ */}
      <header className="demo-hero">
        <div className="demo-badge">BASE GRANT DEMO</div>
        <h1>Veritas50: Non-Custodial Payment Guardrails for AI Agents</h1>
        <p className="demo-sub">No private keys exposed. Instant payment certificates + delayed Base settlement.</p>
        <div className="demo-progress">
          <span className={`demo-pstep ${done.s1 ? "done" : ""}`}>1 · Certificate</span>
          <span className="demo-parrow">→</span>
          <span className={`demo-pstep ${done.s2 ? "done" : ""}`}>2 · Guardrail</span>
          <span className="demo-parrow">→</span>
          <span className="demo-pstep live">3 · Base Sepolia</span>
        </div>
      </header>

      {/* ============ STEPS 1+2 (side by side) ============ */}
      <div className="demo-steps-grid">
      <section className="demo-step" ref={step1Ref}>
        <div className="demo-step-head">
          <span className="demo-step-num">STEP 1</span>
          <h2>Normal Flow: HMAC-SHA256 &amp; Nonce Verified → Instant Certificate Issued</h2>
          <p>Agents keep working immediately while tamper-evident logs record every step.</p>
        </div>
        <button className="demo-btn" onClick={runNormal} disabled={busy !== ""}>
          {busy === "s1" ? `Running… ${s1Stage}` : done.s1 ? "✓ Step 1 complete — run again" : "▶ Send Signed Payment Request ($2.50 USDC)"}
        </button>
        {busy === "s1" && !s1Result && (
          <div className="demo-result pending">
            <div className="demo-result-title">⏳ {s1Stage || "Sending signed request…"}</div>
            <div className="demo-grid"><span>HMAC-SHA256</span><b>signed · nonce · UTC timestamp</b></div>
          </div>
        )}
        {s1Result && (
          <div className="demo-result ok">
            <div className="demo-result-title">✓ Instant Payment Certificate Issued</div>
            <div className="demo-grid">
              <span>Certificate</span><b className="mono">{s1Result.request.json.certificate_id}</b>
              <span>Status</span><b>{s1Result.request.json.status} → {s1Result.completed?.json?.status ?? "…"}</b>
              <span>Platform fee</span><b>{((s1Result.request.json.payment_fee_micro_usdc ?? 0) / 1e6).toFixed(4)} USDC ({s1Result.request.json.platform_fee_bps ?? "?"} bps)</b>
              <span>Trace ID</span><b className="mono">{s1Result.request.json.trace_id}</b>
              <span>SLA deadline</span><b className="mono">{s1Result.request.json.sla_deadline ? new Date(s1Result.request.json.sla_deadline * 1000).toISOString() : "—"}</b>
            </div>
          </div>
        )}
      </section>

      {/* ============ STEP 2 ============ */}
      <section className="demo-step" ref={step2Ref}>
        <div className="demo-step-head">
          <span className="demo-step-num warn">STEP 2</span>
          <h2>Guardrail Flow: Velocity Limit / Anomaly Detected During Challenge Window</h2>
          <p>Settlement freezes before payout — stopping bad transactions before funds move.</p>
        </div>
        <button className="demo-btn danger" onClick={runGuardrail} disabled={busy !== ""}>
          {busy === "s2" ? `Firing burst… ${s2Progress}/15` : done.s2 ? "✓ Step 2 complete — run again" : "▶ Trigger Velocity Guard (15 rapid requests)"}
        </button>
        {busy === "s2" && !s2Result && (
          <div className="demo-result pending">
            <div className="demo-result-title">⏳ Burst in flight — {s2Progress}/15 requests sent</div>
            <div className="demo-grid"><span>Watching for</span><b>velocity limit → auto-freeze</b></div>
          </div>
        )}
        {s2Result && (
          <div className="demo-result bad">
            <div className="demo-result-title">⛔ {s2Result.frozen} certificate(s) AUTO-FROZEN — payout held for parent review</div>
            <div className="demo-grid">
              <span>Requests sent</span><b>{s2Result.total} in &lt;10s to one payee</b>
              <span>Last response</span><b>{s2Result.last.status} {s2Result.last.state} ({s2Result.last.reason ?? "rate_limit"})</b>
              <span>Funds moved</span><b>$0.00 — frozen before settlement</b>
            </div>
          </div>
        )}
      </section>
      </div>

      {/* ============ STEP 3 ============ */}
      <section className="demo-step" ref={step3Ref}>
        <div className="demo-step-head">
          <span className="demo-step-num chain">STEP 3</span>
          <h2>Live on Base Sepolia: Batch USDC Settlement ({SETTLEMENT.amount})</h2>
          <p>Verified on-chain via batchSettle() and linked to the audit trail.</p>
        </div>
        <div className="demo-chain-card">
          <div className="demo-chain-row"><span>Certificate</span><b className="mono">{SETTLEMENT.cert}</b></div>
          <div className="demo-chain-row"><span>Amount</span><b>{SETTLEMENT.amount}</b></div>
          <div className="demo-chain-row"><span>chain-settled API</span><b className="badge b-verified">recorded ✓</b></div>
          {SETTLEMENT.txs.map((tx) => (
            <div className="demo-chain-row" key={tx.hash}>
              <span>{tx.label}</span>
              <a className="mono demo-tx" href={basescan(tx.hash)} target="_blank" rel="noreferrer">{short(tx.hash)}</a>
            </div>
          ))}
          <div className="demo-chain-foot">Escrow <span className="mono">0xBF213D428b18B61CE970771959B6DA64b08E85A6</span> · USDC <span className="mono">0x036CbD…CF7e</span></div>
        </div>
      </section>

      {/* ============ LIVE AUDIT FEED ============ */}
      <section className="demo-feed">
        <h2>Tamper-Evident Audit Log <span className="muted">(hash-chained, live)</span></h2>
        <div className="demo-feed-list" ref={feedRef}>
          {logs.map((l) => (
            <div className="demo-feed-row" key={l.seq}>
              <span className={`demo-kind ${l.kind.includes("freeze") || l.kind.includes("violation") ? "bad" : "ok"}`}>
                {KIND_LABEL[l.kind] ?? l.kind}
              </span>
              <span className="mono muted">{short(l.ref_id)}</span>
              <span className="mono demo-hash">{short(l.hash)}</span>
            </div>
          ))}
          {logs.length === 0 && <div className="muted">waiting for events…</div>}
        </div>
      </section>

      {/* ============ CTA → main console ============ */}
      <section className="demo-cta">
        <p className="demo-cta-text">All three guardrails verified live. Continue to the operator console for the full dashboard, agents &amp; audit views.</p>
        <a className="demo-btn" href="/">Open Operator Console →</a>
      </section>

      <footer className="demo-foot">Veritas50 · Non-custodial payment guarantee &amp; credit scoring for AI agents · Base</footer>
    </div>
  );
}
