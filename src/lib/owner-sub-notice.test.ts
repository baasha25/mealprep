import { describe, it, expect } from "vitest";
import { planChangedNotice, canceledNotice } from "./owner-sub-notice";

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
  it("nothing owed", () => {
    const n = canceledNotice({ customerName: "Maria Blanc", planName: "Pro", finalLabels: [], made: 0 });
    expect(n.lines[1]).toBe("No delivery is owed to them.");
  });
});
