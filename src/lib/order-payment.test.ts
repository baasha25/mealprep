import { describe, it, expect } from "vitest";
import { orderRefFromSession, sessionPaymentIntentId, cardAmountDueCents, checkOrderPayment, type OrderForPayment } from "./order-payment";

describe("which order a checkout session pays for", () => {
  it("reads a plain storefront order", () => {
    expect(orderRefFromSession({ mode: "payment", metadata: { orderId: "ord_1" } })).toEqual({ orderId: "ord_1", catering: null });
  });
  it("reads a catering deposit, balance and full payment", () => {
    for (const kind of ["catering_deposit", "catering_balance", "catering_full"] as const) {
      expect(orderRefFromSession({ mode: "payment", metadata: { orderId: "ord_1", cateringRequestId: "req_1", kind } })).toEqual({ orderId: "ord_1", catering: { requestId: "req_1", kind } });
    }
  });
  it("ignores sessions that are not an order payment", () => {
    // A meal-plan subscription, kitchen software billing, a gift card purchase.
    expect(orderRefFromSession({ mode: "subscription", metadata: { orderId: "ord_1" } })).toBeNull();
    expect(orderRefFromSession({ mode: "subscription", metadata: { kind: "kitchen_billing", businessId: "b1" } })).toBeNull();
    expect(orderRefFromSession({ mode: "payment", metadata: { kind: "gift_card", businessId: "b1" } })).toBeNull();
    expect(orderRefFromSession({ mode: "payment", metadata: { kind: "gift_card", orderId: "ord_1" } })).toBeNull();
    expect(orderRefFromSession({ mode: "payment", metadata: null })).toBeNull();
    expect(orderRefFromSession({ mode: "payment", metadata: {} })).toBeNull();
  });
  it("never treats a catering session as a plain order", () => {
    // A catering kind with no request, or a request with no kind: settle nothing.
    expect(orderRefFromSession({ mode: "payment", metadata: { orderId: "ord_1", kind: "catering_deposit" } })).toBeNull();
    expect(orderRefFromSession({ mode: "payment", metadata: { orderId: "ord_1", cateringRequestId: "req_1" } })).toBeNull();
  });
});

describe("payment intent id", () => {
  it("reads it as a string or an expanded object", () => {
    expect(sessionPaymentIntentId({ payment_intent: "pi_1" })).toBe("pi_1");
    expect(sessionPaymentIntentId({ payment_intent: { id: "pi_2" } })).toBe("pi_2");
    expect(sessionPaymentIntentId({ payment_intent: null })).toBeNull();
    expect(sessionPaymentIntentId({})).toBeNull();
  });
});

describe("what the card was asked for", () => {
  it("is the total less any gift card applied, in cents", () => {
    expect(cardAmountDueCents({ totalCents: 8475, giftRedeemedCents: 0 })).toBe(8475);
    expect(cardAmountDueCents({ totalCents: 8475, giftRedeemedCents: 2500 })).toBe(5975);
    expect(cardAmountDueCents({ totalCents: 8475 })).toBe(8475);
    expect(cardAmountDueCents({ totalCents: 2000, giftRedeemedCents: 5000 })).toBe(0);
  });
});

describe("may this checkout mark the order paid", () => {
  const order: OrderForPayment = { businessId: "b1", type: "one_time", status: "pending", totalCents: 8475, giftRedeemedCents: 0 };
  const paid = { paymentStatus: "paid", amountTotalCents: 8475 };

  it("marks a pending order paid when the full amount was collected", () => {
    expect(checkOrderPayment({ ...paid, order })).toEqual({ ok: true, step: "mark_paid" });
    expect(checkOrderPayment({ ...paid, order, expectBusinessId: "b1" })).toEqual({ ok: true, step: "mark_paid" });
  });
  it("counts a gift card already applied to the order", () => {
    const withGift = { ...order, giftRedeemedCents: 2500 };
    expect(checkOrderPayment({ paymentStatus: "paid", amountTotalCents: 5975, order: withGift })).toEqual({ ok: true, step: "mark_paid" });
    expect(checkOrderPayment({ paymentStatus: "paid", amountTotalCents: 8475, order: withGift })).toEqual({ ok: false, reason: "amount_mismatch" });
  });
  it("does nothing until Stripe says the session is paid", () => {
    for (const paymentStatus of ["unpaid", "no_payment_required", null, undefined]) {
      expect(checkOrderPayment({ paymentStatus, amountTotalCents: 8475, order })).toEqual({ ok: false, reason: "not_paid" });
    }
  });
  it("refuses an amount that is not what the order asked for", () => {
    expect(checkOrderPayment({ paymentStatus: "paid", amountTotalCents: 100, order })).toEqual({ ok: false, reason: "amount_mismatch" });
    expect(checkOrderPayment({ paymentStatus: "paid", amountTotalCents: 8476, order })).toEqual({ ok: false, reason: "amount_mismatch" });
    expect(checkOrderPayment({ paymentStatus: "paid", amountTotalCents: null, order })).toEqual({ ok: false, reason: "amount_mismatch" });
  });
  it("refuses another kitchen's order", () => {
    expect(checkOrderPayment({ ...paid, order, expectBusinessId: "b2" })).toEqual({ ok: false, reason: "wrong_business" });
  });
  it("refuses an order that does not exist", () => {
    expect(checkOrderPayment({ ...paid, order: null })).toEqual({ ok: false, reason: "no_order" });
  });
  it("never settles a catering order this way (a deposit must not pay the whole event)", () => {
    expect(checkOrderPayment({ ...paid, order: { ...order, type: "catering" } })).toEqual({ ok: false, reason: "catering_order" });
    expect(checkOrderPayment({ ...paid, order: { ...order, type: "catering", status: "confirmed" } })).toEqual({ ok: false, reason: "catering_order" });
  });
  it("leaves an order that is already paid or further along exactly as it is", () => {
    for (const status of ["paid", "in_production", "packed", "out_for_delivery", "fulfilled"]) {
      expect(checkOrderPayment({ ...paid, order: { ...order, status } })).toEqual({ ok: true, step: "already_paid" });
    }
  });
  it("never brings a cancelled or refunded order back", () => {
    for (const status of ["canceled", "refunded"]) {
      expect(checkOrderPayment({ ...paid, order: { ...order, status } })).toEqual({ ok: false, reason: "order_closed" });
    }
  });
});
