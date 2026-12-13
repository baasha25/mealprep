import { describe, it, expect } from "vitest";
import { storefrontListed } from "./storefront-visibility";

describe("when a storefront is listed for search engines", () => {
  it("a kitchen that can take card payments is listed", () => {
    expect(storefrontListed({ isDemo: false, cardBlocked: false, etransferOn: false })).toBe(true);
  });
  it("a kitchen that only takes e-transfer is listed", () => {
    expect(storefrontListed({ isDemo: false, cardBlocked: true, etransferOn: true })).toBe(true);
  });
  it("a kitchen with no way to pay yet is not listed", () => {
    expect(storefrontListed({ isDemo: false, cardBlocked: true, etransferOn: false })).toBe(false);
  });
  it("a sandbox is never listed", () => {
    expect(storefrontListed({ isDemo: true, cardBlocked: false, etransferOn: true })).toBe(false);
  });
});
