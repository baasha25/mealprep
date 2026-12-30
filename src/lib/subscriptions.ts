// Subscription cycle + cut-off logic — pure functions so the skip/pause/swap
// state machine is testable in isolation (CLAUDE.md §9: subscription state
// changes must not break). Stripe later handles charging; this owns the rules.

export type Frequency = "weekly" | "biweekly";
export type SubStatus = "active" | "paused" | "canceled";

import { lockAtFor } from "@/lib/cutoff";

// The kitchen's weekly cut-off ("Sat 8:00 PM" in its timezone) is THE rule:
// picks for a delivery lock at the last cut-off before it. Without a rule (or
// an unparseable one) we fall back to this many hours before the delivery.
export const CUTOFF_LEAD_HOURS = 48;

/** The kitchen's cut-off setting, as the lock helpers need it. */
export type CutoffRule = { cutoff: string; timezone?: string | null };

/** When picks for `deliveryDate` lock under the kitchen's rule (48h fallback). */
export function deliveryLockAt(deliveryDate: Date, rule?: CutoffRule | null): Date {
  if (!rule?.cutoff) return cutoffAt(deliveryDate);
  return lockAtFor(deliveryDate, rule.cutoff, rule.timezone || "America/Toronto", CUTOFF_LEAD_HOURS);
}

/** How often a plan delivers and is paid, in words: "each week" / "every 2 weeks". */
export function cadenceLabel(frequency: string | null | undefined): "each week" | "every 2 weeks" {
  return frequency === "biweekly" ? "every 2 weeks" : "each week";
}

export function cycleDays(freq: Frequency): number {
  return freq === "weekly" ? 7 : 14;
}

/** Next delivery date one cycle later (does not mutate the input). */
export function advanceDeliveryDate(date: Date, freq: Frequency): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + cycleDays(freq));
  return d;
}

/** The moment edits to a given delivery lock. */
export function cutoffAt(
  nextDeliveryDate: Date,
  leadHours: number = CUTOFF_LEAD_HOURS,
): Date {
  return new Date(nextDeliveryDate.getTime() - leadHours * 3_600_000);
}

export function isBeforeCutoff(
  now: Date,
  nextDeliveryDate: Date | null,
  ruleOrLead: number | CutoffRule | null = CUTOFF_LEAD_HOURS,
): boolean {
  if (!nextDeliveryDate) return false;
  const lock = typeof ruleOrLead === "number" ? cutoffAt(nextDeliveryDate, ruleOrLead) : deliveryLockAt(nextDeliveryDate, ruleOrLead);
  return now.getTime() < lock.getTime();
}

/** Skip/swap require an active subscription and that the cut-off hasn't passed. */
export function canModifyNextDelivery(
  status: SubStatus,
  now: Date,
  nextDeliveryDate: Date | null,
  ruleOrLead: number | CutoffRule | null = CUTOFF_LEAD_HOURS,
): boolean {
  return status === "active" && isBeforeCutoff(now, nextDeliveryDate, ruleOrLead);
}

/** Pause/resume can happen any time the subscription isn't canceled. */
export function canPause(status: SubStatus): boolean {
  return status === "active";
}
export function canResume(status: SubStatus): boolean {
  return status === "paused";
}

/* ------------------------ payments ↔ deliveries ------------------------ */
//
// One plan payment covers one delivery cycle. The schedule and the billing run
// on different clocks (Stripe bills every 7/14 days from sign-up; deliveries
// lock at the kitchen's weekly cut-off), so the rule that keeps them in step is:
//
//   a payment moves the schedule on ONLY once the delivery it follows is locked.
//
// If the next delivery is still open when a payment clears (the customer
// skipped ahead, resumed from a pause, or moved their day), that payment is for
// the delivery still to come and the date stays put. Advancing blindly on every
// payment (the old behaviour) left a skipped or paused subscriber permanently
// one cycle ahead of the cut-off: charged every week, never cooked for.

/** Where the next delivery sits after a plan payment clears. */
export function nextDeliveryAfterPayment(opts: {
  now: Date;
  nextDeliveryDate: Date;
  frequency: Frequency;
  /** When picks for a delivery lock (the kitchen's cut-off). */
  lockAt: (deliveryDate: Date) => Date;
}): { date: Date; advanced: boolean } {
  const { now, frequency, lockAt } = opts;
  let date = opts.nextDeliveryDate;
  if (lockAt(date).getTime() > now.getTime()) return { date, advanced: false };
  date = advanceDeliveryDate(date, frequency);
  // Never leave the schedule behind the calendar (a long-overdue payment that
  // finally clears): step on until the date is in the future.
  for (let i = 0; i < 104 && date.getTime() < now.getTime(); i++) date = advanceDeliveryDate(date, frequency);
  return { date, advanced: true };
}

/**
 * Does the next delivery need re-anchoring to the calendar? True once its
 * cut-off has passed (or the date itself is behind us) — what a subscription
 * looks like when it comes back from a pause.
 */
export function scheduleIsStale(now: Date, nextDeliveryDate: Date | null, lockAt: (deliveryDate: Date) => Date): boolean {
  if (!nextDeliveryDate) return false;
  return lockAt(nextDeliveryDate).getTime() <= now.getTime();
}

/**
 * What one billing period of a plan costs: every recurring line on the Stripe
 * subscription (the plan, plus the delivery fee when the kitchen runs zones).
 * This is the credit a customer gets for skipping a delivery.
 */
export function skipCreditCents(items: readonly { unitAmountCents: number | null | undefined; quantity: number | null | undefined }[]): number {
  return items.reduce((sum, it) => {
    const unit = Math.max(0, Math.floor(it.unitAmountCents ?? 0));
    const qty = Math.max(0, Math.floor(it.quantity ?? 1));
    return sum + unit * qty;
  }, 0);
}
