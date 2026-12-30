// What the kitchen is told when a subscriber changes something that affects
// what it cooks or what it is paid: a plan-size change or a cancellation the
// customer made themselves in their account. Pure wording (tested); the email
// itself is sendOwnerSubscriptionNotice in email.ts.

import { formatCents } from "@/lib/money";
import { mealsCadence } from "@/lib/plan-change";

export type OwnerNotice = { subject: string; heading: string; lines: string[] };

const list = (labels: string[]) => (labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}` : labels[0] ?? "");

export function planChangedNotice(o: {
  customerName: string;
  oldPlan: { name: string; mealsPerWeek: number };
  newPlan: { name: string; mealsPerWeek: number };
  /** Signed difference settled on the next payment for a delivery still open (0 = none). */
  adjustCents: number;
  /** The next delivery, when it is still open for picks (so it goes out at the new size). */
  nextDeliveryLabel: string | null;
  noun?: string;
  /** How often they are delivered and pay: "week" (default) | "2 weeks". */
  everyLabel?: string;
}): OwnerNotice {
  const noun = o.noun ?? "meals";
  const per = mealsCadence(o.everyLabel ?? "week");
  const bigger = o.newPlan.mealsPerWeek > o.oldPlan.mealsPerWeek;
  const lines = [`${o.customerName} moved from ${o.oldPlan.name} (${o.oldPlan.mealsPerWeek} ${noun} ${per}) to ${o.newPlan.name} (${o.newPlan.mealsPerWeek} ${noun} ${per}).`];
  if (o.nextDeliveryLabel) {
    lines.push(`Their ${o.nextDeliveryLabel} delivery is still open, so it goes out at the new size.`);
    if (o.adjustCents > 0) lines.push(`That delivery was already paid at the old price, so ${formatCents(o.adjustCents)} is added to their next payment.`);
    if (o.adjustCents < 0) lines.push(`That delivery was already paid at the old price, so ${formatCents(-o.adjustCents)} comes off their next payment.`);
  } else {
    lines.push("Their next delivery is already locked at the old size. The new size starts with the delivery after it.");
  }
  lines.push("Nothing for you to do.");
  return {
    subject: `${o.customerName} moved to a ${bigger ? "bigger" : "smaller"} plan: ${o.newPlan.name}`,
    heading: `Plan changed to ${o.newPlan.name}`,
    lines,
  };
}

/** What the kitchen is shown before it changes a subscriber's plan itself (dashboard). */
export function ownerPlanChangePreview(o: {
  newPlan: { name: string; mealsPerWeek: number };
  newChargeCents: number;
  everyLabel: string; // "week" | "2 weeks"
  adjustCents: number;
  nextDeliveryLabel: string | null;
  nextDeliveryOpen: boolean;
  /** Meals already picked for the open delivery. */
  pickedNow?: number;
  noun?: string;
}): string[] {
  const noun = o.noun ?? "meals";
  const lines = [`${o.newPlan.name}: ${o.newPlan.mealsPerWeek} ${noun} ${mealsCadence(o.everyLabel)}, ${formatCents(o.newChargeCents)} every ${o.everyLabel}, starting with their next payment.`];
  if (o.nextDeliveryOpen && o.nextDeliveryLabel) {
    if (o.adjustCents > 0) lines.push(`Their ${o.nextDeliveryLabel} delivery is still open and already paid at the old price, so it goes out at the new size and ${formatCents(o.adjustCents)} is added to their next payment.`);
    else if (o.adjustCents < 0) lines.push(`Their ${o.nextDeliveryLabel} delivery is still open and already paid at the old price, so it goes out at the new size and ${formatCents(-o.adjustCents)} comes off their next payment.`);
    else lines.push(`Their ${o.nextDeliveryLabel} delivery moves to the new plan with nothing extra to pay.`);
    if (o.pickedNow != null && o.pickedNow > o.newPlan.mealsPerWeek) {
      const over = o.pickedNow - o.newPlan.mealsPerWeek;
      lines.push(`They have ${o.pickedNow} ${noun} picked and the new plan covers ${o.newPlan.mealsPerWeek}. Unless they take ${over} out, ${over === 1 ? "it is" : "they are"} billed as ${over === 1 ? "an extra" : "extras"}.`);
    }
  } else if (o.nextDeliveryLabel) {
    lines.push(`Their ${o.nextDeliveryLabel} delivery is already locked at the old size. The new plan starts with the delivery after it.`);
  }
  lines.push("They get an email saying you changed their plan and what it does to their payments.");
  return lines;
}

export function canceledNotice(o: {
  customerName: string;
  planName: string;
  /** Deliveries the customer had already paid for (labels like "Wed, Dec 23"). */
  finalLabels: string[];
  /** How many of those were turned into orders at cancel. */
  made: number;
  /** A smaller-plan credit sent back to their card at cancel (0 = none). */
  refundedCents?: number;
}): OwnerNotice {
  const lines = [`${o.customerName} cancelled their ${o.planName} plan from their account. No further plan payments will be taken.`];
  if (o.finalLabels.length && o.made === 0) {
    lines.push(`They had already paid for a delivery (${list(o.finalLabels)}), but the order could not be set up automatically. Please contact them and arrange it.`);
  } else if (o.made > 0) {
    lines.push(`They had already paid for their ${list(o.finalLabels)} ${o.finalLabels.length > 1 ? "deliveries" : "delivery"}, so ${o.finalLabels.length > 1 ? "those still go" : "it still goes"} out. The order${o.made > 1 ? "s are" : " is"} in Orders now.`);
  } else {
    lines.push("No delivery is owed to them.");
  }
  if ((o.refundedCents ?? 0) > 0) {
    lines.push(`${formatCents(o.refundedCents!)} was refunded to their card. They had moved to a smaller plan after paying for their last delivery at the bigger plan's price, and with no next payment to take the difference off, it goes back to them. Like any refund, it comes out of your Stripe balance.`);
  }
  return { subject: `${o.customerName} cancelled their plan`, heading: "Plan cancelled", lines };
}
