import { describe, it, expect } from "vitest";
import { canDeleteKitchen, typedNameMatches, type KitchenDeleteFacts } from "./delete-kitchen";

const base: KitchenDeleteFacts = { isDemo: false, takenDown: true, hasSoftwareSubscription: false, billedSubscribers: 0, cardPayments: 0, partnerCommissions: 0 };

describe("deleting a kitchen for good", () => {
  it("allows a taken-down kitchen with no money records", () => {
    expect(canDeleteKitchen(base)).toEqual({ ok: true });
  });
  it("must be taken down first", () => {
    const r = canDeleteKitchen({ ...base, takenDown: false });
    expect(r).toEqual({ ok: false, message: "Take this kitchen down first." });
  });
  it("refuses a kitchen that has taken card payments, and says how many", () => {
    const one = canDeleteKitchen({ ...base, cardPayments: 1 });
    expect(one.ok).toBe(false);
    if (!one.ok) expect(one.message).toContain("1 card payment through PrepFlow");
    const many = canDeleteKitchen({ ...base, cardPayments: 240 });
    if (!many.ok) expect(many.message).toContain("240 card payments");
  });
  it("refuses while it pays for PrepFlow, has billed subscribers, or earned a partner commission", () => {
    expect(canDeleteKitchen({ ...base, hasSoftwareSubscription: true }).ok).toBe(false);
    expect(canDeleteKitchen({ ...base, billedSubscribers: 2 }).ok).toBe(false);
    expect(canDeleteKitchen({ ...base, partnerCommissions: 1 }).ok).toBe(false);
  });
  it("refuses a sandbox", () => {
    expect(canDeleteKitchen({ ...base, isDemo: true }).ok).toBe(false);
  });
});

describe("typing the kitchen's name to confirm", () => {
  it("needs the exact name", () => {
    expect(typedNameMatches("Balance Kitchen", "Balance Kitchen")).toBe(true);
    expect(typedNameMatches("  Balance Kitchen ", "Balance Kitchen")).toBe(true);
    expect(typedNameMatches("balance kitchen", "Balance Kitchen")).toBe(false);
    expect(typedNameMatches("Balance", "Balance Kitchen")).toBe(false);
    expect(typedNameMatches("", "Balance Kitchen")).toBe(false);
    expect(typedNameMatches("", "")).toBe(false);
  });
});
