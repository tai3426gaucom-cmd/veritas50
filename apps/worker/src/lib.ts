// Pure domain logic — kept in sync with apps/server/src/{sla,score}.ts.

export type JobType = "light" | "medium" | "heavy";

/** SLA deadline (seconds from issue) = work estimate + buffer, per SPEC 2.B.3 */
export const SLA_SECONDS: Record<JobType, number> = {
  light: 210,   // 1–3 min work + 30s buffer
  medium: 1020, // 10–15 min work + 2 min buffer
  heavy: 4500,  // 1h+ work + 15 min buffer
};

export function slaDeadline(jobType: string, nowSec: number): number | null {
  const base = SLA_SECONDS[jobType as JobType];
  return base ? nowSec + base : null;
}

// 4-tier public rank system: exact internal score (1-100) is never exposed
// externally — only these rank labels are returned to public APIs/counterparties.
export type Tier = "verified" | "preferred" | "standard" | "restricted";

export function tierOf(score: number): Tier {
  if (score >= 85) return "verified";
  if (score >= 61) return "preferred";
  if (score >= 45) return "standard";
  return "restricted";
}

/** Public view: rank label + Verified badge only — never the numeric score. */
export function publicView(score: number): { badge: boolean; rank: Tier } {
  const t = tierOf(score);
  return { badge: t === "verified", rank: t };
}

export function cleanBonus(currentScore: number): number {
  return Math.min(5, 100 - currentScore);
}

export interface ViolationResult {
  newScore: number;
  cascades: boolean;
}

export function applyViolation(currentScore: number, priorViolations: number): ViolationResult {
  const isFirst = priorViolations === 0;
  const newScore = isFirst
    ? Math.max(45, currentScore - 5)   // first-strike grace
    : Math.max(1, currentScore - 10);  // consecutive violations drop below 44
  return { newScore, cascades: newScore <= 44 };
}

// ---------- reputation growth rules (owner-linked vs standalone) ----------
// Linked agents (parent_id set, even a single-agent owner account) earn
// faster but are still rate-limited to +1.0/day so 50 -> 85 takes >= 35 days
// of consistent history. Standalone trial agents earn slower, cap at +0.5/day
// and can never pass 79 (no Verified badge without an owner link).

export const LINKED_DAILY_CAP = 1.0;
export const STANDALONE_DAILY_CAP = 0.5;
export const LINKED_SCORE_CAP = 100;
export const STANDALONE_SCORE_CAP = 79;

/** Parent-group volume tier: > $10k/month settled volume unlocks 0.5% fee. */
export const VOLUME_TIER_MICRO_USDC = 10_000_000_000; // $10,000 in micro-USDC
export const VOLUME_TIER_FEE_BPS = 50;                // 0.5%

/** Owner-link incentive: family average score >= 75 grants +5 starting score. */
export const PARENT_PREMIUM_AVG_SCORE = 75;
export const PARENT_PREMIUM_INITIAL_SCORE = 55;

/** Proportional completion bonus. <$1 payments earn nothing (wash/dust guard). */
export function baseCompletionBonus(linked: boolean, amountMicroUsdc: number): number {
  const usd = amountMicroUsdc / 1e6;
  if (usd < 1) return 0;
  const t = Math.min(usd / 100, 1); // scales to max at $100
  const b = linked ? 0.1 + 0.4 * t : 0.05 + 0.15 * t;
  return Math.round(b * 100) / 100;
}

/** Clamp a raw bonus by the agent's remaining daily gain allowance. */
export function applyDailyCap(bonus: number, gainedToday: number, linked: boolean): number {
  const cap = linked ? LINKED_DAILY_CAP : STANDALONE_DAILY_CAP;
  const remaining = Math.round((cap - gainedToday) * 100) / 100;
  return Math.max(0, Math.min(bonus, remaining));
}

export function scoreCapFor(linked: boolean): number {
  return linked ? LINKED_SCORE_CAP : STANDALONE_SCORE_CAP;
}

/**
 * Lightweight completion sanity check: reject only empty payloads or obvious
 * system-error strings. No quality grading — disputes handle anomalies later.
 */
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
    // obvious system-error text anywhere in the payload
    return vals.some((v) => typeof v === "string" && /\b(error|exception|failed|failure|timeout|fatal|denied)\b/i.test(v));
  }
  return false;
}
