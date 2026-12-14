// Turning a paid Stripe Checkout Session into a paid order.
//
// This is the only place a card payment marks an order paid. Two callers race
// to do it: the customer's browser landing on the thank-you page, and Stripe's
// webhook (which also covers the customer who closes the tab or loses their
// connection before that page loads). The order is claimed with a conditional
// update inside a transaction, so whichever caller arrives second finds it
// already paid, records nothing and sends nothing: one Payment row, and the
// confirmation emails exactly once, from whoever made the claim.
//
// The rules (what a session is allowed to settle) are in src/lib/order-payment.ts.

import type Stripe from "stripe";
import { db } from "@/lib/db";
import { orderRefFromSession, sessionPaymentIntentId, checkOrderPayment, type CateringPaymentKind } from "@/lib/order-payment";
import { recordCateringPayment, moneyState } from "@/lib/catering-data";
import { balanceDueAt } from "@/lib/catering-terms";
import { formatEventDate, cateringCode } from "@/lib/catering";
import { sendOrderConfirmation, sendOwnerNewOrder, sendCateringBalanceDue } from "@/lib/email";

export type OrderPaymentConfirmed = {
  orderId: string;
  businessId: string;
  /** True for the one caller that recorded this payment (and sent the emails). */
  recorded: boolean;
  /** Set for a catering payment: where the event's money stands after it. */
  catering: null | { settled: boolean; eventDate: Date; timezone: string; outstandingCents: number; dueLabel: string | null };
};

const DEFAULT_TZ = "America/Toronto";

/** Each email is best-effort on its own: a bounce must not undo a recorded payment or hide the other email. */
async function sendAll(mails: Promise<void>[]): Promise<void> {
  for (const r of await Promise.allSettled(mails)) if (r.status === "rejected") console.error("[order-payment] email failed:", r.reason);
}

/**
 * A Checkout Session finished. If it is a paid card payment for an order, mark
 * the order paid (once) and send the confirmation emails (once). Returns null
 * for anything else, or anything that does not check out, so callers can pass
 * every session. Safe to call any number of times, and concurrently.
 * `expectBusinessId` is the storefront the customer is on (thank-you page); the
 * webhook has no such context and trusts the order id we wrote into the
 * signed session ourselves.
 */
export async function confirmOrderPaymentSession(session: Stripe.Checkout.Session, expectBusinessId?: string): Promise<OrderPaymentConfirmed | null> {
  const ref = orderRefFromSession(session);
  if (!ref) return null;
  if (session.payment_status !== "paid") return null;
  const paymentIntentId = sessionPaymentIntentId(session);
  const paidCents = session.amount_total ?? 0;
  if (ref.catering) return confirmCateringPayment({ sessionId: session.id, orderId: ref.orderId, requestId: ref.catering.requestId, kind: ref.catering.kind, paidCents, paymentIntentId, expectBusinessId });

  const select = { id: true, businessId: true, type: true, status: true, totalCents: true, giftRedeemedCents: true } as const;
  const where = { id: ref.orderId, ...(expectBusinessId ? { businessId: expectBusinessId } : {}) };
  const order = await db.order.findFirst({ where, select });
  const check = checkOrderPayment({ paymentStatus: session.payment_status, amountTotalCents: paidCents, order, expectBusinessId });
  if (!order || !check.ok) {
    console.error(`[order-payment] session ${session.id} paid ${paidCents} for order ${ref.orderId} but was not applied: ${check.ok ? "no_order" : check.reason}`);
    return null;
  }
  const result = (recorded: boolean): OrderPaymentConfirmed => ({ orderId: order.id, businessId: order.businessId, recorded, catering: null });
  if (check.step === "already_paid") return result(false);

  // Claim the order: only one caller can move it off `pending`, and the
  // Payment row is written in the same transaction as that claim.
  const recorded = await db.$transaction(
    async (tx) => {
      const claim = await tx.order.updateMany({
        where: { id: order.id, businessId: order.businessId, status: "pending" },
        data: { status: "paid", stripePaymentIntentId: paymentIntentId },
      });
      if (claim.count !== 1) return false;
      await tx.payment.create({ data: { orderId: order.id, stripePaymentIntentId: paymentIntentId, amountCents: paidCents, status: "succeeded" } });
      return true;
    },
    { maxWait: 5_000, timeout: 15_000 },
  );
  if (recorded) {
    await sendAll([sendOrderConfirmation(order.id), sendOwnerNewOrder(order.id)]);
    return result(true);
  }
  // Lost the claim. Normally the other caller just confirmed it; make sure the
  // order was not cancelled in that instant instead.
  const latest = await db.order.findFirst({ where: { id: order.id, businessId: order.businessId }, select: { status: true } });
  if (!latest || latest.status === "pending" || latest.status === "canceled" || latest.status === "refunded") {
    console.error(`[order-payment] session ${session.id} paid ${paidCents} for order ${order.id} but the order is ${latest?.status ?? "gone"}`);
    return null;
  }
  return result(false);
}

/** A catering deposit, balance or full payment: one Payment row per checkout, counted against the quote. */
async function confirmCateringPayment(o: {
  sessionId: string;
  orderId: string;
  requestId: string;
  kind: CateringPaymentKind;
  paidCents: number;
  paymentIntentId: string | null;
  expectBusinessId?: string;
}): Promise<OrderPaymentConfirmed | null> {
  // The request must be the one this order belongs to (and, on the thank-you
  // page, this storefront's).
  const req = await db.cateringRequest.findFirst({
    where: { id: o.requestId, orderId: o.orderId, ...(o.expectBusinessId ? { businessId: o.expectBusinessId } : {}) },
    select: { id: true, businessId: true },
  });
  // The payment intent id is what makes a catering payment count only once.
  if (!req || !o.paymentIntentId || o.paidCents <= 0) {
    console.error(`[order-payment] catering session ${o.sessionId} paid ${o.paidCents} for order ${o.orderId} but was not applied: ${!req ? "no matching request" : !o.paymentIntentId ? "no payment intent" : "no amount"}`);
    return null;
  }
  const res = await recordCateringPayment(req.id, req.businessId, { amountCents: o.paidCents, stripePaymentIntentId: o.paymentIntentId });
  if (!res.ok) {
    console.error(`[order-payment] catering session ${o.sessionId} paid ${o.paidCents} for order ${o.orderId} but was not applied: ${res.message}`);
    return null;
  }
  const recorded = res.amountCents > 0;
  if (!recorded) {
    // Nothing recorded: either the other caller already did, or nothing was
    // owed any more (the event was paid twice). The second needs a refund.
    const seen = await db.payment.count({ where: { orderId: res.orderId, stripePaymentIntentId: o.paymentIntentId } });
    if (seen === 0) console.error(`[order-payment] catering session ${o.sessionId} paid ${o.paidCents} for order ${res.orderId} with nothing owed; it needs a refund`);
  }

  const r = await db.cateringRequest.findFirst({
    where: { id: req.id, businessId: req.businessId },
    include: {
      order: { select: { payments: { select: { amountCents: true, status: true, refundedAmountCents: true } } } },
      business: { select: { name: true, slug: true, brandColor: true, settings: { select: { timezone: true, cateringBalanceDays: true } } } },
    },
  });
  if (!r) return null;
  const tz = r.business.settings?.timezone || DEFAULT_TZ;
  const base = { orderId: res.orderId, businessId: req.businessId, recorded };

  if (res.settled) {
    if (recorded) {
      await sendAll([sendOrderConfirmation(res.orderId), ...(o.kind === "catering_full" ? [sendOwnerNewOrder(res.orderId)] : [])]);
    }
    return { ...base, catering: { settled: true, eventDate: r.eventDate, timezone: tz, outstandingCents: 0, dueLabel: null } };
  }

  // A deposit: the rest is due before the event.
  const money = moneyState(r);
  const due = r.balanceDueAt ?? balanceDueAt(r.eventDate, r.business.settings?.cateringBalanceDays ?? 7);
  if (!r.balanceDueAt) await db.cateringRequest.updateMany({ where: { id: r.id, businessId: req.businessId, balanceDueAt: null }, data: { balanceDueAt: due } });
  const dueLabel = Math.ceil((due.getTime() - Date.now()) / 86_400_000) <= 0 ? "due now" : `due ${formatEventDate(due, tz)}`;
  if (recorded) {
    await sendAll([
      sendCateringBalanceDue({
        businessId: req.businessId,
        to: r.email,
        businessName: r.business.name,
        brandColor: r.business.brandColor,
        code: cateringCode(r.id),
        eventDateLabel: formatEventDate(r.eventDate, tz),
        firstName: r.name.split(" ")[0],
        balanceCents: money.outstandingCents,
        dueLabel,
        quoteUrl: `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/store/${r.business.slug ?? ""}/catering/${r.token}`,
      }),
      sendOwnerNewOrder(res.orderId),
    ]);
  }
  return { ...base, catering: { settled: false, eventDate: r.eventDate, timezone: tz, outstandingCents: money.outstandingCents, dueLabel } };
}
