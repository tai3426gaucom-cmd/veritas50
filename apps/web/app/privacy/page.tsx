"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { type Lang, DEFAULT_LANG } from "../../lib/i18n";

/**
 * /privacy — Privacy Policy (EN/JA toggle, shares veritas_lang preference).
 * Minimal-data posture: no cookies, no personal names/addresses; only public
 * blockchain addresses and API usage logs are processed.
 */

const LEGAL_LANGS = [{ code: "en" as Lang, label: "English" }, { code: "ja" as Lang, label: "日本語" }];

const EN: Record<string, string> = {
  title: "Privacy Policy",
  updated: "Last updated: December 2026",
  s1t: "1. Data We Do NOT Collect",
  s1: "Veritas50 does NOT use cookies or similar tracking technologies. We do NOT collect your name, physical address, email, phone number, government ID, payment card details, or any directly identifying personal information.",
  s2t: "2. Data We DO Process (Minimal)",
  s2: "We process only: (a) public blockchain wallet addresses you voluntarily provide (e.g. payer/payee addresses) — these are public by design; (b) API usage logs required to operate the service (request timestamps, endpoint, agent ID, transaction hashes, certificate IDs); (c) tamper-evident audit records (hash-chained logs) that form the core product. All data is pseudonymous — not linked to a natural person unless you choose to link it yourself.",
  s3t: "3. How Data Is Used",
  s3: "Data is used solely to: operate certificates and scoring; detect fraud/abuse (velocity checks, AI review); produce verifiable audit trails; and comply with legal obligations. We do NOT sell, rent, or share your data with third parties for marketing.",
  s4t: "4. Third-Party Services",
  s4: "The service may call public blockchain RPC endpoints and the LI.FI API to provide quotes/status. Those providers process requests under their own privacy policies. We do not send personal data to them — only transaction parameters you supply.",
  s5t: "5. Retention & Security",
  s5: "Audit logs and certificate records are retained as part of the tamper-evident ledger. We apply industry-standard safeguards (HMAC authentication, hash-chained logs, rate limits, security headers). No method is 100% secure; you use the service at your own risk.",
  s6t: "6. Your Choices & Contact",
  s6: "Because we hold no personal accounts, there is no personal data to access, correct, or delete beyond on-chain records that are immutable by design. Questions: contact via the channels listed on veritas50.dev.",
};

const JA: Record<string, string> = {
  title: "プライバシーポリシー",
  updated: "最終更新：2026年12月",
  s1t: "1. 収集しない情報",
  s1: "Veritas50はCookieその他のトラッキング技術を使用しません。氏名・住所・メールアドレス・電話番号・公的ID・クレジットカード情報など、直接的な個人識別情報は一切収集しません。",
  s2t: "2. 処理する情報（最小限）",
  s2: "処理するのは以下のみです：(a) ユーザーが自発的に提供する公開ブロックチェーンウォレットアドレス（payer/payeeアドレス等 — ブロックチェーン上で公開情報）；(b) サービス運営に必要なAPI利用ログ（リクエスト時刻・エンドポイント・エージェントID・トランザクションハッシュ・証明書ID）；(c) 改ざん不可の監査記録（ハッシュチェーンログ）— 本製品の中核機能。すべてのデータは仮名化されており、ユーザー自身が紐付けない限り自然人とは結びつきません。",
  s3t: "3. 情報の利用目的",
  s3: "証明書・スコアリングの運営、不正/悪用の検知（速度チェック・AI審査）、検証可能な監査証跡の生成、法的義務の履行のためにのみ利用します。マーケティング目的での第三者への販売・貸与・共有は行いません。",
  s4t: "4. 第三者サービス",
  s4: "公開ブロックチェーンRPCエンドポイントやLI.FI APIを呼び出す場合があります。これらのプロバイダは独自のプライバシーポリシーに基づき処理します。当社は個人データを送信せず、ユーザーが指定したトランザクションパラメータのみを渡します。",
  s5t: "5. 保存期間・セキュリティ",
  s5: "監査ログ・証明書記録は改ざん不可台帳の一部として保存されます。業界標準の保護措置（HMAC認証・ハッシュチェーンログ・レート制限・セキュリティヘッダー）を適用しています。完全な安全性を保証するものではなく、ご利用は自己責任となります。",
  s6t: "6. ユーザーの選択・連絡先",
  s6: "個人アカウントを保持しないため、アクセス・訂正・削除の対象となる個人データはありません（ブロックチェーン上の記録は設計上変更不可）。お問い合わせは veritas50.dev 記載の窓口まで。",
};

export default function PrivacyPage() {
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
        <Link href="/terms" style={{ color: "#60a5fa" }}>Terms of Service</Link>
        {" · "}<Link href="/" style={{ color: "#60a5fa" }}>Veritas50</Link>
      </p>
    </main>
  );
}
