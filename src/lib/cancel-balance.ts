// Cancelling a plan: settle what is waiting on the customer's Stripe balance.
// Rules in cancel-final-delivery.ts (balanceAtCancel). Server only.

import { stripe, STRIPE_ENABLED, PLATFORM_CURRENCY } from "@/lib/stripe";
import { balanceChain } from "@/lib/plan-change-run";
import { balanceAtCancel } from "@/lib/cancel-final-delivery";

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
 *
 * The balance is adjusted first and the invoice line added second, so a
 * failure half-way can never charge the customer twice.
 */
export async function settleBalanceBeforeCancel(opts: { subscriptionId: string; stripeSubscriptionId: string; cancelledOrderIds?: readonly string[]; customerCancel?: boolean }): Promise<{ offsetCents: number; collectCents: number }> {
  const none = { offsetCents: 0, collectCents: 0 };
  if (!STRIPE_ENABLED) return none;
  const s = await stripe.subscriptions.retrieve(opts.stripeSubscriptionId, { expand: ["customer"] });
  const customer = s.customer;
  if (typeof customer !== "object" || customer === null || !("balance" in customer)) return none;
  const balanceCents = customer.balance ?? 0;
  if (balanceCents === 0) return none;
  const chain = await balanceChain(customer.id, balanceCents);
  if (!chain) return none;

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

  const plan = balanceAtCancel({ entries: chain.entries, clearSkipCredits: Boolean(opts.customerCancel), biggerBoxMade });
  const currency = s.currency || PLATFORM_CURRENCY;
  if (plan.offsetCents !== 0) {
    await stripe.customers.createBalanceTransaction(
      customer.id,
      {
        amount: plan.offsetCents,
        currency,
        description: "Plan cancelled: amounts waiting on the next payment settled",
        metadata: { kind: "cancel_settlement", subscriptionId: opts.subscriptionId, collected: String(plan.collectCents) },
      },
      { idempotencyKey: `cancel-balance-${chain.newestId}` },
    );
  }
  if (plan.collectCents > 0) {
    await stripe.invoiceItems.create(
      {
        customer: customer.id,
        subscription: opts.stripeSubscriptionId,
        currency,
        amount: plan.collectCents,
        description: "Bigger plan: the difference for your last delivery",
        metadata: { kind: "plan_change_difference", subscriptionId: opts.subscriptionId },
      },
      { idempotencyKey: `cancel-balance-item-${chain.newestId}` },
    );
  }
  return plan;
}
