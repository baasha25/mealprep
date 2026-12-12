import { describe, it, expect } from "vitest";
import { noPickCreditDue, skippedCycleWasPaid } from "./no-pick-credit";

const day = (iso: string) => new Date(`${iso}T17:00:00Z`);
// Picks lock three days before the delivery.
const lockAt = (d: Date) => new Date(d.getTime() - 3 * 86_400_000);
const wed = day("2026-12-16");
const fri = day("2026-12-18");

describe("crediting a delivery skipped for no picks", () => {
  const base = { now: day("2026-12-16"), skippedForNoPick: true, cancelling: false, cycle: [wed], orderedDates: [] as Date[], lockAt };

  it("credits a skipped, locked delivery with no order", () => {
    expect(noPickCreditDue(base)).toBe(true);
  });
  it("does nothing when the run skipped nothing, or the customer is cancelling", () => {
    expect(noPickCreditDue({ ...base, skippedForNoPick: false })).toBe(false);
    expect(noPickCreditDue({ ...base, cancelling: true })).toBe(false);
    expect(noPickCreditDue({ ...base, cycle: [] })).toBe(false);
  });
  it("does not credit when that delivery has an order after all (even a cancelled one)", () => {
    expect(noPickCreditDue({ ...base, orderedDates: [wed] })).toBe(false);
  });
  it("two-day subscriber: waits until both drops are locked", () => {
    // Wed locked and skipped, Fri still open: they may yet pick for Friday.
    expect(noPickCreditDue({ ...base, now: day("2026-12-14"), cycle: [wed, fri] })).toBe(false);
    expect(noPickCreditDue({ ...base, now: day("2026-12-16"), cycle: [wed, fri] })).toBe(true);
  });
  it("two-day subscriber: no credit when one of the two drops was made", () => {
    expect(noPickCreditDue({ ...base, cycle: [wed, fri], orderedDates: [wed] })).toBe(false);
    expect(noPickCreditDue({ ...base, cycle: [wed, fri], orderedDates: [fri] })).toBe(false);
  });
});

describe("was the skipped week actually paid for", () => {
  it("yes, when a payment is waiting on a delivery", () => {
    expect(skippedCycleWasPaid({ paidCycles: 1, deliveredCycles: 0, pendingSkipCredits: 0 })).toBe(true);
    expect(skippedCycleWasPaid({ paidCycles: 6, deliveredCycles: 5, pendingSkipCredits: 0 })).toBe(true);
  });
  it("no, when every payment has had its delivery (delivered first, charged after)", () => {
    expect(skippedCycleWasPaid({ paidCycles: 3, deliveredCycles: 3, pendingSkipCredits: 0 })).toBe(false);
    expect(skippedCycleWasPaid({ paidCycles: 2, deliveredCycles: 3, pendingSkipCredits: 0 })).toBe(false);
  });
  it("no, when that payment has already been given back by a skip credit still on the balance", () => {
    expect(skippedCycleWasPaid({ paidCycles: 1, deliveredCycles: 0, pendingSkipCredits: 1 })).toBe(false);
    expect(skippedCycleWasPaid({ paidCycles: 2, deliveredCycles: 0, pendingSkipCredits: 1 })).toBe(true);
  });
});
