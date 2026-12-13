// Is a storefront ready for search engines?
//
// A kitchen's storefront is a public page from the day the kitchen is created,
// including while it is half-built: a prospect's kitchen we are setting up for
// them, or a new owner still loading their menu. Until the kitchen can take an
// order there is nothing a visitor from Google could do there, so it stays out
// of search: its pages say noindex and it is left out of the sitemaps. The
// storefront itself still opens for anyone with the link.
//
// "Can take an order" means a customer has a way to pay: the kitchen has
// connected Stripe (see card-payments.ts) or switched on pay by e-transfer.
// It lists itself the moment either is true; nobody has to remember a switch.

import { kitchenCardBlocked } from "@/lib/card-payments";
import { etransferOffer } from "@/lib/etransfer";

/** Pure (tested). */
export function storefrontListed(o: { isDemo: boolean; cardBlocked: boolean; etransferOn: boolean }): boolean {
  if (o.isDemo) return false;
  return !o.cardBlocked || o.etransferOn;
}

type KitchenLike = { isDemo: boolean; stripeChargesEnabled: boolean; stripeAccountId: string | null; settings?: Parameters<typeof etransferOffer>[0] | null };

/** Should search engines index this kitchen's storefront and find it in the sitemaps? */
export function kitchenListed(business: KitchenLike): boolean {
  return storefrontListed({ isDemo: business.isDemo, cardBlocked: kitchenCardBlocked(business), etransferOn: Boolean(business.settings && etransferOffer(business.settings)) });
}

export const NOINDEX = { index: false, follow: false } as const;
