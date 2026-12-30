// Automatic discounts a kitchen sets in Settings — pure integer-cents math.
//
//  - First-order discount: a percent off a new customer's first order. On a
//    one-time order it comes off the discounted subtotal (computeOrder). On a
//    plan it comes off the first box only: one week of meals, not the delivery
//    fee and not later weeks.
//  - Weekly plan discount: a percent off every plan's regular per-meal price.
//    It is applied when a plan is saved (and when the percent changes), so
//    Plan.perMealPriceCents is always what a subscriber is charged and none of
//    the billing code has to know the discount exists.

const clampBps = (bps: number) => Math.min(10000, Math.max(0, Math.floor(bps || 0)));

/** Cents taken off `baseCents` by a first-order discount of `bps`. Never more than the base. */
export function firstOrderDiscountCents(baseCents: number, bps: number): number {
  const base = Math.max(0, Math.floor(baseCents || 0));
  return Math.min(base, Math.round((base * clampBps(bps)) / 10000));
}

/** What a subscriber pays per meal: the regular price less the weekly plan discount. */
export function discountedPerMealCents(listCents: number, bps: number): number {
  const list = Math.max(0, Math.floor(listCents || 0));
  return Math.max(0, list - Math.round((list * clampBps(bps)) / 10000));
}

/** The regular per-meal price of a plan (older plans have none stored: their price is the regular one). */
export function planListPerMealCents(plan: { perMealPriceCents: number; listPerMealPriceCents: number | null }): number {
  return plan.listPerMealPriceCents ?? plan.perMealPriceCents;
}

/**
 * First-order discount on a new plan: `bps` off ONE week of meals (the first
 * box), whatever the billing frequency. 0 when the kitchen has none set.
 */
export function planFirstOrderDiscountCents(o: { mealsPerWeek: number; perMealPriceCents: number; bps: number }): number {
  return firstOrderDiscountCents(Math.max(0, o.mealsPerWeek) * Math.max(0, o.perMealPriceCents), o.bps);
}

/**
 * The first box of a plan that signed up with a first-order discount: how much
 * of the waiting discount this order takes (never more than its meals cost).
 */
export function applyPendingFirstOrder(o: { pendingCents: number; subtotalCents: number }): number {
  return Math.min(Math.max(0, o.pendingCents), Math.max(0, o.subtotalCents));
}

/** "5" or "7.5" for a label, from basis points. */
export function bpsLabel(bps: number): string {
  const pct = clampBps(bps) / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * Prisma `where` for the orders that make a customer "not new": anything that
 * went ahead. Canceled and refunded orders don't count, and neither does a card
 * checkout that was never paid (pending with no payment method). An order
 * waiting on its e-transfer does count.
 */
export const priorOrderWhere = {
  status: { notIn: ["canceled", "refunded"] as ("canceled" | "refunded")[] },
  NOT: { status: "pending" as const, paymentMethod: null },
};

/** The first-order rule, given the counts: no earlier order and no plan, ever. */
export function isFirstOrder(o: { priorOrders: number; subscriptions: number }): boolean {
  return o.priorOrders === 0 && o.subscriptions === 0;
}
