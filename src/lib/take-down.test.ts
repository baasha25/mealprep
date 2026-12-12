import { describe, it, expect } from "vitest";
import { canTakeDown } from "./take-down";

describe("taking a kitchen down", () => {
  const base = { isDemo: false, alreadyDown: false, billedSubscribers: 0 };
  it("allows a kitchen with nobody being billed", () => {
    expect(canTakeDown(base)).toEqual({ ok: true });
  });
  it("refuses while subscribers are being billed, and says how many", () => {
    const one = canTakeDown({ ...base, billedSubscribers: 1 });
    expect(one.ok).toBe(false);
    if (!one.ok) expect(one.message).toBe("1 subscriber is being billed for a plan here. Cancel that plan first.");
    const many = canTakeDown({ ...base, billedSubscribers: 12 });
    if (!many.ok) expect(many.message).toBe("12 subscribers are being billed for a plan here. Cancel those plans first.");
  });
  it("refuses a sandbox and a kitchen that is already down", () => {
    expect(canTakeDown({ ...base, isDemo: true }).ok).toBe(false);
    expect(canTakeDown({ ...base, alreadyDown: true }).ok).toBe(false);
  });
});
