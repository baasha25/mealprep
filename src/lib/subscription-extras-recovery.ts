// Extras a subscriber owes must survive a pause and a cancel.
//
// Meals beyond the plan (and option upgrades) are billed "on the next plan
// payment": a pending Stripe invoice item tied to the subscription. Two things
// used to lose that money for the kitchen:
//
//   Pause  — a paused subscription's invoices are voided, and the pending item
//            is swept into the voided invoice with them.
//   Cancel — a plain cancel never raises another invoice, so the item stays
//            pending forever.
//
// So: when a plan comes back from a pause (or is about to be cancelled) any
// extras that went down with a voided invoice are issued again, and a cancel
// raises one final invoice for whatever is still owed. A paused plan is
// un-paused first, because Stripe voids the final invoice of a paused plan.
// (All four behaviours checked against Stripe test clocks, 2026-12-10.)

import type Stripe from "stripe";
import { stripe, STRIPE_ENABLED, PLATFORM_CURRENCY } from "@/lib/stripe";
import { settleBalanceBeforeCancel } from "@/lib/cancel-balance";

/**
 * Did this order's extras go uncollected? True when the invoice item no longer
 * exists, or the invoice it ended up on was voided. A still-pending item, or
 * one on an open/paid invoice, is fine.
 */
export function extrasWereLost(o: { itemMissing: boolean; invoiceId: string | null; invoiceStatus: string | null }): boolean {
  if (o.itemMissing) return true;
  if (!o.invoiceId) return false; // still pending: it will ride the next invoice
  return o.invoiceStatus === "void";
}

const LOOKBACK_DAYS = 180;
type ItemWithInvoice = Stripe.InvoiceItem & { invoice?: string | { id: string } | null };

/**
 * Re-issue extras that were swept into a voided invoice, so they land on the
 * plan's next real invoice. Best effort and safe to repeat: each order is
 * re-issued at most once per voided invoice. Returns what was put back.
 */
export async function recoverLostExtras(subscriptionId: string, opts: { exceptOrderIds?: readonly string[] } = {}): Promise<{ reissued: number; cents: number }> {
  const out = { reissued: 0, cents: 0 };
  if (!STRIPE_ENABLED) return out;
  const { db } = await import("@/lib/db");
  const sub = await db.subscription.findUnique({ where: { id: subscriptionId }, select: { stripeSubscriptionId: true } });
  if (!sub?.stripeSubscriptionId) return out;
  const orders = await db.order.findMany({
    where: {
      subscriptionId,
      extrasCents: { gt: 0 },
      stripeInvoiceItemId: { not: null },
      status: { notIn: ["canceled", "refunded"] },
      createdAt: { gte: new Date(Date.now() - LOOKBACK_DAYS * 86_400_000) },
      ...(opts.exceptOrderIds?.length ? { id: { notIn: [...opts.exceptOrderIds] } } : {}),
    },
    select: { id: true, extrasCents: true, stripeInvoiceItemId: true, deliveryDate: true },
  });
  let customerId: string | null = null;
  for (const o of orders) {
    try {
      let item: ItemWithInvoice | null = null;
      try {
        item = (await stripe.invoiceItems.retrieve(o.stripeInvoiceItemId!)) as ItemWithInvoice;
        if ((item as { deleted?: boolean }).deleted) item = null;
      } catch (err) {
        if ((err as { code?: string })?.code !== "resource_missing") throw err;
      }
      const invoiceId = item ? (typeof item.invoice === "string" ? item.invoice : item.invoice?.id ?? null) : null;
      const invoiceStatus = invoiceId ? (await stripe.invoices.retrieve(invoiceId)).status ?? null : null;
      if (!extrasWereLost({ itemMissing: !item, invoiceId, invoiceStatus })) continue;

      if (!customerId) {
        const ss = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId);
        customerId = typeof ss.customer === "string" ? ss.customer : ss.customer.id;
      }
      const when = o.deliveryDate ? o.deliveryDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "";
      const fresh = await stripe.invoiceItems.create(
        {
          customer: customerId,
          subscription: sub.stripeSubscriptionId,
          currency: PLATFORM_CURRENCY,
          amount: o.extrasCents,
          description: item?.description || `Extras${when ? ` · ${when}` : ""}`,
          metadata: { orderId: o.id, kind: "subscription_extras", reissuedFrom: o.stripeInvoiceItemId! },
        },
        { idempotencyKey: `extras-${o.id}-re-${invoiceId ?? "missing"}` },
      );
      await db.order.update({ where: { id: o.id }, data: { stripeInvoiceItemId: fresh.id } });
      out.reissued++;
      out.cents += o.extrasCents;
    } catch (err) {
      console.error(`[extras] could not re-issue extras for order ${o.id}:`, err);
    }
  }
  return out;
}

/**
 * Cancel a plan in Stripe and collect what is still owed. Un-pauses first (a
 * paused plan's final invoice would be voided), drops pending extras for
 * deliveries that are being cancelled with it, puts back any extras a pause
 * swallowed, settles the customer's balance, then cancels with one final invoice. With nothing owed, Stripe
 * raises no invoice. Throws only if the cancel itself fails. `refundedCents` is a
 * smaller-plan credit sent back to the customer's card (customer cancel only).
 */
export async function cancelPlanCollectingExtras(opts: { subscriptionId: string; stripeSubscriptionId: string; cancelledOrderIds?: readonly string[]; /** The customer cancelled (their paid-for delivery still goes out), not the kitchen. */ customerCancel?: boolean }): Promise<{ refundedCents: number }> {
  const id = opts.stripeSubscriptionId;
  try {
    const s = await stripe.subscriptions.retrieve(id);
    if (s.pause_collection) await stripe.subscriptions.update(id, { pause_collection: null });
  } catch (err) {
    console.error("[extras] un-pause before cancel failed:", err);
  }
  if (opts.cancelledOrderIds?.length) {
    const { db } = await import("@/lib/db");
    const dropped = await db.order.findMany({ where: { id: { in: [...opts.cancelledOrderIds] }, stripeInvoiceItemId: { not: null } }, select: { stripeInvoiceItemId: true } });
    for (const o of dropped) {
      // Only a still-pending item can be deleted; one already invoiced is left alone.
      await stripe.invoiceItems.del(o.stripeInvoiceItemId!).catch(() => undefined);
    }
  }
  await recoverLostExtras(opts.subscriptionId, { exceptOrderIds: opts.cancelledOrderIds }).catch((err) => console.error("[extras] recovery before cancel failed:", err));
  // Amounts waiting on the next plan payment (which a cancel removes): a
  // bigger-plan difference goes onto the final invoice if that bigger box was
  // made; a skip credit is cleared when the customer cancels, and a smaller-plan
  // credit is refunded to their card.
  const settled = await settleBalanceBeforeCancel(opts).catch((err) => {
    console.error("[cancel] settling the balance before cancel failed:", err);
    return null;
  });
  await stripe.subscriptions.cancel(id, { invoice_now: true });
  return { refundedCents: settled?.refundedCents ?? 0 };
}
