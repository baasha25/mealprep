// Subscription deliveries → orders: the server-side runner. See
// subscription-orders.ts for the pure decisions it is built on. Server only
// (Prisma + email) — never import this from a client component.

import { currentCycleDeliveries, DEFAULT_TIMEZONE } from "@/lib/cutoff";
import type { ZoneLike } from "@/lib/zones";
import { deliveryLockAt } from "@/lib/subscriptions";
import { mealOnDay, weekdayAbbr } from "@/lib/menu-days";
import { noPickCreditDue, creditNoPickSkip } from "@/lib/no-pick-credit";
import { applyPendingFirstOrder } from "@/lib/discounts";
import { dueDeliveryDates, autoPickItems, subscriptionOrderTotals, extrasForDelivery, beyondPlanCents, parseNoPick, type NoPickBehaviour, type PickItem } from "@/lib/subscription-orders";

export type MaterializeSummary = { scanned: number; created: number; chefChoice: number; skippedNoPick: number; noPickCredited: number; extrasBilled: number; errors: number };

/**
 * Create the orders for every subscription delivery whose cut-off has passed.
 * Safe to run any time (idempotent per subscription + delivery date). Pass a
 * businessId to limit the scan to one kitchen (the lazy page-load trigger).
 *
 * A customer cancelling their plan passes their subscriptionId, and in
 * `forceDates` the deliveries they have already paid for: those are made now,
 * before their cut-off, so the last box still goes out (cancel-final-delivery.ts).
 * A forced delivery with no picks always gets a chef's-choice box, whatever the
 * kitchen's no-pick setting, because it is paid for and there is no next week.
 */
export async function materializeSubscriptionOrders(opts: { now?: Date; businessId?: string; subscriptionId?: string; forceDates?: readonly Date[] } = {}): Promise<MaterializeSummary> {
  const now = opts.now ?? new Date();
  // Lazy imports keep this module cheap to load from pages that rarely need it.
  const { db } = await import("@/lib/db");
  const { sendOrderConfirmation } = await import("@/lib/email");
  const { stripe, STRIPE_ENABLED, PLATFORM_CURRENCY } = await import("@/lib/stripe");

  // Bill extras on the next plan payment: one Stripe invoice item per order,
  // idempotent on the order id. Returns the invoice item id, or null on failure
  // (the next run retries any unbilled order — see the sweep at the end).
  const billExtras = async (o: { id: string; extrasCount: number; extrasCents: number; deliveryDate: Date | null; perMealCents?: number }, sub: { stripeSubscriptionId: string | null; customer: { stripeCustomerId: string | null } | null }): Promise<string | null> => {
    if (!STRIPE_ENABLED || !sub.stripeSubscriptionId || o.extrasCents <= 0) return null;
    const mealsPart = o.extrasCount > 0 ? `${o.extrasCount} extra meal${o.extrasCount === 1 ? "" : "s"}` : "";
    const hasUpgrades = o.perMealCents != null ? o.extrasCents > o.extrasCount * o.perMealCents : o.extrasCount === 0;
    const label = [mealsPart, hasUpgrades ? "option upgrades" : ""].filter(Boolean).join(" + ") || "Extras";
    try {
      let customer = sub.customer?.stripeCustomerId ?? null;
      if (!customer) {
        const ss = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId);
        customer = typeof ss.customer === "string" ? ss.customer : ss.customer.id;
      }
      const when = o.deliveryDate ? o.deliveryDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "";
      const item = await stripe.invoiceItems.create(
        {
          customer,
          subscription: sub.stripeSubscriptionId,
          currency: PLATFORM_CURRENCY,
          amount: o.extrasCents,
          description: `${label.charAt(0).toUpperCase()}${label.slice(1)}${when ? ` · ${when}` : ""}`,
          metadata: { orderId: o.id, kind: "subscription_extras" },
        },
        { idempotencyKey: `extras-${o.id}` },
      );
      await db.order.update({ where: { id: o.id }, data: { stripeInvoiceItemId: item.id } });
      summary.extrasBilled++;
      return item.id;
    } catch (err) {
      console.error(`[subscription-orders] extras billing failed for order ${o.id}:`, err);
      return null;
    }
  };
  const { enabledDeliveryDays, sanitizePreferredDays } = await import("@/lib/delivery-days");
  const { zoneForPostal, zoneDays, kitchenDaysWithZones } = await import("@/lib/zones");
  const { picksFromSnapshot, nameWithOptions, priceDeltaOf } = await import("@/lib/meal-options");

  const summary: MaterializeSummary = { scanned: 0, created: 0, chefChoice: 0, skippedNoPick: 0, noPickCredited: 0, extrasBilled: 0, errors: 0 };
  const fortnightAgo = new Date(now.getTime() - 14 * 86_400_000);
  const historyFrom = new Date(now.getTime() - 90 * 86_400_000); // auto-pick draws from this window

  // A kitchen Admin has taken down makes no subscriber orders (and so sends
  // no "your meals are set" emails). A single-subscription run is a deliberate
  // act on that subscription (a customer cancelling), so it is not filtered.
  const { takenDownBusinessIds } = await import("@/lib/take-down");
  const down = opts.subscriptionId ? [] : await takenDownBusinessIds();
  if (opts.businessId && down.includes(opts.businessId)) return summary;
  const subs = await db.subscription.findMany({
    where: opts.subscriptionId
      ? { id: opts.subscriptionId, status: opts.forceDates?.length ? { in: ["active", "paused"] } : "active", nextDeliveryDate: { not: null } }
      : { status: "active", nextDeliveryDate: { not: null }, ...(opts.businessId ? { businessId: opts.businessId } : down.length ? { businessId: { notIn: down } } : {}) },
    include: {
      plan: { select: { mealsPerWeek: true, perMealPriceCents: true } },
      customer: { select: { id: true, name: true, email: true, stripeCustomerId: true, addresses: { orderBy: { id: "asc" }, take: 1 } } },
      selections: {
        where: { deliveryDate: { gte: historyFrom } },
        orderBy: { deliveryDate: "asc" },
        include: { items: { include: { meal: { select: { name: true, active: true, deliveryDays: true } } } } },
      },
      orders: {
        where: { deliveryDate: { gte: historyFrom } },
        select: { deliveryDate: true, extrasCount: true, items: { select: { qty: true, mealId: true, optionsSnapshot: true, optionsKey: true, meal: { select: { active: true, deliveryDays: true } } } } },
      },
    },
  });
  summary.scanned = subs.length;
  if (!subs.length) return summary;

  // Per-kitchen context, loaded once.
  type Ctx = {
    tz: string;
    cutoff: string;
    kitchenDays: Record<string, boolean>;
    zones: ZoneLike[];
    noPick: NoPickBehaviour;
    fulfillment: string;
    goTo: string[] | null; // lazily loaded chef's-choice fallback
    mealDays: Map<string, string[]>; // day tags of the fallback meals (menus by delivery day)
  };
  const ctxById = new Map<string, Ctx>();
  const ctxFor = async (businessId: string): Promise<Ctx> => {
    const hit = ctxById.get(businessId);
    if (hit) return hit;
    const [settings, zoneRows] = await Promise.all([
      db.businessSettings.findUnique({ where: { businessId }, select: { timezone: true, cutoff: true, deliveryDays: true, subNoPick: true, fulfillment: true } }),
      db.deliveryZone.findMany({ where: { businessId, active: true } }),
    ]);
    const zones: ZoneLike[] = zoneRows.map((z) => ({ ...z, deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> }));
    const ctx: Ctx = {
      tz: settings?.timezone || DEFAULT_TIMEZONE,
      cutoff: settings?.cutoff ?? "",
      kitchenDays: kitchenDaysWithZones((settings?.deliveryDays ?? {}) as Record<string, boolean>, zones),
      zones,
      noPick: parseNoPick(settings?.subNoPick),
      fulfillment: settings?.fulfillment ?? "both",
      goTo: null,
      mealDays: new Map(),
    };
    ctxById.set(businessId, ctx);
    return ctx;
  };
  // Chef's choice fallback: the kitchen's most-ordered active meals (else its first active meals).
  const goToFor = async (businessId: string, ctx: Ctx): Promise<string[]> => {
    if (ctx.goTo) return ctx.goTo;
    const active = await db.meal.findMany({ where: { businessId, active: true, isAddOn: false }, select: { id: true, deliveryDays: true }, orderBy: { createdAt: "asc" }, take: 40 });
    for (const m of active) ctx.mealDays.set(m.id, m.deliveryDays);
    const activeIds = new Set(active.map((m) => m.id));
    const top = await db.orderItem.groupBy({
      by: ["mealId"],
      where: { order: { businessId }, mealId: { in: [...activeIds] } },
      _sum: { qty: true },
      orderBy: { _sum: { qty: "desc" } },
      take: 6,
    });
    const ids = top.map((t) => t.mealId).filter((id): id is string => Boolean(id));
    ctx.goTo = ids.length >= 3 ? ids : [...new Set([...ids, ...active.map((m) => m.id)])].slice(0, 6);
    return ctx.goTo;
  };

  for (const sub of subs) {
    if (!sub.nextDeliveryDate) continue;
    try {
      const ctx = await ctxFor(sub.businessId);
      const addr = sub.customer?.addresses?.[0] ?? null;
      const postal = sub.postalCode ?? addr?.postalCode ?? null;
      const zone = zoneForPostal(postal, ctx.zones);
      const enabled = enabledDeliveryDays(zoneDays(zone, ctx.kitchenDays));
      const chosen = sanitizePreferredDays(sub.preferredDeliveryDays, enabled);
      const days = chosen.length ? chosen : enabled;
      const cycle = currentCycleDeliveries(days, sub.nextDeliveryDate, ctx.tz);
      const existing = sub.orders.map((o) => o.deliveryDate).filter((d): d is Date => Boolean(d));
      const locked =
        sub.status === "active"
          ? dueDeliveryDates({
              now,
              nextDeliveryDate: sub.nextDeliveryDate,
              chosenDays: days,
              tz: ctx.tz,
              existing,
              lockAt: (d) => deliveryLockAt(d, { cutoff: ctx.cutoff, timezone: ctx.tz }),
            })
          : [];
      // Paid-for deliveries of a plan being cancelled: made now, ahead of their cut-off.
      const forced = new Set(
        (opts.forceDates ?? [])
          .map((d) => d.getTime())
          .filter((t) => cycle.some((c) => c.getTime() === t) && !existing.some((e) => e.getTime() === t)),
      );
      const due = [...locked, ...cycle.filter((c) => forced.has(c.getTime()) && !locked.some((l) => l.getTime() === c.getTime()))].sort((a, b) => a.getTime() - b.getTime());
      if (!due.length) continue;
      const feeDate = cycle[0]?.getTime();
      let skippedForNoPick = false;
      const madeNow: Date[] = [];
      // What is left of a first-order discount given at sign-up (0 for nearly everyone).
      let pendingFirstOrder = sub.firstOrderDiscountCents;

      for (const date of due) {
        const sel = sub.selections.find((s) => s.deliveryDate.getTime() === date.getTime());
        let items: PickItem[] = (sel?.items ?? [])
          .filter((i) => i.meal?.active !== false)
          .map((i) => ({ mealId: i.mealId, qty: i.qty, optionsSnapshot: i.optionsSnapshot ?? undefined, optionsKey: i.optionsKey }));
        let chef = false;
        if (!items.length) {
          if (ctx.noPick === "skip" && !forced.has(date.getTime())) {
            summary.skippedNoPick++;
            skippedForNoPick = true;
            continue;
          }
          // Their history: everything they received (orders) plus picks not yet
          // turned into orders, active meals only. Favourites weigh more. Menus
          // by delivery day: only meals that are on this delivery's day.
          const day = weekdayAbbr(date, ctx.tz);
          const history: PickItem[] = [];
          for (const o of sub.orders) {
            if (!o.deliveryDate || o.deliveryDate.getTime() >= date.getTime()) continue;
            for (const i of o.items) if (i.mealId && i.meal?.active !== false && mealOnDay(i.meal?.deliveryDays, day)) history.push({ mealId: i.mealId, qty: i.qty, optionsSnapshot: i.optionsSnapshot ?? undefined, optionsKey: i.optionsKey });
          }
          const orderedDates = new Set(sub.orders.map((o) => o.deliveryDate?.getTime()));
          for (const sl of sub.selections) {
            if (sl.deliveryDate.getTime() >= date.getTime() || orderedDates.has(sl.deliveryDate.getTime())) continue;
            for (const i of sl.items) if (i.meal?.active !== false && mealOnDay(i.meal?.deliveryDays, day)) history.push({ mealId: i.mealId, qty: i.qty, optionsSnapshot: i.optionsSnapshot ?? undefined, optionsKey: i.optionsKey });
          }
          items = autoPickItems({
            mealsPerWeek: sub.plan.mealsPerWeek,
            history,
            fallbackMealIds: history.length ? [] : (await goToFor(sub.businessId, ctx)).filter((id) => mealOnDay(ctx.mealDays.get(id), day)),
          });
          if (!items.length) {
            summary.skippedNoPick++;
            skippedForNoPick = true;
            continue;
          }
          chef = true;
        }

        const mealRows = await db.meal.findMany({ where: { id: { in: items.map((i) => i.mealId) }, businessId: sub.businessId }, select: { id: true, name: true } });
        const nameOf = new Map(mealRows.map((m) => [m.id, m.name]));
        const itemCount = items.reduce((s, i) => s + i.qty, 0);
        // Build-your-own: each line's option deltas sit on top of the plan's per-meal price.
        const deltaOf = (i: PickItem) => priceDeltaOf(picksFromSnapshot(i.optionsSnapshot));
        const upgradeLines = items.map((i) => ({ qty: i.qty, deltaCents: deltaOf(i) }));
        const base = subscriptionOrderTotals({
          itemCount,
          perMealPriceCents: sub.plan.perMealPriceCents,
          deliveryFeeCents: date.getTime() === feeDate ? sub.deliveryFeeCents : 0,
        });
        const upgradesTotal = upgradeLines.reduce((s, l) => s + l.qty * l.deltaCents, 0);
        // First-order discount given at sign-up (already off the first payment):
        // the first box records it, so the order shows what was really charged.
        const firstOrderCents = applyPendingFirstOrder({ pendingCents: pendingFirstOrder, subtotalCents: base.subtotalCents });
        const totals = { ...base, subtotalCents: base.subtotalCents + upgradesTotal, totalCents: base.totalCents + upgradesTotal - firstOrderCents };
        // Extras beyond the plan (across this cycle's deliveries), at the plan's per-meal price.
        const earlier = sub.orders.filter((o) => o.deliveryDate && cycle.some((c) => c.getTime() === o.deliveryDate!.getTime()) && o.deliveryDate.getTime() < date.getTime());
        const extrasCount = chef
          ? 0
          : extrasForDelivery({
              planMeals: sub.plan.mealsPerWeek,
              pickedBefore: earlier.reduce((s, o) => s + o.items.reduce((x, i) => x + i.qty, 0), 0),
              billedBefore: earlier.reduce((s, o) => s + o.extrasCount, 0),
              pickedNow: itemCount,
            });
        // Billed on the next plan payment: extra meals + option upgrades (chef's choice never upgrades).
        const beyond = beyondPlanCents({ extrasCount, perMealPriceCents: sub.plan.perMealPriceCents, items: chef ? [] : upgradeLines });
        const extrasCents = beyond.totalCents;
        const addressLine = addr ? [addr.line1, addr.city, addr.region, addr.postalCode].filter(Boolean).join(", ") : null;
        try {
          const order = await db.order.create({
            data: {
              businessId: sub.businessId,
              customerId: sub.customerId,
              subscriptionId: sub.id,
              type: "subscription",
              status: "paid",
              fulfillment: ctx.fulfillment === "pickup" ? "pickup" : "delivery",
              address: addressLine,
              zone: sub.zone ?? zone?.name ?? addr?.zone ?? null,
              postalCode: postal,
              deliveryDate: date,
              subtotalCents: totals.subtotalCents,
              taxCents: totals.taxCents,
              feesCents: totals.feesCents,
              totalCents: totals.totalCents,
              firstOrderDiscountCents: firstOrderCents,
              extrasCount,
              extrasCents,
              items: {
                create: items.map((i) => ({
                  mealId: i.mealId,
                  qty: i.qty,
                  unitPriceCentsSnapshot: sub.plan.perMealPriceCents + deltaOf(i),
                  nameSnapshot: nameWithOptions(nameOf.get(i.mealId) ?? "Meal", picksFromSnapshot(i.optionsSnapshot)),
                  optionsSnapshot: i.optionsSnapshot === undefined ? undefined : (i.optionsSnapshot as object),
                  optionsKey: i.optionsKey ?? null,
                  addedVia: chef ? "chef_choice" : null,
                })),
              },
            },
            select: { id: true },
          });
          if (firstOrderCents > 0) {
            pendingFirstOrder -= firstOrderCents;
            await db.subscription.update({ where: { id: sub.id }, data: { firstOrderDiscountCents: pendingFirstOrder } });
          }
          summary.created++;
          madeNow.push(date);
          if (chef) summary.chefChoice++;
          if (extrasCents > 0) await billExtras({ id: order.id, extrasCount, extrasCents, deliveryDate: date, perMealCents: sub.plan.perMealPriceCents }, sub);
          try {
            await sendOrderConfirmation(order.id);
          } catch (err) {
            console.error("[subscription-orders] confirmation email failed:", err);
          }
        } catch (err) {
          // Unique (subscriptionId, deliveryDate): another run got there first.
          if ((err as { code?: string })?.code === "P2002") {
            madeNow.push(date);
            continue;
          }
          throw err;
        }
      }

      // A week skipped for no picks was still paid for (plans are paid a cycle
      // ahead): credit that payment, once, like the customer's own Skip button.
      if (
        noPickCreditDue({
          now,
          skippedForNoPick,
          cancelling: Boolean(opts.forceDates?.length),
          cycle,
          orderedDates: [...existing, ...madeNow],
          lockAt: (d) => deliveryLockAt(d, { cutoff: ctx.cutoff, timezone: ctx.tz }),
        })
      ) {
        const credit = await creditNoPickSkip({ id: sub.id, businessId: sub.businessId, stripeSubscriptionId: sub.stripeSubscriptionId }, cycle[0]);
        if (credit.outcome === "credited") {
          summary.noPickCredited++;
          // Tell them once: skipped, and not charged for it.
          if (sub.customer?.email) {
            try {
              const biz = await db.business.findUnique({ where: { id: sub.businessId }, select: { name: true, slug: true, brandColor: true, customDomain: true } });
              if (biz) {
                const { publicStoreUrls } = await import("@/lib/storefront");
                const { sendNoPickSkipped } = await import("@/lib/email");
                await sendNoPickSkipped({
                  to: sub.customer.email,
                  customerName: sub.customer.name,
                  businessName: biz.name,
                  businessId: sub.businessId,
                  brandColor: biz.brandColor,
                  deliveryLabel: cycle[0].toLocaleDateString("en-US", { timeZone: ctx.tz, weekday: "long", month: "long", day: "numeric" }),
                  creditCents: credit.cents,
                  cutoffLabel: ctx.cutoff || null,
                  accountUrl: (await publicStoreUrls(biz)).account,
                });
              }
            } catch (err) {
              console.error(`[subscription-orders] no-pick skip email failed for ${sub.id}:`, err);
            }
          }
        }
      }
    } catch (err) {
      summary.errors++;
      console.error(`[subscription-orders] subscription ${sub.id} failed:`, err);
    }
  }

  if (opts.subscriptionId) return summary; // one subscriber's cancel: no kitchen-wide sweep
  // Retry extras that didn't bill (Stripe hiccup) on recent subscription orders.
  const unbilled = await db.order.findMany({
    where: { type: "subscription", extrasCents: { gt: 0 }, stripeInvoiceItemId: null, createdAt: { gte: fortnightAgo }, ...(opts.businessId ? { businessId: opts.businessId } : {}) },
    select: { id: true, extrasCount: true, extrasCents: true, deliveryDate: true, subscription: { select: { stripeSubscriptionId: true, customer: { select: { stripeCustomerId: true } } } } },
    take: 50,
  });
  for (const o of unbilled) {
    if (o.subscription) await billExtras(o, o.subscription);
  }
  return summary;
}

// Lazy trigger for owner pages (Kitchen OS, Routes, Orders): keeps a kitchen's
// subscriber orders current even when no scheduler is configured. Throttled per
// kitchen per server instance so a busy dashboard doesn't rescan on every view.
const lastRun = new Map<string, number>();
export async function ensureSubscriptionOrders(businessId: string, minIntervalMs = 2 * 60_000): Promise<void> {
  const last = lastRun.get(businessId) ?? 0;
  if (Date.now() - last < minIntervalMs) return;
  lastRun.set(businessId, Date.now());
  try {
    await materializeSubscriptionOrders({ businessId });
  } catch (err) {
    console.error("[subscription-orders] lazy run failed:", err);
  }
}
