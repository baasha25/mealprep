// Subscription deliveries → orders.
//
// A subscriber pays for a plan (N meals a week) and picks their meals in their
// account before the cut-off. Until now those picks only fed Kitchen OS; they
// never became an Order, so Orders, Routes, dispatch, packing slips and labels
// couldn't see subscribers at all. This module turns each delivery's picks into
// a paid `subscription` order once its cut-off has passed — exactly one order
// per subscription per delivery date (unique index), so the hourly cron and the
// lazy page-load trigger can both run as often as they like.
//
// This file holds the pure decisions (which dates are due, chef's choice,
// order totals, the recurring charge) — unit-tested and safe to import from client
// components. The DB runner lives in subscription-orders-run.ts (server only).

import { currentCycleDeliveries } from "@/lib/cutoff";
import { cutoffAt, CUTOFF_LEAD_HOURS } from "@/lib/subscriptions";

export type NoPickBehaviour = "skip" | "chef_choice";

/** Settings.subNoPick as stored (free text) → a known behaviour; "skip" when unknown. */
export function parseNoPick(v: unknown): NoPickBehaviour {
  return v === "chef_choice" ? "chef_choice" : "skip";
}

/**
 * The delivery dates of the current cycle whose cut-off has passed and that
 * don't have an order yet. A date more than `graceDays` in the past is left
 * alone (the kitchen has moved on; don't create stale orders on a late run).
 */
export function dueDeliveryDates(opts: {
  now: Date;
  nextDeliveryDate: Date;
  chosenDays: readonly string[];
  tz: string;
  existing: readonly Date[];
  /** When picks for a date lock (the kitchen's weekly cut-off); default 48h before. */
  lockAt?: (deliveryDate: Date) => Date;
  leadHours?: number;
  graceDays?: number;
}): Date[] {
  const lead = opts.leadHours ?? CUTOFF_LEAD_HOURS;
  const lockAt = opts.lockAt ?? ((d: Date) => cutoffAt(d, lead));
  const grace = (opts.graceDays ?? 2) * 86_400_000;
  const have = new Set(opts.existing.map((d) => d.getTime()));
  return currentCycleDeliveries(opts.chosenDays, opts.nextDeliveryDate, opts.tz)
    .filter((d) => lockAt(d).getTime() <= opts.now.getTime())
    .filter((d) => d.getTime() >= opts.now.getTime() - grace)
    .filter((d) => !have.has(d.getTime()))
    .sort((a, b) => a.getTime() - b.getTime());
}

export type PickItem = { mealId: string; qty: number; optionsSnapshot?: unknown; optionsKey?: string | null };

/**
 * What to make for a subscriber who didn't pick by the cut-off: a random mix
 * drawn from their own order history. Every past meal they received is one
 * ticket, so favourites come up more often; the plan's count is drawn without
 * replacement (then the pool is reshuffled and reused if the history is
 * smaller than the plan). No history → the kitchen's go-to meals, shuffled.
 * `rng` is injectable for tests; the result is capped at the plan so an
 * auto-pick never bills extras.
 */
export function autoPickItems(opts: { mealsPerWeek: number; history: readonly PickItem[]; fallbackMealIds: readonly string[]; rng?: () => number }): PickItem[] {
  const rng = opts.rng ?? Math.random;
  const n = Math.max(0, Math.floor(opts.mealsPerWeek));
  if (n === 0) return [];
  // One ticket per meal received (qty-weighted), keyed by meal + options.
  const tickets: PickItem[] = [];
  for (const h of opts.history) for (let k = 0; k < Math.max(0, Math.floor(h.qty)); k++) tickets.push({ mealId: h.mealId, qty: 1, optionsSnapshot: h.optionsSnapshot, optionsKey: h.optionsKey ?? null });
  const pool: PickItem[] = tickets.length
    ? tickets
    : opts.fallbackMealIds.filter((id, i, a) => a.indexOf(id) === i).map((mealId) => ({ mealId, qty: 1, optionsKey: null }));
  if (!pool.length) return [];
  const shuffle = <T,>(a: T[]): T[] => {
    const x = [...a];
    for (let i = x.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [x[i], x[j]] = [x[j], x[i]];
    }
    return x;
  };
  const drawn: PickItem[] = [];
  while (drawn.length < n) for (const t of shuffle(pool)) if (drawn.length < n) drawn.push(t);
  // Aggregate identical meal + options into quantities.
  const byKey = new Map<string, PickItem>();
  for (const d of drawn) {
    const key = `${d.mealId}|${d.optionsKey ?? ""}`;
    const cur = byKey.get(key);
    if (cur) cur.qty++;
    else byKey.set(key, { ...d, qty: 1 });
  }
  return capItems([...byKey.values()], n);
}

/** Trim quantities from the end until the list holds at most `max` meals. */
export function capItems(items: PickItem[], max: number): PickItem[] {
  let total = items.reduce((s, i) => s + i.qty, 0);
  const out = items.map((i) => ({ ...i }));
  for (let k = out.length - 1; k >= 0 && total > max; k--) {
    const cut = Math.min(out[k].qty, total - max);
    out[k].qty -= cut;
    total -= cut;
  }
  return out.filter((i) => i.qty > 0);
}

/**
 * Extras: meals picked beyond the plan's weekly count. The plan count spans the
 * whole cycle (a two-day subscriber splits it), so each delivery bills only the
 * extras not already billed by an earlier delivery in the same cycle.
 */
export function extrasForDelivery(opts: { planMeals: number; pickedBefore: number; billedBefore: number; pickedNow: number }): number {
  const plan = Math.max(0, Math.floor(opts.planMeals));
  const over = Math.max(0, opts.pickedBefore + opts.pickedNow - plan);
  return Math.max(0, over - Math.max(0, opts.billedBefore));
}

/**
 * What a delivery bills beyond the plan: extra meals at the plan's per-meal
 * price, plus option upgrades (build-your-own price deltas) on every meal in
 * the box — the plan covers the base meal, not the upgrade. Never negative.
 */
export function beyondPlanCents(o: { extrasCount: number; perMealPriceCents: number; items: readonly { qty: number; deltaCents: number }[] }) {
  const extrasCents = Math.max(0, o.extrasCount) * Math.max(0, o.perMealPriceCents);
  const upgradesCents = o.items.reduce((s, i) => s + Math.max(0, i.qty) * i.deltaCents, 0);
  return { extrasCents, upgradesCents, totalCents: Math.max(0, extrasCents + upgradesCents) };
}

/**
 * Order totals for a subscription delivery. Snapshot what the plan charges:
 * meals at the plan's per-meal price plus the zone's delivery fee. No tax line
 * — the recurring Stripe charge doesn't collect one, and the order must mirror
 * what was actually charged.
 */
export function subscriptionOrderTotals(opts: { itemCount: number; perMealPriceCents: number; deliveryFeeCents: number }) {
  const subtotalCents = Math.max(0, opts.itemCount) * Math.max(0, opts.perMealPriceCents);
  const feesCents = opts.itemCount > 0 ? Math.max(0, opts.deliveryFeeCents) : 0;
  return { subtotalCents, taxCents: 0, feesCents, totalCents: subtotalCents + feesCents };
}

/**
 * The recurring charge: one delivery cycle, which is one box of the plan's
 * meals plus the zone's delivery fee, once. The frequency plays no part in the
 * amount. It only sets how often Stripe charges and the kitchen delivers: an
 * every-2-weeks subscriber gets one box every two weeks and pays for one box
 * each time, the same as a weekly subscriber pays each week.
 *
 * (Until 2026-12-29 this multiplied the plan and the fee by the weeks between
 * charges, so an every-2-weeks subscriber paid for two weeks of meals and two
 * delivery fees and received one box.)
 */
export function subscriptionCharge(opts: { mealsPerWeek: number; perMealPriceCents: number; deliveryFeeCents: number }) {
  const planCents = Math.max(0, opts.mealsPerWeek) * Math.max(0, opts.perMealPriceCents);
  const feeCents = Math.max(0, opts.deliveryFeeCents);
  return { planCents, feeCents, totalCents: planCents + feeCents };
}

/**
 * What a subscriber's plan brings in over an average month (plan only, no
 * delivery fee): 52 charges a year for a weekly plan, 26 for every 2 weeks.
 */
export function planMonthlyCents(o: { mealsPerWeek: number; perMealPriceCents: number; frequency: string }): number {
  const chargesAYear = o.frequency === "biweekly" ? 26 : 52;
  return Math.round((subscriptionCharge({ mealsPerWeek: o.mealsPerWeek, perMealPriceCents: o.perMealPriceCents, deliveryFeeCents: 0 }).planCents * chargesAYear) / 12);
}
