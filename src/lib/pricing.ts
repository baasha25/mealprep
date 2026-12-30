// Authoritative order pricing — pure integer-cents math (no floats for money).
// Used by the storefront for live display AND recomputed server-side at checkout.
// Order of operations mirrors the demo:
//   subtotal -> subscription discount -> first-order discount OR coupon
//   (whichever saves the customer more, never both) -> tax -> + fees = total.

import { firstOrderDiscountCents } from "./discounts";

export type CartLine = { priceCents: number; qty: number };

export type PricingSettings = {
  subDiscountBps: number;
  taxRateBps: number;
  deliveryFeeCents: number;
  processingFeeCents: number;
  minOrderCents: number;
  /** Minimum number of meals per order (0 = no minimum). Optional for callers like POS. */
  minMeals?: number;
};

export type AppliedCoupon =
  | { type: "percent"; value: number } // value = whole percent (e.g. 10)
  | { type: "flat"; value: number }; // value = cents

export type OrderTotals = {
  itemCount: number;
  subtotalCents: number;
  subDiscountCents: number;
  /** Automatic first-order discount (0 when not a first order, or when a coupon saved more). */
  firstOrderCents: number;
  couponCents: number;
  redeemCents: number;
  taxCents: number;
  deliveryFeeCents: number;
  processingFeeCents: number;
  feesCents: number;
  totalCents: number;
  belowMinimum: boolean;
  /** Cart has items but fewer meals than the kitchen's minimum-meals rule. */
  belowMinMeals: boolean;
  /** Meals still needed to reach the minimum (0 when satisfied). */
  mealsShort: number;
};

const applyBps = (cents: number, bps: number) =>
  Math.round((cents * bps) / 10000);

export function computeOrder(opts: {
  lines: CartLine[];
  settings: PricingSettings;
  subscribe: boolean;
  coupon?: AppliedCoupon | null;
  /** Loyalty points redeemed, expressed in cents (validated upstream). */
  redeemCents?: number;
  /**
   * The kitchen's first-order discount in basis points, passed ONLY when this is
   * the customer's first order (the server decides; see first-order.ts). 0 = none.
   */
  firstOrderBps?: number;
}): OrderTotals {
  const { lines, settings, subscribe, coupon } = opts;

  const itemCount = lines.reduce((n, l) => n + l.qty, 0);
  const subtotalCents = lines.reduce((s, l) => s + l.priceCents * l.qty, 0);

  const subDiscountCents = subscribe
    ? applyBps(subtotalCents, settings.subDiscountBps)
    : 0;

  const afterSub = subtotalCents - subDiscountCents;

  let couponCents = 0;
  if (coupon && afterSub > 0) {
    couponCents =
      coupon.type === "percent"
        ? Math.round((afterSub * coupon.value) / 100)
        : Math.min(coupon.value, afterSub);
  }

  // First-order discount: automatic, and it does not stack with a coupon code.
  // The customer gets whichever of the two is larger (a tie goes to the code
  // they typed), so entering a code can never cost them money.
  let firstOrderCents = afterSub > 0 ? firstOrderDiscountCents(afterSub, opts.firstOrderBps ?? 0) : 0;
  if (firstOrderCents > couponCents) couponCents = 0;
  else firstOrderCents = 0;

  // Loyalty redemption, capped so it never drives the discounted subtotal negative.
  const afterCoupon = Math.max(0, afterSub - couponCents - firstOrderCents);
  const redeemCents = Math.max(0, Math.min(opts.redeemCents ?? 0, afterCoupon));

  const afterDiscounts = afterCoupon - redeemCents;
  const taxCents = applyBps(afterDiscounts, settings.taxRateBps);

  // Fees only apply to a non-empty order.
  const deliveryFeeCents = itemCount > 0 ? settings.deliveryFeeCents : 0;
  const processingFeeCents = itemCount > 0 ? settings.processingFeeCents : 0;
  const feesCents = deliveryFeeCents + processingFeeCents;

  const totalCents = itemCount > 0 ? afterDiscounts + taxCents + feesCents : 0;
  const belowMinimum = itemCount > 0 && subtotalCents < settings.minOrderCents;
  const minMeals = Math.max(0, settings.minMeals ?? 0);
  const belowMinMeals = itemCount > 0 && itemCount < minMeals;
  const mealsShort = belowMinMeals ? minMeals - itemCount : 0;

  return {
    itemCount,
    subtotalCents,
    subDiscountCents,
    firstOrderCents,
    couponCents,
    redeemCents,
    taxCents,
    deliveryFeeCents,
    processingFeeCents,
    feesCents,
    totalCents,
    belowMinimum,
    belowMinMeals,
    mealsShort,
  };
}
