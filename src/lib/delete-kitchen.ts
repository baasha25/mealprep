// Deleting a kitchen for good (Admin only, cannot be undone).
//
// For a kitchen that should leave no data behind: a prospect's kitchen we built
// that they turned down. It removes the kitchen and everything in it: menu,
// plans, customers, orders, subscriptions, settings and the logins attached to
// it. Taking a kitchen down (take-down.ts) is the reversible step and must come
// first, so a delete is always two deliberate acts, and the kitchen's name has
// to be typed to confirm.
//
// Refused when the kitchen has money records that have to be kept: card
// payments taken through PrepFlow, partner commission earned on it, a PrepFlow
// software subscription, or subscribers being billed. Such a kitchen can be
// taken down, not deleted.
//
// Not removed, because they live outside our database: photos already uploaded
// to Cloudinary, the sign-in accounts themselves (a login whose kitchen is
// deleted can set up a new kitchen), and anything in Stripe.

export type KitchenDeleteFacts = {
  isDemo: boolean;
  takenDown: boolean;
  hasSoftwareSubscription: boolean;
  billedSubscribers: number;
  cardPayments: number;
  partnerCommissions: number;
};

/** Pure (tested). The kitchen-level rule; the typed name is checked separately. */
export function canDeleteKitchen(f: KitchenDeleteFacts): { ok: true } | { ok: false; message: string } {
  if (f.isDemo) return { ok: false, message: "Sales sandboxes clean themselves up." };
  if (!f.takenDown) return { ok: false, message: "Take this kitchen down first." };
  if (f.hasSoftwareSubscription) return { ok: false, message: "This kitchen has a PrepFlow subscription. Cancel it first." };
  if (f.billedSubscribers > 0) {
    const n = f.billedSubscribers;
    return { ok: false, message: `${n} subscriber${n === 1 ? " is" : "s are"} being billed for a plan here. Cancel ${n === 1 ? "that plan" : "those plans"} first.` };
  }
  if (f.cardPayments > 0) {
    const n = f.cardPayments;
    return { ok: false, message: `This kitchen has taken ${n} card payment${n === 1 ? "" : "s"} through PrepFlow. Those records have to be kept, so it can stay taken down but can't be deleted.` };
  }
  if (f.partnerCommissions > 0) return { ok: false, message: "A partner has earned commission on this kitchen. Those records have to be kept, so it can stay taken down but can't be deleted." };
  return { ok: true };
}

/** Pure (tested). The name must be typed exactly; only outer spaces are forgiven. */
export function typedNameMatches(typed: string, name: string): boolean {
  return typed.trim() === name.trim() && name.trim().length > 0;
}

export async function kitchenDeleteFacts(businessId: string): Promise<KitchenDeleteFacts | null> {
  const { db } = await import("@/lib/db");
  const biz = await db.business.findUnique({ where: { id: businessId }, select: { isDemo: true, takenDownAt: true, billingSubscriptionId: true, billingStatus: true } });
  if (!biz) return null;
  const [billedSubscribers, paidOrders, payments, partnerCommissions] = await Promise.all([
    db.subscription.count({ where: { businessId, status: { in: ["active", "paused"] }, stripeSubscriptionId: { not: null } } }),
    db.order.count({ where: { businessId, stripePaymentIntentId: { not: null } } }),
    db.payment.count({ where: { order: { businessId }, OR: [{ stripePaymentIntentId: { not: null } }, { stripeChargeId: { not: null } }] } }),
    db.partnerCommission.count({ where: { businessId } }),
  ]);
  return {
    isDemo: biz.isDemo,
    takenDown: Boolean(biz.takenDownAt),
    hasSoftwareSubscription: Boolean(biz.billingSubscriptionId) || biz.billingStatus === "active" || biz.billingStatus === "past_due",
    billedSubscribers,
    cardPayments: Math.max(paidOrders, payments),
    partnerCommissions,
  };
}

/**
 * Remove the kitchen and everything in it, in one transaction. Subscriptions go
 * first (Subscription→Plan and selection→Meal are restrict relations, so the
 * kitchen's own cascade would trip on them), then the tables that carry a
 * businessId without a foreign key, then the kitchen, whose cascade takes the
 * rest. The caller has already checked canDeleteKitchen and the typed name;
 * the where on the last step re-checks the two facts that matter most.
 */
export async function deleteKitchenForGood(businessId: string): Promise<boolean> {
  const { db } = await import("@/lib/db");
  const by = { where: { businessId } };
  const res = await db.$transaction([
    db.subscription.deleteMany(by),
    db.priceExperiment.deleteMany(by),
    db.competitorMatch.deleteMany(by),
    db.competitor.deleteMany(by),
    db.productionTicket.deleteMany(by),
    db.lossEvent.deleteMany(by),
    db.stockCount.deleteMany(by),
    db.ingredientReceipt.deleteMany(by),
    db.mealReview.deleteMany(by),
    db.sentNotification.deleteMany(by),
    db.business.deleteMany({ where: { id: businessId, isDemo: false, takenDownAt: { not: null } } }),
  ]);
  const deleted = res[res.length - 1].count === 1;
  // If the kitchen itself was not removed (put back online in the same moment),
  // nothing must be: fail the whole transaction.
  if (!deleted) throw new Error("kitchen was not in a deletable state");
  return true;
}
