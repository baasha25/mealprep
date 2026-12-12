// A kitchen takes card payments only once it has connected its own Stripe account.
//
// Card charges are routed to the kitchen's connected account. Before a kitchen
// connects, there is nowhere of theirs to send the money, and the old fallback
// left the charge on PrepFlow's own account. That is fine in test mode (local,
// staging) and it is how a not-yet-connected kitchen is tried out there, but
// with live keys it would take a real customer's money for a kitchen that has
// not gone live. So in live mode an unconnected kitchen takes no card payments:
// one-time checkout, plan sign-up and catering all refuse before charging.
//
// The sales sandbox (isDemo) never reaches Stripe at all, so it is not blocked.

import { STRIPE_LIVE } from "@/lib/stripe";

/** Pure (tested). */
export function cardPaymentsBlocked(o: { liveMode: boolean; isDemo: boolean; chargesEnabled: boolean; accountId: string | null | undefined }): boolean {
  if (!o.liveMode || o.isDemo) return false;
  return !(o.chargesEnabled && o.accountId);
}

/** Is this kitchen unable to take a card payment right now? */
export function kitchenCardBlocked(business: { isDemo: boolean; stripeChargesEnabled: boolean; stripeAccountId: string | null }): boolean {
  return cardPaymentsBlocked({ liveMode: STRIPE_LIVE, isDemo: business.isDemo, chargesEnabled: business.stripeChargesEnabled, accountId: business.stripeAccountId });
}

export const CARD_NOT_READY = "This kitchen isn't taking card payments yet. Please check back soon.";
export const CARD_NOT_READY_ETRANSFER = "This kitchen isn't taking card payments yet. Please pay by e-transfer.";
export const CARD_NOT_READY_CATERING = "This kitchen isn't taking card payments yet. Please contact the kitchen to arrange payment.";
