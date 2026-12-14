// A gift card bought on the storefront: turning a confirmed payment into a card.
//
// The card is created here and nowhere else, and only from a Checkout Session
// Stripe reports as paid. Two callers race to do it: the customer's browser
// landing on the thank-you page, and Stripe's webhook. The session id is unique
// on the card, so whichever arrives second finds the card already made and
// sends nothing; the emails go out exactly once, from whoever created it.

import { randomBytes } from "node:crypto";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { formatCents } from "@/lib/money";
import { giftCodeFromBytes, giftFromMetadata, balanceAfterRefund, type GiftPurchase } from "@/lib/gift-cards";
import { publicStoreUrls } from "@/lib/storefront";
import { sendGiftCard, sendGiftCardReceipt, sendOwnerGiftCardSold } from "@/lib/email";

export type GiftCardMade = { id: string; code: string; amountCents: number; recipientName: string | null; recipientEmail: string | null; created: boolean };

const isUniqueClash = (err: unknown) => typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";

/** A random, unguessable code that is free in this kitchen. */
export async function freeGiftCode(businessId: string): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = giftCodeFromBytes(randomBytes(8));
    const clash = await db.giftCard.findFirst({ where: { businessId, code }, select: { id: true } });
    if (!clash) return code;
  }
  throw new Error("could not find a free gift card code");
}

/**
 * Create the paid-for card and send the three emails (recipient, buyer, kitchen).
 * `sessionId` null is the sales sandbox, which never reaches Stripe.
 */
export async function createPurchasedGiftCard(o: {
  businessId: string;
  gift: GiftPurchase;
  amountCents: number;
  sessionId: string | null;
  paymentIntentId: string | null;
}): Promise<GiftCardMade | null> {
  const business = await db.business.findUnique({ where: { id: o.businessId }, select: { id: true, name: true, slug: true, brandColor: true, customDomain: true } });
  if (!business) return null;

  if (o.sessionId) {
    const existing = await db.giftCard.findUnique({ where: { stripeCheckoutSessionId: o.sessionId } });
    if (existing) return { id: existing.id, code: existing.code, amountCents: existing.amountCents, recipientName: existing.recipientName, recipientEmail: existing.recipientEmail, created: false };
  }

  let card;
  try {
    card = await db.giftCard.create({
      data: {
        businessId: business.id,
        code: await freeGiftCode(business.id),
        amountCents: o.amountCents,
        balanceCents: o.amountCents,
        source: "purchased",
        recipientName: o.gift.recipientName,
        recipientEmail: o.gift.recipientEmail,
        purchaserName: o.gift.purchaserName,
        purchaserEmail: o.gift.purchaserEmail,
        message: o.gift.message || null,
        stripeCheckoutSessionId: o.sessionId,
        stripePaymentIntentId: o.paymentIntentId,
      },
    });
  } catch (err) {
    // The other caller created it between our look and our write.
    if (o.sessionId && isUniqueClash(err)) {
      const existing = await db.giftCard.findUnique({ where: { stripeCheckoutSessionId: o.sessionId } });
      if (existing) return { id: existing.id, code: existing.code, amountCents: existing.amountCents, recipientName: existing.recipientName, recipientEmail: existing.recipientEmail, created: false };
    }
    throw err;
  }

  const amountLabel = formatCents(card.amountCents);
  const storeUrl = (await publicStoreUrls(business)).order;
  // Each email is best-effort on its own: a bounce must not hide the other two.
  const mails: Promise<void>[] = [
    sendGiftCard({ to: o.gift.recipientEmail, businessId: business.id, businessName: business.name, brandColor: business.brandColor, code: card.code, amountLabel, storeUrl, recipientName: o.gift.recipientName, fromName: o.gift.purchaserName, message: o.gift.message }),
    sendGiftCardReceipt({ to: o.gift.purchaserEmail, businessId: business.id, businessName: business.name, brandColor: business.brandColor, code: card.code, amountLabel, recipientName: o.gift.recipientName, recipientEmail: o.gift.recipientEmail, storeUrl }),
    sendOwnerGiftCardSold({ businessId: business.id, code: card.code, amountLabel, purchaserName: o.gift.purchaserName, purchaserEmail: o.gift.purchaserEmail, recipientName: o.gift.recipientName, recipientEmail: o.gift.recipientEmail }),
  ];
  for (const r of await Promise.allSettled(mails)) if (r.status === "rejected") console.error("[gift-card] email failed:", r.reason);

  return { id: card.id, code: card.code, amountCents: card.amountCents, recipientName: card.recipientName, recipientEmail: card.recipientEmail, created: true };
}

/**
 * A Checkout Session finished. If it is a paid gift card purchase, make the
 * card (once). Returns null for anything else, so callers can pass every session.
 * `expectBusinessId` is the storefront the customer is on (thank-you page); the
 * webhook has no such context and trusts the metadata we wrote ourselves.
 */
export async function fulfilGiftCardSession(session: Stripe.Checkout.Session, expectBusinessId?: string): Promise<GiftCardMade | null> {
  const parsed = giftFromMetadata(session.metadata as Record<string, string> | null);
  if (!parsed) return null;
  if (expectBusinessId && parsed.businessId !== expectBusinessId) return null;
  if (session.mode !== "payment" || session.payment_status !== "paid") return null;
  // What Stripe actually collected is the card's value; it must be what was asked for.
  const paid = session.amount_total ?? 0;
  if (paid !== parsed.gift.amountCents) {
    console.error(`[gift-card] session ${session.id} paid ${paid} but asked ${parsed.gift.amountCents}; not issuing`);
    return null;
  }
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  return createPurchasedGiftCard({ businessId: parsed.businessId, gift: parsed.gift, amountCents: paid, sessionId: session.id, paymentIntentId });
}

/**
 * The purchase was refunded on the buyer's card (Stripe `charge.refunded`).
 * Takes the newly refunded amount off the card. Returns false when the payment
 * was not a gift card purchase.
 */
export async function applyGiftCardRefund(paymentIntentId: string, chargeRefundedCents: number): Promise<boolean> {
  const card = await db.giftCard.findFirst({ where: { stripePaymentIntentId: paymentIntentId } });
  if (!card) return false;
  const next = balanceAfterRefund({ balanceCents: card.balanceCents, refundedCents: card.refundedCents, chargeRefundedCents });
  if (next.refundedCents === card.refundedCents) return true;
  // Guard on the old values so two deliveries of the event cannot both subtract.
  await db.giftCard.updateMany({
    where: { id: card.id, refundedCents: card.refundedCents, balanceCents: card.balanceCents },
    data: { balanceCents: next.balanceCents, refundedCents: next.refundedCents },
  });
  return true;
}
