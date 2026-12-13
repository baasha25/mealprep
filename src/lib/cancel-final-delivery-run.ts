// A customer cancels their plan — working out what still goes out. Rules in
// cancel-final-delivery.ts. Server only (Prisma + Stripe).

import type Stripe from "stripe";
import { stripe, STRIPE_ENABLED } from "@/lib/stripe";
import { db } from "@/lib/db";
import { currentCycleDeliveries, upcomingDeliveries, nextCutoffAt, DEFAULT_TIMEZONE } from "@/lib/cutoff";
import { deliveryLockAt } from "@/lib/subscriptions";
import { zoneForPostal, zoneDays, kitchenDaysWithZones, type ZoneLike } from "@/lib/zones";
import { enabledDeliveryDays, sanitizePreferredDays } from "@/lib/delivery-days";
import { dueDeliveryDates, extrasForDelivery, beyondPlanCents, parseNoPick } from "@/lib/subscription-orders";
import { picksFromSnapshot, priceDeltaOf } from "@/lib/meal-options";
import { countPaidCycles, countDeliveredCycles, finalDeliveryDates, planCreditPaidByInvoice } from "@/lib/cancel-final-delivery";

export type CancelPlan = {
  /** Deliveries that will still be made (already paid for), soonest first. */
  finalDates: Date[];
  finalLabels: string[];
  /** Deliveries already locked in and still to come (they go out as before). */
  lockedLabels: string[];
  /** Set when the last delivery is on a new cycle (paused plan, or a schedule that fell behind). */
  realignTo: Date | null;
  /** Meals picked for the final deliveries (0 = the kitchen chooses). */
  pickedMeals: number;
  /** Extras and upgrades on the final deliveries, charged on the final invoice. */
  extrasCents: number;
};

type SubRow = {
  id: string;
  businessId: string;
  customerId: string;
  planId: string;
  status: string;
  frequency: string;
  nextDeliveryDate: Date | null;
  preferredDeliveryDays: string[];
  postalCode: string | null;
  stripeSubscriptionId: string | null;
};

/**
 * Plan payments this subscription has really made (see countPaidCycles), less
 * any the kitchen refunded in full. Throws if Stripe can't be reached.
 */
export async function paidCyclesFromStripe(stripeSubscriptionId: string): Promise<number> {
  const s = await stripe.subscriptions.retrieve(stripeSubscriptionId);
  const customerId = typeof s.customer === "string" ? s.customer : s.customer.id;
  const invoices = await stripe.invoices.list({ subscription: stripeSubscriptionId, status: "paid", limit: 100 }).autoPagingToArray({ limit: 400 });
  // Fully refunded plan charges (the owner's "Refund last payment"). Plan
  // invoices are charged as "Subscription creation" / "Subscription update".
  const charges = await stripe.charges.list({ customer: customerId, created: { gte: s.created - 3600 }, limit: 100 }).autoPagingToArray({ limit: 400 });
  const invoiceIds = new Set(invoices.map((i) => i.id));
  const refunded = charges.filter((c) => {
    if (!c.refunded || c.status !== "succeeded") return false;
    const inv = (c as Stripe.Charge & { invoice?: string | { id: string } | null }).invoice;
    const invId = typeof inv === "string" ? inv : inv?.id ?? null;
    return invId ? invoiceIds.has(invId) : /^subscription/i.test(c.description ?? "");
  }).length;
  // A plan invoice paid out of a smaller-plan credit (a credit bigger than the
  // next payment) took no card money but was paid with the customer's own.
  let fromPlanCredit = new Map<string, number>();
  try {
    const txs = await stripe.customers.listBalanceTransactions(customerId, { limit: 100 });
    fromPlanCredit = planCreditPaidByInvoice(
      txs.data.map((t) => ({
        type: t.type,
        kind: t.type === "adjustment" ? t.metadata?.kind ?? null : null,
        amountCents: t.amount,
        endingBalanceCents: t.ending_balance,
        invoiceId: typeof t.invoice === "string" ? t.invoice : t.invoice?.id ?? null,
      })),
    );
  } catch (err) {
    console.error("[cancel] could not read the balance history; counting card payments only:", err);
  }
  return countPaidCycles(
    invoices.map((i) => ({ billingReason: i.billing_reason, amountPaidCents: (i.amount_paid ?? 0) + (i.id ? fromPlanCredit.get(i.id) ?? 0 : 0), totalCents: i.total ?? 0 })),
    refunded,
  );
}

/**
 * What happens to deliveries if this subscription is cancelled now. Reads only;
 * the cancel action carries it out. `noBilling` is a kitchen whose plans aren't
 * billed through Stripe here (the demo sandbox, local development): with no
 * payments to count, the open delivery is treated as paid for.
 */
export async function planCancel(sub: SubRow, opts: { noBilling: boolean; now?: Date }): Promise<CancelPlan> {
  const now = opts.now ?? new Date();
  const empty: CancelPlan = { finalDates: [], finalLabels: [], lockedLabels: [], realignTo: null, pickedMeals: 0, extrasCents: 0 };
  if (!sub.nextDeliveryDate || sub.status === "canceled") return empty;

  const [settings, addr, zoneRows, plan, orders] = await Promise.all([
    db.businessSettings.findUnique({ where: { businessId: sub.businessId }, select: { cutoff: true, timezone: true, deliveryDays: true, subNoPick: true } }),
    db.address.findFirst({ where: { customerId: sub.customerId }, orderBy: { id: "asc" }, select: { postalCode: true } }),
    db.deliveryZone.findMany({ where: { businessId: sub.businessId, active: true } }),
    db.plan.findUnique({ where: { id: sub.planId }, select: { mealsPerWeek: true, perMealPriceCents: true } }),
    db.order.findMany({ where: { subscriptionId: sub.id, deliveryDate: { not: null } }, select: { deliveryDate: true, status: true, extrasCount: true, items: { select: { qty: true } } } }),
  ]);
  const tz = settings?.timezone || DEFAULT_TIMEZONE;
  const rule = settings ? { cutoff: settings.cutoff, timezone: settings.timezone } : null;
  const lockAt = (d: Date) => deliveryLockAt(d, rule);
  const label = (d: Date) => d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" });
  const zones: ZoneLike[] = zoneRows.map((z) => ({ ...z, deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> }));
  const zone = zoneForPostal(sub.postalCode ?? addr?.postalCode, zones);
  const enabled = enabledDeliveryDays(zoneDays(zone, kitchenDaysWithZones((settings?.deliveryDays ?? {}) as Record<string, boolean>, zones)));
  const chosen = sanitizePreferredDays(sub.preferredDeliveryDays, enabled);
  const days = chosen.length ? chosen : enabled;

  // Any order on a date (even a cancelled one) means no new order can be made
  // for it; only standing orders count as delivered.
  const taken = new Set(orders.map((o) => o.deliveryDate!.getTime()));
  const standing = orders.filter((o) => o.status !== "canceled" && o.status !== "refunded");

  const cycle = currentCycleDeliveries(days, sub.nextDeliveryDate, tz);
  // Locked but not yet turned into an order (the hourly run does it): as good
  // as made. Except a date with no picks at a kitchen that skips those: it will
  // never be made, so the payment for it is still owed a delivery.
  let pendingLocked = sub.status === "active" ? dueDeliveryDates({ now, nextDeliveryDate: sub.nextDeliveryDate, chosenDays: days, tz, existing: orders.map((o) => o.deliveryDate!), lockAt }) : [];
  if (pendingLocked.length && parseNoPick(settings?.subNoPick) === "skip") {
    const picked = await db.subscriptionSelection.findMany({ where: { subscriptionId: sub.id, deliveryDate: { in: pendingLocked }, items: { some: { meal: { active: true } } } }, select: { deliveryDate: true } });
    const withPicks = new Set(picked.map((p) => p.deliveryDate.getTime()));
    pendingLocked = pendingLocked.filter((d) => withPicks.has(d.getTime()));
  }
  const pending = new Set(pendingLocked.map((d) => d.getTime()));
  const isOpen = (d: Date) => lockAt(d).getTime() > now.getTime() && !taken.has(d.getTime());
  const openCurrent = cycle.filter(isOpen);
  const missed = cycle.filter((d) => lockAt(d).getTime() <= now.getTime() && !taken.has(d.getTime()) && !pending.has(d.getTime()));

  // The cycle the last delivery belongs to: the current one while it still has
  // an open date; otherwise (paused past its cut-off, or already locked) the
  // next one the customer could still pick for, as on a resume.
  let open = openCurrent;
  let target = cycle;
  let realignTo: Date | null = null;
  const useCurrent = openCurrent.length > 0 && !(sub.status === "paused" && missed.length > 0);
  if (!useCurrent) {
    const anchor = (settings ? nextCutoffAt(settings.cutoff, tz, now) : null) ?? now;
    realignTo = upcomingDeliveries(days, anchor, tz, 1, sub.frequency === "biweekly" ? "biweekly" : "weekly")[0] ?? null;
    target = realignTo ? currentCycleDeliveries(days, realignTo, tz) : [];
    open = target.filter(isOpen);
  }
  const standingTimes = new Set(standing.map((o) => o.deliveryDate!.getTime()));
  const cycleUnderWay = useCurrent && cycle.some((d) => standingTimes.has(d.getTime()) || pending.has(d.getTime()));

  const deliveredCycles = countDeliveredCycles([...standing.map((o) => o.deliveryDate!), ...pendingLocked]);
  let paidCycles = 0;
  if (open.length && !cycleUnderWay) {
    if (opts.noBilling) paidCycles = deliveredCycles + 1;
    else if (sub.stripeSubscriptionId) paidCycles = await paidCyclesFromStripe(sub.stripeSubscriptionId);
  }
  const finalDates = finalDeliveryDates({ paidCycles, deliveredCycles, openDates: open, cycleUnderWay });

  const lockedLabels = [
    ...standing.filter((o) => o.deliveryDate!.getTime() > now.getTime() && ["paid", "in_production", "packed"].includes(o.status)).map((o) => o.deliveryDate!),
    ...pendingLocked,
  ]
    .sort((a, b) => a.getTime() - b.getTime())
    .map(label);
  if (!finalDates.length) return { ...empty, lockedLabels };

  // Picks for the final deliveries. On a re-anchored schedule the picks saved
  // for the old date come along (the cancel moves them, as a resume does).
  const finalTimes = finalDates.map((d) => d.getTime());
  let selections = await db.subscriptionSelection.findMany({ where: { subscriptionId: sub.id, deliveryDate: { in: finalDates } }, include: { items: { select: { qty: true, optionsSnapshot: true } } } });
  if (realignTo && !selections.some((s) => s.deliveryDate.getTime() === realignTo!.getTime())) {
    const carried = await db.subscriptionSelection.findMany({ where: { subscriptionId: sub.id, deliveryDate: sub.nextDeliveryDate }, include: { items: { select: { qty: true, optionsSnapshot: true } } } });
    selections = [...selections, ...carried];
  }
  const lines = selections.flatMap((s) => s.items);
  const pickedMeals = lines.reduce((a, l) => a + l.qty, 0);
  let extrasCents = 0;
  if (pickedMeals > 0 && plan) {
    const earlier = standing.filter((o) => target.some((c) => c.getTime() === o.deliveryDate!.getTime()) && !finalTimes.includes(o.deliveryDate!.getTime()));
    const extrasCount = extrasForDelivery({
      planMeals: plan.mealsPerWeek,
      pickedBefore: earlier.reduce((a, o) => a + o.items.reduce((x, i) => x + i.qty, 0), 0),
      billedBefore: earlier.reduce((a, o) => a + o.extrasCount, 0),
      pickedNow: pickedMeals,
    });
    extrasCents = beyondPlanCents({ extrasCount, perMealPriceCents: plan.perMealPriceCents, items: lines.map((l) => ({ qty: l.qty, deltaCents: priceDeltaOf(picksFromSnapshot(l.optionsSnapshot)) })) }).totalCents;
  }
  return { finalDates, finalLabels: finalDates.map(label), lockedLabels, realignTo, pickedMeals, extrasCents };
}

/**
 * Carry out a customer's cancel: make the deliveries they have already paid
 * for (now, ahead of the cut-off, with the meals they picked), end the plan,
 * and cancel it in Stripe with one final invoice for anything still owed
 * (extras in the last box, a bigger-plan difference); a smaller-plan credit
 * goes back to their card (`refundedCents`). `made` is how many of
 * the planned final deliveries now have an order. `ok: false` means the plan
 * could not be checked and nothing was changed.
 */
export async function cancelForCustomer(sub: SubRow, opts: { noBilling: boolean }): Promise<{ ok: true; plan: CancelPlan; made: number; refundedCents: number } | { ok: false }> {
  const { materializeSubscriptionOrders } = await import("@/lib/subscription-orders-run");
  // Deliveries whose cut-off has passed become orders now, as the hourly run would.
  if (sub.status === "active") {
    await materializeSubscriptionOrders({ subscriptionId: sub.id }).catch((err) => console.error(`[cancel] locking in due deliveries failed for ${sub.id}:`, err));
  }
  let plan: CancelPlan;
  try {
    plan = await planCancel(sub, opts);
  } catch (err) {
    console.error(`[cancel] could not work out the last delivery for ${sub.id}:`, err);
    return { ok: false };
  }

  let made = 0;
  if (plan.finalDates.length) {
    const realigned = plan.realignTo;
    if (realigned && sub.nextDeliveryDate && realigned.getTime() !== sub.nextDeliveryDate.getTime()) {
      // The last delivery is on a later cycle (paused plan): move the schedule
      // and the picks saved for the old date, as a resume does.
      await db.$transaction(async (tx) => {
        await tx.subscription.update({ where: { id: sub.id }, data: { nextDeliveryDate: realigned } });
        const taken = await tx.subscriptionSelection.findUnique({ where: { subscriptionId_deliveryDate: { subscriptionId: sub.id, deliveryDate: realigned } }, select: { id: true } });
        if (!taken) await tx.subscriptionSelection.updateMany({ where: { subscriptionId: sub.id, deliveryDate: sub.nextDeliveryDate! }, data: { deliveryDate: realigned } });
      });
    }
    await materializeSubscriptionOrders({ subscriptionId: sub.id, forceDates: plan.finalDates }).catch((err) => console.error(`[cancel] making the last delivery failed for ${sub.id}:`, err));
    made = await db.order.count({ where: { subscriptionId: sub.id, deliveryDate: { in: plan.finalDates }, status: { notIn: ["canceled", "refunded"] } } });
  }

  await db.subscription.update({ where: { id: sub.id }, data: { status: "canceled" } });
  let refundedCents = 0;
  if (STRIPE_ENABLED && sub.stripeSubscriptionId) {
    const { cancelPlanCollectingExtras } = await import("@/lib/subscription-extras-recovery");
    const done = await cancelPlanCollectingExtras({ subscriptionId: sub.id, stripeSubscriptionId: sub.stripeSubscriptionId, customerCancel: true }).catch((err) => {
      console.error(`[stripe] subscription cancel failed for ${sub.id}:`, err);
      return null;
    });
    refundedCents = done?.refundedCents ?? 0;
  }
  return { ok: true, plan, made, refundedCents };
}
