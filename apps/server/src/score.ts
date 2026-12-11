// 4-tier public rank system — kept in sync with apps/worker/src/lib.ts.
// Exact internal score (1-100) stays in the DB; public APIs only expose rank.
export type Tier = "verified" | "standard" | "starter" | "high_risk";

export const TIER_RANGES: Record<Tier, [number, number]> = {
  verified: [85, 100],
  standard: [60, 84],
  starter: [45, 59],
  high_risk: [1, 44],
};

export function tierOf(score: number): Tier {
  if (score >= 85) return "verified";
  if (score >= 60) return "standard";
  if (score >= 45) return "starter";
  return "high_risk";
}

/** Public view: rank label + Verified badge only — never the numeric score. */
export function publicView(score: number): { badge: boolean; rank: Tier } {
  const t = tierOf(score);
  return { badge: t === "verified", rank: t };
}

/**
 * Score delta rules (spec 2.C):
 *  - clean completed+audited transaction: +up to 5
 *  - 1st violation: floor at score-5 (never below 45 from a first strike at 50)
 *  - consecutive violations (2nd+): drops below 44 → cascade to parent & siblings
 */
export function cleanBonus(currentScore: number): number {
  return Math.min(5, 100 - currentScore);
}

export interface ViolationResult {
  newScore: number;
  cascades: boolean; // true when score falls to <=44 → propagate to family
}

export function applyViolation(currentScore: number, violations: number): ViolationResult {
  const isFirst = violations === 0;
  let newScore: number;
  if (isFirst) {
    // first-strike grace: lose at most 5 points, never below 45 on the first hit
    newScore = Math.max(45, currentScore - 5);
  } else {
    newScore = Math.max(1, currentScore - 10);
  }
  const cascades = newScore <= 44;
  return { newScore, cascades };
}

// ---------- reputation growth rules (owner-linked vs standalone) ----------
// Kept in sync with apps/worker/src/lib.ts.

export const LINKED_DAILY_CAP = 1.0;
export const STANDALONE_DAILY_CAP = 0.5;
export const LINKED_SCORE_CAP = 100;
export const STANDALONE_SCORE_CAP = 79;
export const VOLUME_TIER_MICRO_USDC = 10_000_000_000; // $10,000 in micro-USDC
export const VOLUME_TIER_FEE_BPS = 50;                // 0.5%
export const PARENT_PREMIUM_AVG_SCORE = 75;
export const PARENT_PREMIUM_INITIAL_SCORE = 55;

export function baseCompletionBonus(linked: boolean, amountMicroUsdc: number): number {
  const usd = amountMicroUsdc / 1e6;
  if (usd < 1) return 0;
  const t = Math.min(usd / 100, 1);
  const b = linked ? 0.1 + 0.4 * t : 0.05 + 0.15 * t;
  return Math.round(b * 100) / 100;
}

export function applyDailyCap(bonus: number, gainedToday: number, linked: boolean): number {
  const cap = linked ? LINKED_DAILY_CAP : STANDALONE_DAILY_CAP;
  const remaining = Math.round((cap - gainedToday) * 100) / 100;
  return Math.max(0, Math.min(bonus, remaining));
}

export function scoreCapFor(linked: boolean): number {
  return linked ? LINKED_SCORE_CAP : STANDALONE_SCORE_CAP;
}

/** Lightweight completion sanity check — kept in sync with worker lib.ts. */
export function isEmptyOrErrorResult(result: unknown): boolean {
  if (result === null || result === undefined) return true;
  if (typeof result === "string") {
    const s = result.trim();
    if (!s) return true;
    return /\b(error|exception|failed|failure|timeout|fatal|denied)\b/i.test(s);
  }
  if (Array.isArray(result)) return result.length === 0 || result.every(isEmptyOrErrorResult);
  if (typeof result === "object") {
    const vals = Object.values(result as Record<string, unknown>);
    if (vals.length === 0) return true;
    if (vals.every((v) => v === null || v === undefined || v === "")) return true;
    return vals.some((v) => typeof v === "string" && /\b(error|exception|failed|failure|timeout|fatal|denied)\b/i.test(v));
  }
  return false;
}
