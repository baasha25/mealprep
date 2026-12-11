// Skipping a delivery credits that cycle's payment — the Stripe side.
//
// The credit is a customer BALANCE credit, not a negative invoice line. Both
// make the next plan invoice come to $0, but only the balance survives a pause:
// a paused subscription's invoices are voided, a pending negative line is swept
// into the voided invoice and lost, while an unused balance stays on the
// customer and applies to the first invoice after they resume. (Checked against
// Stripe test clocks, 2026-12-10.)

import { stripe, STRIPE_ENABLED } from "@/lib/stripe";
import { skipCreditCents } from "@/lib/subscriptions";

export type SkipCreditResult = { ok: true; cents: number } | { ok: false };

/**
 * Credit one billing period for a skipped delivery. Idempotent per
 * subscription + delivery date, so a double click or a retry never credits
 * twice. A subscription that Stripe isn't billing needs no credit.
 */
export async function creditSkippedCycle(opts: { subscriptionId: string; stripeSubscriptionId: string | null; deliveryDate: Date }): Promise<SkipCreditResult> {
  if (!STRIPE_ENABLED || !opts.stripeSubscriptionId) return { ok: true, cents: 0 };
  try {
    const sub = await stripe.subscriptions.retrieve(opts.stripeSubscriptionId);
    const cents = skipCreditCents(sub.items.data.map((it) => ({ unitAmountCents: it.price?.unit_amount, quantity: it.quantity })));
    if (cents <= 0) return { ok: true, cents: 0 };
    const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
    const day = opts.deliveryDate.toISOString().slice(0, 10);
    await stripe.customers.createBalanceTransaction(
      customer,
      {
        amount: -cents, // negative = credit toward the next invoice
        currency: sub.currency,
        description: `Skipped delivery · ${opts.deliveryDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}`,
        metadata: { kind: "skip_credit", subscriptionId: opts.subscriptionId, deliveryDate: day },
      },
      { idempotencyKey: `skip-credit-${opts.subscriptionId}-${day}` },
    );
    return { ok: true, cents };
  } catch (err) {
    console.error(`[stripe] skip credit failed for subscription ${opts.subscriptionId}:`, err);
    return { ok: false };
  }
}
