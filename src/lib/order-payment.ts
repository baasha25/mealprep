// A card payment for an order, confirmed from a Stripe Checkout Session — pure rules (tested).
//
// A storefront order (and each catering deposit / balance) is paid on Stripe's
// hosted checkout. Two callers then tell us the money landed: the customer's
// browser arriving on the thank-you page, and Stripe's webhook. Either may come
// first, both may come at once, and the browser may never come at all (closed
// tab, lost connection). These rules decide what a finished session is allowed
// to do; the writes live in src/lib/order-payment-data.ts.

export const CATERING_PAYMENT_KINDS = ["catering_full", "catering_deposit", "catering_balance"] as const;
export type CateringPaymentKind = (typeof CATERING_PAYMENT_KINDS)[number];

const isCateringKind = (v: unknown): v is CateringPaymentKind => (CATERING_PAYMENT_KINDS as readonly string[]).includes(v as string);

type SessionLike = {
  mode?: string | null;
  metadata?: Record<string, string> | null;
  payment_intent?: string | { id: string } | null;
};

export type OrderSessionRef = {
  orderId: string;
  /** Set when the session pays part or all of a catering event. */
  catering: { requestId: string; kind: CateringPaymentKind } | null;
};

/**
 * Which order a Checkout Session pays for, from the metadata we wrote when we
 * created it. Null for every other kind of session (a meal-plan subscription,
 * kitchen software billing, a gift card purchase), so callers can pass them all.
 */
export function orderRefFromSession(session: SessionLike): OrderSessionRef | null {
  if (session.mode !== "payment") return null;
  const m = session.metadata ?? {};
  const orderId = m.orderId;
  if (!orderId) return null;
  if (isCateringKind(m.kind)) {
    if (!m.cateringRequestId) return null;
    return { orderId, catering: { requestId: m.cateringRequestId, kind: m.kind } };
  }
  // Some other labelled purchase, or a catering session missing its kind: not
  // something to settle as a plain order.
  if (m.kind || m.cateringRequestId) return null;
  return { orderId, catering: null };
}

export function sessionPaymentIntentId(session: SessionLike): string | null {
  const pi = session.payment_intent;
  if (!pi) return null;
  return typeof pi === "string" ? pi : pi.id ?? null;
}

/** What the card was asked for at checkout: the order total less any gift card already applied. */
export function cardAmountDueCents(o: { totalCents: number; giftRedeemedCents?: number | null }): number {
  return Math.max(0, o.totalCents - (o.giftRedeemedCents ?? 0));
}

export type OrderForPayment = {
  businessId: string;
  type: string;
  status: string;
  totalCents: number;
  giftRedeemedCents?: number | null;
};

export type OrderPaymentCheck =
  /** `mark_paid`: the order is waiting on this payment. `already_paid`: it was confirmed before. */
  | { ok: true; step: "mark_paid" | "already_paid" }
  | { ok: false; reason: "not_paid" | "no_order" | "wrong_business" | "catering_order" | "amount_mismatch" | "order_closed" };

/**
 * May this finished checkout mark this (non-catering) order paid?
 * `expectBusinessId` is the storefront the customer is on (thank-you page); the
 * webhook has no such context and relies on the order id we put in the metadata.
 */
export function checkOrderPayment(i: {
  paymentStatus: string | null | undefined;
  amountTotalCents: number | null | undefined;
  order: OrderForPayment | null;
  expectBusinessId?: string;
}): OrderPaymentCheck {
  if (i.paymentStatus !== "paid") return { ok: false, reason: "not_paid" };
  if (!i.order) return { ok: false, reason: "no_order" };
  if (i.expectBusinessId && i.order.businessId !== i.expectBusinessId) return { ok: false, reason: "wrong_business" };
  // Catering money is counted payment by payment against the quote (a deposit
  // must never settle the whole event); it has its own path.
  if (i.order.type === "catering") return { ok: false, reason: "catering_order" };
  // What Stripe collected must be what this order asked the card for.
  if ((i.amountTotalCents ?? 0) !== cardAmountDueCents(i.order)) return { ok: false, reason: "amount_mismatch" };
  if (i.order.status === "pending") return { ok: true, step: "mark_paid" };
  // Never bring a cancelled or refunded order back to life.
  if (i.order.status === "canceled" || i.order.status === "refunded") return { ok: false, reason: "order_closed" };
  return { ok: true, step: "already_paid" };
}
