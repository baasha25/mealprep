import { describe, it, expect } from "vitest";
import { firstOrderDiscountCents, discountedPerMealCents, planListPerMealCents, planFirstOrderDiscountCents, applyPendingFirstOrder, bpsLabel, isFirstOrder, priorOrderWhere } from "./discounts";
import { computeOrder, type PricingSettings } from "./pricing";

const settings: PricingSettings = { subDiscountBps: 1500, taxRateBps: 1300, deliveryFeeCents: 500, processingFeeCents: 0, minOrderCents: 0 };
const lines = [{ priceCents: 1300, qty: 6 }]; // $78.00

describe("firstOrderDiscountCents", () => {
  it("takes the percent off, rounded to the cent", () => {
    expect(firstOrderDiscountCents(7800, 500)).toBe(390);
    expect(firstOrderDiscountCents(1333, 500)).toBe(67); // 66.65 rounds up
    expect(firstOrderDiscountCents(7800, 750)).toBe(585);
  });
  it("is 0 when off, and never more than the base", () => {
    expect(firstOrderDiscountCents(7800, 0)).toBe(0);
    expect(firstOrderDiscountCents(0, 500)).toBe(0);
    expect(firstOrderDiscountCents(7800, 20000)).toBe(7800);
    expect(firstOrderDiscountCents(7800, -500)).toBe(0);
    expect(firstOrderDiscountCents(-100, 500)).toBe(0);
  });
});

describe("discountedPerMealCents (weekly plan discount)", () => {
  it("takes the percent off the regular per-meal price", () => {
    expect(discountedPerMealCents(1300, 500)).toBe(1235);
    expect(discountedPerMealCents(1368, 500)).toBe(1300); // 68.4 off rounds to 68
    expect(discountedPerMealCents(1300, 0)).toBe(1300);
  });
  it("never goes below zero", () => {
    expect(discountedPerMealCents(1300, 10000)).toBe(0);
    expect(discountedPerMealCents(1300, 99999)).toBe(0);
  });
  it("an older plan with no regular price uses its own price", () => {
    expect(planListPerMealCents({ perMealPriceCents: 1300, listPerMealPriceCents: null })).toBe(1300);
    expect(planListPerMealCents({ perMealPriceCents: 1235, listPerMealPriceCents: 1300 })).toBe(1300);
  });
  it("re-pricing from the regular price is stable: 5% then 0% gives the regular price back", () => {
    const list = 1399;
    const at5 = discountedPerMealCents(list, 500);
    expect(at5).toBe(1329);
    expect(discountedPerMealCents(list, 0)).toBe(list); // never compounds, always from list
  });
});

describe("planFirstOrderDiscountCents", () => {
  it("is the percent of one week of meals", () => {
    expect(planFirstOrderDiscountCents({ mealsPerWeek: 6, perMealPriceCents: 1300, bps: 500 })).toBe(390);
    expect(planFirstOrderDiscountCents({ mealsPerWeek: 10, perMealPriceCents: 1310, bps: 500 })).toBe(655);
    expect(planFirstOrderDiscountCents({ mealsPerWeek: 6, perMealPriceCents: 1300, bps: 0 })).toBe(0);
  });
});

describe("applyPendingFirstOrder", () => {
  it("takes the waiting discount, capped at the box's meals", () => {
    expect(applyPendingFirstOrder({ pendingCents: 390, subtotalCents: 7800 })).toBe(390);
    expect(applyPendingFirstOrder({ pendingCents: 390, subtotalCents: 200 })).toBe(200);
    expect(applyPendingFirstOrder({ pendingCents: 0, subtotalCents: 7800 })).toBe(0);
    expect(applyPendingFirstOrder({ pendingCents: -5, subtotalCents: 7800 })).toBe(0);
  });
});

describe("bpsLabel", () => {
  it("drops needless decimals", () => {
    expect(bpsLabel(500)).toBe("5");
    expect(bpsLabel(750)).toBe("7.5");
    expect(bpsLabel(1225)).toBe("12.25");
    expect(bpsLabel(0)).toBe("0");
  });
});

describe("computeOrder with a first-order discount", () => {
  it("comes off the subtotal before tax, and not off fees", () => {
    const t = computeOrder({ lines, settings, subscribe: false, firstOrderBps: 500 });
    expect(t.firstOrderCents).toBe(390);
    expect(t.couponCents).toBe(0);
    expect(t.taxCents).toBe(Math.round((7800 - 390) * 0.13)); // 963
    expect(t.totalCents).toBe(7800 - 390 + 963 + 500);
  });
  it("is absent unless the server passes it", () => {
    const t = computeOrder({ lines, settings, subscribe: false });
    expect(t.firstOrderCents).toBe(0);
    expect(t.totalCents).toBe(7800 + Math.round(7800 * 0.13) + 500);
  });
  it("applies after the subscription discount", () => {
    const t = computeOrder({ lines, settings, subscribe: true, firstOrderBps: 500 });
    expect(t.subDiscountCents).toBe(1170);
    expect(t.firstOrderCents).toBe(Math.round((7800 - 1170) * 0.05)); // 332 (331.5 rounds up)
  });
  it("does not stack with a coupon: the larger one wins", () => {
    const weaker = computeOrder({ lines, settings, subscribe: false, firstOrderBps: 500, coupon: { type: "flat", value: 200 } });
    expect(weaker.firstOrderCents).toBe(390);
    expect(weaker.couponCents).toBe(0);
    const stronger = computeOrder({ lines, settings, subscribe: false, firstOrderBps: 500, coupon: { type: "percent", value: 10 } });
    expect(stronger.firstOrderCents).toBe(0);
    expect(stronger.couponCents).toBe(780);
  });
  it("a tie goes to the code the customer typed", () => {
    const t = computeOrder({ lines, settings, subscribe: false, firstOrderBps: 500, coupon: { type: "percent", value: 5 } });
    expect(t.couponCents).toBe(390);
    expect(t.firstOrderCents).toBe(0);
  });
  it("points can only cover what is left after it", () => {
    const t = computeOrder({ lines, settings, subscribe: false, firstOrderBps: 500, redeemCents: 100000 });
    expect(t.redeemCents).toBe(7800 - 390);
    expect(t.taxCents).toBe(0);
    expect(t.totalCents).toBe(500); // only the delivery fee is left
  });
  it("an empty cart has no discount and no total", () => {
    const t = computeOrder({ lines: [], settings, subscribe: false, firstOrderBps: 500 });
    expect(t.firstOrderCents).toBe(0);
    expect(t.totalCents).toBe(0);
  });
});

describe("isFirstOrder", () => {
  it("is only true with no earlier order and no plan", () => {
    expect(isFirstOrder({ priorOrders: 0, subscriptions: 0 })).toBe(true);
    expect(isFirstOrder({ priorOrders: 1, subscriptions: 0 })).toBe(false);
    expect(isFirstOrder({ priorOrders: 0, subscriptions: 1 })).toBe(false);
  });
  it("counts everything except canceled, refunded and never-paid card checkouts", () => {
    expect(priorOrderWhere.status.notIn).toEqual(["canceled", "refunded"]);
    expect(priorOrderWhere.NOT).toEqual({ status: "pending", paymentMethod: null });
  });
});
