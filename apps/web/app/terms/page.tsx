"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { type Lang, DEFAULT_LANG } from "../../lib/i18n";

const LEGAL_LANGS = [{ code: "en" as Lang, label: "English" }, { code: "ja" as Lang, label: "日本語" }];

/**
 * /terms — Terms of Service (EN/JA toggle, shares veritas_lang preference).
 * Legal-defense clauses: software-only provision, self-custody responsibility,
 * AI/smart-contract AS-IS disclaimer, liability cap.
 */

const EN: Record<string, string> = {
  title: "Terms of Service",
  updated: "Last updated: December 2026",
  s1t: "1. Nature of the Service — Software Only",
  s1: "Veritas50 provides software, APIs, and tamper-evident credit-scoring / certificate tooling for AI agents. Veritas50 is NOT a money transmitter, does NOT provide escrow, custody, banking, payment guarantee, money exchange, or investment advisory services. Certificates issued are reputational records — not payment guarantees.",
  s2t: "2. Self-Custody — Your Responsibility",
  s2: "You are solely responsible for: management of your wallet private keys; reviewing and approving every transaction before signing; configuring and supervising any AI agent connected to the service; and ensuring your agent's behavior complies with applicable laws. Losses from lost keys, mistaken approvals, or misconfigured agents are your responsibility.",
  s3t: "3. AI Agents, Smart Contracts & AS-IS Disclaimer",
  s3: "The service interacts with autonomous AI agents and blockchain networks outside our control. We are NOT liable for: malfunctions, prompt-injection, or 'brainwashing' of connected AI agents; third-party attacks; smart-contract bugs; blockchain network delays, reorgs, or failures; or any loss arising therefrom. The service is provided AS-IS and AS-AVAILABLE, without warranties of any kind, express or implied.",
  s4t: "4. Limitation of Liability",
  s4: "To the maximum extent permitted by law, Veritas50's total aggregate liability to you for any claim arising from the service is capped at the GREATER of: (a) the total platform fees you paid to Veritas50 in the 1 month preceding the claim, or (b) 10 USDC. We are not liable for indirect, incidental, consequential, or punitive damages, including lost profits or lost data.",
  s5t: "5. Prohibited Use",
  s5: "You must not use the service for unlawful purposes, money laundering, sanctions evasion, market manipulation, or to launder AI-agent behavior. We may suspend access for violations.",
  s6t: "6. Changes & Contact",
  s6: "We may update these terms; continued use constitutes acceptance. Questions: contact via the channels listed on veritas50.dev.",
};

const JA: Record<string, string> = {
  title: "利用規約",
  updated: "最終更新：2026年12月",
  s1t: "1. サービスの性質 — ソフトウェアの提供のみ",
  s1: "Veritas50は、AIエージェント向けのソフトウェア・API・改ざん不可の信用格付け／証明書ツールを提供するものです。資金移動業・資金預かり（カストディ）・銀行業・エスクロー仲介・交換業・投資助言は一切行いません。発行される証明書は信用評価の記録であり、金銭的な支払い保証ではありません。",
  s2t: "2. セルフカストディ — ユーザーの責任",
  s2: "ウォレットの秘密鍵管理、各トランザクションの確認・承認、接続するAIエージェントの設定と監督は、すべてユーザー自身の責任です。秘密鍵の紛失、承認ミス、エージェントの設定不備による損失はユーザーの負担となります。",
  s3t: "3. AIエージェント・スマートコントラクト・AS-IS免責",
  s3: "本サービスは当社の管理外の自律AIエージェントおよびブロックチェーンネットワークと連携します。接続AIの誤作動・プロンプトインジェクション・洗脳、第三者による攻撃、スマートコントラクトのバグ、ブロックチェーンの遅延・リオルグ・障害、それらに起因する損失について、運営者は一切の責任を負いません。本サービスは現状有姿（AS-IS）で提供され、明示・黙示を問わずいかなる保証も行いません。",
  s4t: "4. 賠償責任の上限",
  s4: "法令で許容される最大限の範囲で、運営者の損害賠償責任の総額は、(a) 請求発生前1ヶ月間にユーザーがVeritas50へ支払ったプラットフォーム手数料の総額、または (b) 10 USDC のいずれか高い方を上限とします。間接損害・付随的損害・結果的損害・懲罰的損害（逸失利益・データ損失を含む）については責任を負いません。",
  s5t: "5. 禁止事項",
  s5: "違法目的、マネーロンダリング、制裁回避、市場操作、AIエージェント挙動の不正利用への使用は禁止します。違反時はアクセスを停止する場合があります。",
  s6t: "6. 規約の変更・連絡先",
  s6: "本規約は変更される場合があり、継続利用をもって同意とみなします。お問い合わせは veritas50.dev 記載の窓口まで。",
};

export default function TermsPage() {
  const [lang, setLang] = useState<Lang>(DEFAULT_LANG);
  useEffect(() => {
    const saved = (localStorage.getItem("veritas_lang") as Lang) || DEFAULT_LANG;
    setLang(saved === "ja" ? "ja" : "en");
  }, []);
  const d = lang === "ja" ? JA : EN;
  const T = (k: string) => d[k] ?? EN[k] ?? k;

  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "48px 20px 80px", fontFamily: "system-ui, sans-serif", color: "#e2e8f0" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 24 }}>
        <Link href="/" style={{ color: "#60a5fa", textDecoration: "none" }}>← Veritas50</Link>
        <div style={{ display: "flex", gap: 6 }}>
          {LEGAL_LANGS.map(l => (
            <button key={l.code} onClick={() => { setLang(l.code); localStorage.setItem("veritas_lang", l.code); }}
              style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #334155", background: lang === l.code ? "#1d4ed8" : "transparent", color: "#e2e8f0", cursor: "pointer", fontSize: 12 }}>
              {l.label}
            </button>
          ))}
        </div>
      </div>
      <h1 style={{ fontSize: 28, marginBottom: 4 }}>{T("title")}</h1>
      <p className="muted" style={{ fontSize: 13, marginBottom: 32 }}>{T("updated")}</p>
      {(["s1","s2","s3","s4","s5","s6"] as const).map(k => (
        <section key={k} style={{ marginBottom: 28 }}>
          <h2 style={{ fontSize: 17, marginBottom: 8 }}>{T(k + "t")}</h2>
          <p style={{ fontSize: 14, lineHeight: 1.8, color: "#cbd5e1" }}>{T(k)}</p>
        </section>
      ))}
      <p style={{ marginTop: 40, fontSize: 13 }}>
        <Link href="/privacy" style={{ color: "#60a5fa" }}>Privacy Policy</Link>
        {" · "}<Link href="/" style={{ color: "#60a5fa" }}>Veritas50</Link>
      </p>
    </main>
  );
}
