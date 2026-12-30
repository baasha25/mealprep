// Is this the customer's first order with this kitchen? (database access)
//
// "First" means: no earlier order that went ahead, and no plan. Concretely a
// customer has ordered before when, at this kitchen, they have
//   - any order that is not canceled or refunded, other than an unpaid card
//     checkout (an abandoned checkout is not an order), or
//   - any plan subscription, in any state (their first box may not exist yet).
// An order waiting on its e-transfer counts, so the discount cannot be taken
// twice by placing two e-transfer orders before paying either. Order history
// imported from a kitchen's old system counts too: those people are not new.
//
// Known limit, by design: a customer is their email address. A new address is a
// new customer, exactly as with any first-order offer.

import { db } from "@/lib/db";
import { isFirstOrder, priorOrderWhere } from "@/lib/discounts";

/**
 * The first-order discount (basis points) this email gets at this kitchen right
 * now: the kitchen's setting when they have never ordered, otherwise 0.
 */
export async function firstOrderBpsFor(o: { businessId: string; email: string | null | undefined; settingBps: number }): Promise<number> {
  const bps = Math.max(0, o.settingBps || 0);
  const email = (o.email ?? "").trim().toLowerCase();
  if (bps === 0 || !email) return 0;
  const customer = await db.customer.findFirst({ where: { businessId: o.businessId, email }, select: { id: true } });
  if (!customer) return bps;
  const [priorOrders, subscriptions] = await Promise.all([
    db.order.count({ where: { businessId: o.businessId, customerId: customer.id, ...priorOrderWhere } }),
    db.subscription.count({ where: { businessId: o.businessId, customerId: customer.id } }),
  ]);
  return isFirstOrder({ priorOrders, subscriptions }) ? bps : 0;
}
