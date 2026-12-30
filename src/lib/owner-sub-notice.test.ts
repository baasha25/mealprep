import { describe, it, expect } from "vitest";
import { planChangedNotice, canceledNotice, ownerPlanChangePreview } from "./owner-sub-notice";

const pro = { name: "Pro", mealsPerWeek: 10 };
const athlete = { name: "Athlete", mealsPerWeek: 14 };

describe("telling the kitchen about a plan change", () => {
  it("bigger plan with the next delivery still open", () => {
    const n = planChangedNotice({ customerName: "Maria Blanc", oldPlan: pro, newPlan: athlete, adjustCents: 3360, nextDeliveryLabel: "Wed, Dec 23" });
    expect(n.subject).toBe("Maria Blanc moved to a bigger plan: Athlete");
    expect(n.lines[0]).toBe("Maria Blanc moved from Pro (10 meals a week) to Athlete (14 meals a week).");
    expect(n.lines[1]).toBe("Their Wed, Dec 23 delivery is still open, so it goes out at the new size.");
    expect(n.lines[2]).toBe("That delivery was already paid at the old price, so $33.60 is added to their next payment.");
  });
  it("smaller plan credits the difference", () => {
    const n = planChangedNotice({ customerName: "Maria Blanc", oldPlan: athlete, newPlan: pro, adjustCents: -3360, nextDeliveryLabel: "Wed, Dec 23" });
    expect(n.subject).toBe("Maria Blanc moved to a smaller plan: Pro");
    expect(n.lines[2]).toBe("That delivery was already paid at the old price, so $33.60 comes off their next payment.");
  });
  it("next delivery already locked: new size starts after it, no money line", () => {
    const n = planChangedNotice({ customerName: "Maria Blanc", oldPlan: pro, newPlan: athlete, adjustCents: 0, nextDeliveryLabel: null });
    expect(n.lines[1]).toBe("Their next delivery is already locked at the old size. The new size starts with the delivery after it.");
    expect(n.lines.join(" ")).not.toContain("$");
  });
  it("uses the kitchen's own word for what it sells", () => {
    const n = planChangedNotice({ customerName: "Sam", oldPlan: pro, newPlan: athlete, adjustCents: 0, nextDeliveryLabel: null, noun: "bottles" });
    expect(n.lines[0]).toContain("10 bottles a week");
  });
});

describe("what the kitchen sees before it changes a subscriber's plan", () => {
  it("bigger plan, next delivery open", () => {
    const l = ownerPlanChangePreview({ newPlan: athlete, newChargeCents: 13860, everyLabel: "week", adjustCents: 3360, nextDeliveryLabel: "Wed, Dec 23", nextDeliveryOpen: true, pickedNow: 10 });
    expect(l[0]).toBe("Athlete: 14 meals a week, $138.60 every week, starting with their next payment.");
    expect(l[1]).toBe("Their Wed, Dec 23 delivery is still open and already paid at the old price, so it goes out at the new size and $33.60 is added to their next payment.");
    expect(l[2]).toBe("They get an email saying you changed their plan and what it does to their payments.");
  });
  it("smaller plan warns about picks over the new size", () => {
    const l = ownerPlanChangePreview({ newPlan: { name: "Starter", mealsPerWeek: 5 }, newChargeCents: 5750, everyLabel: "week", adjustCents: -4750, nextDeliveryLabel: "Wed, Dec 23", nextDeliveryOpen: true, pickedNow: 10 });
    expect(l[1]).toContain("$47.50 comes off their next payment.");
    expect(l[2]).toBe("They have 10 meals picked and the new plan covers 5. Unless they take 5 out, they are billed as extras.");
  });
  it("next delivery locked: starts after it", () => {
    const l = ownerPlanChangePreview({ newPlan: athlete, newChargeCents: 13860, everyLabel: "2 weeks", adjustCents: 0, nextDeliveryLabel: "Wed, Dec 23", nextDeliveryOpen: false });
    expect(l[0]).toBe("Athlete: 14 meals every 2 weeks, $138.60 every 2 weeks, starting with their next payment.");
    const n = planChangedNotice({ customerName: "Maria Blanc", oldPlan: pro, newPlan: athlete, adjustCents: 0, nextDeliveryLabel: null, everyLabel: "2 weeks" });
    expect(n.lines[0]).toBe("Maria Blanc moved from Pro (10 meals every 2 weeks) to Athlete (14 meals every 2 weeks).");
    expect(l[1]).toBe("Their Wed, Dec 23 delivery is already locked at the old size. The new plan starts with the delivery after it.");
  });
});

describe("telling the kitchen about a customer cancel", () => {
  it("a paid-for delivery still goes out", () => {
    const n = canceledNotice({ customerName: "Maria Blanc", planName: "Pro", finalLabels: ["Wed, Dec 23"], made: 1 });
    expect(n.subject).toBe("Maria Blanc cancelled their plan");
    expect(n.lines[1]).toBe("They had already paid for their Wed, Dec 23 delivery, so it still goes out. The order is in Orders now.");
  });
  it("two paid-for drops", () => {
    const n = canceledNotice({ customerName: "Maria Blanc", planName: "Pro", finalLabels: ["Wed, Dec 23", "Fri, Dec 25"], made: 2 });
    expect(n.lines[1]).toBe("They had already paid for their Wed, Dec 23 and Fri, Dec 25 deliveries, so those still go out. The orders are in Orders now.");
  });
  it("a paid-for delivery that could not be set up needs the kitchen to act", () => {
    const n = canceledNotice({ customerName: "Maria Blanc", planName: "Pro", finalLabels: ["Wed, Dec 23"], made: 0 });
    expect(n.lines[1]).toContain("could not be set up automatically. Please contact them");
  });
  it("says when a smaller-plan credit was refunded, and that it comes out of the kitchen's balance", () => {
    const n = canceledNotice({ customerName: "Maria Blanc", planName: "Starter", finalLabels: ["Wed, Dec 23"], made: 1, refundedCents: 4750 });
    expect(n.lines[2]).toContain("$47.50 was refunded to their card.");
    expect(n.lines[2]).toContain("comes out of your Stripe balance");
    expect(canceledNotice({ customerName: "Maria Blanc", planName: "Starter", finalLabels: [], made: 0, refundedCents: 0 }).lines).toHaveLength(2);
  });
  it("nothing owed", () => {
    const n = canceledNotice({ customerName: "Maria Blanc", planName: "Pro", finalLabels: [], made: 0 });
    expect(n.lines[1]).toBe("No delivery is owed to them.");
  });
});
