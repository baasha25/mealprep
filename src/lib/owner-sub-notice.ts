// What the kitchen is told when a subscriber changes something that affects
// what it cooks or what it is paid: a plan-size change or a cancellation the
// customer made themselves in their account. Pure wording (tested); the email
// itself is sendOwnerSubscriptionNotice in email.ts.

import { formatCents } from "@/lib/money";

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
}): OwnerNotice {
  const noun = o.noun ?? "meals";
  const bigger = o.newPlan.mealsPerWeek > o.oldPlan.mealsPerWeek;
  const lines = [`${o.customerName} moved from ${o.oldPlan.name} (${o.oldPlan.mealsPerWeek} ${noun} a week) to ${o.newPlan.name} (${o.newPlan.mealsPerWeek} ${noun} a week).`];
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

export function canceledNotice(o: {
  customerName: string;
  planName: string;
  /** Deliveries the customer had already paid for (labels like "Wed, Dec 23"). */
  finalLabels: string[];
  /** How many of those were turned into orders at cancel. */
  made: number;
}): OwnerNotice {
  const lines = [`${o.customerName} cancelled their ${o.planName} plan from their account. No further plan payments will be taken.`];
  if (o.finalLabels.length && o.made === 0) {
    lines.push(`They had already paid for a delivery (${list(o.finalLabels)}), but the order could not be set up automatically. Please contact them and arrange it.`);
  } else if (o.made > 0) {
    lines.push(`They had already paid for their ${list(o.finalLabels)} ${o.finalLabels.length > 1 ? "deliveries" : "delivery"}, so ${o.finalLabels.length > 1 ? "those still go" : "it still goes"} out. The order${o.made > 1 ? "s are" : " is"} in Orders now.`);
  } else {
    lines.push("No delivery is owed to them.");
  }
  return { subject: `${o.customerName} cancelled their plan`, heading: "Plan cancelled", lines };
}
