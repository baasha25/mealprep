import { describe, it, expect } from "vitest";
import { countPaidCycles, countDeliveredCycles, finalDeliveryDates, balanceAtCancel, creditRefundCents, cancelSummary } from "./cancel-final-delivery";

const day = (iso: string) => new Date(`${iso}T17:00:00Z`);
const inv = (billingReason: string, totalCents: number, amountPaidCents: number) => ({ billingReason, totalCents, amountPaidCents });

describe("paid cycles", () => {
  it("counts the sign-up payment and each weekly payment", () => {
    expect(countPaidCycles([inv("subscription_create", 11200, 11200), inv("subscription_cycle", 11200, 11200)])).toBe(2);
  });
  it("does not count a payment a skip credit covered, even with extras on it", () => {
    expect(countPaidCycles([inv("subscription_create", 11200, 11200), inv("subscription_cycle", 11200, 0)])).toBe(1);
    expect(countPaidCycles([inv("subscription_create", 11200, 11200), inv("subscription_cycle", 13300, 2100)])).toBe(1);
  });
  it("counts a payment with a plan-change adjustment on it, up or down", () => {
    expect(countPaidCycles([inv("subscription_cycle", 14560, 17920), inv("subscription_cycle", 11200, 7840)])).toBe(2);
  });
  it("ignores invoices that are not plan payments, and refunded cycles", () => {
    expect(countPaidCycles([inv("manual", 5000, 5000), inv("subscription_update", 3000, 3000), inv("subscription_cycle", 0, 0)])).toBe(0);
    expect(countPaidCycles([inv("subscription_create", 11200, 11200), inv("subscription_cycle", 11200, 11200)], 1)).toBe(1);
    expect(countPaidCycles([inv("subscription_create", 11200, 11200)], 3)).toBe(0);
  });
});

describe("delivered cycles", () => {
  it("counts one cycle per week for a one-day subscriber", () => {
    expect(countDeliveredCycles([day("2026-12-02"), day("2026-12-09"), day("2026-12-16")])).toBe(3);
  });
  it("counts a two-day subscriber's two drops as one cycle", () => {
    expect(countDeliveredCycles([day("2026-12-06"), day("2026-12-09"), day("2026-12-13"), day("2026-12-16")])).toBe(2);
  });
  it("handles gaps (skips, pauses), any order, and no orders", () => {
    expect(countDeliveredCycles([day("2026-12-30"), day("2026-12-02"), day("2026-12-16")])).toBe(3);
    expect(countDeliveredCycles([])).toBe(0);
  });
});

describe("which deliveries still go out on a cancel", () => {
  const d1 = day("2026-12-23");
  const d2 = day("2026-12-26");
  it("the open delivery, when a payment is waiting on it", () => {
    expect(finalDeliveryDates({ paidCycles: 1, deliveredCycles: 0, openDates: [d1], cycleUnderWay: false })).toEqual([d1]);
    expect(finalDeliveryDates({ paidCycles: 5, deliveredCycles: 4, openDates: [d2, d1], cycleUnderWay: false })).toEqual([d1, d2]);
  });
  it("nothing, when every payment has had its delivery (delivered first, charged after)", () => {
    expect(finalDeliveryDates({ paidCycles: 3, deliveredCycles: 3, openDates: [d1], cycleUnderWay: false })).toEqual([]);
    expect(finalDeliveryDates({ paidCycles: 2, deliveredCycles: 3, openDates: [d1], cycleUnderWay: false })).toEqual([]);
  });
  it("the second drop of a cycle already under way", () => {
    expect(finalDeliveryDates({ paidCycles: 2, deliveredCycles: 2, openDates: [d2], cycleUnderWay: true })).toEqual([d2]);
  });
  it("nothing when no delivery is open", () => {
    expect(finalDeliveryDates({ paidCycles: 4, deliveredCycles: 1, openDates: [], cycleUnderWay: true })).toEqual([]);
  });
});

describe("the customer's balance on a cancel", () => {
  const skip = { kind: "skip_credit", amountCents: -11200 };
  const bigger = { kind: "plan_change", amountCents: 3360 };
  const smaller = { kind: "plan_change", amountCents: -3360 };
  it("a customer cancel clears a skip credit (the payment it refunded pays for the last box)", () => {
    expect(balanceAtCancel({ entries: [skip], clearSkipCredits: true, biggerBoxMade: false })).toEqual({ offsetCents: 11200, collectCents: 0, refundCents: 0 });
    expect(balanceAtCancel({ entries: [skip, skip], clearSkipCredits: true, biggerBoxMade: true })).toEqual({ offsetCents: 22400, collectCents: 0, refundCents: 0 });
  });
  it("an owner cancel leaves a skip credit alone", () => {
    expect(balanceAtCancel({ entries: [skip], clearSkipCredits: false, biggerBoxMade: true })).toEqual({ offsetCents: 0, collectCents: 0, refundCents: 0 });
    expect(balanceAtCancel({ entries: [skip, bigger], clearSkipCredits: false, biggerBoxMade: true })).toEqual({ offsetCents: 0, collectCents: 0, refundCents: 0 });
  });
  it("a bigger-plan amount is collected when the bigger box was made, cleared when it was not", () => {
    expect(balanceAtCancel({ entries: [bigger], clearSkipCredits: false, biggerBoxMade: true })).toEqual({ offsetCents: -3360, collectCents: 3360, refundCents: 0 });
    expect(balanceAtCancel({ entries: [bigger], clearSkipCredits: true, biggerBoxMade: false })).toEqual({ offsetCents: -3360, collectCents: 0, refundCents: 0 });
  });
  it("bigger plan then a skip: both settled, so the balance ends at zero and the difference is charged", () => {
    const r = balanceAtCancel({ entries: [{ kind: "skip_credit", amountCents: -14560 }, bigger], clearSkipCredits: true, biggerBoxMade: true });
    expect(r).toEqual({ offsetCents: 14560 - 3360, collectCents: 3360, refundCents: 0 });
    expect(-14560 + 3360 + r.offsetCents).toBe(0);
  });
  it("a smaller-plan credit is refunded to the card when the customer cancels, and taken off the balance", () => {
    const r = balanceAtCancel({ entries: [smaller], clearSkipCredits: true, biggerBoxMade: true, refundSmallerPlanCredit: true });
    expect(r).toEqual({ offsetCents: -smaller.amountCents, collectCents: 0, refundCents: -smaller.amountCents });
    expect(smaller.amountCents + r.offsetCents).toBe(0);
  });
  it("smaller plan then a skip: the skip credit is cleared, only the plan difference is refunded", () => {
    const r = balanceAtCancel({ entries: [skip, smaller], clearSkipCredits: true, biggerBoxMade: false, refundSmallerPlanCredit: true });
    expect(r.refundCents).toBe(-smaller.amountCents);
    expect(skip.amountCents + smaller.amountCents + r.offsetCents).toBe(0);
  });
  it("bigger then smaller nets out: only what is left over is refunded, nothing when it nets to a charge", () => {
    const down = balanceAtCancel({ entries: [bigger, { kind: "plan_change", amountCents: -8110 }], clearSkipCredits: true, biggerBoxMade: true, refundSmallerPlanCredit: true });
    expect(down).toEqual({ offsetCents: 8110 - 3360, collectCents: 0, refundCents: 8110 - 3360 });
    const up = balanceAtCancel({ entries: [smaller, { kind: "plan_change", amountCents: -smaller.amountCents + 500 }], clearSkipCredits: true, biggerBoxMade: true, refundSmallerPlanCredit: true });
    expect(up).toEqual({ offsetCents: -500, collectCents: 500, refundCents: 0 });
  });
  it("an owner cancel never refunds by itself: the credit stays", () => {
    expect(balanceAtCancel({ entries: [smaller], clearSkipCredits: false, biggerBoxMade: true })).toEqual({ offsetCents: 0, collectCents: 0, refundCents: 0 });
  });
  it("a refund is capped by what is left on the payment it came from", () => {
    expect(creditRefundCents({ owedCents: 4750, chargeAmountCents: 10500, chargeRefundedCents: 0 })).toBe(4750);
    expect(creditRefundCents({ owedCents: 4750, chargeAmountCents: 10500, chargeRefundedCents: 9000 })).toBe(1500);
    expect(creditRefundCents({ owedCents: 4750, chargeAmountCents: 10500, chargeRefundedCents: 10500 })).toBe(0);
    expect(creditRefundCents({ owedCents: -5, chargeAmountCents: 10500, chargeRefundedCents: 0 })).toBe(0);
  });
  it("without the refund switch a smaller-plan credit is left as a credit", () => {
    expect(balanceAtCancel({ entries: [smaller], clearSkipCredits: true, biggerBoxMade: true })).toEqual({ offsetCents: 0, collectCents: 0, refundCents: 0 });
  });
  it("touches nothing when the balance holds something it does not recognise, or is empty", () => {
    expect(balanceAtCancel({ entries: [skip, { kind: null, amountCents: 500 }], clearSkipCredits: true, biggerBoxMade: true })).toEqual({ offsetCents: 0, collectCents: 0, refundCents: 0 });
    expect(balanceAtCancel({ entries: null, clearSkipCredits: true, biggerBoxMade: true })).toEqual({ offsetCents: 0, collectCents: 0, refundCents: 0 });
    expect(balanceAtCancel({ entries: [], clearSkipCredits: true, biggerBoxMade: true })).toEqual({ offsetCents: 0, collectCents: 0, refundCents: 0 });
  });
});

describe("what the customer reads before cancelling", () => {
  it("says when a smaller-plan credit goes back to their card", () => {
    const lines = cancelSummary({ finalLabels: ["Wed, Dec 23"], pickedMeals: 5, refundCents: 4750 });
    expect(lines[lines.length - 1]).toBe("$47.50 is refunded to your card: your last payment was at your old, bigger plan's price.");
    expect(cancelSummary({ finalLabels: [], pickedMeals: 0, refundCents: 4750 })).toEqual(["Your plan ends now and nothing more is charged.", "$47.50 is refunded to your card: your last payment was at your old, bigger plan's price."]);
  });
  it("a paid-for delivery with picks", () => {
    expect(cancelSummary({ finalLabels: ["Wed, Dec 23"], pickedMeals: 10 })).toEqual([
      "Your Wed, Dec 23 delivery is already paid for, so it will still come. Your plan ends after that.",
      "It comes with the 10 meals you have picked. To change them, do it before you cancel.",
      "Nothing more is charged.",
    ]);
  });
  it("no picks, and extras", () => {
    expect(cancelSummary({ finalLabels: ["Wed, Dec 23"], pickedMeals: 0 })[1]).toBe("You have not picked meals for it, so the kitchen will choose from meals you have had before. To choose yourself, pick before you cancel.");
    expect(cancelSummary({ finalLabels: ["Sun, Dec 20", "Wed, Dec 23"], pickedMeals: 12, extrasCents: 2100 })).toEqual([
      "Your Sun, Dec 20 and Wed, Dec 23 deliveries are already paid for, so they will still come. Your plan ends after that.",
      "They come with the 12 meals you have picked. To change them, do it before you cancel.",
      "$21.00 for extras in that box is charged now. Nothing else is charged.",
    ]);
  });
  it("nothing owed", () => {
    expect(cancelSummary({ finalLabels: [], pickedMeals: 0 })).toEqual(["Your plan ends now and nothing more is charged."]);
    expect(cancelSummary({ finalLabels: [], lockedLabels: ["Wed, Dec 16"], pickedMeals: 0 })).toEqual(["Your Wed, Dec 16 delivery is already locked in and will still come.", "Your plan ends now and nothing more is charged."]);
  });
});
