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
import { recoverLostExtras, cancelPlanCollectingExtras } from "@/lib/subscription-extras-recovery";
import { formatCents } from "@/lib/money";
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
  action: "pause" | "resume" | "cancel",
  subscriptionId?: string,
): Promise<void> {
  if (!STRIPE_ENABLED || !stripeSubscriptionId) return;
  try {
    if (action === "cancel") {
      // One final invoice for extras already delivered but not yet billed.
      if (subscriptionId) await cancelPlanCollectingExtras({ subscriptionId, stripeSubscriptionId });
      else await stripe.subscriptions.cancel(stripeSubscriptionId);
    } else if (action === "pause") {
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

export async function cancelSubscription(subscriptionId: string): Promise<SubActionResult> {
  const owned = await loadOwnedSubscription(subscriptionId);
  if (!owned) return { ok: false, message: "Subscription not found." };
  if (owned.sub.status === "canceled")
    return { ok: false, message: "This subscription is already canceled." };

  await db.subscription.update({ where: { id: subscriptionId }, data: { status: "canceled" } });
  await syncStripe(owned.sub.stripeSubscriptionId, "cancel", subscriptionId);
  revalidatePath("/store/[slug]/account", "page");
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
