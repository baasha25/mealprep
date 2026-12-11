import { describe, it, expect } from "vitest";
import { extrasWereLost } from "./subscription-extras-recovery";

describe("extras owed by a subscriber", () => {
  it("are fine while still pending for the next plan payment", () => {
    expect(extrasWereLost({ itemMissing: false, invoiceId: null, invoiceStatus: null })).toBe(false);
  });
  it("are fine once they are on a real invoice, paid or still being collected", () => {
    for (const status of ["paid", "open", "draft", "uncollectible"]) {
      expect(extrasWereLost({ itemMissing: false, invoiceId: "in_1", invoiceStatus: status })).toBe(false);
    }
  });
  it("are lost when a pause voided the invoice they were on", () => {
    expect(extrasWereLost({ itemMissing: false, invoiceId: "in_1", invoiceStatus: "void" })).toBe(true);
  });
  it("are lost when the invoice item no longer exists", () => {
    expect(extrasWereLost({ itemMissing: true, invoiceId: null, invoiceStatus: null })).toBe(true);
  });
});
