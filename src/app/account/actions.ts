"use server";

import { mealOnDay, weekdayAbbr, describeMealDays } from "@/lib/menu-days";
import { z } from "zod";
import { resolveSelections } from "@/lib/meal-options";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { zoneForPostal, zoneDays, kitchenDaysWithZones, type ZoneLike } from "@/lib/zones";
import { rezoneCustomerSubscriptions } from "@/lib/subscription-zone";
import { stripe, STRIPE_ENABLED } from "@/lib/stripe";
import { getCustomerContext } from "@/lib/customer-auth";
import { advanceDeliveryDate, canModifyNextDelivery, canPause, canResume, deliveryLockAt, scheduleIsStale, type CutoffRule } from "@/lib/subscriptions";
import { creditSkippedCycle } from "@/lib/subscription-skip-credit";
import { recoverLostExtras } from "@/lib/subscription-extras-recovery";
import { formatCents } from "@/lib/money";
import { subscriptionWeeklyCharge } from "@/lib/subscription-orders";
import { planChange, planChangeSummary } from "@/lib/plan-change";
import { stripePlanLine, applyStripePlanChange, balanceIsOnlyPlanChanges, type StripePlanLine } from "@/lib/plan-change-run";
import { nounsFor } from "@/lib/nouns";
import { cancelSummary } from "@/lib/cancel-final-delivery";
import { planChangedNotice, canceledNotice } from "@/lib/owner-sub-notice";
import { sendOwnerSubscriptionNotice } from "@/lib/email";
import { planCancel, cancelForCustomer } from "@/lib/cancel-final-delivery-run";
import {
  currentCycleDeliveries,
  upcomingDeliveries,
  nextCutoffAt,
  dayBeforeWeekOf,
  DEFAULT_TIMEZONE,
} from "@/lib/cutoff";
import { enabledDeliveryDays, sanitizePreferredDays } from "@/lib/delivery-days";

/** Best-effort sync of a subscription state change to Stripe (never throws). */
async function syncStripe(
  stripeSubscriptionId: string | null,
  action: "pause" | "resume",
  subscriptionId?: string,
): Promise<void> {
  if (!STRIPE_ENABLED || !stripeSubscriptionId) return;
  try {
    if (action === "pause") {
      await stripe.subscriptions.update(stripeSubscriptionId, {
        pause_collection: { behavior: "void" },
      });
    } else {
      await stripe.subscriptions.update(stripeSubscriptionId, { pause_collection: null });
      // Extras that were owed when the plan was paused went down with a voided
      // invoice: put them back so they ride the first payment after the pause.
      if (subscriptionId) await recoverLostExtras(subscriptionId);
    }
  } catch (err) {
    console.error(`[stripe] subscription ${action} failed:`, err);
  }
}

export type SubActionResult = { ok: boolean; message: string };

/** The kitchen's cut-off rule (picks lock at the last weekly cut-off before a delivery). */
async function cutoffRuleFor(businessId: string): Promise<CutoffRule | null> {
  const s = await db.businessSettings.findUnique({ where: { businessId }, select: { cutoff: true, timezone: true } });
  return s ? { cutoff: s.cutoff, timezone: s.timezone } : null;
}

// Load a subscription and confirm it belongs to the current customer.
async function loadOwnedSubscription(subscriptionId: string) {
  const ctx = await getCustomerContext();
  if (!ctx) return null;
  const sub = await db.subscription.findFirst({
    where: { id: subscriptionId, customerId: ctx.customer.id },
  });
  return sub ? { sub, customer: ctx.customer } : null;
}

export async function pauseSubscription(subscriptionId: string): Promise<SubActionResult> {
  const owned = await loadOwnedSubscription(subscriptionId);
  if (!owned) return { ok: false, message: "Subscription not found." };
  if (!canPause(owned.sub.status as "active" | "paused" | "canceled"))
    return { ok: false, message: "This subscription can't be paused." };

  await db.subscription.update({ where: { id: subscriptionId }, data: { status: "paused" } });
  await syncStripe(owned.sub.stripeSubscriptionId, "pause");
  revalidatePath("/store/[slug]/account", "page");
  return { ok: true, message: "Subscription paused." };
}

export async function resumeSubscription(subscriptionId: string): Promise<SubActionResult> {
  const owned = await loadOwnedSubscription(subscriptionId);
  if (!owned) return { ok: false, message: "Subscription not found." };
  if (!canResume(owned.sub.status as "active" | "paused" | "canceled"))
    return { ok: false, message: "This subscription isn't paused." };

  // While paused the calendar moved on but the schedule didn't. If the next
  // delivery's cut-off has already passed, re-anchor to the soonest delivery the
  // customer can still pick for (as at sign-up) and bring their picks along.
  const { sub } = owned;
  const realigned = await soonestOpenDelivery(sub);
  await db.$transaction(async (tx) => {
    await tx.subscription.update({ where: { id: subscriptionId }, data: { status: "active", ...(realigned ? { nextDeliveryDate: realigned } : {}) } });
    if (realigned && sub.nextDeliveryDate && realigned.getTime() !== sub.nextDeliveryDate.getTime()) {
      const taken = await tx.subscriptionSelection.findUnique({ where: { subscriptionId_deliveryDate: { subscriptionId, deliveryDate: realigned } }, select: { id: true } });
      if (!taken) await tx.subscriptionSelection.updateMany({ where: { subscriptionId, deliveryDate: sub.nextDeliveryDate }, data: { deliveryDate: realigned } });
    }
  });
  await syncStripe(sub.stripeSubscriptionId, "resume", subscriptionId);
  revalidatePath("/store/[slug]/account", "page");
  return { ok: true, message: "Subscription resumed." };
}

/**
 * For a subscription whose next delivery is already locked or behind us: the
 * soonest delivery on its chosen days after the kitchen's next cut-off. Null
 * when the current date is still open (nothing to fix).
 */
async function soonestOpenDelivery(sub: { businessId: string; customerId: string; nextDeliveryDate: Date | null; preferredDeliveryDays: string[]; postalCode: string | null; frequency: string }): Promise<Date | null> {
  const [settings, addr, zoneRows] = await Promise.all([
    db.businessSettings.findUnique({ where: { businessId: sub.businessId }, select: { cutoff: true, timezone: true, deliveryDays: true } }),
    db.address.findFirst({ where: { customerId: sub.customerId }, orderBy: { id: "asc" }, select: { postalCode: true } }),
    db.deliveryZone.findMany({ where: { businessId: sub.businessId, active: true } }),
  ]);
  const rule = settings ? { cutoff: settings.cutoff, timezone: settings.timezone } : null;
  const now = new Date();
  if (!scheduleIsStale(now, sub.nextDeliveryDate, (d) => deliveryLockAt(d, rule))) return null;
  const tz = settings?.timezone || DEFAULT_TIMEZONE;
  const zones: ZoneLike[] = zoneRows.map((z) => ({ ...z, deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> }));
  const zone = zoneForPostal(sub.postalCode ?? addr?.postalCode, zones);
  const enabled = enabledDeliveryDays(zoneDays(zone, kitchenDaysWithZones((settings?.deliveryDays ?? {}) as Record<string, boolean>, zones)));
  const chosen = sanitizePreferredDays(sub.preferredDeliveryDays, enabled);
  const days = chosen.length ? chosen : enabled;
  const anchor = (settings ? nextCutoffAt(settings.cutoff, tz, now) : null) ?? now;
  return upcomingDeliveries(days, anchor, tz, 1, sub.frequency === "biweekly" ? "biweekly" : "weekly")[0] ?? null;
}

/** Kitchens whose plans aren't billed through Stripe here (the demo sandbox, local development). */
async function plansNotBilled(businessId: string): Promise<boolean> {
  if (!STRIPE_ENABLED) return true;
  const b = await db.business.findUnique({ where: { id: businessId }, select: { isDemo: true } });
  return Boolean(b?.isDemo);
}

const CANCEL_CHECK_FAILED = "We couldn't check your plan just now. Nothing was changed. Please try again.";

export type CancelPreview = { ok: true; lines: string[] } | { ok: false; message: string };

/** What cancelling now would do: which paid-for delivery still comes, and what is charged. Changes nothing. */
export async function previewCancel(subscriptionId: string): Promise<CancelPreview> {
  const owned = await loadOwnedSubscription(subscriptionId);
  if (!owned) return { ok: false, message: "Subscription not found." };
  const { sub } = owned;
  if (sub.status === "canceled") return { ok: false, message: "This subscription is already canceled." };
  try {
    const [plan, settings] = await Promise.all([
      planCancel(sub, { noBilling: await plansNotBilled(sub.businessId) }),
      db.businessSettings.findUnique({ where: { businessId: sub.businessId }, select: { itemNoun: true } }),
    ]);
    return { ok: true, lines: cancelSummary({ finalLabels: plan.finalLabels, lockedLabels: plan.lockedLabels, pickedMeals: plan.pickedMeals, extrasCents: plan.extrasCents, noun: nounsFor(settings?.itemNoun) }) };
  } catch (err) {
    console.error(`[cancel] preview failed for ${subscriptionId}:`, err);
    return { ok: false, message: CANCEL_CHECK_FAILED };
  }
}

/**
 * Cancel the plan. A delivery the customer has already paid for is still made
 * (now, ahead of its cut-off, with the meals they picked) and the plan ends
 * after it; nothing more is charged except extras in that last box.
 */
export async function cancelSubscription(subscriptionId: string): Promise<SubActionResult> {
  const owned = await loadOwnedSubscription(subscriptionId);
  if (!owned) return { ok: false, message: "Subscription not found." };
  const { sub } = owned;
  if (sub.status === "canceled")
    return { ok: false, message: "This subscription is already canceled." };

  const done = await cancelForCustomer(sub, { noBilling: await plansNotBilled(sub.businessId) });
  if (!done.ok) return { ok: false, message: CANCEL_CHECK_FAILED };
  const { plan, made } = done;
  revalidatePath("/store/[slug]/account", "page");

  // Tell the kitchen: a customer cancelling is something it should hear about
  // the same day, and a paid-for last delivery lands in its Orders.
  const planRow = await db.plan.findUnique({ where: { id: sub.planId }, select: { name: true } });
  await sendOwnerSubscriptionNotice({
    businessId: sub.businessId,
    customerName: owned.customer.name,
    customerEmail: owned.customer.email,
    ...canceledNotice({ customerName: owned.customer.name, planName: planRow?.name ?? "meal", finalLabels: plan.finalLabels, made }),
  });

  if (plan.finalDates.length && made === 0) {
    console.error(`[cancel] ${subscriptionId}: a paid-for delivery could not be made (${plan.finalLabels.join(", ")})`);
    return { ok: true, message: "Your plan is cancelled. We couldn't set up your paid-for delivery automatically, so please contact the kitchen about it." };
  }
  if (made > 0) {
    const labels = plan.finalLabels.length > 1 ? `${plan.finalLabels.slice(0, -1).join(", ")} and ${plan.finalLabels[plan.finalLabels.length - 1]}` : plan.finalLabels[0];
    return { ok: true, message: `Your plan is cancelled. Your ${labels} ${plan.finalLabels.length > 1 ? "deliveries" : "delivery"} will still come.` };
  }
  return { ok: true, message: "Your subscription has been canceled." };
}

export async function skipNextDelivery(subscriptionId: string): Promise<SubActionResult> {
  const owned = await loadOwnedSubscription(subscriptionId);
  if (!owned) return { ok: false, message: "Subscription not found." };
  const { sub } = owned;

  if (
    !canModifyNextDelivery(
      sub.status as "active" | "paused" | "canceled",
      new Date(),
      sub.nextDeliveryDate,
      await cutoffRuleFor(sub.businessId),
    )
  ) {
    return { ok: false, message: "Past the cut-off — this delivery is locked." };
  }

  const current = sub.nextDeliveryDate!;
  const next = advanceDeliveryDate(current, sub.frequency as "weekly" | "biweekly");

  // A skipped delivery is a skipped payment: credit one billing period before
  // touching the schedule. If Stripe can't take the credit, nothing changes, so
  // a customer is never skipped and still charged.
  const credit = await creditSkippedCycle({ subscriptionId, stripeSubscriptionId: sub.stripeSubscriptionId, deliveryDate: current });
  if (!credit.ok) return { ok: false, message: "We couldn't skip this delivery just now. Nothing was changed. Please try again." };

  // Advance the cycle and carry the meal selection forward to the new date.
  await db.$transaction([
    db.subscription.update({ where: { id: subscriptionId }, data: { nextDeliveryDate: next } }),
    db.subscriptionSelection.updateMany({
      where: { subscriptionId, deliveryDate: current },
      data: { deliveryDate: next },
    }),
  ]);

  revalidatePath("/store/[slug]/account", "page");
  return { ok: true, message: credit.cents > 0 ? `Next delivery skipped. ${formatCents(credit.cents)} comes off your next payment.` : "Next delivery skipped." };
}

const UpdateSelectionInput = z.object({
  subscriptionId: z.string().min(1),
  // Which delivery in the current cycle this selection is for. Omitted = the
  // soonest (single-day subscribers). Multi-day subscribers split their plan by
  // sending one call per delivery date.
  deliveryDate: z.string().datetime().optional(),
  items: z.array(z.object({ mealId: z.string().min(1), qty: z.number().int().min(1).max(99), optionIds: z.array(z.string().min(1)).max(20).optional() })).max(50),
});

// The delivery dates a subscriber can currently edit (this cycle), computed from
// their chosen days + the kitchen's timezone. Falls back to the primary date.
async function editableDeliveryDates(sub: {
  businessId: string;
  nextDeliveryDate: Date | null;
  preferredDeliveryDays: string[];
}): Promise<Date[]> {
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

export async function updateSelection(input: {
  subscriptionId: string;
  deliveryDate?: string;
  items: { mealId: string; qty: number }[];
}): Promise<SubActionResult> {
  const parsed = UpdateSelectionInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid selection." };

  const owned = await loadOwnedSubscription(parsed.data.subscriptionId);
  if (!owned) return { ok: false, message: "Subscription not found." };
  const { sub, customer } = owned;

  if (
    !canModifyNextDelivery(
      sub.status as "active" | "paused" | "canceled",
      new Date(),
      sub.nextDeliveryDate,
      await cutoffRuleFor(sub.businessId),
    )
  ) {
    return { ok: false, message: "Past the cut-off — this delivery is locked." };
  }

  // Only allow meals that are active for this business (tenant guard).
  const mealIds = parsed.data.items.map((i) => i.mealId);
  const validMeals = await db.meal.findMany({
    where: { id: { in: mealIds }, businessId: customer.businessId, active: true },
    select: {
      id: true,
      name: true,
      deliveryDays: true,
      optionGroups: { orderBy: { sortOrder: "asc" }, select: { id: true, name: true, minSelect: true, maxSelect: true, options: { where: { active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, priceDeltaCents: true, isDefault: true } } } },
    },
  });
  const mealMap = new Map(validMeals.map((m) => [m.id, m]));
  // Build-your-own: resolve options (defaults when the box editor doesn't send any).
  const items: { mealId: string; qty: number; optionsSnapshot?: object[]; optionsKey: string | null }[] = [];
  for (const i of parsed.data.items) {
    const meal = mealMap.get(i.mealId);
    if (!meal) continue;
    const r = resolveSelections(meal.optionGroups, i.optionIds);
    if (!r.ok) return { ok: false, message: r.message };
    items.push({ mealId: i.mealId, qty: i.qty, optionsSnapshot: r.picks.length ? r.picks : undefined, optionsKey: r.optionsKey || null });
  }
  if (items.length === 0) return { ok: false, message: "Pick at least one meal." };

  // Resolve which delivery date this selection targets, guarding it to a date the
  // subscriber can actually edit this cycle (so nothing writes to an arbitrary date).
  let deliveryDate = sub.nextDeliveryDate!;
  if (parsed.data.deliveryDate) {
    const target = new Date(parsed.data.deliveryDate).getTime();
    const allowed = await editableDeliveryDates(sub);
    const match = allowed.find((d) => d.getTime() === target);
    if (!match) return { ok: false, message: "That delivery date isn't available to edit." };
    deliveryDate = match;
  }

  // Menus by delivery day: a meal can only be picked for a day whose menu it is on.
  const tagged = items.map((i) => mealMap.get(i.mealId)).filter((m) => m && m.deliveryDays.length > 0);
  if (tagged.length) {
    const st = await db.businessSettings.findUnique({ where: { businessId: customer.businessId }, select: { timezone: true } });
    const day = weekdayAbbr(deliveryDate, st?.timezone || DEFAULT_TIMEZONE);
    const off = tagged.find((m) => !mealOnDay(m!.deliveryDays, day));
    if (off) return { ok: false, message: `${off.name} is only on the ${describeMealDays(off.deliveryDays)} menu.` };
  }

  // Replace the selection's items for the upcoming delivery.
  await db.$transaction(async (tx) => {
    const selection = await tx.subscriptionSelection.upsert({
      where: { subscriptionId_deliveryDate: { subscriptionId: sub.id, deliveryDate } },
      create: { subscriptionId: sub.id, deliveryDate },
      update: {},
    });
    await tx.subscriptionSelectionItem.deleteMany({ where: { selectionId: selection.id } });
    await tx.subscriptionSelectionItem.createMany({
      data: items.map((i) => ({ selectionId: selection.id, mealId: i.mealId, qty: i.qty, optionsSnapshot: i.optionsSnapshot, optionsKey: i.optionsKey })),
    });
  });

  revalidatePath("/store/[slug]/account", "page");
  return { ok: true, message: "Meals updated for your next delivery." };
}

const UpdateDeliveryDaysInput = z.object({
  subscriptionId: z.string().min(1),
  days: z.array(z.string()).min(1).max(7),
});

/**
 * Change which weekday(s) a subscription is delivered on. Days are constrained
 * to what the kitchen actually delivers; the next delivery date is realigned to
 * the soonest chosen day, and the current meal selection is carried over so the
 * customer doesn't lose their picks.
 */
export async function updateDeliveryDays(input: {
  subscriptionId: string;
  days: string[];
}): Promise<SubActionResult> {
  const parsed = UpdateDeliveryDaysInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Pick at least one delivery day." };

  const owned = await loadOwnedSubscription(parsed.data.subscriptionId);
  if (!owned) return { ok: false, message: "Subscription not found." };
  const { sub } = owned;
  if (sub.status === "canceled") return { ok: false, message: "This subscription is canceled." };

  const settings = await db.businessSettings.findUnique({ where: { businessId: sub.businessId } });
  const tz = settings?.timezone || DEFAULT_TIMEZONE;
  // The customer's zone (from their saved postal code) narrows the days on offer.
  const [addr, zoneRows] = await Promise.all([
    db.address.findFirst({ where: { customerId: sub.customerId }, orderBy: { id: "asc" }, select: { postalCode: true } }),
    db.deliveryZone.findMany({ where: { businessId: sub.businessId, active: true } }),
  ]);
  const zones: ZoneLike[] = zoneRows.map((z) => ({ ...z, deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> }));
  const zone: ZoneLike | null = zoneForPostal(sub.postalCode ?? addr?.postalCode, zones);
  const enabled = enabledDeliveryDays(zoneDays(zone, kitchenDaysWithZones((settings?.deliveryDays ?? {}) as Record<string, boolean>, zones)));
  const chosen = sanitizePreferredDays(parsed.data.days, enabled);
  if (chosen.length === 0) {
    return { ok: false, message: zone ? `Your area (${zone.name}) is delivered on other days — pick from those.` : "Those days aren't available for this kitchen." };
  }

  // Realign the next delivery to the soonest chosen day, after the next cut-off.
  // ...but never earlier than the week of the current next delivery: a customer
  // who skipped ahead (and was credited for it) stays skipped when they change day.
  const oldDate = sub.nextDeliveryDate;
  const cutoffAnchor = (settings ? nextCutoffAt(settings.cutoff, tz) : null) ?? new Date();
  const weekFloor = oldDate ? dayBeforeWeekOf(oldDate, tz) : null;
  const anchor = weekFloor && weekFloor.getTime() > cutoffAnchor.getTime() ? weekFloor : cutoffAnchor;
  const soonest = upcomingDeliveries(chosen, anchor, tz, 1, sub.frequency as "weekly" | "biweekly")[0];
  const newDate = soonest ?? oldDate;

  await db.$transaction(async (tx) => {
    await tx.subscription.update({
      where: { id: sub.id },
      data: { preferredDeliveryDays: chosen, nextDeliveryDate: newDate },
    });
    // Carry the current meal picks forward to the new soonest date (if it moved
    // and the target date is free — the [subscriptionId, deliveryDate] pair is
    // unique, so never collide with an existing selection there).
    if (oldDate && newDate && oldDate.getTime() !== newDate.getTime()) {
      const taken = await tx.subscriptionSelection.findUnique({
        where: { subscriptionId_deliveryDate: { subscriptionId: sub.id, deliveryDate: newDate } },
        select: { id: true },
      });
      if (!taken) {
        await tx.subscriptionSelection.updateMany({
          where: { subscriptionId: sub.id, deliveryDate: oldDate },
          data: { deliveryDate: newDate },
        });
      }
    }
  });

  revalidatePath("/store/[slug]/account", "page");
  return { ok: true, message: "Delivery days updated." };
}

const AddressInput = z.object({
  line1: z.string().trim().min(1, "Street address is required").max(200),
  city: z.string().trim().max(80).optional().default(""),
  region: z.string().trim().max(80).optional().default(""),
  postalCode: z.string().trim().max(20).optional().default(""),
});

/** Save/update the customer's delivery address (one primary address). */
export async function saveDeliveryAddress(input: {
  line1: string;
  city?: string;
  region?: string;
  postalCode?: string;
}): Promise<SubActionResult> {
  const ctx = await getCustomerContext();
  if (!ctx) return { ok: false, message: "You're not signed in." };
  const parsed = AddressInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid address." };
  }
  // Zone from the postal code (null when the kitchen has no zones or none match).
  const zoneRows = await db.deliveryZone.findMany({ where: { businessId: ctx.customer.businessId, active: true } });
  const zone = zoneForPostal(parsed.data.postalCode, zoneRows.map((z) => ({ ...z, deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> })));
  if (zoneRows.length && parsed.data.postalCode && !zone) {
    return { ok: false, message: `Sorry, ${parsed.data.postalCode.toUpperCase()} is outside the delivery area right now.` };
  }
  const data = {
    label: "Delivery",
    line1: parsed.data.line1,
    city: parsed.data.city || null,
    region: parsed.data.region || null,
    postalCode: parsed.data.postalCode || null,
    zone: zone?.name ?? null,
  };
  const existing = await db.address.findFirst({
    where: { customerId: ctx.customer.id },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  if (existing) {
    await db.address.update({ where: { id: existing.id }, data });
  } else {
    await db.address.create({ data: { customerId: ctx.customer.id, ...data } });
  }
  // A move to another zone re-places the subscription: its days, fee and Stripe line.
  let note = "";
  if (zone) {
    const moved = (await rezoneCustomerSubscriptions(ctx.customer.id, parsed.data.postalCode)).find((r) => r.changed);
    if (moved) note = ` Your plan now delivers in ${moved.zone}${moved.feeCents > 0 ? ` (${(moved.feeCents / 100).toLocaleString("en-CA", { style: "currency", currency: "CAD" })} delivery each week)` : " (free delivery)"}.`;
  }
  revalidatePath("/store/[slug]/account", "page");
  return { ok: true, message: `Delivery address saved.${note}` };
}


/** Account: phone + "text me before the cut-off" consent. */
export async function updateSmsPrefs(formData: FormData): Promise<void> {
  const ctx = await getCustomerContext();
  if (!ctx) return;
  const phone = String(formData.get("phone") ?? "").trim().slice(0, 40);
  const optIn = formData.get("smsOptIn") === "on" && phone.length > 0;
  await db.customer.update({ where: { id: ctx.customer.id }, data: { phone: phone || null, smsOptIn: optIn } });
  revalidatePath("/account");
}

/* ----------------------------- change plan size ----------------------------- */

const PlanChangeInput = z.object({ subscriptionId: z.string().min(1), planId: z.string().min(1) });

export type PlanChangePreview = { ok: true; lines: string[]; adjustCents: number; newChargeCents: number } | { ok: false; message: string };

/** Everything a plan change needs, worked out once for both the preview and the change itself. */
async function planChangeContext(input: { subscriptionId: string; planId: string }) {
  const parsed = PlanChangeInput.safeParse(input);
  if (!parsed.success) return { ok: false as const, message: "Pick a plan." };
  const owned = await loadOwnedSubscription(parsed.data.subscriptionId);
  if (!owned) return { ok: false as const, message: "Subscription not found." };
  const { sub } = owned;
  if (sub.status === "canceled") return { ok: false as const, message: "This subscription is canceled." };
  if (sub.status !== "active") return { ok: false as const, message: "Resume your plan first, then change it." };
  if (sub.planId === parsed.data.planId) return { ok: false as const, message: "You're already on this plan." };

  const [oldPlan, newPlan, business, settings] = await Promise.all([
    db.plan.findUnique({ where: { id: sub.planId } }),
    db.plan.findFirst({ where: { id: parsed.data.planId, businessId: sub.businessId, active: true } }),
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
    if (!line) return { ok: false as const, message: "We couldn't find your plan in billing. Please contact the kitchen." };
    // A skip credit still waiting on the next payment was worked out at the old
    // price, so a plan change on top of it would bill the wrong amount. An
    // earlier plan change is fine: those add up correctly (A to B, then B to C,
    // settles C minus A), so a customer can change their mind straight away.
    if (line.balanceCents !== 0) {
      const onlyPlanChanges = await balanceIsOnlyPlanChanges(line.customerId, line.balanceCents).catch(() => false);
      if (!onlyPlanChanges) return { ok: false as const, message: "Your next payment already has a credit on it. You can change plan as soon as that payment has gone through." };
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
      return { ok: false as const, message: `Part of this week's order is already locked in. You can change plan once your ${fmt(last)} delivery is locked too.` };
    }
    const made = await db.order.count({ where: { subscriptionId: sub.id, deliveryDate: { in: lockedDates } } });
    if (made < lockedDates.length) return { ok: false as const, message: "Your next delivery is being locked in right now. Please try again in an hour." };
  }
  const change = planChange({ oldChargeCents: line ? line.unitAmountCents : charge(oldPlan), newChargeCents: charge(newPlan), nextDeliveryOpen });
  const nextDeliveryLabel = sub.nextDeliveryDate ? sub.nextDeliveryDate.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }) : null;

  // Meals already picked for the delivery (or deliveries) still open this cycle.
  let pickedNow = 0;
  if (nextDeliveryOpen) {
    const picks = await db.subscriptionSelectionItem.aggregate({ where: { selection: { subscriptionId: sub.id, deliveryDate: { in: cycleDates } } }, _sum: { qty: true } });
    pickedNow = picks._sum.qty ?? 0;
  }
  const lines = planChangeSummary({ change, newPlanName: newPlan.name, newMeals: newPlan.mealsPerWeek, everyLabel: intervalCount === 2 ? "2 weeks" : "week", nextDeliveryLabel, nextDeliveryOpen, noun: nounsFor(settings?.itemNoun), pickedNow });
  return { ok: true as const, sub, oldPlan, newPlan, business, line, change, intervalCount, nextDeliveryLabel, nextDeliveryOpen, noun: nounsFor(settings?.itemNoun).many, lines };
}

/** What changing to this plan would do to the customer's payments. Changes nothing. */
export async function previewPlanChange(input: { subscriptionId: string; planId: string }): Promise<PlanChangePreview> {
  const ctx = await planChangeContext(input);
  if (!ctx.ok) return ctx;
  return { ok: true, lines: ctx.lines, adjustCents: ctx.change.adjustCents, newChargeCents: ctx.change.newChargeCents };
}

/** Move the subscription to another of the kitchen's plans. */
export async function changePlan(input: { subscriptionId: string; planId: string }): Promise<SubActionResult> {
  const ctx = await planChangeContext(input);
  if (!ctx.ok) return ctx;
  const { sub, oldPlan, newPlan, business, line, change, intervalCount, nextDeliveryLabel } = ctx;

  // Claim the change in our own table first: only one request can move the plan
  // off the old one, so a double tap can never adjust the payment twice.
  const claimed = await db.subscription.updateMany({ where: { id: sub.id, planId: oldPlan.id, status: "active" }, data: { planId: newPlan.id } });
  if (claimed.count === 0) return { ok: false, message: "Your plan was just changed. Refresh to see it." };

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
      return { ok: false, message: "We couldn't change your plan just now. Nothing was changed. Please try again." };
    }
  }

  revalidatePath("/store/[slug]/account", "page");
  // Tell the kitchen: the size of this customer's box has changed.
  const who = await db.customer.findUnique({ where: { id: sub.customerId }, select: { name: true, email: true } });
  if (who) {
    await sendOwnerSubscriptionNotice({
      businessId: sub.businessId,
      customerName: who.name,
      customerEmail: who.email,
      ...planChangedNotice({ customerName: who.name, oldPlan, newPlan, adjustCents: change.adjustCents, nextDeliveryLabel: ctx.nextDeliveryOpen ? nextDeliveryLabel : null, noun: ctx.noun }),
    });
  }
  const tail = change.adjustCents > 0 ? ` ${formatCents(change.adjustCents)} is added to your next payment.` : change.adjustCents < 0 ? ` ${formatCents(-change.adjustCents)} comes off your next payment.` : "";
  return { ok: true, message: `You're now on ${newPlan.name}.${tail}` };
}
