import { describe, it, expect } from "vitest";
import {
  parseGiftAmount,
  checkGiftAmountCents,
  giftCodeFromBytes,
  giftCardsPurchasable,
  balanceAfterRefund,
  giftMetadata,
  giftFromMetadata,
  GiftPurchaseInput,
  GIFT_MIN_CENTS,
  GIFT_MAX_CENTS,
} from "./gift-cards";

const gift = {
  amountCents: 7500,
  recipientName: "Priya",
  recipientEmail: "priya@example.com",
  purchaserName: "Sam",
  purchaserEmail: "sam@example.com",
  message: "Merry Christmas",
};

describe("gift card amount", () => {
  it("turns what a customer typed into cents", () => {
    expect(parseGiftAmount("75")).toEqual({ ok: true, cents: 7500 });
    expect(parseGiftAmount("$75.50")).toEqual({ ok: true, cents: 7550 });
    expect(parseGiftAmount(" 1,00 ")).toEqual({ ok: true, cents: 10000 });
    expect(parseGiftAmount(19.99)).toEqual({ ok: true, cents: 1999 });
  });
  it("refuses nothing, junk and negatives", () => {
    for (const bad of ["", "abc", "0", "-20"]) expect(parseGiftAmount(bad).ok).toBe(false);
  });
  it("holds the smallest and largest card", () => {
    expect(checkGiftAmountCents(GIFT_MIN_CENTS).ok).toBe(true);
    expect(checkGiftAmountCents(GIFT_MIN_CENTS - 1).ok).toBe(false);
    expect(checkGiftAmountCents(GIFT_MAX_CENTS).ok).toBe(true);
    expect(checkGiftAmountCents(GIFT_MAX_CENTS + 1).ok).toBe(false);
    expect(checkGiftAmountCents(2500.5).ok).toBe(false);
  });
});

describe("gift card code", () => {
  it("is GIFT- plus eight unambiguous characters", () => {
    const code = giftCodeFromBytes(new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253]));
    expect(code).toMatch(/^GIFT-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
  });
  it("differs when the bytes differ, and needs eight of them", () => {
    expect(giftCodeFromBytes(new Uint8Array(8).fill(1))).not.toBe(giftCodeFromBytes(new Uint8Array(8).fill(2)));
    expect(() => giftCodeFromBytes(new Uint8Array(4))).toThrow();
  });
});

describe("can a customer buy one here", () => {
  const base = { enabled: true, isDemo: false, cardBlocked: false, stripeEnabled: true };
  it("yes when the kitchen switched it on and can take cards", () => {
    expect(giftCardsPurchasable(base)).toBe(true);
  });
  it("no while the kitchen has it switched off", () => {
    expect(giftCardsPurchasable({ ...base, enabled: false })).toBe(false);
    expect(giftCardsPurchasable({ ...base, enabled: false, isDemo: true })).toBe(false);
  });
  it("no when the kitchen cannot take a card payment", () => {
    expect(giftCardsPurchasable({ ...base, cardBlocked: true })).toBe(false);
    expect(giftCardsPurchasable({ ...base, stripeEnabled: false })).toBe(false);
  });
  it("yes in the sales sandbox, which never reaches Stripe", () => {
    expect(giftCardsPurchasable({ ...base, isDemo: true, stripeEnabled: false, cardBlocked: true })).toBe(true);
  });
});

describe("refunding the purchase", () => {
  it("a full refund of an unused card empties it", () => {
    expect(balanceAfterRefund({ balanceCents: 7500, refundedCents: 0, chargeRefundedCents: 7500 })).toEqual({ balanceCents: 0, refundedCents: 7500 });
  });
  it("a part refund takes just that much off", () => {
    expect(balanceAfterRefund({ balanceCents: 7500, refundedCents: 0, chargeRefundedCents: 2500 })).toEqual({ balanceCents: 5000, refundedCents: 2500 });
  });
  it("refunding the unused part of a part-spent card empties it", () => {
    // $75 card, $35 spent, kitchen refunds the $40 left.
    expect(balanceAfterRefund({ balanceCents: 4000, refundedCents: 0, chargeRefundedCents: 4000 })).toEqual({ balanceCents: 0, refundedCents: 4000 });
  });
  it("never goes below zero when more is refunded than is left", () => {
    expect(balanceAfterRefund({ balanceCents: 4000, refundedCents: 0, chargeRefundedCents: 7500 })).toEqual({ balanceCents: 0, refundedCents: 7500 });
  });
  it("the same event twice changes nothing the second time", () => {
    const once = balanceAfterRefund({ balanceCents: 7500, refundedCents: 0, chargeRefundedCents: 2500 });
    expect(balanceAfterRefund({ ...once, chargeRefundedCents: 2500 })).toEqual(once);
  });
  it("a second, later refund only takes the new part", () => {
    const once = balanceAfterRefund({ balanceCents: 7500, refundedCents: 0, chargeRefundedCents: 2500 });
    expect(balanceAfterRefund({ ...once, chargeRefundedCents: 4000 })).toEqual({ balanceCents: 3500, refundedCents: 4000 });
  });
  it("an older event arriving late does not give money back", () => {
    expect(balanceAfterRefund({ balanceCents: 3500, refundedCents: 4000, chargeRefundedCents: 2500 })).toEqual({ balanceCents: 3500, refundedCents: 4000 });
  });
});

describe("the details that travel through Stripe", () => {
  it("come back exactly as they went in", () => {
    const meta = giftMetadata("biz_1", GiftPurchaseInput.parse(gift));
    expect(Object.values(meta).every((v) => typeof v === "string" && v.length <= 500)).toBe(true);
    expect(giftFromMetadata(meta)).toEqual({ businessId: "biz_1", gift });
  });
  it("lower-cases emails and trims names", () => {
    const g = GiftPurchaseInput.parse({ ...gift, recipientEmail: " Priya@Example.com ", recipientName: "  Priya " });
    expect(g.recipientEmail).toBe("priya@example.com");
    expect(g.recipientName).toBe("Priya");
  });
  it("is nothing when the payment was for something else", () => {
    expect(giftFromMetadata({ orderId: "ord_1" })).toBeNull();
    expect(giftFromMetadata(null)).toBeNull();
  });
  it("is nothing when the amount is missing or out of range", () => {
    const meta = giftMetadata("biz_1", GiftPurchaseInput.parse(gift));
    expect(giftFromMetadata({ ...meta, amountCents: "" })).toBeNull();
    expect(giftFromMetadata({ ...meta, amountCents: "99999999" })).toBeNull();
    expect(giftFromMetadata({ ...meta, businessId: "" })).toBeNull();
  });
  it("refuses a missing recipient or a bad email", () => {
    expect(GiftPurchaseInput.safeParse({ ...gift, recipientName: " " }).success).toBe(false);
    expect(GiftPurchaseInput.safeParse({ ...gift, recipientEmail: "nope" }).success).toBe(false);
    expect(GiftPurchaseInput.safeParse({ ...gift, message: "x".repeat(301) }).success).toBe(false);
  });
});
