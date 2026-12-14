// Gift cards a customer buys on the storefront — the pure rules (tested).
//
// A kitchen has always been able to issue a gift card by hand (Marketing →
// Gift cards). This adds the customer buying one themselves and paying by card.
// The card is stored value the kitchen owes, so three things must hold:
//   • it only exists once the money is confirmed (see gift-card-purchase.ts),
//   • its code cannot be guessed,
//   • refunding the purchase takes that money back off the card.
// No tax is charged on the purchase: tax is charged on the order the card pays for.

import { z } from "zod";

export const GIFT_MIN_CENTS = 1000; // $10
export const GIFT_MAX_CENTS = 50000; // $500
export const GIFT_PRESET_CENTS = [2500, 5000, 7500, 10000] as const;
export const GIFT_MESSAGE_MAX = 300;

/** Whole-dollar-or-cents amount a customer typed → cents, or why not. */
export function parseGiftAmount(input: string | number): { ok: true; cents: number } | { ok: false; message: string } {
  const n = typeof input === "number" ? input : Number(String(input).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n <= 0) return { ok: false, message: "Enter an amount." };
  const cents = Math.round(n * 100);
  return checkGiftAmountCents(cents);
}

export function checkGiftAmountCents(cents: number): { ok: true; cents: number } | { ok: false; message: string } {
  if (!Number.isInteger(cents)) return { ok: false, message: "Enter an amount." };
  if (cents < GIFT_MIN_CENTS) return { ok: false, message: `The smallest gift card is $${GIFT_MIN_CENTS / 100}.` };
  if (cents > GIFT_MAX_CENTS) return { ok: false, message: `The largest gift card is $${GIFT_MAX_CENTS / 100}.` };
  return { ok: true, cents };
}

// No 0/O/1/I, so a code read out over the phone or copied by hand is unambiguous.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 characters: one per 5 random bits

/**
 * A gift card code from random bytes: GIFT-XXXXXXXX (8 characters, 40 bits).
 * The caller supplies the bytes (crypto.randomBytes(8)) so this stays pure.
 */
export function giftCodeFromBytes(bytes: Uint8Array): string {
  if (bytes.length < 8) throw new Error("giftCodeFromBytes needs 8 random bytes");
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[bytes[i] & 31];
  return `GIFT-${s}`;
}

/**
 * Can a customer buy a gift card on this storefront right now? The kitchen has
 * to have switched it on, and there has to be a way to take the card payment:
 * the sales sandbox fakes it, everyone else needs Stripe and an unblocked kitchen.
 */
export function giftCardsPurchasable(o: { enabled: boolean; isDemo: boolean; cardBlocked: boolean; stripeEnabled: boolean }): boolean {
  if (!o.enabled) return false;
  if (o.isDemo) return true;
  return o.stripeEnabled && !o.cardBlocked;
}

/**
 * The purchase was refunded (in full or in part) on the buyer's card. Take what
 * was newly refunded off the card's balance, never below zero. Stripe reports
 * the running total refunded on the charge, so the newly refunded part is that
 * total less what we had already recorded; replaying the same event changes nothing.
 */
export function balanceAfterRefund(o: { balanceCents: number; refundedCents: number; chargeRefundedCents: number }): { balanceCents: number; refundedCents: number } {
  const total = Math.max(o.refundedCents, o.chargeRefundedCents);
  const newly = total - o.refundedCents;
  return { balanceCents: Math.max(0, o.balanceCents - newly), refundedCents: total };
}

/* --------------------- what travels through Stripe ---------------------- */

const clean = (max: number) => z.string().trim().max(max);

export const GiftPurchaseInput = z.object({
  amountCents: z.number().int(),
  recipientName: clean(80).min(1, "Who is it for?"),
  recipientEmail: z.string().trim().toLowerCase().email("Enter their email."),
  purchaserName: clean(80).min(1, "Enter your name."),
  purchaserEmail: z.string().trim().toLowerCase().email("Enter your email."),
  message: clean(GIFT_MESSAGE_MAX).optional().default(""),
});
export type GiftPurchase = z.infer<typeof GiftPurchaseInput>;

/** Stripe metadata values are strings of at most 500 characters. */
export function giftMetadata(businessId: string, g: GiftPurchase): Record<string, string> {
  return {
    kind: "gift_card",
    businessId,
    amountCents: String(g.amountCents),
    recipientName: g.recipientName,
    recipientEmail: g.recipientEmail,
    purchaserName: g.purchaserName,
    purchaserEmail: g.purchaserEmail,
    message: g.message ?? "",
  };
}

/** Read a paid Checkout Session's metadata back; null when it isn't a gift card purchase. */
export function giftFromMetadata(meta: Record<string, string> | null | undefined): { businessId: string; gift: GiftPurchase } | null {
  if (!meta || meta.kind !== "gift_card" || !meta.businessId) return null;
  const parsed = GiftPurchaseInput.safeParse({
    amountCents: Number(meta.amountCents),
    recipientName: meta.recipientName,
    recipientEmail: meta.recipientEmail,
    purchaserName: meta.purchaserName,
    purchaserEmail: meta.purchaserEmail,
    message: meta.message ?? "",
  });
  if (!parsed.success || !checkGiftAmountCents(parsed.data.amountCents).ok) return null;
  return { businessId: meta.businessId, gift: parsed.data };
}
