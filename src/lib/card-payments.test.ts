import { describe, it, expect } from "vitest";
import { cardPaymentsBlocked } from "./card-payments";

const connected = { chargesEnabled: true, accountId: "acct_123" };
const notConnected = { chargesEnabled: false, accountId: null };

describe("card payments before a kitchen connects Stripe", () => {
  it("live mode: a kitchen that has not connected takes no card payments", () => {
    expect(cardPaymentsBlocked({ liveMode: true, isDemo: false, ...notConnected })).toBe(true);
  });
  it("live mode: started connecting but Stripe has not enabled charges yet is still blocked", () => {
    expect(cardPaymentsBlocked({ liveMode: true, isDemo: false, chargesEnabled: false, accountId: "acct_123" })).toBe(true);
    expect(cardPaymentsBlocked({ liveMode: true, isDemo: false, chargesEnabled: true, accountId: null })).toBe(true);
  });
  it("live mode: a connected kitchen is not blocked", () => {
    expect(cardPaymentsBlocked({ liveMode: true, isDemo: false, ...connected })).toBe(false);
  });
  it("the sales sandbox is never blocked (it never reaches Stripe)", () => {
    expect(cardPaymentsBlocked({ liveMode: true, isDemo: true, ...notConnected })).toBe(false);
  });
  it("test mode keeps the old behaviour so a kitchen can be tried before connecting", () => {
    expect(cardPaymentsBlocked({ liveMode: false, isDemo: false, ...notConnected })).toBe(false);
  });
});
