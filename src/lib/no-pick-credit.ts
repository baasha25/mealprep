// A delivery skipped because the subscriber picked nothing must not cost them.
//
// A kitchen can set "If a subscriber hasn't picked by the cut-off: Skip them
// that week". The order run then makes no order for that delivery. Plans are
// paid a cycle ahead, so the payment for that week was already taken; without
// a credit the customer paid for a week with no delivery. So the skipped week's
// payment is credited, exactly as the customer's own "Skip next" button does:
// their next plan payment comes to $0 and the one after is normal.
//
// The same applies when auto-pick finds nothing to send (no meals on the menu
// for that delivery day).

import { stripe, STRIPE_ENABLED } from "@/lib/stripe";

/**
 * Should this cycle's payment be credited? Pure (tested). True only when the
 * run skipped a delivery for having no picks, every delivery of the cycle is
 * past its cut-off, and none of them has an order: a two-day subscriber who got
 * one of their two drops is not credited.
 */
export function noPickCreditDue(o: {
  now: Date;
  /** Did this run pass over a delivery because nothing was picked? */
  skippedForNoPick: boolean;
  /** The run was a customer cancel making their last delivery: never credit. */
  cancelling: boolean;
  cycle: readonly Date[];
  /** Delivery dates of this subscription that have an order (any status). */
  orderedDates: readonly Date[];
  lockAt: (deliveryDate: Date) => Date;
}): boolean {
  if (!o.skippedForNoPick || o.cancelling || !o.cycle.length) return false;
  const have = new Set(o.orderedDates.map((d) => d.getTime()));
  return o.cycle.every((d) => o.lockAt(d).getTime() <= o.now.getTime() && !have.has(d.getTime()));
}

/**
 * Is a payment actually waiting on this skipped cycle? Pure (tested). Paid
 * cycles beyond the delivered ones, less skip credits already sitting on the
 * balance (each of those is a payment already given back).
 */
export function skippedCycleWasPaid(o: { paidCycles: number; deliveredCycles: number; pendingSkipCredits: number }): boolean {
  return o.paidCycles - o.deliveredCycles - Math.max(0, o.pendingSkipCredits) >= 1;
}

export type NoPickCreditOutcome = "credited" | "not_paid" | "already" | "no_billing" | "unsure" | "failed";
/** `cents` is what was credited (0 unless the outcome is "credited"). "credited" is reported exactly once, which is also when the customer is emailed. */
export type NoPickCreditResult = { outcome: NoPickCreditOutcome; cents: number };

const KIND = "no_pick_credit";

/**
 * Credit the payment for a cycle skipped for no picks. Once only per
 * subscription and cycle (recorded in SentNotification), so the hourly run
 * can call it every time it passes the skipped date.
 *
 * Not credited: a plan Stripe isn't billing; a cycle that wasn't paid ahead
 * (after some pause-and-resume sequences a subscriber is delivered first and
 * charged after — see cancel-final-delivery.ts); and, for this run only, a
 * balance we can't read with confidence ("unsure": tried again next run).
 */
export async function creditNoPickSkip(sub: { id: string; businessId: string; stripeSubscriptionId: string | null }, cycleStart: Date): Promise<NoPickCreditResult> {
  const out = (outcome: NoPickCreditOutcome, cents = 0): NoPickCreditResult => ({ outcome, cents });
  if (!STRIPE_ENABLED || !sub.stripeSubscriptionId) return out("no_billing");
  const { db } = await import("@/lib/db");
  const forDate = cycleStart.toISOString().slice(0, 10);
  const done = await db.sentNotification.findUnique({ where: { type_targetId_forDate: { type: KIND, targetId: sub.id, forDate } }, select: { id: true } });
  if (done) return out("already");
  // True only for the run that wrote the record: two runs at the same moment
  // can both reach Stripe (which gives one credit), but only one reports it.
  const record = () =>
    db.sentNotification
      .create({ data: { businessId: sub.businessId, type: KIND, targetId: sub.id, forDate } })
      .then(() => true)
      .catch(() => false);

  try {
    const { paidCyclesFromStripe } = await import("@/lib/cancel-final-delivery-run");
    const { countDeliveredCycles } = await import("@/lib/cancel-final-delivery");
    const { balanceChain } = await import("@/lib/plan-change-run");
    const { creditSkippedCycle } = await import("@/lib/subscription-skip-credit");

    const s = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId, { expand: ["customer"] });
    const customer = s.customer;
    if (typeof customer !== "object" || customer === null || !("balance" in customer)) return out("failed");
    const balanceCents = customer.balance ?? 0;
    let pendingSkipCredits = 0;
    if (balanceCents !== 0) {
      const chain = await balanceChain(customer.id, balanceCents);
      if (!chain) return out("unsure");
      pendingSkipCredits = chain.entries.filter((e) => e.kind === "skip_credit").length;
    }
    const [paidCycles, orders] = await Promise.all([
      paidCyclesFromStripe(sub.stripeSubscriptionId),
      db.order.findMany({ where: { subscriptionId: sub.id, deliveryDate: { not: null }, status: { notIn: ["canceled", "refunded"] } }, select: { deliveryDate: true } }),
    ]);
    const deliveredCycles = countDeliveredCycles(orders.map((o) => o.deliveryDate!));
    if (!skippedCycleWasPaid({ paidCycles, deliveredCycles, pendingSkipCredits })) {
      await record();
      return out("not_paid");
    }
    const credit = await creditSkippedCycle({ subscriptionId: sub.id, stripeSubscriptionId: sub.stripeSubscriptionId, deliveryDate: cycleStart });
    if (!credit.ok) return out("failed");
    return (await record()) ? out("credited", credit.cents) : out("already");
  } catch (err) {
    console.error(`[no-pick-credit] subscription ${sub.id} (${forDate}) failed:`, err);
    return out("failed");
  }
}
