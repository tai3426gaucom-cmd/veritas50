export type Tier = "verified" | "trusted" | "probation" | "restricted";

export const TIER_RANGES: Record<Tier, [number, number]> = {
  verified: [85, 100],   // Veritas Verified badge — publicly displayable
  trusted: [61, 84],     // private
  probation: [45, 60],   // private (initial 50 lives here)
  restricted: [1, 44],   // locked — silent block by partner filters
};

export function tierOf(score: number): Tier {
  if (score >= 85) return "verified";
  if (score >= 61) return "trusted";
  if (score >= 45) return "probation";
  return "restricted";
}

/** Public visibility of a score, per spec section 2.C privacy rules. */
export function publicView(score: number): { badge: boolean; scoreVisible: boolean } {
  const t = tierOf(score);
  return { badge: t === "verified", scoreVisible: t === "verified" };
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
