// LI.FI cross-chain deposit fee rules (SPEC: user pays network fees on top).
// Base-internal settlement gas is platform-sponsored (gasless for users) —
// see VeritasEscrow.sol: only the owner/operator EOA calls batchSettle.

// ---------- hybrid revenue model ----------
// ① Payment/certificate fee: 1.5% of the payment amount (plus the existing
//    30–50% special audit fee on anomalous certificates, handled on-chain).
// ② Standalone API/MCP usage fee: 0.001 USDC per billable call
//    (score lookups, signature checks, audit-log reads — i.e. every signed
//    agent request EXCEPT payment issuance). First 1,000 calls/month free;
//    excess is aggregated and billed at batch settlement.

export const PAYMENT_FEE_BPS = 80;             // 0.8%
export const STATE_GUARD_FEE_BPS = 40;         // +0.4% optional State Guard → 120bps total
export const MICRO_USAGE_FEE_MICRO_USDC = 1000; // 0.001 USDC per call
export const FREE_TIER_MONTHLY_CALLS = 1000;

export function paymentFeeMicro(amountMicroUsdc: number, bps: number = PAYMENT_FEE_BPS): number {
  return Math.floor((amountMicroUsdc * bps) / 10_000);
}

export function currentMonth(nowSecValue: number): string {
  return new Date(nowSecValue * 1000).toISOString().slice(0, 7); // YYYY-MM (UTC)
}

/** Estimated LI.FI bridge+swap network fee per source chain, in micro-USDC (USDC base units). */
export const LIFI_NETWORK_FEE_MICRO: Record<string, number> = {
  ethereum: 3_000_000,   // ~3 USDC  (L1 → Base)
  arbitrum: 500_000,    // ~0.5 USDC
  optimism: 500_000,    // ~0.5 USDC
  polygon: 300_000,     // ~0.3 USDC
  base: 0,              // same-chain: no bridge fee (platform-sponsored gas)
  solana: 1_000_000,    // ~1 USDC
};

/** Minimum deposit target — below this, cross-chain moves are uneconomical. */
export const MIN_DEPOSIT_MICRO_USDC = 10_000_000; // 10 USDC

/** Fee may not exceed 30% of the target amount (profitability guard). */
export const MAX_FEE_RATIO_BPS = 3000;

export interface DepositQuote {
  source_chain: string;
  destination_chain: "base";
  target_amount_micro_usdc: number;      // what arrives on Base
  network_fee_micro_usdc: number;        // charged ON TOP to the user
  user_pays_micro_usdc: number;          // target + fee (deducted at source)
  gas_sponsored: boolean;                // Base-internal settlement gas = platform pays
}

// ---------- live LI.FI quotes (li.quest) ----------
// Real cross-chain quotes fetched at request time; falls back to the static
// LIFI_NETWORK_FEE_MICRO table when the API is unreachable. Set LIFI_API_KEY
// (optional) for higher rate limits; LIFI_LIVE=0 disables live quotes.

const LIFI_API = "https://li.quest/v1";

/** LI.FI throttles shared datacenter egress IPs (Cloudflare Workers) — retry
 *  once after a short delay when we get 429. */
async function lifiFetch(url: URL | string, apiKey: string | undefined, timeoutMs: number): Promise<Response> {
  const doFetch = () => fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": "veritas50/1.0 (+https://veritas50.dev)",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const res = await doFetch();
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 1200));
    return doFetch();
  }
  return res;
}
const BASE_CHAIN_ID = 8453;
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const EVM_DUMMY_FROM = "0x000000000000000000000000000000000000dEaD";
const SVM_DUMMY_FROM = "11111111111111111111111111111111";

export const LIFI_CHAINS: Record<string, { chainId: number; usdc: string; svm?: boolean }> = {
  ethereum: { chainId: 1, usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
  arbitrum: { chainId: 42161, usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" },
  optimism: { chainId: 10, usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85" },
  polygon: { chainId: 137, usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" },
  solana: { chainId: 1151111081099710, usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", svm: true },
};

export interface LiveDepositQuote extends DepositQuote {
  live: true;
  lifi_quote_id?: string;
  estimated_seconds?: number;
}

/** Fetch a real LI.FI quote. Returns null when unavailable → caller falls back. */
export async function quoteDepositLive(
  sourceChain: string,
  amountMicroUsdc: number,
  apiKey?: string
): Promise<LiveDepositQuote | { error: string } | null> {
  const chain = (sourceChain ?? "").toLowerCase();
  const cfg = LIFI_CHAINS[chain];
  if (!cfg || chain === "base") return null; // base = same-chain, no bridge quote needed
  if (!Number.isInteger(amountMicroUsdc) || amountMicroUsdc <= 0) return null;
  try {
    const url = new URL(`${LIFI_API}/quote`);
    url.search = new URLSearchParams({
      fromChain: String(cfg.chainId),
      toChain: String(BASE_CHAIN_ID),
      fromToken: cfg.usdc,
      toToken: BASE_USDC,
      fromAmount: String(amountMicroUsdc),
      fromAddress: cfg.svm ? SVM_DUMMY_FROM : EVM_DUMMY_FROM,
    }).toString();
    const res = await lifiFetch(url, apiKey, 8000);
    if (!res.ok) {
      console.log("lifi quote http", res.status);
      return null;
    }
    const j: any = await res.json();
    const est = j?.estimate;
    if (!est) return null;
    const gasUsd = (Array.isArray(est.gasCosts) ? est.gasCosts : [])
      .reduce((s: number, g: any) => s + Number(g?.amountUSD ?? 0), 0);
    const gasFeeMicro = Math.max(0, Math.round(gasUsd * 1e6));
    const toAmount = Number(est.toAmount);
    const target = Number.isFinite(toAmount) && toAmount > 0 ? toAmount : amountMicroUsdc;
    // LI.FI's toAmount already nets bridge+swap+gas — total cost is the
    // difference between what the user spends and what lands on Base.
    const totalFeeMicro = Math.max(gasFeeMicro, amountMicroUsdc - target);
    return {
      source_chain: chain,
      destination_chain: "base",
      target_amount_micro_usdc: target,
      network_fee_micro_usdc: totalFeeMicro,
      user_pays_micro_usdc: amountMicroUsdc,
      gas_sponsored: true,
      live: true,
      lifi_quote_id: j?.id ?? undefined,
      estimated_seconds: Number.isFinite(Number(est.executionDuration)) ? Number(est.executionDuration) : undefined,
    };
  } catch (e) {
    console.log("lifi quote error:", String(e));
    return null;
  }
}

// ---------- non-custodial LI.FI execution (LIFI_EXECUTION=1) ----------
// The payer's OWN wallet signs and broadcasts the transactionRequest returned
// by LI.FI — funds go from the payer's source-chain wallet directly to the
// payer's Base wallet (toAddress = payer). The operator never touches funds.

export interface DepositTxRequest {
  transactionRequest: {
    to: string; data: string; value: string; chainId: number;
    gasLimit?: string; gasPrice?: string;
  };
  estimate: { toAmount: string; executionDuration?: number; [k: string]: unknown };
  tool?: string;
  id?: string;
}

/** Build a real LI.FI quote with the payer's actual addresses and return the
 *  transactionRequest the payer's wallet must sign. Non-custodial: toAddress
 *  is the payer's own Base wallet. */
export async function buildDepositTx(
  sourceChain: string,
  amountMicroUsdc: number,
  payerAddress: string,
  apiKey?: string
): Promise<DepositTxRequest | { error: string } | null> {
  const chain = (sourceChain ?? "").toLowerCase();
  const cfg = LIFI_CHAINS[chain];
  if (!cfg || chain === "base") return null; // same-chain: approve USDC directly
  if (!Number.isInteger(amountMicroUsdc) || amountMicroUsdc <= 0) return null;
  if (!/^0x[0-9a-fA-F]{40}$/.test(payerAddress)) return { error: "payer_address must be a 0x EVM address" };
  try {
    const url = new URL(`${LIFI_API}/quote`);
    url.search = new URLSearchParams({
      fromChain: String(cfg.chainId),
      toChain: String(BASE_CHAIN_ID),
      fromToken: cfg.usdc,
      toToken: BASE_USDC,
      fromAmount: String(amountMicroUsdc),
      fromAddress: payerAddress,
      toAddress: payerAddress, // non-custodial: lands in the payer's own wallet
    }).toString();
    const res = await lifiFetch(url, apiKey, 10000);
    if (!res.ok) return { error: `lifi quote http ${res.status}` };
    const j: any = await res.json();
    const tr = j?.transactionRequest;
    if (!tr?.to || !tr?.data) return { error: "lifi returned no transactionRequest" };
    return {
      transactionRequest: {
        to: tr.to, data: tr.data, value: String(tr.value ?? "0"),
        chainId: Number(tr.chainId ?? cfg.chainId),
        gasLimit: tr.gasLimit, gasPrice: tr.gasPrice,
      },
      estimate: j?.estimate ?? {},
      tool: j?.tool, id: j?.id,
    };
  } catch (e) {
    console.log("lifi tx build error:", String(e));
    return null;
  }
}

export interface LifiStatus {
  status?: string;       // NOT_FOUND | INVALID | PENDING | DONE | FAILED
  substatus?: string;
  receiving?: { txHash?: string; amount?: string; chainId?: number };
  sending?: { txHash?: string; chainId?: number };
}

/** Poll LI.FI for a bridge transaction's status. */
export async function getLifiStatus(
  txHash: string, apiKey?: string
): Promise<LifiStatus | { error: string } | null> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return { error: "tx_hash must be 0x + 64 hex" };
  try {
    const url = `${LIFI_API}/status?txHash=${txHash}`;
    const res = await lifiFetch(url, apiKey, 8000);
    if (!res.ok) return { error: `lifi status http ${res.status}` };
    return (await res.json()) as LifiStatus;
  } catch (e) {
    console.log("lifi status error:", String(e));
    return null;
  }
}

export function quoteDeposit(
  sourceChain: string,
  amountMicroUsdc: number
): DepositQuote | { error: string } {
  const chain = (sourceChain ?? "").toLowerCase();
  if (!Number.isInteger(amountMicroUsdc) || amountMicroUsdc <= 0)
    return { error: "amount_micro_usdc (positive integer) required" };
  const fee = LIFI_NETWORK_FEE_MICRO[chain];
  if (fee === undefined)
    return { error: `unsupported source_chain: ${sourceChain}` };
  if (amountMicroUsdc < MIN_DEPOSIT_MICRO_USDC)
    return { error: `amount below minimum profitable deposit (${MIN_DEPOSIT_MICRO_USDC / 1e6} USDC)` };
  if (fee > 0 && (fee * 10_000) / amountMicroUsdc > MAX_FEE_RATIO_BPS)
    return { error: "network fee exceeds 30% of amount — uneconomical, auto-blocked" };
  return {
    source_chain: chain,
    destination_chain: "base",
    target_amount_micro_usdc: amountMicroUsdc,
    network_fee_micro_usdc: fee,
    user_pays_micro_usdc: amountMicroUsdc + fee,
    gas_sponsored: true, // Base-side settlement gas is borne by the platform
  };
}
