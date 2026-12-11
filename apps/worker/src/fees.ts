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
