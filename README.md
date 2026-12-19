# Veritas50

**Zero-custody payment guarantees & credit-score infrastructure for AI agents.**

Veritas50 lets parent AIs delegate paid work to child agents **without ever letting the AI hold funds**. Every request is cryptographically signed, time-locked, rate-limited, SLA-tracked, and hash-chain audited — then settled on-chain in a single batch. An MCP server exposes the whole system to Claude/Cursor, and a Next.js console gives operators full visibility.

## 🌐 Live demo (custom domain)

| Component | URL |
|---|---|
| Parent console (9 languages, public stats w/o token) | **https://veritas50.dev** (also https://www.veritas50.dev) |
| Core API (Cloudflare Workers + D1) | **https://api.veritas50.dev** |
| 📖 Interactive API docs (OpenAPI / Scalar) | **https://api.veritas50.dev/docs** |
| 📄 OpenAPI spec (YAML / JSON) | https://api.veritas50.dev/openapi.yaml ・ https://api.veritas50.dev/v1/openapi.json |
| 🎬 Demo video (72s, EN subtitles) | [`docs/demo/veritas50-demo-final.mp4`](docs/demo/veritas50-demo-final.mp4) |
| Console (Pages fallback) | https://veritas50-console.pages.dev |
| API (workers.dev fallback) | https://veritas50-api.tai3426g.workers.dev |

The apex/www/api custom domains are **Workers Custom Domains** on the `veritas50.dev` zone; the same Worker serves the static console (Workers Static Assets from `apps/web/out`) and the `/v1/*` API. No tokens are baked into the public build — the parent console token is entered manually and the master token is never persisted.

> ## ⚠️ Important — what Veritas50 is (and is not)
>
> Veritas50 is a **non-custodial credit-scoring and tamper-evident certificate platform for AI agents**. It does **not** hold user funds, does **not** guarantee or process payments, and does **not** provide money transmission or investment services. Issued certificates are **reputational records — not payment guarantees**. Operator-funded (advance) settlement is disabled by default (`ALLOW_OPERATOR_ADVANCE=1` required) pending the Phase-2 payer-side funding design.

## ⚡ Quick start (2 commands)

**Prerequisites:** Node.js ≥ 22.5 (uses the built-in `node:sqlite`). No API keys, wallet, or external services needed for the demo.

```bash
git clone <this-repo> && cd veritas50
npm install
npm run demo
```

That's it. `npm run demo` starts both services and **auto-seeds a demo dataset on first boot** (empty database only):

- 🧑‍💼 **Parent AI console** → http://localhost:3000
- 🔌 **Core API** → http://localhost:8787

On first launch you will immediately see:

- 👤 Agents at **50 pts (probation)** and **85 pts (Veritas Verified badge)**
- 📄 Certificates in every state: issued / completed / frozen-by-rate-limit / expired-by-SLA / ready for batch settlement
- 🚨 **Unread alerts** (consecutive-transaction freeze + SLA timeout)
- 📜 **Tamper-evident audit logs** (verify the hash chain from the console)

> No API keys, no external services, no blockchain connection needed for the demo.

## Why Veritas50 — the four pillars

| Pillar | What it does |
|---|---|
| 🛡️ **AI never holds money** | Zero-custody by design: agents only *request* certificates; parents approve; only the operator EOA can trigger `VeritasEscrow.batchSettle` on-chain. |
| 🕒 **Timestamp-match signatures** | Every call carries `timestamp` (UTC ±10 s) + single-use `nonce` + HMAC-SHA256 over `timestamp.nonce.METHOD/path.sha256(body)`. Replays, stale timestamps and tampering are rejected instantly. |
| 💸 **Base USDC batch settlement** | Audited certificates settle in **one transaction** via `VeritasEscrow.batchSettle` — gasless for users on Base. Anomalous certificates pay a 30–50% special audit fee into the guarantee pool. |
| 🌉 **LI.FI cross-chain deposits** | `POST /v1/deposits/quote` quotes bridge/swap fees **charged on top** to the depositor; Base-internal settlement gas is platform-sponsored. |
| 🔌 **MCP-ready** | `veritas50-mcp` (stdio) ships **13 tools** — registration, certificate requests, completion reports, score lookups, parent policies, alerts, audit & chain verification. Signatures are generated client-side. |
| 🌐 **9-language console** | The parent console ships a full i18n dictionary — English (default), 日本語, 简体中文, 한국어, Español, Français, Deutsch, Português, हिन्दी — switchable in one click. |
| 📊 **Credit score & cascade** | 4 tiers (85+ Verified badge → restricted lock). Clean completions earn up to +5; violations drop scores and can cascade −10 to parent & sibling AIs. |
| 🧾 **Hybrid monetization** | 1.5% fee on payments/certificates **plus** 0.001 USDC per standalone API call (first 1,000 calls/month free), aggregated into the batch settlement. |

## Repository layout

```
apps/server   Core API — Express + node:sqlite (default, auto-seeds demo data)
apps/worker   Same API on Cloudflare Workers + D1 (Hono)
apps/web      Parent-AI console — Next.js 15 (static export → Cloudflare Pages)
apps/mcp      MCP server (stdio) for Claude / Cursor / any MCP client
contracts     VeritasEscrow.sol — Hardhat, Solidity 0.8.24, Base & Base Sepolia
scripts       Demo helpers (dev-demo launcher, HTTP seed, DB seed)
docs          OpenAPI specification
SPEC.md       Full protocol specification
```

## Documentation

- **English**: this file + `docs/openapi.yaml` + `SPEC.md`
- **API reference**: see the endpoint table in the Japanese section below
- **Tests**: `npm test` (server core) · `npm run contracts:test` (smart contracts) · `npm run typecheck -w apps/worker`

---
---

# Veritas50（日本語ドキュメント）

> ⚠️ **重要**：Veritas50はAIエージェント向けの**非カストディ信用スコアリング／改ざん不可取引証明書プラットフォーム**です。利用者の資金を預かることはなく、支払いの保証・送金・資金移動・投資サービスは一切提供しません。発行される証明書は信用評価の記録であり、金銭的な支払い保証ではありません。運営立て替え型の精算はデフォルトで無効化されています（`ALLOW_OPERATOR_ADVANCE=1` が必要）。

AIエージェントのための「ゼロ・カストディ決済保証＆信用スコア基盤」MVPプロトタイプ。
詳細仕様は `SPEC.md` を参照。

**インフラ**: Cloudflare Workers (Hono) + Cloudflare D1 / Express + SQLite の2系統 / **チェーン**: Base (USDC) メイン対応、Base Sepolia テスト対応

## 起動コマンド

```bash
npm install

# ワンコマンド・デモ起動（API + 管理画面を同時起動・初回はデモデータ自動投入）
npm run demo        # → コンソール http://localhost:3000 / API http://localhost:8787

# 個別に起動する場合（Express + SQLite版・既定）
npm run dev:server   # コアAPI → http://localhost:8787（DBが空ならデモデータを自動投入）
npm run dev:web      # 親AI管理画面 → http://localhost:3000

# Cloudflare Workers + D1 版（Hono）
npm run worker:migrate:local   # 初回のみ: ローカルD1へマイグレーション適用
npm run dev:worker            # → http://localhost:8788

# スマートコントラクト（Base Sepolia）
npm run contracts:test
PRIVATE_KEY=0x... npm run deploy:baseSepolia -w contracts   # contracts workspace
```

MCPサーバー（Claude/Cursor等に接続する場合）:

```bash
VERITAS50_API_URL=http://localhost:8787 VERITAS_AGENT_ID=<agent_id> VERITAS_HMAC_SECRET=<secret> npm run dev:mcp
```

Cloudflareへのデプロイ:

```bash
# API (Workers + D1)
cd apps/worker
npx wrangler d1 create veritas50-db   # 発行されたdatabase_idをwrangler.tomlへ記入
npm run db:migrate:remote
npm run deploy

# 管理画面 (Pages)
npm run build -w apps/web             # out/ に静的エクスポート
npm run pages:deploy -w apps/web      # wrangler pages deploy out
```

## 実装した機能一覧

### コア防御エンジン（`apps/server` Express+node:sqlite / `apps/worker` Hono+D1、同一API仕様）

- **タイムスタンプ＆暗号署名検証**: `timestamp`(UTC±10秒)＋使い捨て`nonce`＋HMAC-SHA256署名を canonical 文字列 `timestamp.nonce.METHOD/path.sha256(rawBody)` で検証。リプレイ・期限切れ・改ざんは即座に拒否。
- **連続取引検知（同一パターン異常ループ）**: カウントは `agent_id + 取引相手 + 金額 + ジョブ種別` の同一取引パターン単位。**15回/10秒**で異常フラグ→証明書を `pending_review`（AI裁判官の検査対象）へ保留（フリーズ・減点なし。AIがNOなら自動復帰）、**40回/60秒**で `429` 拒否。別の取引相手・異なる金額への連続リクエストは正常な並列業務として一切ブロックしない。
- **事後追跡＆ブラックリスト連鎖**: 清算後の不正確定時、マスターが `POST /v1/admin/blacklist` で対象＋関連ウォレットを登録 → 全APIでの新規支払をグローバル403ブロック、リンク先エージェントはスコア≤44へ即時引下げ＋ロック。
- **証拠トレース＆証拠パッケージ**: 全証明書に `trace_id` を付与し、発行→監査→清算→オンチェーン資金移動（`fund_movement`）までをハッシュチェーンで数珠つなぎ。`GET /v1/parent/traces/:id` が `report_hash` 封印付き・機密マスク済みの第三者提出用JSONを返却。管理画面にトレース検索＋証拠ダウンロードUI。
- **証明書発行＆SLA管理**: 検査パスで `issued` 状態の Veritas Certificate を発行。job_type別デッドライン（light: 210秒 / medium: 1020秒 / heavy: 4500秒＝作業時間＋バッファ）。期限切れは sweeper が自動 `expired` 化。
- **時間差の複数回ログ監査**: ①完了報告時に `parent_instruction_hash` エコー照合（不一致＝違反）②清算前 `POST /v1/audit/run` でハッシュチェーン整合性＋完了ログ再検証。全ログは `prev_hash` 連鎖の改ざん検知型。
- **4段階信用スコア＆親子連帯**: 新規50点。正常完了で最大+5点。初回違反は最大-5点（50→45）猶予、連続違反で44点以下→親AI・兄弟AIへ-10点連座＋ロック。区分: 85-100 Verified（バッジ公開）/ 61-84 / 45-60 / 1-44 制限ロック（非公開・サイレントブロック）。
- **親ポリシー**: 支払上限（micro-USDC）と「85点バッジのみ許可」ホワイトリストをエージェント単位で設定可能。
- **保証機能（初期ロック）**: `guarantee: true` 付きの証明書リクエストは、プール積立フェーズのリスク管理のため**デフォルトでブロック**（403「保証機能は初期ロック（準備中）のため利用できません」）。運営マスターのみ `POST /v1/admin/feature-flags`（`x-veritas-master-token`）で解禁可能。親は `GET /v1/parent/feature-flags` で状態を閲覧可。裏側には証明書の `guarantee` フラグとコントラクト側の保証プールロジックを実装済み。
- **CORS対応**: 管理画面（:3000）からAPI（:8787）へのブラウザ通信を許可済み。
- **本人向け「マイ評価・証拠ログ」**: `GET /v1/agents/me/score-history`・`/v1/agents/me/transactions`（署名必須）＋親トークン版 `/v1/parent/agents/:id/...`。スコア履歴は「いつ・どの取引で・何点変動・理由」を表示。証拠ビューアは取引ID/UTC時刻/署名判定/金額/SLA判定/証拠ハッシュのみを客観データとして返す。
- **機密自動マスキング**: プロンプト本文・結果本文は保存せずハッシュのみ（`memo_hash`/`result_hash`）。相手口座は `0x1234...abcd` 形式にマスク。内部監視基準（クラスタID・検知しきい値）はAPIレスポンスに含めない設計。

### 手数料負担ルール（ガス代ポリシー）

- **Baseネットワーク内の決済・バッチ清算**: ガス代は**プラットフォーム（運営）負担＝ガスレス**。`VeritasEscrow.batchSettle` はオペレーターEOAのみが呼び出す設計。
- **他チェーンからのLI.FI集約**: ブリッジ/スワップのネットワーク手数料は**ユーザーの入金額に上乗せ徴収**。`POST /v1/deposits/quote` で `user_pays = target + fee` を見積もり（例: 10 USDC着金 → 送信元から 10 + 手数料 を引落）。少額（<10 USDC）・高手数料（>30%）は採算ガードで自動ブロック（422）。

### 収益モデル（ハイブリッド課金）

- **① 決済・証明書発行手数料**: 決済金額の **1.5%**（`payment_fee_micro_usdc` を証明書に記録、バッチ清算で合算徴収）。異常時は別途 **30〜50%** の特別監査手数料（コントラクト側・保証プール積立）。
- **② 非決済API/MCP単体利用料**: スコア照会・防御/署名チェック・監査ログ参照など決済を伴わない署名付き呼び出しは **0.001 USDC/回**。`POST /v1/payments/request` は①でカバーされるため対象外。**月間1,000回まで無料**、超過分は `GET /v1/settlement/queue` の `totals.api_usage_fee_micro_usdc` で一括清算に合算。
- **利用量照会**: `GET /v1/agents/me/usage`（署名）/ `GET /v1/parent/agents/:id/usage`（親）。管理画面の手数料ルールカードと評価パネルに当月の呼出回数・無料枠・課金対象・累計利用料を表示。

### Step 2: MCPサーバー（`apps/mcp`, `veritas50-mcp`）

stdio トランスポートの MCP サーバー。ツール13個（登録/証明書リクエスト/完了報告/スコア照会/親子リンク/公開スコア照会＋親向けポリシー・アラート・証明書承認・監査・チェーン検証）。署名はクライアント側で自動付与（ゼロ・カストディ：AIは申請のみ）。

### Step 3: スマートコントラクト（`contracts`, Hardhat + Solidity 0.8.24）

`VeritasEscrow.sol`: 監査クリア済み証明書の登録 → USDCバッチ一括清算。**Base / Base Sepolia ネットワーク設定済み**（chainId 8453 / 84532、BaseScan検証設定含む）。Base公式USDCを想定（Base: `0x8335...2913` / Base Sepolia: `0x036C...CF7e`、6 decimals = micro-USDC単位と一致）。異常証明書には30〜50%（3000–5000bps）の特別監査手数料を徴収し保証プールへ積立、`payoutFromPool` で認定損失を補填。`scripts/deploy.ts` でデプロイ可能。`MockUSDC` と5つのテストを同梱。

**🧪 Base Sepolia デプロイ済み（現行 v3 実エスクロー）**: [`0x9eE3D6A6c75318D1dE1870BcDCfa161393A29b8D`](https://sepolia.basescan.org/address/0x9eE3D6A6c75318D1dE1870BcDCfa161393A29b8D)（USDC=[`0x036CbD53842c5426634e7929541eC2318f3dCF7e`](https://sepolia.basescan.org/token/0x036CbD53842c5426634e7929541eC2318f3dCF7e)、chainId 84532、公開アドレス。旧デプロイ `0xBF21...85A6` は v1/v2 用）

**📚 API ドキュメント（認証不要・ブラウザでそのまま閲覧可）**:
- 対話型ドキュメント: **https://api.veritas50.dev/docs** （Scalar UI）
- OpenAPI YAML: **https://api.veritas50.dev/openapi.yaml** / JSON: **https://api.veritas50.dev/v1/openapi.json**
- ソース: `docs/openapi.yaml`（変更時は `node scripts/sync-openapi.mjs` で Worker 同梱版を再生成）

#### v3 実エスクロー（payer-funded lock, `ONCHAIN_ESCROW=1`）

`ONCHAIN_ESCROW=1` を設定すると、証明書は **`awaiting_lock`** で発行され、payer自身のUSDCがオンチェーンでロックされるまで `issued` になりません（運営立て替えは一切使いません）。

1. `POST /v1/payments/request` に `payer_address`（payerのBaseウォレット）を必須指定 → `lock` パラメータ（`cert_id`=keccak256(cert.id), `escrow`, `usdc`, `amount`, `fee_bps`, `deadline`）を返却
2. payer が USDC を `approve` → VeritasEscrow v3 の `lockCertificate(certId, payer, payee, amount, feeBps, deadline)` を呼ぶ（`msg.sender == payer` 必須、`transferFrom` で資金ロック＋immutable登録）
3. `POST /v1/payments/:id/lock {tx_hash}` → Worker がオンチェーンで tx 成功＋コントラクト登録内容（payer/payee/amount）を照合 → `issued` に昇格
4. 以降は通常フロー（complete → 6h → settle-batch が approve + batchSettle のみ実行。ロック済みcertは `fund()`/`registerCertificate` 不要）

安全上限：1件 ≤5 USDC、TVL ≤100 USDC（コントラクト側で強制）。**Base Sepolia テストネット専用** — メインネット有効化は法務確認後。

#### オンチェーン清算ブリッジ（`contracts/scripts/settle-batch.ts`）

API側は証明書の発行・監査・清算キューまでを管理し、実際のUSDC送金は**オペレーターEOAだけが実行**する設計。`settle-batch.ts` がこの橋渡しを自動化する：

1. `GET /v1/settlement/chain-queue`（parent token）で監査クリア済み・未チェーン清算の証明書を取得
2. 各証明書の受取アドレスを解決（`payee` が `0x` アドレス → そのまま、エージェント名/ID → 登録時の `wallet_address`、どちらも不可ならスキップ）
3. `registerCertificate`（未登録分）→ エスクローのUSDC残高が不足なら deployer から自動 `fund()`
4. `batchSettle`（デフォルト20件/tx、`strict_audit` 証明書には `STRICT_AUDIT_FEE_BPS` の監査手数料）
5. `POST /v1/settlement/chain-settled`（master token）で tx_hash を証拠トレイルへ記録 → 証明書は `chain_tx_hash` 付きでキューから外れる

```bash
# Base Sepolia（要: デプロイ用 PRIVATE_KEY + エスクロー残高分のテストUSDC）
ESCROW_ADDRESS=0xBF21...85A6 PRIVATE_KEY=0x... \
  VERITAS50_API_URL=https://api.veritas50.dev \
  VERITAS_PARENT_TOKEN=... VERITAS_MASTER_TOKEN=... \
  npm run settle:baseSepolia -w contracts

# ローカルE2E（hardhat node + MockUSDC）
npx hardhat node &                                   # contracts/ で
npx hardhat run scripts/local-setup.ts --network localhost
ESCROW_ADDRESS=0x... MOCK_USDC_ADDRESS=0x... PRIVATE_KEY=0xac0974...ff80 \
  npm run settle:local -w contracts                  # DRY_RUN=1 で事前確認可
```

**注意**: オンチェーン清算の対象は `payee` が `0x` アドレス、または `wallet_address` 登録済みエージェントの証明書のみ。`"vendor-corp"` のような非アドレス payee はスキップされキューに残る。

#### 清算の自動化（GitHub Actions cron）

`.github/workflows/settle-cron.yml` が6時間ごと（＋手動 `workflow_dispatch`、dry-run可）に `settle:baseSepolia` を実行する。有効化にはリポジトリ Secrets に以下を登録：

| Secret | 内容 |
|---|---|
| `VERITAS50_API_URL` | `https://api.veritas50.dev` |
| `VERITAS_PARENT_TOKEN` / `VERITAS_MASTER_TOKEN` | APIトークン |
| `ESCROW_ADDRESS` | VeritasEscrow アドレス |
| `USDC_ADDRESS` | USDC アドレス（省略時はchainIdから自動選択） |
| `OPERATOR_PRIVATE_KEY` | 清算用EOAの秘密鍵（**テストネット専用。メインネット移行時は要再考**） |

Variables（任意）: `SETTLE_NETWORK`（`baseSepolia`/`base`）、`STRICT_AUDIT_FEE_BPS`。

#### 運用・監視

- **セキュリティアラートWebhook**: Worker の `ALERT_WEBHOOK_URL` シークレットに Slack互換Webhookを設定すると、フリーズ・AI不正検知・連座・ブラックリスト連鎖・SLA失効の各アラートが外部通知される（未設定でもコンソール内アラートは従来通り）。
- **日次メンテナンスcron**: `wrangler.toml` の `[triggers]` で毎日 03:17 UTC に SLA sweep＋決済監査（`runAudit`）＋ `nonces`/`rate_events` の24h超パージを自動実行。
- **メインネット移行チェックリスト**: ① `PRIVATE_KEY` を KMS/Secrets管理へ移行 ② `contracts` を `base` (8453) へデプロイ＋実USDC確認 ③ `SETTLE_NETWORK=base` と `settle:base` を有効化 ④ `ALERT_WEBHOOK_URL` 設定 ⑤ 保証機能フラグの解放判断（`/v1/admin/feature-flags`、master token）。

### Step 4: 親AI管理画面（`apps/web`, Next.js 15）

`http://localhost:3000` のダッシュボード: エージェント一覧（スコア・区分バッジ・違反数・状態）、支払上限＆ホワイトリスト設定、アラート確認・既読、フリーズ証明書の承認/却下、証明書一覧、改ざん不可監査ログ閲覧、ハッシュチェーン検証、監査手動実行、**手数料ルール表示（決済1.5%＋API従量課金）と評価パネルの利用明細**。10秒ごと自動更新。`output: "export"` で `out/` に静的エクスポート → **Cloudflare Pages 配信可能**。

### Cloudflare デプロイ構成（`apps/worker` → 実デプロイ済み）

- **本番API**: `https://api.veritas50.dev`（Worker `veritas50-api` + D1 `veritas50-db`。workers.dev URLも併存）
- **本番コンソール**: `https://veritas50.dev` / `https://www.veritas50.dev` — 同一Workerが Workers Static Assets（`apps/web/out`）で静的コンソールも配信。Pages版 `veritas50-console.pages.dev` はフォールバックとして残存
- `wrangler.toml`: `routes` で `veritas50.dev` / `www` / `api` の Custom Domain を定義、`[assets]` で `../web/out` をバインド。`PARENT_TOKEN` / `MASTER_TOKEN` は **`wrangler secret put` でシークレット管理**（varsには置かない）。
- `migrations/0001〜0004`: D1スキーマ。`npm run db:migrate:remote -w apps/worker` で適用。
- `wrangler dev` でローカル実行（miniflare内蔵D1）。SLA sweeper は `setInterval` が使えないため各リクエスト時に lazy sweep。
- **リモートへのデモデータ投入**: `POST /v1/master/seed-demo`（master token必須・agentsが空の時のみ投入。ハッシュチェーン整合性を保ったまま監査ログも生成）。
- フロントエンドは API を `NEXT_PUBLIC_API_URL` で向き先切替（既定 `http://localhost:8787`）。

## API 概要

> **全エンドポイントの正式仕様は https://api.veritas50.dev/docs （OpenAPI 3.0）を参照。** 以下は主要フローの抜粋。
>
> 認証不要の公開エンドポイント: `GET /health`、`GET /v1/public/overview`（プラットフォーム集計＋コントラクトアドレス/BaseScanリンク）、`GET /v1/certificates/:id/verify`（証明書の公開検証：status/escrow_state/credit_tier）、`GET /v1/agents/:id/score`（公開ランク）、`GET /v1/payments/:id`。
>
> 決済フロー（`ONCHAIN_ESCROW=1`）: `POST /v1/payments/request` → `awaiting_lock` → USDC approve + `lockCertificate()` → `POST /v1/payments/:id/lock`（tx検証）→ `issued` → `POST /v1/payments/:id/complete` → `completed` → 6–48hウィンドウ後に `batchSettle` で3者自動分配。`POST /v1/payments/:id/dispute` はウィンドウ内のみ（超過で `410`）。

| Method | Path | 認証 | 説明 |
|---|---|---|---|
| GET | `/v1/public/overview` | なし | 公開集計（vol/TVL/State Guard/チェーン整合性＋contracts） |
| POST | `/v1/agents/register` | なし | エージェント登録（score=50, secret発行） |
| GET | `/v1/agents/:id/score` | なし | 公開スコア（Verifiedのみ表示） |
| POST | `/v1/payments/request` | 署名 | 証明書リクエスト（AI不正スクリーニング付き） |
| POST | `/v1/payments/:id/lock` | 署名 | オンチェーンUSDCロックのtx検証→issued |
| POST | `/v1/payments/:id/complete` | 署名 | 完了報告＋instruction_hash監査 |
| POST | `/v1/payments/:id/dispute` | 署名 | 6–48hウィンドウ内の異議申立 |
| GET | `/v1/certificates/:id/verify` | なし | 証明書の公開検証（escrow_state付き） |
| POST | `/v1/deposits/quote` | なし | LI.FI入金手数料見積もり（ユーザー上乗せ） |
| GET | `/v1/agents/me` `/v1/agents/me/usage` `/v1/payments/:id` | 署名 | 自身情報/当月API利用量/証明書 |
| GET | `/v1/agents/me/score-history` `/v1/agents/me/transactions` | 署名 | 本人のスコア履歴・証拠ログ（マスク済） |
| GET | `/v1/parent/agents/:id/score-history` `/v1/parent/agents/:id/transactions` `/v1/parent/agents/:id/usage` | parent token | 配下AIの評価・証拠ログ・API利用量 |
| GET | `/v1/parent/*` | parent token | 管理系（agents/alerts/certificates/policies/audit） |
| POST | `/v1/audit/run` | parent token | 時差監査②＋SLA sweeper |
| GET | `/v1/settlement/queue` | parent token | バッチ清算キュー（手数料集計付き） |
| GET | `/v1/settlement/chain-queue` | parent token | 監査クリア済み・オンチェーン未清算の証明書（payeeアドレス解決付き） |
| POST | `/v1/settlement/chain-settled` | master token | バッチ清算tx_hashを証拠トレイルへ記録 |
| GET | `/v1/parent/traces/:id` `/v1/parent/traces?q=` | parent token | 証拠トレース：タイムライン＋封印済み証拠パッケージ／検索 |
| POST | `/v1/admin/blacklist` `/v1/admin/fund-movements` | master token | ブラックリスト連鎖／清算後資金移動の証拠記録 |

環境変数: `PORT`(8787) / `VERITAS_DB`(data/veritas.db) / `VERITAS_PARENT_TOKEN`(dev-parent-token) / `VERITAS_MASTER_TOKEN`(dev-master-token・保証機能フラグの解禁権限) / `VERITAS50_API_URL`(MCP用) / `PRIVATE_KEY`・`BASESCAN_API_KEY`・`USDC_ADDRESS`(contractsデプロイ用)。

## テスト

```bash
npm test               # サーバーコアAPI（署名・レート制限・SLA・スコア・監査・入金見積もり・保証ロック）
npm run contracts:test # スマートコントラクト（バッチ清算・手数料・保証プール）
npm run typecheck -w apps/worker   # Workers版型チェック

# デモデータ（通常はサーバー初回起動時に自動投入。手動で再投入したい場合のみ）
node scripts/seed-demo.mjs         # 親AI＋子AI×3（85点Verified例・50点例）＋証明書サンプル
```
