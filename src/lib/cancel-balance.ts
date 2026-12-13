// Cancelling a plan: settle what is waiting on the customer's Stripe balance.
// Rules in cancel-final-delivery.ts (balanceAtCancel). Server only.

import type Stripe from "stripe";
import { stripe, STRIPE_ENABLED, PLATFORM_CURRENCY } from "@/lib/stripe";
import { balanceChain, type BalanceChain } from "@/lib/plan-change-run";
import { balanceAtCancel, creditRefundCents } from "@/lib/cancel-final-delivery";

type Opts = { subscriptionId: string; stripeSubscriptionId: string; cancelledOrderIds?: readonly string[]; customerCancel?: boolean };

/** What is on the customer's balance and what a cancel would do with it. Reads only. */
async function balancePlanAtCancel(opts: Opts, allowRefund: boolean) {
  const s = await stripe.subscriptions.retrieve(opts.stripeSubscriptionId, { expand: ["customer"] });
  const customer = s.customer;
  if (typeof customer !== "object" || customer === null || !("balance" in customer)) return null;
  const balanceCents = customer.balance ?? 0;
  if (balanceCents === 0) return null;
  const chain = await balanceChain(customer.id, balanceCents);
  if (!chain) return null;

  // Was the bigger box made? An order created since the first plan change in
  // the balance, still standing, and not one being cancelled with the plan.
  let biggerBoxMade = false;
  const planEntries = chain.entries.filter((e) => e.kind === "plan_change");
  if (planEntries.length) {
    const since = Math.min(...planEntries.map((e) => e.created));
    const { db } = await import("@/lib/db");
    const made = await db.order.count({
      where: {
        subscriptionId: opts.subscriptionId,
        createdAt: { gte: new Date(since * 1000) },
        status: { notIn: ["canceled", "refunded"] },
        ...(opts.cancelledOrderIds?.length ? { id: { notIn: [...opts.cancelledOrderIds] } } : {}),
      },
    });
    biggerBoxMade = made > 0;
  }
  const plan = balanceAtCancel({ entries: chain.entries, clearSkipCredits: Boolean(opts.customerCancel), biggerBoxMade, refundSmallerPlanCredit: allowRefund });
  return { plan, chain, customerId: customer.id, currency: s.currency || PLATFORM_CURRENCY };
}

/**
 * The card charge behind the newest plan payment made with real money: the one
 * a smaller-plan credit was meant to come off. Null when there is none.
 */
async function lastPlanCharge(stripeSubscriptionId: string): Promise<Stripe.Charge | null> {
  const invoices = await stripe.invoices.list({ subscription: stripeSubscriptionId, status: "paid", limit: 10 });
  const invoice = invoices.data.find((i) => (i.amount_paid ?? 0) > 0 && (i.billing_reason === "subscription_create" || i.billing_reason === "subscription_cycle"));
  if (!invoice?.id) return null;
  const payments = await stripe.invoicePayments.list({ invoice: invoice.id, status: "paid", limit: 5 });
  for (const p of payments.data) {
    const pi = p.payment?.payment_intent;
    const direct = p.payment?.charge;
    let chargeId: string | null = null;
    if (pi) {
      const intent = await stripe.paymentIntents.retrieve(typeof pi === "string" ? pi : pi.id);
      const latest = intent.latest_charge;
      chargeId = typeof latest === "string" ? latest : latest?.id ?? null;
    } else if (direct) {
      chargeId = typeof direct === "string" ? direct : direct.id;
    }
    if (!chargeId) continue;
    const charge = await stripe.charges.retrieve(chargeId);
    if (charge.status === "succeeded") return charge;
  }
  return null;
}

/**
 * Send a smaller-plan credit back to the card it was paid with. Connect-aware,
 * like the kitchen's own refund: the transfer to the kitchen is reversed and
 * the platform fee returned for the refunded part. Returns the cents refunded
 * (0 when that payment has already been refunded in full). Throws when the
 * payment can't be found or Stripe refuses, so the caller can leave the credit
 * where it is.
 */
async function refundPlanCredit(opts: Opts, owedCents: number, chain: BalanceChain): Promise<number> {
  const charge = await lastPlanCharge(opts.stripeSubscriptionId);
  if (!charge) throw new Error("no plan payment found to refund against");
  const amount = creditRefundCents({ owedCents, chargeAmountCents: charge.amount, chargeRefundedCents: charge.amount_refunded });
  if (amount <= 0) return 0;
  const connected = Boolean(charge.transfer_data?.destination);
  await stripe.refunds.create(
    {
      charge: charge.id,
      amount,
      reason: "requested_by_customer",
      metadata: { kind: "plan_change_credit", subscriptionId: opts.subscriptionId, by: "cancel" },
      ...(connected ? { reverse_transfer: true, refund_application_fee: true } : {}),
    },
    { idempotencyKey: `cancel-plan-credit-${chain.newestId}` },
  );
  return amount;
}

/** What a cancel (by the customer, or by the kitchen) would send back to the card for a smaller-plan credit. Reads only; 0 when nothing or unsure. */
export async function creditRefundAtCancel(opts: { subscriptionId: string; stripeSubscriptionId: string; customerCancel: boolean }): Promise<number> {
  if (!STRIPE_ENABLED) return 0;
  const found = await balancePlanAtCancel(opts, true);
  if (!found || found.plan.refundCents <= 0) return 0;
  const charge = await lastPlanCharge(opts.stripeSubscriptionId);
  if (!charge) return 0;
  return creditRefundCents({ owedCents: found.plan.refundCents, chargeAmountCents: charge.amount, chargeRefundedCents: charge.amount_refunded });
}

/**
 * Before a plan is cancelled in Stripe. The customer's balance only ever holds
 * amounts meant for the next plan payment, which a cancel removes:
 *
 * - A bigger-plan difference: moved onto a pending invoice line (so the
 *   cancel's final invoice collects it) when that bigger box was made — an
 *   order created after the change that isn't being cancelled with the plan —
 *   and simply cleared when it never was.
 * - A skip credit, when the CUSTOMER cancels: cleared. The payment it refunded
 *   is the one that pays for their last delivery. Left in place it would also
 *   quietly pay the final invoice's extras, or their first payment if they
 *   came back.
 * - A smaller-plan credit, whoever cancels: refunded to their card and taken
 *   off the balance. They paid for a delivery at the old, higher price and it
 *   was (or would have been) made at the smaller size; with no next payment
 *   there is nothing left for the credit to come off. This includes what is
 *   left of a credit that was bigger than the next payment. On a kitchen
 *   cancel a skip credit beside it is still left for the kitchen to decide.
 *
 * Order matters. The refund goes out first and the balance is adjusted second:
 * if the refund fails, the credit is simply left where it was (as it always
 * used to be), never lost. The invoice line is added last, so a failure
 * half-way can never charge the customer twice. Every step carries a key tied
 * to the balance it read, so running it twice does each thing once.
 */
export async function settleBalanceBeforeCancel(opts: Opts): Promise<{ offsetCents: number; collectCents: number; refundedCents: number }> {
  const none = { offsetCents: 0, collectCents: 0, refundedCents: 0 };
  if (!STRIPE_ENABLED) return none;
  let found = await balancePlanAtCancel(opts, true);
  if (!found) return none;

  let refundedCents = 0;
  if (found.plan.refundCents > 0) {
    try {
      refundedCents = await refundPlanCredit(opts, found.plan.refundCents, found.chain);
    } catch (err) {
      console.error(`[cancel] could not refund the smaller-plan credit for ${opts.subscriptionId}; it stays on the customer's balance:`, err);
      found = await balancePlanAtCancel(opts, false);
      if (!found) return none;
    }
  }

  const { plan, chain, customerId, currency } = found;
  if (plan.offsetCents !== 0) {
    await stripe.customers.createBalanceTransaction(
      customerId,
      {
        amount: plan.offsetCents,
        currency,
        description: refundedCents > 0 ? "Plan cancelled: smaller-plan credit refunded to card" : "Plan cancelled: amounts waiting on the next payment settled",
        metadata: { kind: "cancel_settlement", subscriptionId: opts.subscriptionId, collected: String(plan.collectCents), refunded: String(refundedCents) },
      },
      { idempotencyKey: `cancel-balance-${chain.newestId}` },
    );
  }
  if (plan.collectCents > 0) {
    await stripe.invoiceItems.create(
      {
        customer: customerId,
        subscription: opts.stripeSubscriptionId,
        currency,
        amount: plan.collectCents,
        description: "Bigger plan: the difference for your last delivery",
        metadata: { kind: "plan_change_difference", subscriptionId: opts.subscriptionId },
      },
      { idempotencyKey: `cancel-balance-item-${chain.newestId}` },
    );
  }
  return { offsetCents: plan.offsetCents, collectCents: plan.collectCents, refundedCents };
}
