import { describe, it, expect } from "vitest";
import { planChange, planChangeSummary } from "./plan-change";

describe("changing plan size", () => {
  it("settles one cycle's difference when the next delivery is still open", () => {
    // Pro 10 × $10.50 = $105.00 → Athlete 14 × $9.90 = $138.60
    expect(planChange({ oldChargeCents: 10500, newChargeCents: 13860, nextDeliveryOpen: true })).toEqual({ direction: "bigger", adjustCents: 3360, newChargeCents: 13860 });
    // and back down: the difference comes off
    expect(planChange({ oldChargeCents: 13860, newChargeCents: 10500, nextDeliveryOpen: true })).toEqual({ direction: "smaller", adjustCents: -3360, newChargeCents: 10500 });
  });

  it("settles nothing when the next delivery is already locked on the old plan", () => {
    expect(planChange({ oldChargeCents: 10500, newChargeCents: 13860, nextDeliveryOpen: false })).toEqual({ direction: "bigger", adjustCents: 0, newChargeCents: 13860 });
    expect(planChange({ oldChargeCents: 13860, newChargeCents: 5750, nextDeliveryOpen: false }).adjustCents).toBe(0);
  });

  it("handles a same-price move and bad input without inventing money", () => {
    expect(planChange({ oldChargeCents: 10500, newChargeCents: 10500, nextDeliveryOpen: true })).toEqual({ direction: "same", adjustCents: 0, newChargeCents: 10500 });
    expect(planChange({ oldChargeCents: -5, newChargeCents: 5750.4, nextDeliveryOpen: true })).toEqual({ direction: "bigger", adjustCents: 5750, newChargeCents: 5750 });
  });

  it("an every-two-weeks plan settles two weeks' difference (the charge is already for two weeks)", () => {
    expect(planChange({ oldChargeCents: 21000, newChargeCents: 27720, nextDeliveryOpen: true }).adjustCents).toBe(6720);
  });

  it("explains a bigger plan in plain words", () => {
    const change = planChange({ oldChargeCents: 10500, newChargeCents: 13860, nextDeliveryOpen: true });
    const lines = planChangeSummary({ change, newPlanName: "Athlete", newMeals: 14, everyLabel: "week", nextDeliveryLabel: "Wed, Dec 23", nextDeliveryOpen: true });
    expect(lines[0]).toBe("Athlete: 14 meals a week, $138.60 every week, starting with your next payment.");
    expect(lines[1]).toBe("Your Wed, Dec 23 delivery is already paid at your current plan's price, so $33.60 for the bigger box is added to your next payment.");
    expect(lines).toHaveLength(2);
  });

  it("explains a smaller plan and warns about meals already picked", () => {
    const change = planChange({ oldChargeCents: 13860, newChargeCents: 10500, nextDeliveryOpen: true });
    const lines = planChangeSummary({ change, newPlanName: "Pro", newMeals: 10, everyLabel: "week", nextDeliveryLabel: "Wed, Dec 23", nextDeliveryOpen: true, pickedNow: 14 });
    expect(lines[1]).toBe("Your Wed, Dec 23 delivery is already paid at your current plan's price, so $33.60 comes off your next payment.");
    expect(lines[2]).toBe("You have 14 meals picked. The new plan covers 10, so take 4 out or they are billed as extras.");
  });

  it("says when the next delivery is already locked", () => {
    const change = planChange({ oldChargeCents: 10500, newChargeCents: 13860, nextDeliveryOpen: false });
    const lines = planChangeSummary({ change, newPlanName: "Athlete", newMeals: 14, everyLabel: "2 weeks", nextDeliveryLabel: "Wed, Dec 16", nextDeliveryOpen: false });
    expect(lines[0]).toContain("every 2 weeks");
    expect(lines[1]).toBe("Your Wed, Dec 16 delivery is already locked on your current plan. The new plan starts with the delivery after it.");
  });
  it("an email sent after the change says 'old plan', not 'current plan'", () => {
    const change = planChange({ oldChargeCents: 10500, newChargeCents: 5750, nextDeliveryOpen: true });
    const lines = planChangeSummary({ change, newPlanName: "Starter", newMeals: 5, everyLabel: "week", nextDeliveryLabel: "Wed, Dec 23", nextDeliveryOpen: true, done: true });
    expect(lines[1]).toBe("Your Wed, Dec 23 delivery is already paid at your old plan's price, so $47.50 comes off your next payment.");
    const locked = planChangeSummary({ change: planChange({ oldChargeCents: 10500, newChargeCents: 5750, nextDeliveryOpen: false }), newPlanName: "Starter", newMeals: 5, everyLabel: "week", nextDeliveryLabel: "Wed, Dec 23", nextDeliveryOpen: false, done: true });
    expect(locked[1]).toBe("Your Wed, Dec 23 delivery is already locked on your old plan. The new plan starts with the delivery after it.");
  });
});
