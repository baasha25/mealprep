// A subscriber changes plan size — the Stripe and DB side. Rules in plan-change.ts.

import type Stripe from "stripe";
import { stripe, STRIPE_ENABLED, PLATFORM_CURRENCY } from "@/lib/stripe";
import { planDebitAtCancel } from "@/lib/plan-change";

export type StripePlanLine = { itemId: string; unitAmountCents: number; customerId: string; currency: string; balanceCents: number };

/**
 * The plan line on a Stripe subscription: the recurring item that is not the
 * delivery fee. Also returns the customer's balance, so the caller can tell
 * whether a credit or adjustment is already waiting on the next payment.
 */
export async function stripePlanLine(stripeSubscriptionId: string, stripeFeeItemId: string | null): Promise<StripePlanLine | null> {
  if (!STRIPE_ENABLED) return null;
  const sub = await stripe.subscriptions.retrieve(stripeSubscriptionId, { expand: ["items.data.price.product", "customer"] });
  const isFee = (it: Stripe.SubscriptionItem) => {
    if (stripeFeeItemId && it.id === stripeFeeItemId) return true;
    const product = it.price?.product;
    return typeof product === "object" && product !== null && "metadata" in product && product.metadata?.kind === "delivery_fee";
  };
  const item = sub.items.data.find((it) => !isFee(it));
  if (!item) return null;
  const customer = sub.customer;
  const customerId = typeof customer === "string" ? customer : customer.id;
  const balanceCents = typeof customer === "object" && customer !== null && "balance" in customer ? customer.balance ?? 0 : 0;
  return { itemId: item.id, unitAmountCents: item.price?.unit_amount ?? 0, customerId, currency: sub.currency, balanceCents };
}

/**
 * True when everything on the customer's balance came from plan changes (walks
 * back from the newest balance entry to the last time the balance was zero).
 * Plan changes stack correctly; a skip credit under one does not.
 */
export async function balanceIsOnlyPlanChanges(customerId: string, balanceCents: number): Promise<boolean> {
  return (await planChangeChain(customerId, balanceCents)) !== null;
}

/**
 * The plan-change entries that make up the whole balance, or null when the
 * balance holds anything else. `newestId` names the chain (for idempotency);
 * `since` is when the first of them was made (Unix seconds).
 */
async function planChangeChain(customerId: string, balanceCents: number): Promise<{ newestId: string; since: number } | null> {
  if (balanceCents === 0) return null;
  const list = await stripe.customers.listBalanceTransactions(customerId, { limit: 20 });
  let expected = balanceCents;
  for (const t of list.data) {
    if (t.ending_balance !== expected || t.metadata?.kind !== "plan_change") return null;
    expected = t.ending_balance - t.amount;
    if (expected === 0) return { newestId: list.data[0].id, since: t.created };
  }
  return null;
}

/**
 * Before a plan is cancelled: settle a bigger-plan difference still waiting on
 * the customer's balance. It was due on the next plan payment, which a cancel
 * removes, so without this the kitchen is never paid for the bigger box (and
 * the amount would hit the customer's first payment if they ever came back).
 *
 * If the bigger box was made (an order created after the change, not one being
 * cancelled with the plan), the amount moves off the balance onto a pending
 * invoice line, which the cancel's final invoice collects. If the plan ended
 * before the box was made, the amount is simply cleared. The balance is
 * cleared first, so a failure can never charge the customer twice.
 */
export async function settlePlanChangeDebitBeforeCancel(opts: { subscriptionId: string; stripeSubscriptionId: string; cancelledOrderIds?: readonly string[] }): Promise<"collect" | "forgive" | "leave"> {
  if (!STRIPE_ENABLED) return "leave";
  const s = await stripe.subscriptions.retrieve(opts.stripeSubscriptionId, { expand: ["customer"] });
  const customer = s.customer;
  if (typeof customer !== "object" || customer === null || !("balance" in customer)) return "leave";
  const balanceCents = customer.balance ?? 0;
  if (!(balanceCents > 0)) return "leave";
  const chain = await planChangeChain(customer.id, balanceCents);

  let deliveryMade = false;
  if (chain) {
    const { db } = await import("@/lib/db");
    const made = await db.order.count({
      where: {
        subscriptionId: opts.subscriptionId,
        createdAt: { gte: new Date(chain.since * 1000) },
        status: { notIn: ["canceled", "refunded"] },
        ...(opts.cancelledOrderIds?.length ? { id: { notIn: [...opts.cancelledOrderIds] } } : {}),
      },
    });
    deliveryMade = made > 0;
  }
  const decision = planDebitAtCancel({ balanceCents, onlyPlanChanges: chain !== null, deliveryMade });
  if (decision === "leave" || !chain) return "leave";

  const currency = s.currency || PLATFORM_CURRENCY;
  await stripe.customers.createBalanceTransaction(
    customer.id,
    {
      amount: -balanceCents,
      currency,
      description: decision === "collect" ? "Plan change difference moved to the final invoice" : "Plan change difference not charged: the plan ended before that delivery was made",
      metadata: { kind: "plan_change_settled", subscriptionId: opts.subscriptionId, outcome: decision },
    },
    { idempotencyKey: `plan-debit-clear-${chain.newestId}` },
  );
  if (decision === "collect") {
    await stripe.invoiceItems.create(
      {
        customer: customer.id,
        subscription: opts.stripeSubscriptionId,
        currency,
        amount: balanceCents,
        description: "Bigger plan: the difference for your last delivery",
        metadata: { kind: "plan_change_difference", subscriptionId: opts.subscriptionId },
      },
      { idempotencyKey: `plan-debit-item-${chain.newestId}` },
    );
  }
  return decision;
}

/**
 * The Stripe product a plan's line is priced against. Checkout's inline
 * product_data makes a one-off product that can't be re-priced, so each plan
 * gets one reusable product (found by metadata, created on first use).
 */
async function planProductFor(planId: string, name: string): Promise<string> {
  const found = await stripe.products.search({ query: `active:'true' AND metadata['kind']:'plan' AND metadata['planId']:'${planId}'`, limit: 1 });
  if (found.data[0]) return found.data[0].id;
  const created = await stripe.products.create({ name, metadata: { kind: "plan", planId } });
  return created.id;
}

/**
 * Move a Stripe subscription to a new plan price from its next payment (no
 * mid-cycle proration), and settle one cycle's difference on the customer's
 * balance: positive = added to the next payment, negative = taken off it. The
 * balance is used (not an invoice line) because it survives a pause. If the
 * price change fails after the balance was adjusted, the adjustment is undone.
 */
export async function applyStripePlanChange(opts: {
  stripeSubscriptionId: string;
  line: StripePlanLine;
  planId: string;
  productName: string;
  newChargeCents: number;
  intervalCount: 1 | 2;
  adjustCents: number;
  adjustDescription: string;
  subscriptionId: string;
}): Promise<void> {
  const { line } = opts;
  let adjusted = false;
  if (opts.adjustCents !== 0) {
    await stripe.customers.createBalanceTransaction(line.customerId, {
      amount: opts.adjustCents,
      currency: line.currency || PLATFORM_CURRENCY,
      description: opts.adjustDescription,
      metadata: { kind: "plan_change", subscriptionId: opts.subscriptionId, planId: opts.planId },
    });
    adjusted = true;
  }
  try {
    const product = await planProductFor(opts.planId, opts.productName);
    await stripe.subscriptionItems.update(line.itemId, {
      price_data: { currency: line.currency || PLATFORM_CURRENCY, product, unit_amount: opts.newChargeCents, recurring: { interval: "week", interval_count: opts.intervalCount } },
      proration_behavior: "none",
    });
    await stripe.subscriptions.update(opts.stripeSubscriptionId, { metadata: { planId: opts.planId } }).catch(() => undefined);
  } catch (err) {
    if (adjusted) {
      await stripe.customers
        .createBalanceTransaction(line.customerId, { amount: -opts.adjustCents, currency: line.currency || PLATFORM_CURRENCY, description: `Reversed: ${opts.adjustDescription}`, metadata: { kind: "plan_change_undo", subscriptionId: opts.subscriptionId } })
        .catch((e) => console.error(`[plan-change] could not undo the balance adjustment for ${opts.subscriptionId}:`, e));
    }
    throw err;
  }
}
