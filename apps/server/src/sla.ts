export type JobType = "light" | "medium" | "heavy";

/** SLA deadline (seconds from issue) = work estimate + buffer, per spec section 2.B.3 */
export const SLA_SECONDS: Record<JobType, number> = {
  light: 210,   // 1–3 min work + 30s buffer
  medium: 1020, // 10–15 min work + 2 min buffer
  heavy: 4500,  // 1h+ work + 15 min buffer
};

export function slaDeadline(jobType: string, nowSec: number): number | null {
  const base = SLA_SECONDS[jobType as JobType];
  return base ? nowSec + base : null;
}
