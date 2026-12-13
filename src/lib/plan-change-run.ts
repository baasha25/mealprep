// A subscriber changes plan size — the Stripe and DB side. Rules in plan-change.ts.

import type Stripe from "stripe";
import { stripe, STRIPE_ENABLED, PLATFORM_CURRENCY } from "@/lib/stripe";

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

export type BalanceChain = { newestId: string; entries: { kind: string | null; amountCents: number; created: number }[] };

/**
 * The entries that make up the customer's whole balance: walks back from the
 * newest balance entry to the last time the balance was zero. Each entry keeps
 * the `kind` we stamped on it (plan_change, skip_credit); Stripe using part of
 * the balance on an invoice is kind "applied"; anything else Stripe made itself
 * has no kind. Null when the balance
 * is zero or can't be traced back to zero within the last 20 entries.
 */
export async function balanceChain(customerId: string, balanceCents: number): Promise<BalanceChain | null> {
  if (balanceCents === 0) return null;
  const list = await stripe.customers.listBalanceTransactions(customerId, { limit: 20 });
  const entries: BalanceChain["entries"] = [];
  let expected = balanceCents;
  for (const t of list.data) {
    if (t.ending_balance !== expected) return null;
    entries.push({ kind: t.type === "adjustment" ? t.metadata?.kind ?? null : t.type === "applied_to_invoice" ? "applied" : null, amountCents: t.amount, created: t.created });
    expected = t.ending_balance - t.amount;
    if (expected === 0) return { newestId: list.data[0].id, entries };
  }
  return null;
}

/**
 * True when everything on the customer's balance came from plan changes. Plan
 * changes stack correctly; a skip credit under one does not.
 */
export async function balanceIsOnlyPlanChanges(customerId: string, balanceCents: number): Promise<boolean> {
  const chain = await balanceChain(customerId, balanceCents);
  return chain !== null && chain.entries.every((e) => e.kind === "plan_change");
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
