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
import { editableDeliveryDates, planChangeContextFor, applyPlanChange } from "@/lib/plan-change-flow";
import { nounsFor } from "@/lib/nouns";
import { cancelSummary } from "@/lib/cancel-final-delivery";
import { planChangedNotice, canceledNotice } from "@/lib/owner-sub-notice";
import { sendOwnerSubscriptionNotice, sendSubscriptionRefund } from "@/lib/email";
import { creditRefundAtCancel } from "@/lib/cancel-balance";
import { planCancel, cancelForCustomer } from "@/lib/cancel-final-delivery-run";
import {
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
    const [plan, settings, refundCents] = await Promise.all([
      planCancel(sub, { noBilling: await plansNotBilled(sub.businessId) }),
      db.businessSettings.findUnique({ where: { businessId: sub.businessId }, select: { itemNoun: true } }),
      // A smaller-plan credit that would go back to their card. Never blocks the preview.
      sub.stripeSubscriptionId
        ? creditRefundAtCancel({ subscriptionId: sub.id, stripeSubscriptionId: sub.stripeSubscriptionId, customerCancel: true }).catch((err) => {
            console.error(`[cancel] refund preview failed for ${subscriptionId}:`, err);
            return 0;
          })
        : 0,
    ]);
    return { ok: true, lines: cancelSummary({ finalLabels: plan.finalLabels, lockedLabels: plan.lockedLabels, pickedMeals: plan.pickedMeals, extrasCents: plan.extrasCents, refundCents, noun: nounsFor(settings?.itemNoun) }) };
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
  const { plan, made, refundedCents } = done;
  revalidatePath("/store/[slug]/account", "page");
  const refundTail = refundedCents > 0 ? ` ${formatCents(refundedCents)} is refunded to your card.` : "";

  // Tell the kitchen: a customer cancelling is something it should hear about
  // the same day, and a paid-for last delivery lands in its Orders.
  const planRow = await db.plan.findUnique({ where: { id: sub.planId }, select: { name: true } });
  await sendOwnerSubscriptionNotice({
    businessId: sub.businessId,
    customerName: owned.customer.name,
    customerEmail: owned.customer.email,
    ...canceledNotice({ customerName: owned.customer.name, planName: planRow?.name ?? "meal", finalLabels: plan.finalLabels, made, refundedCents }),
  });
  // Tell the customer a refund is on its way to their card, and why.
  if (refundedCents > 0 && owned.customer.email) {
    const kitchen = await db.business.findUnique({ where: { id: sub.businessId }, select: { name: true, brandColor: true } });
    if (kitchen) {
      await sendSubscriptionRefund({
        to: owned.customer.email,
        businessId: sub.businessId,
        businessName: kitchen.name,
        brandColor: kitchen.brandColor,
        customerName: owned.customer.name,
        amountCents: refundedCents,
        note: "You moved to a smaller plan after your last payment, which was at the bigger plan's price. Your plan is now cancelled, so the difference comes back to your card instead of off your next payment.",
      }).catch((err) => console.error(`[cancel] refund email failed for ${subscriptionId}:`, err));
    }
  }

  if (plan.finalDates.length && made === 0) {
    console.error(`[cancel] ${subscriptionId}: a paid-for delivery could not be made (${plan.finalLabels.join(", ")})`);
    return { ok: true, message: "Your plan is cancelled. We couldn't set up your paid-for delivery automatically, so please contact the kitchen about it." + refundTail };
  }
  if (made > 0) {
    const labels = plan.finalLabels.length > 1 ? `${plan.finalLabels.slice(0, -1).join(", ")} and ${plan.finalLabels[plan.finalLabels.length - 1]}` : plan.finalLabels[0];
    return { ok: true, message: `Your plan is cancelled. Your ${labels} ${plan.finalLabels.length > 1 ? "deliveries" : "delivery"} will still come.${refundTail}` };
  }
  return { ok: true, message: `Your subscription has been canceled.${refundTail}` };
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
    if (moved) note = ` Your plan now delivers in ${moved.zone}${moved.feeCents > 0 ? ` (${(moved.feeCents / 100).toLocaleString("en-CA", { style: "currency", currency: "CAD" })} delivery fee)` : " (free delivery)"}.`;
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

/** The customer's own subscription and the plan-change context for it (see plan-change-flow.ts). */
async function planChangeContext(input: { subscriptionId: string; planId: string }) {
  const parsed = PlanChangeInput.safeParse(input);
  if (!parsed.success) return { ok: false as const, message: "Pick a plan." };
  const owned = await loadOwnedSubscription(parsed.data.subscriptionId);
  if (!owned) return { ok: false as const, message: "Subscription not found." };
  return planChangeContextFor(owned.sub, parsed.data.planId, "customer");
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
  const { sub, oldPlan, newPlan, change, nextDeliveryLabel } = ctx;
  const applied = await applyPlanChange(ctx, "customer");
  if (!applied.ok) return applied;

  revalidatePath("/store/[slug]/account", "page");
  // Tell the kitchen: the size of this customer's box has changed.
  const who = await db.customer.findUnique({ where: { id: sub.customerId }, select: { name: true, email: true } });
  if (who) {
    await sendOwnerSubscriptionNotice({
      businessId: sub.businessId,
      customerName: who.name,
      customerEmail: who.email,
      ...planChangedNotice({ customerName: who.name, oldPlan, newPlan, adjustCents: change.adjustCents, nextDeliveryLabel: ctx.nextDeliveryOpen ? nextDeliveryLabel : null, noun: ctx.noun, everyLabel: ctx.everyLabel }),
    });
  }
  const tail = change.adjustCents > 0 ? ` ${formatCents(change.adjustCents)} is added to your next payment.` : change.adjustCents < 0 ? ` ${formatCents(-change.adjustCents)} comes off your next payment.` : "";
  return { ok: true, message: `You're now on ${newPlan.name}.${tail}` };
}
