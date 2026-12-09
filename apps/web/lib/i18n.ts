// Veritas50 dashboard i18n — 9 languages, UI text only (no logic changes).

export const LANGS = [
  { code: "en", label: "English" },
  { code: "ja", label: "日本語" },
  { code: "zh", label: "简体中文" },
  { code: "ko", label: "한국어" },
  { code: "es", label: "Español" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "pt", label: "Português" },
  { code: "hi", label: "हिन्दी" },
] as const;

export type Lang = (typeof LANGS)[number]["code"];
export const DEFAULT_LANG: Lang = "en";

type Dict = Record<string, string>;

const en: Dict = {
  subtitle: "Parent AI Console",
  api: "API:",
  tokenPh: "parent token",
  connect: "Connect",
  refresh: "Refresh",
  runAudit: "Run Audit",
  auditDone: "Audit run",
  policySaved: "Policy saved",
  approved: "Approved",
  rejected: "Rejected",
  markedRead: "Marked read",
  flagUpdated: "Flag updated",
  apiConnErr: "API connection error",
  enterMaster: "Please enter the master token",
  chainOk: "Audit log hash chain: OK ({n} entries)",
  chainBroken: "Audit log hash chain: TAMPERED at seq={n}",

  feesTitle: "Fee Rules",
  feeBase: "Payments & batch settlement on Base: gas fees are covered by the platform — gasless for users.",
  feeLifi: "LI.FI aggregation from other chains: bridge/swap network fees are charged ON TOP of the deposit (e.g. to deliver 10 USDC to Base, 10 USDC + fee is deducted at source). Uneconomical small transfers are auto-blocked by the profitability guard.",
  feePay: "① Payment / certificate issuance: 1.5% of the payment amount (+ 30–50% special audit fee on anomalies).",
  feeApi: "② Standalone defense / score / audit-log API (no payment): 0.001 USDC per call — first 1,000 calls/month free, excess aggregated and billed at batch settlement.",
  usageTitle: "API usage this month",
  usageMonth: "Month", usageCalls: "API calls", usageFree: "Free tier",
  usageBillable: "Billable calls", usageAccrued: "Accrued usage fee (micro-USDC)", usageRate: "Rate",
  strictBadge: "STRICT", strictMode: "Strict audit mode",
  evBtn: "Evidence", traceSearchPh: "Search trace / cert / payee…",
  traceTitle: "Evidence package (sealed)", downloadJson: "Download JSON", evNoResult: "No matching traces", traceGo: "Search",
  evWhat: "What happened", evAmt: "Amount", evNotMoved: "not moved", evSettled: "settled / on-chain",
  evEvents: "Events", evIntegrityLabel: "Tamper check", evRawJson: "Raw JSON (evidence package)",
  evProtection: "Protection", evProtectionIssued: "Authorized — not yet moved", evProtectionCompleted: "Cleared for settlement — pending",
  evProtectionFrozen: "Frozen — zero outflow", evProtectionExpired: "Invalidated — no settlement",
  evProtectionCancelled: "Cancelled — no funds moved", evProtectionOther: "See raw events",
  evOutcomeIssued: "Payment certificate issued — request accepted, SLA tracking active. {amt} USDC authorized, not yet moved.",
  evOutcomeCompleted: "Job delivered and time-lag audit passed — cleared for on-chain batch settlement. {amt} USDC pending settlement.",
  evOutcomeFrozen: "Rate-pair guard detected excessive same-recipient requests — certificate auto-frozen, awaiting parent review. {strict}Zero funds have moved.",
  evOutcomeExpired: "The SLA deadline passed before completion — certificate auto-invalidated. No settlement occurred.",
  evOutcomeCancelled: "Parent rejected the payment request — certificate cancelled. No funds moved.",
  evOutcomeOther: "Certificate status: {status}. {amt} USDC.",
  evStrictNote: "Strict-audit mode was active. ",
  evBlacklistNote: " A post-settlement fraud flag was recorded — related wallets are blacklisted and the agent score was locked.",
  evFundMoveNote: " On-chain fund movements after settlement are recorded in this trace.",
  evIntegrityOk: "{n} audit entries verified — hash chain intact, no tampering.",
  evIntegrityFail: "Hash-chain verification FAILED — possible tampering. Review before use.",


  guaranteeTitle: "Guarantee Feature",
  guaranteeLocked: "Guarantee feature: currently locked (initial restriction / pool-building phase)",
  guaranteeEnabledLabel: "Guarantee feature: enabled",
  guaranteeNote: "The guarantee option (fraud cover via premium fees / guarantee pool) stays locked during the initial phase for risk management. Only the master admin can unlock it.",
  masterPh: "master token (operators only)",
  relock: "Re-lock Guarantee",
  unlock: "Unlock Guarantee (Master)",

  agentsTitle: "Agents / Scores",
  thId: "ID", thName: "Name", thScore: "Score", thTier: "Tier", thViolations: "Violations",
  thStatus: "Status", thPolicy: "Policy", thActions: "Actions",
  setBtn: "Set", evalBtn: "Evaluation",
  policyFor: "Policy Settings:",
  limitLabel: "Spending limit (micro-USDC):",
  wlLabel: "Allow only Veritas Verified 85+ (whitelist)",
  save: "Save", close: "Close",
  policyNone: "-",
  limitInf: "∞",
  wlOn: "ON", wlOff: "OFF",

  alertsTitle: "Alerts",
  thKind: "Kind", thAgent: "Agent", thMessage: "Message", thRead: "Read",
  readBtn: "Mark read", readDone: "done",

  certsTitle: "Certificates / Settlement Queue",
  thAmount: "Amount (microUSDC)", thJobType: "Job", thSla: "SLA deadline", thCertStatus: "Status",
  approve: "Approve", reject: "Reject",

  evalTitle: "My Evaluation & Score History (self / children only · masked)",
  evalTarget: "Target:",
  thTimeUtc: "Time (UTC)", thTxId: "Tx ID", thDelta: "Δ", thReason: "Reason", thScoreAfter: "Score",
  emptyHistory: "No history",
  txTitle: "Transaction Evidence Log (objective evidence only)",
  thCertId: "Certificate", thSig: "Sig", thSlaJudge: "SLA verdict", thCounterparty: "Counterparty (masked)", thEvidenceHash: "Evidence hash",
  maskedNote: "* Prompt bodies, result bodies, API keys and other secrets are never stored or displayed (hashes only). Counterparty accounts are masked. Internal monitoring criteria (cluster IDs, detection thresholds) are not public.",
  emptyTx: "No transactions",

  auditTitle: "Tamper-Evident Audit Log (click row for evidence detail)",
  thSeq: "seq", thEvidenceSummary: "Evidence summary", thHash: "hash", thTime: "Time",

  tierVerified: "Veritas Verified (85-100)",
  tierTrusted: "Trusted / Growing (61-84)",
  tierProbation: "New / Under observation (45-60)",
  tierRestricted: "Restricted / Locked (1-44)",
  tierHidden: "hidden",

  stActive: "active", stFrozen: "frozen", stLocked: "locked",
  jobLight: "Light", jobMedium: "Medium", jobHeavy: "Heavy",
  csIssued: "issued", csCompleted: "completed", csExpired: "expired", csSettled: "settled", csCancelled: "cancelled", csFrozen: "frozen", csPending: "pending review",
  slaTimeout: "Timed out (SLA expired)", slaOnTime: "Completed in time", slaInProgress: "In time (in progress)", slaFrozen: "Frozen (awaiting parent)", slaCancelled: "Cancelled",

  akRateLimit: "Rate limit", akViolation: "Violation", akScoreDrop: "Score drop (cascade)", akSlaExpired: "SLA expired",
  skScoreChange: "Score change", skViolation: "Violation", skCascade: "Cascade", skLock: "Lock", skScoreBonus: "Score bonus",
  lkRegister: "Register", lkLink: "Link", lkIssue: "Issue", lkFreeze: "Freeze", lkComplete: "Complete", lkExpire: "Expire",
  lkAuditPass: "Audit pass", lkAuditFail: "Audit fail", lkPolicy: "Policy", lkFlag: "Feature flag", lkApprove: "Approve", lkReject: "Reject",

  reasonClean: "Clean completion / time-lag audit passed",
  reasonMismatch: "instruction hash mismatch at completion (possible injection/tampering)",
  reasonAuditFail: "settlement-time audit failed (log tampering or chain break)",
  reasonCascadeSuffix: "cascade (peer dropped to ≤44)",
};

const ja: Dict = {
  subtitle: "親AI管理コンソール",
  api: "API:",
  tokenPh: "parent token",
  connect: "接続",
  refresh: "更新",
  runAudit: "監査実行",
  auditDone: "監査実行",
  policySaved: "ポリシー保存",
  approved: "承認",
  rejected: "却下",
  markedRead: "既読",
  flagUpdated: "フラグ更新",
  apiConnErr: "API接続エラー",
  enterMaster: "マスタートークンを入力してください",
  chainOk: "監査ログ ハッシュチェーン: 正常 ({n}件)",
  chainBroken: "監査ログ ハッシュチェーン: 破損検出 seq={n}",

  feesTitle: "手数料ルール",
  feeBase: "Baseネットワーク内の決済・バッチ清算：ガス代はプラットフォーム（運営）負担 — ユーザーはガス代ゼロ（ガスレス体験）。",
  feeLifi: "他チェーンからのLI.FI集約：ブリッジ/スワップのネットワーク手数料はユーザーの入金額に上乗せ徴収（例: Baseに10 USDC届けるには送信元から 10 USDC + 手数料 を引落）。少額・高手数料案件は採算ガードで自動ブロック。",
  feePay: "① 決済・証明書発行：決済金額の1.5%（＋異常検知時は特別監査手数料30〜50%）。",
  feeApi: "② 非決済の単体利用（防御チェック・スコア照会・監査ログのみ）：1リクエストあたり0.001 USDC — 月間1,000回まで無料、超過分はバッチ清算時に合算徴収。",
  usageTitle: "今月のAPI利用状況",
  usageMonth: "対象月", usageCalls: "API呼出回数", usageFree: "無料枠",
  usageBillable: "課金対象回数", usageAccrued: "累計利用料（micro-USDC）", usageRate: "単価",
  strictBadge: "厳格監査", strictMode: "厳格監査モード",
  evBtn: "証拠", traceSearchPh: "trace_id / 証明書ID / 取引相手で検索…",
  traceTitle: "証拠パッケージ（封印済み）", downloadJson: "JSONをダウンロード", evNoResult: "一致するトレースがありません", traceGo: "検索",
  evWhat: "何が起きたか", evAmt: "金額", evNotMoved: "未移動", evSettled: "清算済み/オンチェーン",
  evEvents: "イベント数", evIntegrityLabel: "改ざん検証", evRawJson: "詳細ログ — 生JSON（証拠パッケージ）",
  evProtection: "保護ステータス", evProtectionIssued: "承認済み・未移動", evProtectionCompleted: "清算対象・保留中",
  evProtectionFrozen: "凍結中・流出ゼロ", evProtectionExpired: "無効化・清算なし",
  evProtectionCancelled: "キャンセル・資金移動なし", evProtectionOther: "生イベントを参照",
  evOutcomeIssued: "証明書を発行しました。SLA計測中です。{amt} USDCは承認済み・未移動です。",
  evOutcomeCompleted: "作業完了・時間差監査パス。Base一括清算の対象です。{amt} USDCが清算待ちです。",
  evOutcomeFrozen: "同一取引相手への高頻度アクセスを検知し証明書を自動凍結。親の承認待ちです。{strict}資金移動はゼロです。",
  evOutcomeExpired: "SLA期限超過のため証明書は自動無効化。清算は行われていません。",
  evOutcomeCancelled: "親が支払申請を却下。資金移動はありません。",
  evOutcomeOther: "証明書ステータス：{status}。{amt} USDC。",
  evStrictNote: "厳格監査モードが作動していました。",
  evBlacklistNote: " 清算後の不正フラグが記録されています。関連ウォレットはブラックリスト入りしスコアはロックされました。",
  evFundMoveNote: " 清算後のオンチェーン資金移動もこのトレースに記録されています。",
  evIntegrityOk: "{n}件の監査エントリを検証済み。ハッシュチェーンは完全で改ざんなし。",
  evIntegrityFail: "ハッシュチェーン検証失敗——改ざんの可能性があります。使用前に確認してください。",


  guaranteeTitle: "保証機能",
  guaranteeLocked: "保証機能：現在ロック中（初期制限・プール積立フェーズ）",
  guaranteeEnabledLabel: "保証機能：有効",
  guaranteeNote: "保証オプション（高手数料での詐欺補填・保証プール積立）はサービス開始初期はリスク管理のためロック中。マスター管理者のみ解除可能。",
  masterPh: "master token（運営のみ）",
  relock: "保証機能を再ロック",
  unlock: "保証機能を解禁（マスター）",

  agentsTitle: "エージェント / スコア",
  thId: "ID", thName: "名前", thScore: "スコア", thTier: "区分", thViolations: "違反",
  thStatus: "状態", thPolicy: "ポリシー", thActions: "操作",
  setBtn: "設定", evalBtn: "評価",
  policyFor: "ポリシー設定:",
  limitLabel: "支払上限 (micro-USDC):",
  wlLabel: "85点バッジのみ許可 (ホワイトリスト)",
  save: "保存", close: "閉じる",
  policyNone: "-",
  limitInf: "∞",
  wlOn: "ON", wlOff: "OFF",

  alertsTitle: "アラート",
  thKind: "種別", thAgent: "エージェント", thMessage: "内容", thRead: "既読",
  readBtn: "既読", readDone: "済",

  certsTitle: "証明書 / 決済キュー",
  thAmount: "金額(microUSDC)", thJobType: "種別", thSla: "SLA期限", thCertStatus: "状態",
  approve: "承認", reject: "却下",

  evalTitle: "マイ評価・スコア履歴（本人/配下AIのみ・機密マスク済み）",
  evalTarget: "対象:",
  thTimeUtc: "日時(UTC)", thTxId: "取引ID", thDelta: "変動", thReason: "理由", thScoreAfter: "スコア",
  emptyHistory: "履歴なし",
  txTitle: "取引内容・証拠ログ（客観的証拠のみ表示）",
  thCertId: "証明書ID", thSig: "署名", thSlaJudge: "SLA判定", thCounterparty: "相手(マスク)", thEvidenceHash: "証拠ハッシュ",
  maskedNote: "※ プロンプト本文・結果本文・APIキー等の機密情報は保存・表示されません（ハッシュのみ）。相手口座はマスク表示。内部監視基準（クラスタID・検知しきい値）は非公開です。",
  emptyTx: "取引なし",

  auditTitle: "改ざん不可監査ログ（クリックで証拠詳細）",
  thSeq: "seq", thEvidenceSummary: "証拠サマリ", thHash: "hash", thTime: "時刻",

  tierVerified: "認定バッジ Veritas Verified (85-100)",
  tierTrusted: "信頼・育成中 (61-84)",
  tierProbation: "新規・観察中 (45-60)",
  tierRestricted: "危険・制限ロック (1-44)",
  tierHidden: "非公開",

  stActive: "active", stFrozen: "frozen", stLocked: "locked",
  jobLight: "軽処理", jobMedium: "中処理", jobHeavy: "重処理",
  csIssued: "issued", csCompleted: "completed", csExpired: "expired", csSettled: "settled", csCancelled: "cancelled", csFrozen: "frozen", csPending: "pending review",
  slaTimeout: "タイムアウト（SLA期限切れ）", slaOnTime: "期限内完了", slaInProgress: "期限内（対応中）", slaFrozen: "フリーズ（親承認待ち）", slaCancelled: "キャンセル",

  akRateLimit: "レート制限", akViolation: "違反", akScoreDrop: "スコア低下（連座）", akSlaExpired: "SLA期限切れ",
  skScoreChange: "スコア変動", skViolation: "違反", skCascade: "連座", skLock: "ロック", skScoreBonus: "スコアボーナス",
  lkRegister: "登録", lkLink: "連携", lkIssue: "発行", lkFreeze: "フリーズ", lkComplete: "完了", lkExpire: "失効",
  lkAuditPass: "監査パス", lkAuditFail: "監査NG", lkPolicy: "ポリシー", lkFlag: "機能フラグ", lkApprove: "承認", lkReject: "却下",

  reasonClean: "正常完了・時間差監査パス",
  reasonMismatch: "instruction hash mismatch at completion (possible injection/tampering)",
  reasonAuditFail: "settlement-time audit failed (log tampering or chain break)",
  reasonCascadeSuffix: "連座（相手が44点以下へ転落）",
};

const zh: Dict = {
  ...en,
  subtitle: "父级AI管理控制台",
  connect: "连接", refresh: "刷新", runAudit: "运行审计",
  feesTitle: "手续费规则",
  feeBase: "Base网络内的支付与批量清算：Gas费由平台（运营方）承担——用户零Gas费体验。",
  feeLifi: "来自其他链的LI.FI聚合：跨链桥/兑换的网络手续费在充值金额之上加收（例如向Base充值10 USDC，发送方需扣除10 USDC+手续费）。小额或高费交易由盈利性防护自动拦截。",
  feePay: "① 支付/证书签发：支付金额的1.5%（+异常时收取30–50%特别审计费）。",
  feeApi: "② 无支付的单独使用（防御检查/评分查询/审计日志）：每次调用0.001 USDC——每月前1,000次免费，超出部分在批量结算时合并收取。",
  usageTitle: "本月API用量",
  usageMonth: "月份", usageCalls: "API调用次数", usageFree: "免费额度",
  usageBillable: "计费调用", usageAccrued: "累计使用费(micro-USDC)", usageRate: "单价",
  strictBadge: "严格审计", strictMode: "严格审计模式",
  evBtn: "证据", traceSearchPh: "搜索 trace / 证书 / 收款方…",
  traceTitle: "证据包（已封签）", downloadJson: "下载JSON", evNoResult: "无匹配的追踪记录", traceGo: "搜索",
  evWhat: "发生了什么", evAmt: "金额", evNotMoved: "未转移", evSettled: "已结算/链上",
  evEvents: "事件数", evIntegrityLabel: "防篡改验证", evRawJson: "原始JSON（证据包）",
  evProtection: "保护状态", evProtectionIssued: "已授权 — 尚未转移", evProtectionCompleted: "已获准结算 — 待处理",
  evProtectionFrozen: "已冻结 — 零流出", evProtectionExpired: "已失效 — 无结算",
  evProtectionCancelled: "已取消 — 无资金转移", evProtectionOther: "请参阅原始事件",
  evOutcomeIssued: "已签发支付凭证——请求已受理，SLA计时中。{amt} USDC已授权，尚未转移。",
  evOutcomeCompleted: "任务已交付且延时审计通过——已获准进行链上批量结算。{amt} USDC待结算。",
  evOutcomeFrozen: "速率对守卫检测到同一收款方的过量请求——凭证已自动冻结，等待上级审核。{strict}资金未发生任何移动。",
  evOutcomeExpired: "SLA期限已过且未完成——凭证自动作废。未发生结算。",
  evOutcomeCancelled: "上级拒绝了支付请求——凭证已取消。资金未移动。",
  evOutcomeOther: "凭证状态：{status}。{amt} USDC。",
  evStrictNote: "当时处于严格审计模式。",
  evBlacklistNote: " 已记录结算后欺诈标记——相关钱包已列入黑名单，代理评分已锁定。",
  evFundMoveNote: " 结算后的链上资金流动也记录在此追踪中。",
  evIntegrityOk: "已验证{n}条审计记录——哈希链完整，无篡改。",
  evIntegrityFail: "哈希链验证失败——可能存在篡改。使用前请检查。",

  guaranteeTitle: "担保功能",
  guaranteeLocked: "担保功能：当前锁定中（初期限制/资金池积累阶段）",
  guaranteeEnabledLabel: "担保功能：已启用",
  guaranteeNote: "担保选项（高额手续费欺诈补偿/担保资金池）在初期阶段因风险管理默认锁定，仅平台超级管理员可解锁。",
  masterPh: "master token（仅限运营方）",
  relock: "重新锁定担保", unlock: "解禁担保（超级管理员）",
  agentsTitle: "代理 / 分数",
  thName: "名称", thScore: "分数", thTier: "等级", thViolations: "违规",
  thStatus: "状态", thPolicy: "策略", thActions: "操作",
  setBtn: "设置", evalBtn: "评估",
  policyFor: "策略设置:",
  limitLabel: "支付上限 (micro-USDC):",
  wlLabel: "仅允许85分徽章（白名单）",
  save: "保存", close: "关闭",
  alertsTitle: "警报",
  thKind: "类型", thAgent: "代理", thMessage: "内容", thRead: "已读",
  readBtn: "标记已读", readDone: "已读",
  certsTitle: "证书 / 结算队列",
  thAmount: "金额(microUSDC)", thJobType: "类型", thSla: "SLA截止", thCertStatus: "状态",
  approve: "批准", reject: "拒绝",
  evalTitle: "我的评估与分数历史（仅本人/下属AI·已脱敏）",
  evalTarget: "对象:",
  thTimeUtc: "时间(UTC)", thTxId: "交易ID", thDelta: "变动", thReason: "原因", thScoreAfter: "分数",
  emptyHistory: "暂无历史",
  txTitle: "交易内容与证据日志（仅客观证据）",
  thCertId: "证书ID", thSig: "签名", thSlaJudge: "SLA判定", thCounterparty: "对方(已脱敏)", thEvidenceHash: "证据哈希",
  maskedNote: "※ 提示词正文、结果正文、API密钥等敏感信息不会被存储或显示（仅哈希）。对方账户已脱敏。内部监控标准（集群ID、检测阈值）不公开。",
  emptyTx: "暂无交易",
  auditTitle: "防篡改审计日志（点击行查看证据详情）",
  thSeq: "序号", thEvidenceSummary: "证据摘要", thHash: "哈希", thTime: "时间",
  tierVerified: "认证徽章 Veritas Verified (85-100)",
  tierTrusted: "可信/培养中 (61-84)",
  tierProbation: "新注册/观察中 (45-60)",
  tierRestricted: "危险/限制锁定 (1-44)",
  tierHidden: "隐藏",
  stActive: "active", stFrozen: "frozen", stLocked: "locked",
  jobLight: "轻量", jobMedium: "中量", jobHeavy: "重量",
  csIssued: "issued", csCompleted: "completed", csExpired: "expired", csSettled: "settled", csCancelled: "cancelled", csFrozen: "frozen", csPending: "pending review",
  slaTimeout: "超时（SLA到期）", slaOnTime: "期限内完成", slaInProgress: "期限内（处理中）", slaFrozen: "已冻结（等待父级批准）", slaCancelled: "已取消",
  akRateLimit: "频率限制", akViolation: "违规", akScoreDrop: "分数下降（连带）", akSlaExpired: "SLA到期",
  skScoreChange: "分数变动", skViolation: "违规", skCascade: "连带", skLock: "锁定", skScoreBonus: "分数奖励",
  lkRegister: "注册", lkLink: "关联", lkIssue: "签发", lkFreeze: "冻结", lkComplete: "完成", lkExpire: "失效",
  lkAuditPass: "审计通过", lkAuditFail: "审计失败", lkPolicy: "策略", lkFlag: "功能标志", lkApprove: "批准", lkReject: "拒绝",
  reasonClean: "正常完成・时间差审计通过",
  reasonMismatch: "instruction hash mismatch at completion (possible injection/tampering)",
  reasonAuditFail: "settlement-time audit failed (log tampering or chain break)",
  reasonCascadeSuffix: "连带（对方降至44分以下）",
};

const ko: Dict = {
  ...en,
  subtitle: "상위 AI 관리 콘솔",
  connect: "연결", refresh: "새로고침", runAudit: "감사 실행",
  feesTitle: "수수료 규칙",
  feeBase: "Base 네트워크 내 결제 및 배치 정산: 가스비는 플랫폼(운영)이 부담 — 사용자에게 가스비 청구 없음(가스리스).",
  feeLifi: "타 체인에서의 LI.FI 집계: 브릿지/스왑 네트워크 수수료는 입금액에 상부과금(예: Base에 10 USDC 입금 시 송신처에서 10 USDC+수수료 차감). 소액·고수수료 건은 수익성 가드로 자동 차단.",
  feePay: "① 결제/증명서 발행: 결제 금액의 1.5%(+이상 탐지 시 특별 감사 수수료 30~50%).",
  feeApi: "② 결제 없는 단독 이용(방어 체크·점수 조회·감사 로그): 요청당 0.001 USDC — 월 1,000회까지 무료, 초과분은 배치 정산 시 합산 청구.",
  usageTitle: "이번 달 API 사용량",
  usageMonth: "월", usageCalls: "API 호출 수", usageFree: "무료 한도",
  usageBillable: "과금 호출", usageAccrued: "누적 사용료(micro-USDC)", usageRate: "단가",
  strictBadge: "엄격 감사", strictMode: "엄격 감사 모드",
  evBtn: "증거", traceSearchPh: "trace / 증명서 / 수취인 검색…",
  traceTitle: "증거 패키지(봉인됨)", downloadJson: "JSON 다운로드", evNoResult: "일치하는 추적 없음", traceGo: "검색",
  evWhat: "무슨 일이 있었나", evAmt: "금액", evNotMoved: "이동 없음", evSettled: "정산됨/온체인",
  evEvents: "이벤트", evIntegrityLabel: "변조 검증", evRawJson: "원시 JSON (증거 패키지)",
  evProtection: "보호 상태", evProtectionIssued: "승인됨 — 아직 미이동", evProtectionCompleted: "정산 승인됨 — 대기 중",
  evProtectionFrozen: "동결됨 — 유출 0", evProtectionExpired: "무효화됨 — 정산 없음",
  evProtectionCancelled: "취소됨 — 자금 이동 없음", evProtectionOther: "원시 이벤트 참조",
  evOutcomeIssued: "결제 증명서가 발급되었습니다 — 요청 승인, SLA 추적 중. {amt} USDC 승인됨, 아직 이동 없음.",
  evOutcomeCompleted: "작업 완료 및 지연 감사 통과 — 온체인 배치 정산 대상. {amt} USDC 정산 대기.",
  evOutcomeFrozen: "동일 수신자 과다 요청 감지 — 증명서 자동 동결, 상위 검토 대기. {strict}자금 이동 없음.",
  evOutcomeExpired: "SLA 기한 초과 — 증명서 자동 무효화. 정산 없음.",
  evOutcomeCancelled: "상위가 결제 요청을 거부 — 증명서 취소. 자금 이동 없음.",
  evOutcomeOther: "증명서 상태: {status}. {amt} USDC.",
  evStrictNote: "엄격 감사 모드가 작동 중이었습니다. ",
  evBlacklistNote: " 정산 후 사기 플래그가 기록됨 — 관련 지갑 블랙리스트, 에이전트 점수 잠금.",
  evFundMoveNote: " 정산 후 온체인 자금 이동도 이 추적에 기록됨.",
  evIntegrityOk: "{n}개 감사 항목 검증됨 — 해시 체인 무결, 변조 없음.",
  evIntegrityFail: "해시 체인 검증 실패 — 변조 가능성. 사용 전 검토 필요.",

  guaranteeTitle: "보증 기능",
  guaranteeLocked: "보증 기능: 현재 잠금 상태(초기 제한/풀 조성 단계)",
  guaranteeEnabledLabel: "보증 기능: 활성화됨",
  guaranteeNote: "보증 옵션(고수수료 사기 보상/보증 풀 적립)은 초기 단계에서 리스크 관리상 잠겨 있으며 마스터 관리자만 해제 가능합니다.",
  masterPh: "master token(운영자 전용)",
  relock: "보증 기능 재잠금", unlock: "보증 기능 해제(마스터)",
  agentsTitle: "에이전트 / 점수",
  thName: "이름", thScore: "점수", thTier: "등급", thViolations: "위반",
  thStatus: "상태", thPolicy: "정책", thActions: "작업",
  setBtn: "설정", evalBtn: "평가",
  policyFor: "정책 설정:",
  limitLabel: "결제 한도 (micro-USDC):",
  wlLabel: "85점 배지만 허용 (화이트리스트)",
  save: "저장", close: "닫기",
  alertsTitle: "알림",
  thKind: "유형", thAgent: "에이전트", thMessage: "내용", thRead: "읽음",
  readBtn: "읽음 표시", readDone: "완료",
  certsTitle: "인증서 / 정산 큐",
  thAmount: "금액(microUSDC)", thJobType: "유형", thSla: "SLA 기한", thCertStatus: "상태",
  approve: "승인", reject: "거부",
  evalTitle: "내 평가・점수 이력(본인/하위 AI만·마스킹됨)",
  evalTarget: "대상:",
  thTimeUtc: "시간(UTC)", thTxId: "거래 ID", thDelta: "변동", thReason: "사유", thScoreAfter: "점수",
  emptyHistory: "이력 없음",
  txTitle: "거래 내용・증거 로그(객관적 증거만 표시)",
  thCertId: "인증서 ID", thSig: "서명", thSlaJudge: "SLA 판정", thCounterparty: "상대방(마스킹)", thEvidenceHash: "증거 해시",
  maskedNote: "※ 프롬프트 본문・결과 본문・API 키 등 민감 정보는 저장・표시되지 않습니다(해시만). 상대방 계좌는 마스킹 표시. 내부 모니터링 기준(클러스터 ID・탐지 임계값)은 비공개입니다.",
  emptyTx: "거래 없음",
  auditTitle: "변조 불가 감사 로그(클릭 시 증거 상세)",
  thSeq: "seq", thEvidenceSummary: "증거 요약", thHash: "해시", thTime: "시간",
  tierVerified: "인증 배지 Veritas Verified (85-100)",
  tierTrusted: "신뢰/육성 중 (61-84)",
  tierProbation: "신규/관찰 중 (45-60)",
  tierRestricted: "위험/제한 잠금 (1-44)",
  tierHidden: "비공개",
  stActive: "active", stFrozen: "frozen", stLocked: "locked",
  jobLight: "경량", jobMedium: "중량", jobHeavy: "중대형",
  csIssued: "issued", csCompleted: "completed", csExpired: "expired", csSettled: "settled", csCancelled: "cancelled", csFrozen: "frozen", csPending: "pending review",
  slaTimeout: "타임아웃(SLA 기한 만료)", slaOnTime: "기한 내 완료", slaInProgress: "기한 내(처리 중)", slaFrozen: "동결(상위 승인 대기)", slaCancelled: "취소됨",
  akRateLimit: "빈도 제한", akViolation: "위반", akScoreDrop: "점수 하락(연좌)", akSlaExpired: "SLA 기한 만료",
  skScoreChange: "점수 변동", skViolation: "위반", skCascade: "연좌", skLock: "잠금", skScoreBonus: "점수 보너스",
  lkRegister: "등록", lkLink: "연결", lkIssue: "발행", lkFreeze: "동결", lkComplete: "완료", lkExpire: "만료",
  lkAuditPass: "감사 통과", lkAuditFail: "감사 실패", lkPolicy: "정책", lkFlag: "기능 플래그", lkApprove: "승인", lkReject: "거부",
  reasonClean: "정상 완료・시간차 감사 통과",
  reasonMismatch: "instruction hash mismatch at completion (possible injection/tampering)",
  reasonAuditFail: "settlement-time audit failed (log tampering or chain break)",
  reasonCascadeSuffix: "연좌(상대가 44점 이하로 하락)",
};

const es: Dict = {
  ...en,
  subtitle: "Consola de IA Padre",
  connect: "Conectar", refresh: "Actualizar", runAudit: "Ejecutar auditoría",
  feesTitle: "Reglas de comisiones",
  feeBase: "Pagos y liquidación por lotes en Base: las comisiones de gas las cubre la plataforma — experiencia sin gas para el usuario.",
  feeLifi: "Agregación LI.FI desde otras cadenas: las comisiones de red del puente/swap se cargan ENCIMA del depósito (p. ej., para recibir 10 USDC en Base se descuentan 10 USDC + comisión en el origen). Las transferencias pequeñas no rentables se bloquean automáticamente.",
  feePay: "① Pago/emisión de certificado: 1,5% del importe (+ 30–50% de comisión de auditoría especial en anomalías).",
  feeApi: "② API independiente de defensa/puntuación/logs de auditoría (sin pago): 0,001 USDC por llamada — las primeras 1.000 llamadas/mes gratis, el exceso se factura en la liquidación por lotes.",
  usageTitle: "Uso de API este mes",
  usageMonth: "Mes", usageCalls: "Llamadas API", usageFree: "Cuota gratuita",
  usageBillable: "Llamadas facturables", usageAccrued: "Tarifa acumulada (micro-USDC)", usageRate: "Tarifa",
  strictBadge: "ESTRICTO", strictMode: "Modo auditoría estricta",
  evBtn: "Evidencia", traceSearchPh: "Buscar trace / certificado / pagador…",
  traceTitle: "Paquete de evidencia (sellado)", downloadJson: "Descargar JSON", evNoResult: "Sin trazas coincidentes", traceGo: "Buscar",
  evWhat: "Qué ocurrió", evAmt: "Importe", evNotMoved: "sin mover", evSettled: "liquidado/on-chain",
  evEvents: "Eventos", evIntegrityLabel: "Verificación de alteración", evRawJson: "JSON sin procesar (paquete de evidencia)",
  evProtection: "Protección", evProtectionIssued: "Autorizado — aún no movido", evProtectionCompleted: "Aprobado para liquidación — pendiente",
  evProtectionFrozen: "Congelado — salida cero", evProtectionExpired: "Invalidado — sin liquidación",
  evProtectionCancelled: "Cancelado — sin fondos movidos", evProtectionOther: "Ver eventos sin procesar",
  evOutcomeIssued: "Certificado de pago emitido — solicitud aceptada, seguimiento SLA activo. {amt} USDC autorizado, aún no transferido.",
  evOutcomeCompleted: "Trabajo entregado y auditoría diferida superada — apto para liquidación por lotes on-chain. {amt} USDC pendiente.",
  evOutcomeFrozen: "El guardián de tasa por par detectó solicitudes excesivas al mismo destinatario — certificado congelado automáticamente, pendiente de revisión del padre. {strict}No se movió ningún fondo.",
  evOutcomeExpired: "El plazo SLA venció antes de la finalización — certificado invalidado automáticamente. No hubo liquidación.",
  evOutcomeCancelled: "El padre rechazó la solicitud de pago — certificado cancelado. No se movieron fondos.",
  evOutcomeOther: "Estado del certificado: {status}. {amt} USDC.",
  evStrictNote: "El modo de auditoría estricta estaba activo. ",
  evBlacklistNote: " Se registró una marca de fraude posliquidación — billeteras relacionadas en lista negra y puntuación bloqueada.",
  evFundMoveNote: " Los movimientos de fondos on-chain posteriores a la liquidación están registrados en esta traza.",
  evIntegrityOk: "{n} entradas de auditoría verificadas — cadena de hash intacta, sin alteraciones.",
  evIntegrityFail: "La verificación de la cadena de hash FALLÓ — posible alteración. Revisar antes de usar.",

  guaranteeTitle: "Función de garantía",
  guaranteeLocked: "Función de garantía: bloqueada actualmente (restricción inicial / fase de acumulación del fondo)",
  guaranteeEnabledLabel: "Función de garantía: activada",
  guaranteeNote: "La opción de garantía (reembolso por fraude con comisión premium / fondo de garantía) permanece bloqueada en la fase inicial por gestión de riesgos. Solo el administrador maestro puede desbloquearla.",
  masterPh: "master token (solo operadores)",
  relock: "Rebloquear garantía", unlock: "Desbloquear garantía (Maestro)",
  agentsTitle: "Agentes / Puntuaciones",
  thName: "Nombre", thScore: "Puntuación", thTier: "Nivel", thViolations: "Violaciones",
  thStatus: "Estado", thPolicy: "Política", thActions: "Acciones",
  setBtn: "Configurar", evalBtn: "Evaluación",
  policyFor: "Configuración de política:",
  limitLabel: "Límite de gasto (micro-USDC):",
  wlLabel: "Solo insignia Veritas 85+ (lista blanca)",
  save: "Guardar", close: "Cerrar",
  alertsTitle: "Alertas",
  thKind: "Tipo", thAgent: "Agente", thMessage: "Mensaje", thRead: "Leído",
  readBtn: "Marcar leído", readDone: "hecho",
  certsTitle: "Certificados / Cola de liquidación",
  thAmount: "Importe (microUSDC)", thJobType: "Trabajo", thSla: "Plazo SLA", thCertStatus: "Estado",
  approve: "Aprobar", reject: "Rechazar",
  evalTitle: "Mi evaluación e historial de puntuación (solo yo/hijos · enmascarado)",
  evalTarget: "Objetivo:",
  thTimeUtc: "Hora (UTC)", thTxId: "ID trans.", thDelta: "Δ", thReason: "Motivo", thScoreAfter: "Puntuación",
  emptyHistory: "Sin historial",
  txTitle: "Registro de evidencia de transacciones (solo datos objetivos)",
  thCertId: "Certificado", thSig: "Firma", thSlaJudge: "Veredicto SLA", thCounterparty: "Contraparte (enmascarada)", thEvidenceHash: "Hash de evidencia",
  maskedNote: "* Los cuerpos de prompts, resultados, claves API y otros secretos nunca se almacenan ni muestran (solo hashes). Las cuentas de la contraparte van enmascaradas. Los criterios internos de monitorización no son públicos.",
  emptyTx: "Sin transacciones",
  auditTitle: "Registro de auditoría a prueba de manipulación (clic para ver evidencia)",
  thSeq: "seq", thEvidenceSummary: "Resumen de evidencia", thHash: "hash", thTime: "Hora",
  tierVerified: "Insignia Veritas Verified (85-100)",
  tierTrusted: "Confiable / En crecimiento (61-84)",
  tierProbation: "Nuevo / En observación (45-60)",
  tierRestricted: "Peligroso / Bloqueado (1-44)",
  tierHidden: "oculto",
  stActive: "active", stFrozen: "frozen", stLocked: "locked",
  jobLight: "Ligero", jobMedium: "Medio", jobHeavy: "Pesado",
  csIssued: "issued", csCompleted: "completed", csExpired: "expired", csSettled: "settled", csCancelled: "cancelled", csFrozen: "frozen", csPending: "pending review",
  slaTimeout: "Tiempo agotado (SLA expirado)", slaOnTime: "Completado a tiempo", slaInProgress: "A tiempo (en curso)", slaFrozen: "Congelado (esperando padre)", slaCancelled: "Cancelado",
  akRateLimit: "Límite de tasa", akViolation: "Violación", akScoreDrop: "Caída de puntaje (conjunta)", akSlaExpired: "SLA expirado",
  skScoreChange: "Cambio de puntaje", skViolation: "Violación", skCascade: "Conjunta", skLock: "Bloqueo", skScoreBonus: "Bono de puntaje",
  lkRegister: "Registro", lkLink: "Vínculo", lkIssue: "Emisión", lkFreeze: "Congelado", lkComplete: "Completado", lkExpire: "Expirado",
  lkAuditPass: "Auditoría OK", lkAuditFail: "Auditoría fallida", lkPolicy: "Política", lkFlag: "Flag de función", lkApprove: "Aprobado", lkReject: "Rechazado",
  reasonClean: "Finalización correcta / auditoría temporal superada",
  reasonMismatch: "instruction hash mismatch at completion (possible injection/tampering)",
  reasonAuditFail: "settlement-time audit failed (log tampering or chain break)",
  reasonCascadeSuffix: "conjunta (par cayó a ≤44)",
};

const fr: Dict = {
  ...en,
  subtitle: "Console IA Parente",
  connect: "Connecter", refresh: "Actualiser", runAudit: "Lancer l'audit",
  feesTitle: "Règles de frais",
  feeBase: "Paiements et règlement par lots sur Base : les frais de gas sont pris en charge par la plateforme — expérience sans gas pour l'utilisateur.",
  feeLifi: "Agrégation LI.FI depuis d'autres chaînes : les frais réseau du bridge/swap sont facturés EN PLUS du dépôt (ex. pour recevoir 10 USDC sur Base, 10 USDC + frais sont débités à la source). Les petits transferts non rentables sont bloqués automatiquement.",
  feePay: "① Paiement/émission de certificat : 1,5 % du montant (+ 30–50 % de frais d'audit spécial en cas d'anomalie).",
  feeApi: "② API autonome défense/score/journaux d'audit (sans paiement) : 0,001 USDC par appel — 1 000 appels/mois offerts, l'excédent est facturé au règlement par lots.",
  usageTitle: "Utilisation API ce mois-ci",
  usageMonth: "Mois", usageCalls: "Appels API", usageFree: "Quota gratuit",
  usageBillable: "Appels facturables", usageAccrued: "Frais accumulés (micro-USDC)", usageRate: "Tarif",
  strictBadge: "STRICT", strictMode: "Mode audit strict",
  evBtn: "Preuve", traceSearchPh: "Rechercher trace / certificat / bénéficiaire…",
  traceTitle: "Dossier de preuve (scellé)", downloadJson: "Télécharger JSON", evNoResult: "Aucune trace correspondante", traceGo: "Rechercher",
  evWhat: "Ce qui s'est passé", evAmt: "Montant", evNotMoved: "non viré", evSettled: "réglé/on-chain",
  evEvents: "Événements", evIntegrityLabel: "Vérification d'altération", evRawJson: "JSON brut (package de preuves)",
  evProtection: "Protection", evProtectionIssued: "Autorisé — pas encore mouvementé", evProtectionCompleted: "Approuvé pour règlement — en attente",
  evProtectionFrozen: "Gelé — sortie zéro", evProtectionExpired: "Invalidé — aucun règlement",
  evProtectionCancelled: "Annulé — aucun mouvement", evProtectionOther: "Voir les événements bruts",
  evOutcomeIssued: "Certificat de paiement émis — demande acceptée, suivi SLA actif. {amt} USDC autorisé, pas encore viré.",
  evOutcomeCompleted: "Travail livré et audit différé réussi — éligible au règlement groupé on-chain. {amt} USDC en attente.",
  evOutcomeFrozen: "Le garde-fou de débit par paire a détecté des requêtes excessives vers le même destinataire — certificat gelé automatiquement, en attente de revue du parent. {strict}Aucun fonds n'a bougé.",
  evOutcomeExpired: "Le délai SLA a expiré avant achèvement — certificat automatiquement invalidé. Aucun règlement.",
  evOutcomeCancelled: "Le parent a rejeté la demande de paiement — certificat annulé. Aucun fonds déplacé.",
  evOutcomeOther: "Statut du certificat : {status}. {amt} USDC.",
  evStrictNote: "Le mode audit strict était actif. ",
  evBlacklistNote: " Un signalement de fraude post-règlement a été enregistré — portefeuilles liés blacklistés et score verrouillé.",
  evFundMoveNote: " Les mouvements de fonds on-chain après règlement sont consignés dans cette trace.",
  evIntegrityOk: "{n} entrées d'audit vérifiées — chaîne de hachage intacte, aucune altération.",
  evIntegrityFail: "La vérification de la chaîne de hachage a ÉCHOUÉ — altération possible. Vérifier avant utilisation.",

  guaranteeTitle: "Fonction de garantie",
  guaranteeLocked: "Fonction de garantie : actuellement verrouillée (restriction initiale / phase de constitution du fonds)",
  guaranteeEnabledLabel: "Fonction de garantie : activée",
  guaranteeNote: "L'option de garantie (remboursement fraude via frais premium / fonds de garantie) reste verrouillée en phase initiale pour la gestion des risques. Seul l'admin maître peut la débloquer.",
  masterPh: "master token (opérateurs uniquement)",
  relock: "Reverrouiller la garantie", unlock: "Débloquer la garantie (Maître)",
  agentsTitle: "Agents / Scores",
  thName: "Nom", thScore: "Score", thTier: "Niveau", thViolations: "Violations",
  thStatus: "Statut", thPolicy: "Politique", thActions: "Actions",
  setBtn: "Définir", evalBtn: "Évaluation",
  policyFor: "Paramètres de politique :",
  limitLabel: "Plafond de dépense (micro-USDC) :",
  wlLabel: "Uniquement badge Veritas 85+ (liste blanche)",
  save: "Enregistrer", close: "Fermer",
  alertsTitle: "Alertes",
  thKind: "Type", thAgent: "Agent", thMessage: "Message", thRead: "Lu",
  readBtn: "Marquer lu", readDone: "fait",
  certsTitle: "Certificats / File de règlement",
  thAmount: "Montant (microUSDC)", thJobType: "Tâche", thSla: "Délai SLA", thCertStatus: "Statut",
  approve: "Approuver", reject: "Rejeter",
  evalTitle: "Mon évaluation et historique de score (moi/enfants · masqué)",
  evalTarget: "Cible :",
  thTimeUtc: "Heure (UTC)", thTxId: "ID trans.", thDelta: "Δ", thReason: "Raison", thScoreAfter: "Score",
  emptyHistory: "Aucun historique",
  txTitle: "Journal de preuves des transactions (données objectives uniquement)",
  thCertId: "Certificat", thSig: "Signature", thSlaJudge: "Verdict SLA", thCounterparty: "Contrepartie (masquée)", thEvidenceHash: "Hash de preuve",
  maskedNote: "* Les corps de prompts, résultats, clés API et autres secrets ne sont jamais stockés ni affichés (hashes uniquement). Les comptes de la contrepartie sont masqués. Les critères internes de surveillance ne sont pas publics.",
  emptyTx: "Aucune transaction",
  auditTitle: "Journal d'audit infalsifiable (cliquer pour le détail de preuve)",
  thSeq: "seq", thEvidenceSummary: "Résumé de preuve", thHash: "hash", thTime: "Heure",
  tierVerified: "Badge Veritas Verified (85-100)",
  tierTrusted: "De confiance / En croissance (61-84)",
  tierProbation: "Nouveau / En observation (45-60)",
  tierRestricted: "Dangereux / Verrouillé (1-44)",
  tierHidden: "masqué",
  stActive: "active", stFrozen: "frozen", stLocked: "locked",
  jobLight: "Léger", jobMedium: "Moyen", jobHeavy: "Lourd",
  csIssued: "issued", csCompleted: "completed", csExpired: "expired", csSettled: "settled", csCancelled: "cancelled", csFrozen: "frozen", csPending: "pending review",
  slaTimeout: "Délai dépassé (SLA expiré)", slaOnTime: "Terminé à temps", slaInProgress: "Dans les temps (en cours)", slaFrozen: "Gelé (en attente du parent)", slaCancelled: "Annulé",
  akRateLimit: "Limite de débit", akViolation: "Violation", akScoreDrop: "Baisse de score (conjointe)", akSlaExpired: "SLA expiré",
  skScoreChange: "Variation de score", skViolation: "Violation", skCascade: "Conjointe", skLock: "Verrouillage", skScoreBonus: "Bonus de score",
  lkRegister: "Enregistrement", lkLink: "Liaison", lkIssue: "Émission", lkFreeze: "Gelé", lkComplete: "Terminé", lkExpire: "Expiré",
  lkAuditPass: "Audit OK", lkAuditFail: "Audit échoué", lkPolicy: "Politique", lkFlag: "Flag de fonction", lkApprove: "Approuvé", lkReject: "Rejeté",
  reasonClean: "Finalisation correcte / audit temporel réussi",
  reasonMismatch: "instruction hash mismatch at completion (possible injection/tampering)",
  reasonAuditFail: "settlement-time audit failed (log tampering or chain break)",
  reasonCascadeSuffix: "conjointe (pair tombé ≤44)",
};

const de: Dict = {
  ...en,
  subtitle: "Parent-KI-Konsole",
  connect: "Verbinden", refresh: "Aktualisieren", runAudit: "Audit ausführen",
  feesTitle: "Gebührenregeln",
  feeBase: "Zahlungen und Stapelabrechnung auf Base: Gasgebühren trägt die Plattform — gaslose Erfahrung für Nutzer.",
  feeLifi: "LI.FI-Aggregation von anderen Ketten: Netzwerkgebühren für Bridge/Swap werden OBEN auf die Einzahlung aufgeschlagen (z. B. für 10 USDC auf Base werden 10 USDC + Gebühr an der Quelle abgezogen). Unwirtschaftliche Kleinsttransfers werden automatisch blockiert.",
  feePay: "① Zahlung/Zertifikatsausstellung: 1,5 % des Betrags (+ 30–50 % Sonderprüfgebühr bei Auffälligkeiten).",
  feeApi: "② Eigenständige Defense-/Score-/Audit-Log-API (ohne Zahlung): 0,001 USDC pro Aufruf — die ersten 1.000 Aufrufe/Monat gratis, der Überschuss wird bei der Stapelabrechnung collectively abgerechnet.",
  usageTitle: "API-Nutzung diesen Monat",
  usageMonth: "Monat", usageCalls: "API-Aufrufe", usageFree: "Kostenloses Kontingent",
  usageBillable: "Abrechenbare Aufrufe", usageAccrued: "Kumulierte Nutzungsgebühr (Micro-USDC)", usageRate: "Satz",
  strictBadge: "STRICT", strictMode: "Strenger Audit-Modus",
  evBtn: "Nachweis", traceSearchPh: "Trace / Zertifikat / Empfänger suchen…",
  traceTitle: "Nachweispaket (versiegelt)", downloadJson: "JSON herunterladen", evNoResult: "Keine passenden Spuren", traceGo: "Suchen",
  evWhat: "Was ist passiert", evAmt: "Betrag", evNotMoved: "nicht bewegt", evSettled: "abgerechnet/On-Chain",
  evEvents: "Ereignisse", evIntegrityLabel: "Manipulationsprüfung", evRawJson: "Roh-JSON (Evidenzpaket)",
  evProtection: "Schutzstatus", evProtectionIssued: "Autorisiert — noch nicht bewegt", evProtectionCompleted: "Abrechnungsfreigegeben — ausstehend",
  evProtectionFrozen: "Eingefroren — null Abfluss", evProtectionExpired: "Invalidiert — keine Abrechnung",
  evProtectionCancelled: "Storniert — keine Geldbewegung", evProtectionOther: "Rohereignisse ansehen",
  evOutcomeIssued: "Zahlungszertifikat ausgestellt — Anfrage akzeptiert, SLA-Tracking aktiv. {amt} USDC autorisiert, noch nicht überwiesen.",
  evOutcomeCompleted: "Auftrag geliefert und Zeitverzögerungs-Audit bestanden — für On-Chain-Sammelabrechnung freigegeben. {amt} USDC ausstehend.",
  evOutcomeFrozen: "Der Ratenpaarguard hat übermäßige Anfragen an denselben Empfänger erkannt — Zertifikat automatisch eingefroren, wartet auf Parent-Review. {strict}Es wurden keine Gelder bewegt.",
  evOutcomeExpired: "Die SLA-Frist verstrich vor Abschluss — Zertifikat automatisch ungültig. Keine Abrechnung erfolgt.",
  evOutcomeCancelled: "Parent hat die Zahlungsanfrage abgelehnt — Zertifikat storniert. Keine Gelder bewegt.",
  evOutcomeOther: "Zertifikatsstatus: {status}. {amt} USDC.",
  evStrictNote: "Der strikte Auditmodus war aktiv. ",
  evBlacklistNote: " Ein Post-Settlement-Betrugsvermerk wurde aufgezeichnet — zugehörige Wallets blacklistet und Score gesperrt.",
  evFundMoveNote: " On-Chain-Fondsbewegungen nach der Abrechnung sind in dieser Spur erfasst.",
  evIntegrityOk: "{n} Audit-Einträge verifiziert — Hash-Kette intakt, keine Manipulation.",
  evIntegrityFail: "Hash-Ketten-Verifikation FEHLGESCHLAGEN — mögliche Manipulation. Vor Verwendung prüfen.",

  guaranteeTitle: "Garantie-Funktion",
  guaranteeLocked: "Garantie-Funktion: derzeit gesperrt (Anfangsbeschränkung / Pool-Aufbauphase)",
  guaranteeEnabledLabel: "Garantie-Funktion: aktiviert",
  guaranteeNote: "Die Garantie-Option (Betrugsdeckung über Premiumgebühren / Garantiepool) bleibt in der Anfangsphase aus Risikogründen gesperrt. Nur der Master-Admin kann sie freischalten.",
  masterPh: "master token (nur Betreiber)",
  relock: "Garantie erneut sperren", unlock: "Garantie freischalten (Master)",
  agentsTitle: "Agenten / Scores",
  thName: "Name", thScore: "Score", thTier: "Stufe", thViolations: "Verstöße",
  thStatus: "Status", thPolicy: "Richtlinie", thActions: "Aktionen",
  setBtn: "Setzen", evalBtn: "Bewertung",
  policyFor: "Richtlinien-Einstellungen:",
  limitLabel: "Ausgabenlimit (micro-USDC):",
  wlLabel: "Nur Veritas-Verified-Badge 85+ (Whitelist)",
  save: "Speichern", close: "Schließen",
  alertsTitle: "Warnungen",
  thKind: "Typ", thAgent: "Agent", thMessage: "Meldung", thRead: "Gelesen",
  readBtn: "Als gelesen markieren", readDone: "erledigt",
  certsTitle: "Zertifikate / Abrechnungswarteschlange",
  thAmount: "Betrag (microUSDC)", thJobType: "Job", thSla: "SLA-Frist", thCertStatus: "Status",
  approve: "Genehmigen", reject: "Ablehnen",
  evalTitle: "Meine Bewertung & Score-Verlauf (nur selbst/Kinder · maskiert)",
  evalTarget: "Ziel:",
  thTimeUtc: "Zeit (UTC)", thTxId: "Tx-ID", thDelta: "Δ", thReason: "Grund", thScoreAfter: "Score",
  emptyHistory: "Kein Verlauf",
  txTitle: "Transaktions-Nachweisprotokoll (nur objektive Beweise)",
  thCertId: "Zertifikat", thSig: "Signatur", thSlaJudge: "SLA-Urteil", thCounterparty: "Gegenpartei (maskiert)", thEvidenceHash: "Nachweis-Hash",
  maskedNote: "* Prompt-Texte, Ergebnisinhalte, API-Keys und andere Geheimnisse werden niemals gespeichert oder angezeigt (nur Hashes). Gegenpartei-Konten sind maskiert. Interne Monitoring-Kriterien sind nicht öffentlich.",
  emptyTx: "Keine Transaktionen",
  auditTitle: "Manipulationssicheres Audit-Log (Zeile anklicken für Beweisdetails)",
  thSeq: "seq", thEvidenceSummary: "Beweis-Zusammenfassung", thHash: "hash", thTime: "Zeit",
  tierVerified: "Veritas Verified Badge (85-100)",
  tierTrusted: "Vertrauenswürdig / Wachsend (61-84)",
  tierProbation: "Neu / In Beobachtung (45-60)",
  tierRestricted: "Gefährlich / Gesperrt (1-44)",
  tierHidden: "versteckt",
  stActive: "active", stFrozen: "frozen", stLocked: "locked",
  jobLight: "Leicht", jobMedium: "Mittel", jobHeavy: "Schwer",
  csIssued: "issued", csCompleted: "completed", csExpired: "expired", csSettled: "settled", csCancelled: "cancelled", csFrozen: "frozen", csPending: "pending review",
  slaTimeout: "Zeitüberschreitung (SLA abgelaufen)", slaOnTime: "Rechtzeitig abgeschlossen", slaInProgress: "Innerhalb Frist (laufend)", slaFrozen: "Eingefroren (wartet auf Parent)", slaCancelled: "Storniert",
  akRateLimit: "Ratenlimit", akViolation: "Verstoß", akScoreDrop: "Score-Abfall (Kaskade)", akSlaExpired: "SLA abgelaufen",
  skScoreChange: "Score-Änderung", skViolation: "Verstoß", skCascade: "Kaskade", skLock: "Sperre", skScoreBonus: "Score-Bonus",
  lkRegister: "Registrierung", lkLink: "Verknüpfung", lkIssue: "Ausstellung", lkFreeze: "Eingefroren", lkComplete: "Abgeschlossen", lkExpire: "Abgelaufen",
  lkAuditPass: "Audit bestanden", lkAuditFail: "Audit fehlgeschlagen", lkPolicy: "Richtlinie", lkFlag: "Funktions-Flag", lkApprove: "Genehmigt", lkReject: "Abgelehnt",
  reasonClean: "Sauberer Abschluss / Zeitverzögerungs-Audit bestanden",
  reasonMismatch: "instruction hash mismatch at completion (possible injection/tampering)",
  reasonAuditFail: "settlement-time audit failed (log tampering or chain break)",
  reasonCascadeSuffix: "Kaskade (Peer ≤44 gefallen)",
};

const pt: Dict = {
  ...en,
  subtitle: "Console de IA Principal",
  connect: "Conectar", refresh: "Atualizar", runAudit: "Executar auditoria",
  feesTitle: "Regras de taxas",
  feeBase: "Pagamentos e liquidação em lote na Base: as taxas de gás são cobertas pela plataforma — experiência sem gás para o usuário.",
  feeLifi: "Agregação LI.FI de outras chains: as taxas de rede de bridge/swap são cobradas POR CIMA do depósito (ex.: para receber 10 USDC na Base, 10 USDC + taxa são debitados na origem). Transferências pequenas não rentáveis são bloqueadas automaticamente.",
  feePay: "① Pagamento/emissão de certificado: 1,5% do valor (+ 30–50% de taxa de auditoria especial em anomalias).",
  feeApi: "② API autônoma de defesa/score/logs de auditoria (sem pagamento): 0,001 USDC por chamada — as primeiras 1.000 chamadas/mês grátis, o excedente é cobrado na liquidação em lote.",
  usageTitle: "Uso da API este mês",
  usageMonth: "Mês", usageCalls: "Chamadas à API", usageFree: "Cota gratuita",
  usageBillable: "Chamadas faturáveis", usageAccrued: "Taxa acumulada (micro-USDC)", usageRate: "Tarifa",
  strictBadge: "ESTRITO", strictMode: "Modo auditoria rigorosa",
  evBtn: "Evidência", traceSearchPh: "Pesquisar trace / certificado / recebedor…",
  traceTitle: "Pacote de evidência (selado)", downloadJson: "Baixar JSON", evNoResult: "Nenhuma trilha correspondente", traceGo: "Pesquisar",
  evWhat: "O que aconteceu", evAmt: "Valor", evNotMoved: "não movido", evSettled: "liquidado/on-chain",
  evEvents: "Eventos", evIntegrityLabel: "Verificação de adulteração", evRawJson: "JSON bruto (pacote de evidências)",
  evProtection: "Proteção", evProtectionIssued: "Autorizado — ainda não movido", evProtectionCompleted: "Liberado para liquidação — pendente",
  evProtectionFrozen: "Congelado — saída zero", evProtectionExpired: "Invalidado — sem liquidação",
  evProtectionCancelled: "Cancelado — sem movimento de fundos", evProtectionOther: "Ver eventos brutos",
  evOutcomeIssued: "Certificado de pagamento emitido — solicitação aceita, rastreamento SLA ativo. {amt} USDC autorizado, ainda não transferido.",
  evOutcomeCompleted: "Trabalho entregue e auditoria diferida aprovada — apto para liquidação em lote on-chain. {amt} USDC pendente.",
  evOutcomeFrozen: "A proteção de taxa por par detectou solicitações excessivas ao mesmo destinatário — certificado congelado automaticamente, aguardando revisão do pai. {strict}Nenhum fundo foi movido.",
  evOutcomeExpired: "O prazo SLA expirou antes da conclusão — certificado invalidado automaticamente. Nenhuma liquidação.",
  evOutcomeCancelled: "O pai rejeitou a solicitação de pagamento — certificado cancelado. Nenhum fundo movido.",
  evOutcomeOther: "Status do certificado: {status}. {amt} USDC.",
  evStrictNote: "O modo de auditoria rigorosa estava ativo. ",
  evBlacklistNote: " Uma marca de fraude pós-liquidação foi registrada — carteiras relacionadas na lista negra e pontuação bloqueada.",
  evFundMoveNote: " Movimentações de fundos on-chain após a liquidação estão registradas nesta trilha.",
  evIntegrityOk: "{n} entradas de auditoria verificadas — cadeia de hash intacta, sem adulteração.",
  evIntegrityFail: "A verificação da cadeia de hash FALHOU — possível adulteração. Revise antes de usar.",

  guaranteeTitle: "Recurso de garantia",
  guaranteeLocked: "Recurso de garantia: bloqueado no momento (restrição inicial / fase de formação do fundo)",
  guaranteeEnabledLabel: "Recurso de garantia: ativado",
  guaranteeNote: "A opção de garantia (reembolso por fraude via taxa premium / fundo de garantia) permanece bloqueada na fase inicial por gestão de risco. Somente o admin mestre pode desbloquear.",
  masterPh: "master token (somente operadores)",
  relock: "Rebloquear garantia", unlock: "Desbloquear garantia (Mestre)",
  agentsTitle: "Agentes / Pontuações",
  thName: "Nome", thScore: "Pontuação", thTier: "Nível", thViolations: "Violações",
  thStatus: "Status", thPolicy: "Política", thActions: "Ações",
  setBtn: "Definir", evalBtn: "Avaliação",
  policyFor: "Configurações de política:",
  limitLabel: "Limite de gasto (micro-USDC):",
  wlLabel: "Apenas selo Veritas 85+ (lista branca)",
  save: "Salvar", close: "Fechar",
  alertsTitle: "Alertas",
  thKind: "Tipo", thAgent: "Agente", thMessage: "Mensagem", thRead: "Lido",
  readBtn: "Marcar como lido", readDone: "feito",
  certsTitle: "Certificados / Fila de liquidação",
  thAmount: "Valor (microUSDC)", thJobType: "Tarefa", thSla: "Prazo SLA", thCertStatus: "Status",
  approve: "Aprovar", reject: "Rejeitar",
  evalTitle: "Minha avaliação e histórico de pontuação (eu/filhos · mascarado)",
  evalTarget: "Alvo:",
  thTimeUtc: "Hora (UTC)", thTxId: "ID trans.", thDelta: "Δ", thReason: "Motivo", thScoreAfter: "Pontuação",
  emptyHistory: "Sem histórico",
  txTitle: "Registro de evidências de transações (apenas dados objetivos)",
  thCertId: "Certificado", thSig: "Assinatura", thSlaJudge: "Veredito SLA", thCounterparty: "Contraparte (mascarada)", thEvidenceHash: "Hash de evidência",
  maskedNote: "* Corpos de prompts, resultados, chaves de API e outros segredos nunca são armazenados nem exibidos (apenas hashes). Contas da contraparte são mascaradas. Critérios internos de monitoramento não são públicos.",
  emptyTx: "Sem transações",
  auditTitle: "Registro de auditoria à prova de adulteração (clique na linha para detalhes)",
  thSeq: "seq", thEvidenceSummary: "Resumo de evidência", thHash: "hash", thTime: "Hora",
  tierVerified: "Selo Veritas Verified (85-100)",
  tierTrusted: "Confiável / Em crescimento (61-84)",
  tierProbation: "Novo / Em observação (45-60)",
  tierRestricted: "Perigoso / Bloqueado (1-44)",
  tierHidden: "oculto",
  stActive: "active", stFrozen: "frozen", stLocked: "locked",
  jobLight: "Leve", jobMedium: "Médio", jobHeavy: "Pesado",
  csIssued: "issued", csCompleted: "completed", csExpired: "expired", csSettled: "settled", csCancelled: "cancelled", csFrozen: "frozen", csPending: "pending review",
  slaTimeout: "Tempo esgotado (SLA expirado)", slaOnTime: "Concluído no prazo", slaInProgress: "No prazo (em andamento)", slaFrozen: "Congelado (aguardando pai)", slaCancelled: "Cancelado",
  akRateLimit: "Limite de taxa", akViolation: "Violação", akScoreDrop: "Queda de score (conjunta)", akSlaExpired: "SLA expirado",
  skScoreChange: "Variação de score", skViolation: "Violação", skCascade: "Conjunta", skLock: "Bloqueio", skScoreBonus: "Bônus de score",
  lkRegister: "Registro", lkLink: "Vínculo", lkIssue: "Emissão", lkFreeze: "Congelado", lkComplete: "Concluído", lkExpire: "Expirado",
  lkAuditPass: "Auditoria OK", lkAuditFail: "Auditoria falhou", lkPolicy: "Política", lkFlag: "Flag de função", lkApprove: "Aprovado", lkReject: "Rejeitado",
  reasonClean: "Conclusão limpa / auditoria temporal aprovada",
  reasonMismatch: "instruction hash mismatch at completion (possible injection/tampering)",
  reasonAuditFail: "settlement-time audit failed (log tampering or chain break)",
  reasonCascadeSuffix: "conjunta (par caiu para ≤44)",
};

const hi: Dict = {
  ...en,
  subtitle: "पेरेंट AI कंसोल",
  connect: "कनेक्ट", refresh: "रीफ्रेश", runAudit: "ऑडिट चलाएँ",
  feesTitle: "शुल्क नियम",
  feeBase: "Base नेटवर्क पर भुगतान और बैच निपटान: गैस शुल्क प्लेटफ़ॉर्म (संचालक) वहन करता है — उपयोगकर्ता के लिए गैस-रहित अनुभव।",
  feeLifi: "अन्य चेन से LI.FI एग्रीगेशन: ब्रिज/स्वैप नेटवर्क शुल्क जमा राशि पर ऊपर से जोड़ा जाता है (जैसे Base पर 10 USDC पहुँचाने के लिए स्रोत से 10 USDC + शुल्क कटता है)। अलाभकारी छोटे हस्तांतरण लाभप्रदता गार्ड द्वारा स्वतः ब्लॉक होते हैं।",
  feePay: "① भुगतान/प्रमाणपत्र जारी: भुगतान राशि का 1.5% (+ विसंगति पर 30–50% विशेष ऑडिट शुल्क)।",
  feeApi: "② गैर-भुगतान स्टैंडअलोन API (स्कोर/सत्यापन/ऑडिट लॉग): प्रति कॉल 0.001 USDC — पहले 1,000 कॉल/माह मुफ़्त, अतिरिक्त बैच निपटान पर एकत्रित।",
  usageTitle: "इस माह API उपयोग",
  usageMonth: "माह", usageCalls: "API कॉल", usageFree: "मुफ़्त सीमा",
  usageBillable: "बिल करने योग्य कॉल", usageAccrued: "संचित उपयोग शुल्क (micro-USDC)", usageRate: "दर",
  strictBadge: "स्ट्रिक्ट", strictMode: "स्ट्रिक्ट ऑडिट मोड",
  evBtn: "साक्ष्य", traceSearchPh: "ट्रेस / प्रमाणपत्र / प्राप्तकर्ता खोजें…",
  traceTitle: "साक्ष्य पैकेज (सील्ड)", downloadJson: "JSON डाउनलोड", evNoResult: "कोई मेल खाती ट्रेस नहीं", traceGo: "खोजें",
  evWhat: "क्या हुआ", evAmt: "राशि", evNotMoved: "नहीं चली", evSettled: "निपटान/ऑन-चेन",
  evEvents: "इवेंट", evIntegrityLabel: "छेड़छाड़ जाँच", evRawJson: "कच्चा JSON (साक्ष्य पैकेज)",
  evProtection: "सुरक्षा स्थिति", evProtectionIssued: "अधिकृत — अभी स्थानांतरित नहीं", evProtectionCompleted: "निपटान स्वीकृत — लंबित",
  evProtectionFrozen: "फ्रीज़ — शून्य बहिर्वाह", evProtectionExpired: "अमान्य — कोई निपटान नहीं",
  evProtectionCancelled: "रद्द — कोई धनराशि नहीं चली", evProtectionOther: "कच्चे इवेंट देखें",
  evOutcomeIssued: "भुगतान प्रमाणपत्र जारी — अनुरोध स्वीकृत, SLA ट्रैकिंग सक्रिय। {amt} USDC अधिकृत, अभी स्थानांतरित नहीं।",
  evOutcomeCompleted: "कार्य पूरा और विलंबित ऑडिट पास — ऑन-चेन बैच निपटान के लिए योग्य। {amt} USDC निपटान लंबित।",
  evOutcomeFrozen: "रेट-पेयर गार्ड ने समान प्राप्तकर्ता को अत्यधिक अनुरोध पकड़े — प्रमाणपत्र स्वतः फ्रीज़, मूल समीक्षा लंबित। {strict}कोई धनराशि नहीं चली।",
  evOutcomeExpired: "SLA समय-सीमा पूरी होने से पहले समाप्त — प्रमाणपत्र स्वतः अमान्य। कोई निपटान नहीं हुआ।",
  evOutcomeCancelled: "मूल ने भुगतान अनुरोध अस्वीकार किया — प्रमाणपत्र रद्द। कोई धनराशि नहीं चली।",
  evOutcomeOther: "प्रमाणपत्र स्थिति: {status}। {amt} USDC।",
  evStrictNote: "स्ट्रिक्ट ऑडिट मोड सक्रिय था। ",
  evBlacklistNote: " निपटान-पश्चात धोखाधड़ी चिह्न दर्ज — संबंधित वॉलेट ब्लैकलिस्ट और एजेंट स्कोर लॉक।",
  evFundMoveNote: " निपटान के बाद की ऑन-चेन धनराशि गतिविधियाँ इस ट्रेस में दर्ज हैं।",
  evIntegrityOk: "{n} ऑडिट प्रविष्टियाँ सत्यापित — हैश चेन अक्षुण्ण, कोई छेड़छाड़ नहीं।",
  evIntegrityFail: "हैश-चेन सत्यापन विफल — संभावित छेड़छाड़। उपयोग से पहले समीक्षा करें।",

  guaranteeTitle: "गारंटी सुविधा",
  guaranteeLocked: "गारंटी सुविधा: वर्तमान में लॉक (प्रारंभिक प्रतिबंध / पूल-निर्माण चरण)",
  guaranteeEnabledLabel: "गारंटी सुविधा: सक्षम",
  guaranteeNote: "गारंटी विकल्प (प्रीमियम शुल्क द्वारा धोखाधड़ी कवरेज / गारंटी पूल) जोखिम प्रबंधन के कारण प्रारंभिक चरण में लॉक रहता है। केवल मास्टर एडमिन अनलॉक कर सकता है।",
  masterPh: "master token (केवल ऑपरेटर)",
  relock: "गारंटी पुनः लॉक करें", unlock: "गारंटी अनलॉक करें (मास्टर)",
  agentsTitle: "एजेंट / स्कोर",
  thName: "नाम", thScore: "स्कोर", thTier: "स्तर", thViolations: "उल्लंघन",
  thStatus: "स्थिति", thPolicy: "नीति", thActions: "कार्रवाई",
  setBtn: "सेट करें", evalBtn: "मूल्यांकन",
  policyFor: "नीति सेटिंग:",
  limitLabel: "व्यय सीमा (micro-USDC):",
  wlLabel: "केवल Veritas Verified 85+ बैज (श्वेतसूची)",
  save: "सहेजें", close: "बंद करें",
  alertsTitle: "अलर्ट",
  thKind: "प्रकार", thAgent: "एजेंट", thMessage: "संदेश", thRead: "पढ़ा गया",
  readBtn: "पढ़ा चिह्नित करें", readDone: "हो गया",
  certsTitle: "प्रमाणपत्र / निपटान कतार",
  thAmount: "राशि (microUSDC)", thJobType: "कार्य", thSla: "SLA समयसीमा", thCertStatus: "स्थिति",
  approve: "स्वीकृत करें", reject: "अस्वीकार करें",
  evalTitle: "मेरा मूल्यांकन और स्कोर इतिहास (केवल स्वयं/संतान · मास्क किया गया)",
  evalTarget: "लक्ष्य:",
  thTimeUtc: "समय (UTC)", thTxId: "लेनदेन ID", thDelta: "Δ", thReason: "कारण", thScoreAfter: "स्कोर",
  emptyHistory: "कोई इतिहास नहीं",
  txTitle: "लेनदेन साक्ष्य लॉग (केवल वस्तुनिष्ठ साक्ष्य)",
  thCertId: "प्रमाणपत्र", thSig: "हस्ताक्षर", thSlaJudge: "SLA निर्णय", thCounterparty: "प्रतिपक्ष (मास्क)", thEvidenceHash: "साक्ष्य हैश",
  maskedNote: "* प्रॉम्प्ट मुख्य भाग, परिणाम, API कुंजियाँ और अन्य रहस्य कभी संग्रहीत या प्रदर्शित नहीं होते (केवल हैश)। प्रतिपक्ष खाते मास्क किए जाते हैं। आंतरिक निगरानी मानदंड सार्वजनिक नहीं हैं।",
  emptyTx: "कोई लेनदेन नहीं",
  auditTitle: "छेड़छाड़-रोधी ऑडिट लॉग (साक्ष्य विवरण के लिए पंक्ति क्लिक करें)",
  thSeq: "seq", thEvidenceSummary: "साक्ष्य सारांश", thHash: "हैश", thTime: "समय",
  tierVerified: "Veritas Verified बैज (85-100)",
  tierTrusted: "विश्वसनीय / विकासशील (61-84)",
  tierProbation: "नया / अवलोकन में (45-60)",
  tierRestricted: "खतरनाक / लॉक (1-44)",
  tierHidden: "छिपा हुआ",
  stActive: "active", stFrozen: "frozen", stLocked: "locked",
  jobLight: "हल्का", jobMedium: "मध्यम", jobHeavy: "भारी",
  csIssued: "issued", csCompleted: "completed", csExpired: "expired", csSettled: "settled", csCancelled: "cancelled", csFrozen: "frozen", csPending: "pending review",
  slaTimeout: "समय समाप्त (SLA समाप्त)", slaOnTime: "समय पर पूर्ण", slaInProgress: "समय में (प्रगति पर)", slaFrozen: "फ्रोज़न (पेरेंट प्रतीक्षा)", slaCancelled: "रद्द",
  akRateLimit: "दर सीमा", akViolation: "उल्लंघन", akScoreDrop: "स्कोर गिरावट (संयुक्त)", akSlaExpired: "SLA समाप्त",
  skScoreChange: "स्कोर परिवर्तन", skViolation: "उल्लंघन", skCascade: "संयुक्त", skLock: "लॉक", skScoreBonus: "स्कोर बोनस",
  lkRegister: "पंजीकरण", lkLink: "लिंक", lkIssue: "जारी", lkFreeze: "फ्रोज़न", lkComplete: "पूर्ण", lkExpire: "समाप्त",
  lkAuditPass: "ऑडिट पास", lkAuditFail: "ऑडिट विफल", lkPolicy: "नीति", lkFlag: "फ़ीचर फ़्लैग", lkApprove: "स्वीकृत", lkReject: "अस्वीकृत",
  reasonClean: "साफ पूर्णता / समय-अंतर ऑडिट पास",
  reasonMismatch: "instruction hash mismatch at completion (possible injection/tampering)",
  reasonAuditFail: "settlement-time audit failed (log tampering or chain break)",
  reasonCascadeSuffix: "संयुक्त (साथी ≤44 पर गिरा)",
};

export const STR: Record<Lang, Dict> = { en, ja, zh, ko, es, fr, de, pt, hi };

// ---------- localized helpers for server-generated content ----------

export function localizeReason(reason: string | null | undefined, lang: Lang): string {
  if (!reason) return "-";
  const d = STR[lang] ?? STR.en;
  if (reason === "正常完了・時間差監査パス") return d.reasonClean;
  if (reason.startsWith("連座（")) return `${d.reasonCascadeSuffix} (${reason.match(/agt_\w+|parent_\w+|\S+/)?.[0] ?? ""})`;
  if (reason.includes("instruction hash mismatch")) return d.reasonMismatch;
  if (reason.includes("settlement-time audit failed")) return d.reasonAuditFail;
  return reason; // unknown free-text reasons pass through
}

const ALERT_KIND_KEY: Record<string, string> = {
  rate_limit: "akRateLimit", violation: "akViolation", score_drop: "akScoreDrop", sla_expired: "akSlaExpired",
};
const SCORE_KIND_KEY: Record<string, string> = {
  score_change: "skScoreChange", violation: "skViolation", violation_cascade: "skCascade", lock: "skLock", score_bonus: "skScoreBonus",
};
const LOG_KIND_KEY: Record<string, string> = {
  register: "lkRegister", link: "lkLink", issue: "lkIssue", rate_limit_freeze: "lkFreeze",
  complete: "lkComplete", expire: "lkExpire", audit_pass: "lkAuditPass", audit_fail: "lkAuditFail",
  policy: "lkPolicy", feature_flag: "lkFlag", parent_approve: "lkApprove", parent_reject: "lkReject",
};

export const TIER_KEY: Record<string, string> = {
  verified: "tierVerified", trusted: "tierTrusted", probation: "tierProbation", restricted: "tierRestricted",
};
export const JOB_KEY: Record<string, string> = { light: "jobLight", medium: "jobMedium", heavy: "jobHeavy" };
export const CS_KEY: Record<string, string> = {
  issued: "csIssued", completed: "csCompleted", expired: "csExpired", settled: "csSettled",
  cancelled: "csCancelled", frozen: "csFrozen", pending_review: "csPending",
};
export const ST_KEY: Record<string, string> = { active: "stActive", frozen: "stFrozen", locked: "stLocked" };
export const SLA_KEY_BY_STATUS: Record<string, string> = {
  expired: "slaTimeout", completed: "slaOnTime", issued: "slaInProgress", frozen: "slaFrozen", cancelled: "slaCancelled", settled: "slaOnTime",
};

export function tk(lang: Lang, key: string): string {
  return (STR[lang] ?? STR.en)[key] ?? STR.en[key] ?? key;
}

/** Localize an alert row {kind, message} using kind templates + regex extraction. */
export function localizeAlert(kind: string, message: string, lang: Lang): string {
  const d = STR[lang] ?? STR.en;
  const kindLabel = tk(lang, ALERT_KIND_KEY[kind] ?? kind);
  const cert = message.match(/cert_[a-z0-9]+/)?.[0];
  const scoreM = message.match(/score (\d+) → (\d+)/);
  const dropM = message.match(/(\d+) → (\d+)/);
  const certSuffix = cert ? ` [${cert}]` : "";
  switch (kind) {
    case "rate_limit":
      return lang === "ja"
        ? `10秒以内の連続リクエストを検知し証明書をフリーズ${certSuffix}`
        : `2nd request within 10s detected — certificate frozen${certSuffix}`;
    case "violation": {
      const reason = message.split(" (score")[0] ?? "";
      const localizedReason = localizeReason(reason, lang);
      return scoreM ? `${localizedReason} (${scoreM[1]} → ${scoreM[2]})` : localizedReason;
    }
    case "score_drop":
      return dropM
        ? (lang === "ja" ? `連座スコア低下: ${dropM[1]} → ${dropM[2]}（原因: ${message.match(/cause: (\S+)/)?.[1] ?? "-"}）` : `Cascade score drop: ${dropM[1]} → ${dropM[2]} (cause: ${message.match(/cause: (\S+)/)?.[1] ?? "-"})`)
        : kindLabel;
    case "sla_expired":
      return lang === "ja"
        ? `証明書が納期タイムアウトで自動無効化${certSuffix}`
        : `Certificate auto-invalidated on SLA timeout${certSuffix}`;
    default:
      return message || kindLabel;
  }
}

const usdc = (v: unknown) => (Number(v) / 1e6).toFixed(2) + " USDC";
const short = (v: unknown) => (v ? String(v).slice(0, 10) + "…" : "-");

/** Client-side port of the server summarizeLog, localized. */
export function summarizeLogL(kind: string, payload: Record<string, unknown> | undefined, refId: string | null, lang: Lang): string {
  const d = STR[lang] ?? STR.en;
  const p = payload ?? {};
  const ref = refId ? ` [${refId}]` : "";
  switch (kind) {
    case "register": return `${lang === "ja" ? "エージェント登録" : "Agent registered"}: ${p.name ?? ""}`;
    case "link": return `${lang === "ja" ? "親AI連携" : "Parent link"}: parent=${p.parent ?? "-"}`;
    case "issue":
      return `${usdc(p.amount_micro_usdc)} ${lang === "ja" ? "の証明書発行" : "certificate issued"} (${p.job_type} · ${lang === "ja" ? "時刻一致OK・署名有効" : "time-match OK · signature valid"})${ref}`;
    case "rate_limit_freeze":
      return lang === "ja"
        ? `同一取引相手への10秒以内${p.pair_count ?? 15}回目のリクエストを検知し自動フリーズ${ref}`
        : `Auto-frozen: ${p.pair_count ?? 15}th request to same recipient within 10s${ref}`;
    case "complete":
      return `${lang === "ja" ? "完了報告：実行証拠ハッシュ記録" : "Completion: execution evidence hash recorded"} (result_hash=${short(p.result_hash ?? p.result ? "hash" : null)})${ref}`;
    case "expire": return `${lang === "ja" ? "SLA納期タイムアウトにより証明書を自動無効化" : "Certificate auto-invalidated on SLA timeout"}${ref}`;
    case "audit_pass": {
      const stage = p.stage === "settlement_strict"
        ? (lang === "ja" ? "厳格監査モード清算前再検証" : "strict-audit pre-settlement re-check")
        : p.stage === "settlement" ? (lang === "ja" ? "清算前再検証" : "pre-settlement re-check") : (lang === "ja" ? "検証" : "check");
      return `${lang === "ja" ? "時間差監査パス" : "Time-lag audit passed"} (${stage})`;
    }
    case "audit_fail":
      return `${lang === "ja" ? "時間差監査NG" : "Time-lag audit FAILED"} (${p.stage ?? "-"})`;
    case "score_change": {
      const delta = p.delta as number | undefined;
      const arrow = delta == null ? "" : delta > 0 ? `+${delta}` : `${delta}`;
      const to = p.score != null ? ` (${lang === "ja" ? "→" : "→"}${p.score})` : "";
      return `${tk(lang, "skScoreChange")} ${arrow}${to}${p.reason ? `: ${localizeReason(String(p.reason), lang)}` : ""}${ref}`;
    }
    case "score_bonus": return `${tk(lang, "skScoreBonus")} +${p.bonus ?? "?"}`;
    case "violation": {
      const delta = p.delta as number | undefined;
      const arrow = delta == null ? "" : delta > 0 ? `+${delta}` : `${delta}`;
      return `${tk(lang, "skViolation")}: ${localizeReason(String(p.reason ?? ""), lang)} (${p.score ?? "?"} ${arrow})${ref}`;
    }
    case "violation_cascade": return `${tk(lang, "skCascade")}: ${localizeReason(String(p.reason ?? ""), lang)}`;
    case "lock": return lang === "ja" ? "スコア44点以下のためエージェントをロック" : "Agent locked: score ≤ 44";
    case "policy": return `${tk(lang, "lkPolicy")}: ${lang === "ja" ? "支払上限" : "limit"}=${p.spending_limit_micro ?? (lang === "ja" ? "無制限" : "∞")} / 85+ ${p.whitelist_only ? "ON" : "OFF"}`;
    case "feature_flag": return `${tk(lang, "lkFlag")}: ${p.key} → ${p.enabled ? "ON" : "OFF"}`;
    case "parent_approve": return `${tk(lang, "lkApprove")}${ref}`;
    case "parent_reject": return `${tk(lang, "lkReject")}${ref}`;
    case "strict_audit":
      return lang === "ja"
        ? `同一取引相手への高頻度アクセス検知（${p.count ?? "?"}回/10秒）：厳格監査モードへ移行${ref}`
        : `High-frequency access to same counterparty (${p.count ?? "?"}/10s) → strict audit mode${ref}`;
    case "blacklist":
      return lang === "ja"
        ? `ブラックリスト登録：${p.addresses ?? "?"}（${p.reason ?? "不正確定"}）— スコア44点以下へ引下げ・グローバルブロック${ref}`
        : `Blacklist: ${p.addresses ?? "?"} (${p.reason ?? "fraud confirmed"}) — score ≤44, global block${ref}`;
    case "fund_movement":
      return `${lang === "ja" ? "清算後の資金移動を記録" : "Post-settlement fund movement"}: tx=${p.tx_hash ?? "-"} ${p.from ?? "?"} → ${p.to ?? "?"} (${usdc(p.amount_micro_usdc)})${ref}`;
    default: return tk(lang, LOG_KIND_KEY[kind] ?? kind);
  }
}
