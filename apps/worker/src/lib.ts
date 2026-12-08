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

export type Tier = "verified" | "trusted" | "probation" | "restricted";

export function tierOf(score: number): Tier {
  if (score >= 85) return "verified";
  if (score >= 61) return "trusted";
  if (score >= 45) return "probation";
  return "restricted";
}

/** Public visibility of a score, per SPEC privacy rules. */
export function publicView(score: number): { badge: boolean; scoreVisible: boolean } {
  const t = tierOf(score);
  return { badge: t === "verified", scoreVisible: t === "verified" };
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
