"use server";

import { headers } from "next/headers";
import { rateLimit, clientIp } from "@/lib/ratelimit";
import { stripe, STRIPE_ENABLED, PLATFORM_CURRENCY } from "@/lib/stripe";
import { getStorefrontBusiness } from "@/lib/storefront";
import { kitchenCardBlocked } from "@/lib/card-payments";
import { formatCents } from "@/lib/money";
import { GiftPurchaseInput, checkGiftAmountCents, giftCardsPurchasable, giftMetadata } from "@/lib/gift-cards";
import { createPurchasedGiftCard } from "@/lib/gift-card-purchase";

export type BuyGiftCardResult =
  | { ok: true; checkoutUrl: string }
  | { ok: true; demoCardId: string }
  | { ok: false; message: string };

/**
 * Storefront: a customer buys a gift card. Nothing is created here for a real
 * kitchen: we hand the customer to Stripe Checkout with the details riding in
 * the session's metadata, and the card is made once Stripe says it is paid
 * (thank-you page or webhook, whichever comes first).
 */
export async function buyGiftCard(input: {
  slug: string;
  amountCents: number;
  recipientName: string;
  recipientEmail: string;
  purchaserName: string;
  purchaserEmail: string;
  message?: string;
}): Promise<BuyGiftCardResult> {
  if (!(await rateLimit("gift-card-buy", await clientIp(), 10, "10 m")).ok) return { ok: false, message: "Too many attempts. Try again in a few minutes." };

  const business = await getStorefrontBusiness(input.slug);
  if (!business?.settings) return { ok: false, message: "Store unavailable." };
  const s = business.settings;
  if (!giftCardsPurchasable({ enabled: s.giftCardsOnline, isDemo: business.isDemo, cardBlocked: kitchenCardBlocked(business), stripeEnabled: STRIPE_ENABLED })) {
    return { ok: false, message: "This kitchen isn't selling gift cards online right now." };
  }

  const parsed = GiftPurchaseInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the details and try again." };
  const gift = parsed.data;
  const amount = checkGiftAmountCents(gift.amountCents);
  if (!amount.ok) return { ok: false, message: amount.message };

  // Sales sandbox: never touch Stripe. Make the card straight away so a
  // prospect sees it land in Marketing (emails are suppressed under the demo cookie).
  if (business.isDemo) {
    const made = await createPurchasedGiftCard({ businessId: business.id, gift, amountCents: amount.cents, sessionId: null, paymentIntentId: null });
    if (!made) return { ok: false, message: "Store unavailable." };
    return { ok: true, demoCardId: made.id };
  }

  const h = await headers();
  const origin = h.get("origin") ?? process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  // Same routing as a one-time order: to the kitchen's own Stripe account, with
  // PrepFlow's platform fee. The fee is taken here, where the money moves; the
  // order a gift card later pays for charges no card, so it is not taken twice.
  const connected = business.stripeChargesEnabled && business.stripeAccountId;
  try {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      customer_email: gift.purchaserEmail,
      metadata: giftMetadata(business.id, gift),
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: PLATFORM_CURRENCY,
            unit_amount: amount.cents,
            product_data: { name: `${business.name} gift card`, description: `${formatCents(amount.cents)} for ${gift.recipientName}` },
          },
        },
      ],
      ...(connected
        ? {
            payment_intent_data: {
              on_behalf_of: business.stripeAccountId!,
              application_fee_amount: Math.round((amount.cents * (s.platformFeeBps ?? 0)) / 10000),
              transfer_data: { destination: business.stripeAccountId! },
            },
          }
        : {}),
      success_url: `${origin}/store/${input.slug}/gift-card/thanks?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/store/${input.slug}/gift-card?canceled=1`,
    });
    if (!session.url) return { ok: false, message: "We couldn't start the payment. Please try again." };
    return { ok: true, checkoutUrl: session.url };
  } catch (err) {
    console.error("[gift-card] could not create checkout session", err);
    return { ok: false, message: "We couldn't start the payment. Please try again." };
  }
}
