// A customer cancels their plan — pure rules (tested).
//
// Plans are paid a cycle ahead, so a customer who cancels has usually already
// paid for a delivery that has not been made yet. That delivery still goes out,
// and the plan ends after it. Nothing more is charged except extras they picked
// for that last box.
//
// "Already paid for" is worked out by counting, because the schedule alone
// can't tell: after some pause-and-resume sequences a subscriber is delivered
// first and charged after, and their open delivery is NOT yet paid. So:
//
//   paid cycles      = plan payments that really took money (not the $0 ones a
//                      skip credit covered, not ones the kitchen refunded)
//   delivered cycles = cycles the kitchen has made at least one order for
//
// One or more paid cycles beyond the delivered ones means a last delivery is owed.

export type CycleInvoice = { billingReason: string | null | undefined; amountPaidCents: number; totalCents: number };

/**
 * Plan payments that count as a paid cycle. A cycle invoice a skip credit
 * covered comes to $0 (or to extras only) and does not count: the customer
 * paid nothing new for it. Half the invoice or more in real money counts.
 */
export function countPaidCycles(invoices: readonly CycleInvoice[], refundedCycles = 0): number {
  const paid = invoices.filter((i) => {
    if (i.billingReason !== "subscription_create" && i.billingReason !== "subscription_cycle") return false;
    if (!(i.totalCents > 0)) return false;
    return i.amountPaidCents * 2 >= i.totalCents;
  }).length;
  return Math.max(0, paid - Math.max(0, Math.floor(refundedCycles)));
}

/**
 * Distinct delivery cycles among a subscriber's orders. A two-day subscriber
 * gets two orders in one cycle, a few days apart; cycles themselves are a week
 * or more apart, so deliveries within 7 days of a cycle's first one belong to it.
 */
export function countDeliveredCycles(deliveryDates: readonly Date[]): number {
  const times = deliveryDates.map((d) => d.getTime()).sort((a, b) => a - b);
  let cycles = 0;
  let start = -Infinity;
  for (const t of times) {
    if (t - start >= 7 * 86_400_000) {
      cycles++;
      start = t;
    }
  }
  return cycles;
}

/**
 * Which deliveries are still made when the plan is cancelled. `openDates` are
 * the deliveries of the cycle that are still open for picks and have no order.
 * They go out when a payment is waiting on a delivery, or when the cycle is
 * already under way (a two-day subscriber whose first drop is made or locked).
 */
export function finalDeliveryDates(o: { paidCycles: number; deliveredCycles: number; openDates: readonly Date[]; cycleUnderWay: boolean }): Date[] {
  if (!o.openDates.length) return [];
  const owed = o.paidCycles - o.deliveredCycles >= 1;
  return o.cycleUnderWay || owed ? [...o.openDates].sort((a, b) => a.getTime() - b.getTime()) : [];
}

export type BalanceEntry = { kind: string | null | undefined; amountCents: number };

/**
 * What to do with the customer's Stripe balance when the plan is cancelled.
 * The balance only ever holds amounts meant for the NEXT plan payment, which a
 * cancel removes:
 *
 *   skip credit         — would have made the next payment $0. With no next
 *                         payment it is spent: the payment it refunded is the
 *                         one that pays for the last delivery. Cleared when the
 *                         customer cancels (left for an owner cancel, where the
 *                         kitchen decides refunds).
 *   bigger-plan amount  — collected on the final invoice if that bigger box was
 *                         made, cleared if it never was.
 *   smaller-plan credit — the customer paid for a delivery at the old, higher
 *                         price and it was (or will be) made at the smaller
 *                         size. With no next payment to take it off, it is
 *                         refunded to their card when the CUSTOMER cancels
 *                         (`refundSmallerPlanCredit`); left as a credit on an
 *                         owner cancel, where the kitchen decides refunds.
 *
 * `entries` are the balance entries that make up the whole balance, or null
 * when it holds anything we don't recognise (then nothing is touched).
 * Returns `offsetCents` (a balance transaction to add; 0 = none),
 * `collectCents` (an invoice line for the final invoice; 0 = none) and
 * `refundCents` (to send back to the card; 0 = none; already included in
 * `offsetCents`, which takes the credit off the balance).
 */
export function balanceAtCancel(o: { entries: readonly BalanceEntry[] | null; clearSkipCredits: boolean; biggerBoxMade: boolean; refundSmallerPlanCredit?: boolean }): { offsetCents: number; collectCents: number; refundCents: number } {
  if (!o.entries?.length) return { offsetCents: 0, collectCents: 0, refundCents: 0 };
  let plan = 0;
  let skip = 0;
  for (const e of o.entries) {
    if (e.kind === "plan_change") plan += e.amountCents;
    else if (e.kind === "skip_credit") skip += e.amountCents;
    else return { offsetCents: 0, collectCents: 0, refundCents: 0 };
  }
  // An owner cancel leaves skip credits alone, and then only a clean bigger-plan
  // balance is settled (a credit left behind would otherwise pay the final invoice).
  if (!o.clearSkipCredits && skip !== 0) return { offsetCents: 0, collectCents: 0, refundCents: 0 };
  let offset = 0;
  let collect = 0;
  let refund = 0;
  if (o.clearSkipCredits && skip < 0) offset += -skip;
  if (plan > 0) {
    offset -= plan;
    if (o.biggerBoxMade) collect = plan;
  } else if (plan < 0 && o.refundSmallerPlanCredit) {
    offset += -plan;
    refund = -plan;
  }
  return { offsetCents: offset, collectCents: collect, refundCents: refund };
}

/**
 * How much of a smaller-plan credit can go back to the card: never more than
 * is left un-refunded on the payment it came from (the kitchen may already
 * have refunded that payment itself).
 */
export function creditRefundCents(o: { owedCents: number; chargeAmountCents: number; chargeRefundedCents: number }): number {
  const left = Math.max(0, Math.floor(o.chargeAmountCents) - Math.max(0, Math.floor(o.chargeRefundedCents)));
  return Math.max(0, Math.min(Math.floor(o.owedCents), left));
}

const money = (cents: number) => `$${(Math.abs(cents) / 100).toFixed(2)}`;

/** What the customer reads before they confirm the cancel, one sentence per line. */
export function cancelSummary(o: {
  /** Labels of deliveries that will still be made, e.g. ["Wed, Dec 23"]. */
  finalLabels: readonly string[];
  /** Labels of deliveries already locked in and on their way. */
  lockedLabels?: readonly string[];
  /** Meals picked for the final deliveries (0 = the kitchen chooses). */
  pickedMeals: number;
  /** Extra meals beyond the plan on the final deliveries, and what they cost. */
  extrasCents?: number;
  /** A smaller-plan credit that goes back to their card (0 = none). */
  refundCents?: number;
  noun?: { one: string; many: string };
}): string[] {
  const n = o.noun ?? { one: "meal", many: "meals" };
  const list = (labels: readonly string[]) => (labels.length <= 1 ? labels[0] ?? "" : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`);
  const lines: string[] = [];
  if (o.finalLabels.length) {
    const many = o.finalLabels.length > 1;
    lines.push(`Your ${list(o.finalLabels)} ${many ? "deliveries are" : "delivery is"} already paid for, so ${many ? "they" : "it"} will still come. Your plan ends after that.`);
    lines.push(
      o.pickedMeals > 0
        ? `${many ? "They come" : "It comes"} with the ${o.pickedMeals} ${o.pickedMeals === 1 ? n.one : n.many} you have picked. To change them, do it before you cancel.`
        : `You have not picked ${n.many} for it, so the kitchen will choose from ${n.many} you have had before. To choose yourself, pick before you cancel.`,
    );
    if ((o.extrasCents ?? 0) > 0) lines.push(`${money(o.extrasCents!)} for extras in that box is charged now. Nothing else is charged.`);
    else lines.push("Nothing more is charged.");
  } else {
    if (o.lockedLabels?.length) lines.push(`Your ${list(o.lockedLabels)} ${o.lockedLabels.length > 1 ? "deliveries are" : "delivery is"} already locked in and will still come.`);
    lines.push("Your plan ends now and nothing more is charged.");
  }
  if ((o.refundCents ?? 0) > 0) lines.push(`${money(o.refundCents!)} is refunded to your card: your last payment was at your old, bigger plan's price.`);
  return lines;
}
