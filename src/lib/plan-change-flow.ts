// Changing a subscriber's plan size: the one flow behind both the customer's
// own "Change plan" (account) and the kitchen's (dashboard Subscriptions).
// The rules and the money maths live in plan-change.ts (pure) and
// plan-change-run.ts (Stripe); this file works out the context once, for the
// preview and for the change itself, and applies it.
//
// Not a "use server" file on purpose: these functions take a subscription the
// caller has already checked belongs to them (the customer's own, or one of the
// kitchen's), so they must never be reachable as server actions.

import { db } from "@/lib/db";
import { STRIPE_ENABLED } from "@/lib/stripe";
import { currentCycleDeliveries, DEFAULT_TIMEZONE } from "@/lib/cutoff";
import { enabledDeliveryDays, sanitizePreferredDays } from "@/lib/delivery-days";
import { kitchenDaysWithZones, type ZoneLike } from "@/lib/zones";
import { deliveryLockAt, scheduleIsStale } from "@/lib/subscriptions";
import { subscriptionWeeklyCharge } from "@/lib/subscription-orders";
import { planChange, planChangeSummary } from "@/lib/plan-change";
import { stripePlanLine, applyStripePlanChange, balanceIsOnlyPlanChanges, type StripePlanLine } from "@/lib/plan-change-run";
import { nounsFor } from "@/lib/nouns";

type SubLike = {
  id: string;
  businessId: string;
  customerId: string;
  planId: string;
  status: string;
  frequency: string;
  nextDeliveryDate: Date | null;
  preferredDeliveryDays: string[];
  stripeSubscriptionId: string | null;
  stripeFeeItemId: string | null;
};

/** Who is asking: it only changes how a refusal is worded. */
export type PlanChangeBy = "customer" | "kitchen";

// The delivery dates a subscriber can currently edit (this cycle), computed from
// their chosen days + the kitchen's timezone. Falls back to the primary date.
export async function editableDeliveryDates(sub: { businessId: string; nextDeliveryDate: Date | null; preferredDeliveryDays: string[] }): Promise<Date[]> {
  if (!sub.nextDeliveryDate) return [];
  const [settings, zoneRows] = await Promise.all([
    db.businessSettings.findUnique({ where: { businessId: sub.businessId } }),
    db.deliveryZone.findMany({ where: { businessId: sub.businessId, active: true } }),
  ]);
  const tz = settings?.timezone || DEFAULT_TIMEZONE;
  const zones: ZoneLike[] = zoneRows.map((z) => ({ ...z, deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> }));
  const enabled = enabledDeliveryDays(kitchenDaysWithZones((settings?.deliveryDays ?? {}) as Record<string, boolean>, zones));
  const chosen = sanitizePreferredDays(sub.preferredDeliveryDays, enabled);
  return currentCycleDeliveries(chosen, sub.nextDeliveryDate, tz);
}

/** Everything a plan change needs, worked out once for both the preview and the change itself. */
export async function planChangeContextFor(sub: SubLike, planId: string, by: PlanChangeBy) {
  const say = (customer: string, kitchen: string) => ({ ok: false as const, message: by === "customer" ? customer : kitchen });
  if (sub.status === "canceled") return say("This subscription is canceled.", "This plan is cancelled.");
  if (sub.status !== "active") return say("Resume your plan first, then change it.", "This plan is paused. The customer resumes it first, then it can be changed.");
  if (sub.planId === planId) return say("You're already on this plan.", "They are already on this plan.");

  const [oldPlan, newPlan, business, settings] = await Promise.all([
    db.plan.findUnique({ where: { id: sub.planId } }),
    db.plan.findFirst({ where: { id: planId, businessId: sub.businessId, active: true } }),
    db.business.findUnique({ where: { id: sub.businessId }, select: { name: true } }),
    db.businessSettings.findUnique({ where: { businessId: sub.businessId }, select: { cutoff: true, timezone: true, itemNoun: true } }),
  ]);
  if (!oldPlan || !newPlan || !business) return { ok: false as const, message: "That plan isn't available." };

  const intervalCount: 1 | 2 = sub.frequency === "biweekly" ? 2 : 1;
  const charge = (p: { mealsPerWeek: number; perMealPriceCents: number }) => subscriptionWeeklyCharge({ mealsPerWeek: p.mealsPerWeek, perMealPriceCents: p.perMealPriceCents, deliveryFeeCents: 0, intervalCount }).planCents;

  // What the customer pays today comes from Stripe (the source of truth for a
  // plan whose price was changed after they joined); our own table otherwise.
  let line: StripePlanLine | null = null;
  if (STRIPE_ENABLED && sub.stripeSubscriptionId) {
    try {
      line = await stripePlanLine(sub.stripeSubscriptionId, sub.stripeFeeItemId);
    } catch (err) {
      console.error("[plan-change] Stripe lookup failed:", err);
      return { ok: false as const, message: "We couldn't reach billing just now. Please try again." };
    }
    if (!line) return say("We couldn't find your plan in billing. Please contact the kitchen.", "We couldn't find this plan in billing. Contact PrepFlow support.");
    // A skip credit still waiting on the next payment was worked out at the old
    // price, so a plan change on top of it would bill the wrong amount. An
    // earlier plan change is fine: those add up correctly (A to B, then B to C,
    // settles C minus A), so a customer can change their mind straight away.
    if (line.balanceCents !== 0) {
      const onlyPlanChanges = await balanceIsOnlyPlanChanges(line.customerId, line.balanceCents).catch(() => false);
      if (!onlyPlanChanges)
        return say(
          "Your next payment already has a credit on it. You can change plan as soon as that payment has gone through.",
          "Their next payment already has a credit on it (a skipped week). The plan can be changed as soon as that payment has gone through.",
        );
    }
  }

  const rule = settings ? { cutoff: settings.cutoff, timezone: settings.timezone } : null;
  const tz = settings?.timezone || DEFAULT_TIMEZONE;
  const now = new Date();
  const nextDeliveryOpen = Boolean(sub.nextDeliveryDate) && !scheduleIsStale(now, sub.nextDeliveryDate, (d) => deliveryLockAt(d, rule));

  // Two moments when the change would land on a half-made order, so it waits:
  // a two-day subscriber with one delivery locked and the other still open, and
  // the short gap between a cut-off passing and the kitchen's order being made.
  const cycleDates = await editableDeliveryDates(sub);
  const lockedDates = cycleDates.filter((d) => deliveryLockAt(d, rule).getTime() <= now.getTime());
  if (lockedDates.length > 0) {
    const fmt = (d: Date) => d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" });
    if (lockedDates.length < cycleDates.length) {
      const last = cycleDates[cycleDates.length - 1];
      return say(
        `Part of this week's order is already locked in. You can change plan once your ${fmt(last)} delivery is locked too.`,
        `Part of this week's order is already locked in. The plan can be changed once their ${fmt(last)} delivery is locked too.`,
      );
    }
    const made = await db.order.count({ where: { subscriptionId: sub.id, deliveryDate: { in: lockedDates } } });
    if (made < lockedDates.length) return say("Your next delivery is being locked in right now. Please try again in an hour.", "Their next delivery is being locked in right now. Please try again in an hour.");
  }
  const change = planChange({ oldChargeCents: line ? line.unitAmountCents : charge(oldPlan), newChargeCents: charge(newPlan), nextDeliveryOpen });
  const nextDeliveryLabel = sub.nextDeliveryDate ? sub.nextDeliveryDate.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }) : null;

  // Meals already picked for the delivery (or deliveries) still open this cycle.
  let pickedNow = 0;
  if (nextDeliveryOpen) {
    const picks = await db.subscriptionSelectionItem.aggregate({ where: { selection: { subscriptionId: sub.id, deliveryDate: { in: cycleDates } } }, _sum: { qty: true } });
    pickedNow = picks._sum.qty ?? 0;
  }
  const nouns = nounsFor(settings?.itemNoun);
  const everyLabel = intervalCount === 2 ? "2 weeks" : "week";
  // Customer-worded summary ("your next payment"), shown on their screen before they confirm.
  const summary = { change, newPlanName: newPlan.name, newMeals: newPlan.mealsPerWeek, everyLabel, nextDeliveryLabel, nextDeliveryOpen, noun: nouns, pickedNow };
  const lines = planChangeSummary(summary);
  // The same, worded for an email sent after the change is made.
  const linesDone = planChangeSummary({ ...summary, done: true });
  return { ok: true as const, sub, oldPlan, newPlan, business, line, change, intervalCount, everyLabel, nextDeliveryLabel, nextDeliveryOpen, pickedNow, noun: nouns.many, lines, linesDone };
}

export type PlanChangeContext = Extract<Awaited<ReturnType<typeof planChangeContextFor>>, { ok: true }>;

/** Apply a plan change worked out by planChangeContextFor. Changes nothing when it fails. */
export async function applyPlanChange(ctx: PlanChangeContext, by: PlanChangeBy): Promise<{ ok: true } | { ok: false; message: string }> {
  const { sub, oldPlan, newPlan, business, line, change, intervalCount, nextDeliveryLabel } = ctx;

  // Claim the change in our own table first: only one request can move the plan
  // off the old one, so a double tap can never adjust the payment twice.
  const claimed = await db.subscription.updateMany({ where: { id: sub.id, planId: oldPlan.id, status: "active" }, data: { planId: newPlan.id } });
  if (claimed.count === 0) return { ok: false, message: by === "customer" ? "Your plan was just changed. Refresh to see it." : "This plan was just changed. Refresh to see it." };

  if (line && sub.stripeSubscriptionId) {
    try {
      await applyStripePlanChange({
        stripeSubscriptionId: sub.stripeSubscriptionId,
        line,
        planId: newPlan.id,
        productName: `${business.name} — ${newPlan.name}`,
        newChargeCents: change.newChargeCents,
        intervalCount,
        adjustCents: change.adjustCents,
        adjustDescription: `Plan change: ${oldPlan.name} to ${newPlan.name}${nextDeliveryLabel ? ` · ${nextDeliveryLabel} delivery` : ""}`,
        subscriptionId: sub.id,
      });
    } catch (err) {
      console.error(`[plan-change] Stripe update failed for ${sub.id}:`, err);
      await db.subscription.updateMany({ where: { id: sub.id, planId: newPlan.id }, data: { planId: oldPlan.id } });
      return { ok: false, message: by === "customer" ? "We couldn't change your plan just now. Nothing was changed. Please try again." : "We couldn't change the plan just now. Nothing was changed. Please try again." };
    }
  }
  return { ok: true };
}
