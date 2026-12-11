// A subscriber changes plan size — pure rules (tested).
//
// Plans are paid a cycle ahead: the payment already taken covers the next
// delivery that is still open for picks. So when a customer moves to a bigger
// or smaller plan and that delivery is still open, it is cooked at the NEW size
// while it was paid at the OLD price, and the difference for that one cycle is
// settled on their next payment (added for a bigger plan, taken off for a
// smaller one). If the next delivery is already locked, it was cooked at the
// old size and the next payment — at the new price — covers the first delivery
// on the new plan, so there is nothing to settle.

export type PlanChange = {
  direction: "bigger" | "smaller" | "same";
  /** Signed, in cents: positive = added to the customer's next payment, negative = taken off it. */
  adjustCents: number;
  /** What each plan payment will be from now on (plan only; delivery is separate). */
  newChargeCents: number;
};

export function planChange(o: { oldChargeCents: number; newChargeCents: number; nextDeliveryOpen: boolean }): PlanChange {
  const oldC = Math.max(0, Math.round(o.oldChargeCents));
  const newC = Math.max(0, Math.round(o.newChargeCents));
  const diff = newC - oldC;
  return {
    direction: diff > 0 ? "bigger" : diff < 0 ? "smaller" : "same",
    adjustCents: o.nextDeliveryOpen ? diff : 0,
    newChargeCents: newC,
  };
}

/**
 * A plan is being cancelled while the difference for a bigger box is still
 * waiting on the customer's balance (it would have ridden the next payment,
 * which now never comes). Collect it on the final invoice if that bigger box
 * was made; forgive it if the plan ended before the box was made. Anything
 * else on the balance (a credit, or a mix with a skip credit) is left alone.
 */
export function planDebitAtCancel(o: { balanceCents: number; onlyPlanChanges: boolean; deliveryMade: boolean }): "collect" | "forgive" | "leave" {
  if (!(o.balanceCents > 0) || !o.onlyPlanChanges) return "leave";
  return o.deliveryMade ? "collect" : "forgive";
}

const money = (cents: number) => `$${(Math.abs(cents) / 100).toFixed(2)}`;

/** The short explanation shown before the customer confirms, one sentence per line. */
export function planChangeSummary(o: {
  change: PlanChange;
  newPlanName: string;
  /** Meals a week the new plan covers. */
  newMeals: number;
  everyLabel: string; // "week" | "2 weeks"
  nextDeliveryLabel: string | null; // "Wed, Dec 23"
  nextDeliveryOpen: boolean;
  noun?: { one: string; many: string };
  /** Meals already picked for the open delivery. */
  pickedNow?: number;
}): string[] {
  const n = o.noun ?? { one: "meal", many: "meals" };
  const lines = [`${o.newPlanName}: ${o.newMeals} ${o.newMeals === 1 ? n.one : n.many} a week, ${money(o.change.newChargeCents)} every ${o.everyLabel}, starting with your next payment.`];
  if (o.nextDeliveryOpen && o.nextDeliveryLabel) {
    if (o.change.adjustCents > 0) {
      lines.push(`Your ${o.nextDeliveryLabel} delivery is already paid at your current plan's price, so ${money(o.change.adjustCents)} for the bigger box is added to your next payment.`);
    } else if (o.change.adjustCents < 0) {
      lines.push(`Your ${o.nextDeliveryLabel} delivery is already paid at your current plan's price, so ${money(o.change.adjustCents)} comes off your next payment.`);
    } else {
      lines.push(`Your ${o.nextDeliveryLabel} delivery moves to the new plan with nothing extra to pay.`);
    }
  } else if (o.nextDeliveryLabel) {
    lines.push(`Your ${o.nextDeliveryLabel} delivery is already locked on your current plan. The new plan starts with the delivery after it.`);
  }
  if (o.nextDeliveryOpen && o.pickedNow != null && o.pickedNow > o.newMeals) {
    const over = o.pickedNow - o.newMeals;
    lines.push(`You have ${o.pickedNow} ${n.many} picked. The new plan covers ${o.newMeals}, so take ${over} out or ${over === 1 ? "it is" : "they are"} billed as ${over === 1 ? "an extra" : "extras"}.`);
  }
  return lines;
}
