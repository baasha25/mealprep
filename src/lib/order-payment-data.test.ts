// The shared "this checkout was paid" function, run against a small in-memory
// stand-in for the database. The stand-in runs transactions one at a time and
// applies a conditional update atomically, which is what Postgres guarantees
// for the row the claim touches; everything else is the real code.

import { describe, it, expect, beforeEach, vi } from "vitest";
import type Stripe from "stripe";

type OrderRow = { id: string; businessId: string; type: string; status: string; totalCents: number; giftRedeemedCents: number; stripePaymentIntentId: string | null };
type PaymentRow = { orderId: string; stripePaymentIntentId: string | null; amountCents: number; status: string };
type RequestRow = { id: string; businessId: string; orderId: string; token: string; email: string; name: string; eventDate: Date; balanceDueAt: Date | null };

const h = vi.hoisted(() => {
  const state = { orders: new Map<string, OrderRow>(), payments: [] as PaymentRow[], requests: new Map<string, RequestRow>() };
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) => Object.entries(where).every(([k, v]) => row[k] === v);
  const order = {
    findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      await tick();
      const row = [...state.orders.values()].find((o) => matches(o, where));
      return row ? { ...row } : null;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<OrderRow> }) => {
      await tick();
      const rows = [...state.orders.values()].filter((o) => matches(o, where));
      for (const r of rows) Object.assign(r, data);
      return { count: rows.length };
    },
  };
  const payment = {
    create: async ({ data }: { data: PaymentRow }) => {
      await tick();
      state.payments.push({ ...data });
      return data;
    },
    count: async ({ where }: { where: Record<string, unknown> }) => state.payments.filter((p) => matches(p, where)).length,
  };
  const cateringRequest = {
    findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      const row = [...state.requests.values()].find((r) => matches(r, where));
      if (!row) return null;
      return { ...row, order: { payments: state.payments.filter((p) => p.orderId === row.orderId) }, business: { name: "Gaia Kitchen", slug: "gaia", brandColor: "#2f4536", settings: { timezone: "America/Toronto", cateringBalanceDays: 7 } } };
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<RequestRow> }) => {
      const rows = [...state.requests.values()].filter((r) => matches(r, where));
      for (const r of rows) Object.assign(r, data);
      return { count: rows.length };
    },
  };
  // One transaction at a time, like two writers queueing on the same order row.
  let queue: Promise<unknown> = Promise.resolve();
  const db = {
    order,
    payment,
    cateringRequest,
    $transaction: <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const run = queue.then(() => fn({ order, payment, cateringRequest }));
      queue = run.catch(() => undefined);
      return run;
    },
  };
  return {
    state,
    db,
    sendOrderConfirmation: vi.fn<(orderId: string) => Promise<void>>(async () => {}),
    sendOwnerNewOrder: vi.fn<(orderId: string) => Promise<void>>(async () => {}),
    sendCateringBalanceDue: vi.fn<(o: unknown) => Promise<void>>(async () => {}),
    recordCateringPayment: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/email", () => ({ sendOrderConfirmation: h.sendOrderConfirmation, sendOwnerNewOrder: h.sendOwnerNewOrder, sendCateringBalanceDue: h.sendCateringBalanceDue }));
vi.mock("@/lib/catering-data", () => ({ recordCateringPayment: h.recordCateringPayment, moneyState: () => ({ totalCents: 100_000, paidCents: 30_000, outstandingCents: 70_000 }) }));

import { confirmOrderPaymentSession } from "./order-payment-data";

const session = (over: Partial<Stripe.Checkout.Session> = {}) =>
  ({ id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 8475, payment_intent: "pi_1", metadata: { orderId: "ord_1" }, ...over }) as Stripe.Checkout.Session;

beforeEach(() => {
  h.state.orders.clear();
  h.state.payments.length = 0;
  h.state.requests.clear();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.state.orders.set("ord_1", { id: "ord_1", businessId: "b1", type: "one_time", status: "pending", totalCents: 8475, giftRedeemedCents: 0, stripePaymentIntentId: "cs_1" });
});

describe("a paid storefront order", () => {
  it("is marked paid, with one payment and one pair of emails", async () => {
    const done = await confirmOrderPaymentSession(session());
    expect(done).toMatchObject({ orderId: "ord_1", businessId: "b1", recorded: true, catering: null });
    expect(h.state.orders.get("ord_1")).toMatchObject({ status: "paid", stripePaymentIntentId: "pi_1" });
    expect(h.state.payments).toEqual([{ orderId: "ord_1", stripePaymentIntentId: "pi_1", amountCents: 8475, status: "succeeded" }]);
    expect(h.sendOrderConfirmation).toHaveBeenCalledTimes(1);
    expect(h.sendOwnerNewOrder).toHaveBeenCalledTimes(1);
  });

  it("is confirmed by the webhook alone when the thank-you page never loads", async () => {
    // No storefront context at all: only the signed session.
    expect((await confirmOrderPaymentSession(session()))?.recorded).toBe(true);
    expect(h.state.orders.get("ord_1")?.status).toBe("paid");
  });

  it("run twice records one payment and sends the emails once", async () => {
    const first = await confirmOrderPaymentSession(session(), "b1");
    const second = await confirmOrderPaymentSession(session());
    const third = await confirmOrderPaymentSession(session(), "b1");
    expect([first?.recorded, second?.recorded, third?.recorded]).toEqual([true, false, false]);
    expect(h.state.payments).toHaveLength(1);
    expect(h.sendOrderConfirmation).toHaveBeenCalledTimes(1);
    expect(h.sendOwnerNewOrder).toHaveBeenCalledTimes(1);
  });

  it("run by the page and the webhook at the same moment records one payment and sends the emails once", async () => {
    const all = await Promise.all([confirmOrderPaymentSession(session(), "b1"), confirmOrderPaymentSession(session()), confirmOrderPaymentSession(session())]);
    expect(all.every((r) => r?.orderId === "ord_1")).toBe(true);
    expect(all.filter((r) => r?.recorded)).toHaveLength(1);
    expect(h.state.payments).toHaveLength(1);
    expect(h.state.orders.get("ord_1")?.status).toBe("paid");
    expect(h.sendOrderConfirmation).toHaveBeenCalledTimes(1);
    expect(h.sendOwnerNewOrder).toHaveBeenCalledTimes(1);
  });

  it("stays paid when an email fails", async () => {
    h.sendOrderConfirmation.mockRejectedValueOnce(new Error("bounce"));
    const done = await confirmOrderPaymentSession(session());
    expect(done?.recorded).toBe(true);
    expect(h.state.orders.get("ord_1")?.status).toBe("paid");
    expect(h.sendOwnerNewOrder).toHaveBeenCalledTimes(1);
  });

  it("does not put a kitchen's order back to paid once it has moved on", async () => {
    h.state.orders.get("ord_1")!.status = "in_production";
    const done = await confirmOrderPaymentSession(session(), "b1");
    expect(done).toMatchObject({ orderId: "ord_1", recorded: false });
    expect(h.state.orders.get("ord_1")?.status).toBe("in_production");
    expect(h.state.payments).toHaveLength(0);
    expect(h.sendOrderConfirmation).not.toHaveBeenCalled();
  });
});

describe("a session that must not confirm anything", () => {
  const untouched = () => {
    expect(h.state.orders.get("ord_1")?.status).toBe("pending");
    expect(h.state.payments).toHaveLength(0);
    expect(h.sendOrderConfirmation).not.toHaveBeenCalled();
    expect(h.sendOwnerNewOrder).not.toHaveBeenCalled();
  };
  it("unpaid", async () => {
    expect(await confirmOrderPaymentSession(session({ payment_status: "unpaid" }))).toBeNull();
    untouched();
  });
  it("the wrong amount", async () => {
    expect(await confirmOrderPaymentSession(session({ amount_total: 100 }))).toBeNull();
    untouched();
  });
  it("another kitchen's storefront", async () => {
    expect(await confirmOrderPaymentSession(session(), "b2")).toBeNull();
    untouched();
  });
  it("a subscription or gift card session", async () => {
    expect(await confirmOrderPaymentSession(session({ mode: "subscription" }))).toBeNull();
    expect(await confirmOrderPaymentSession(session({ metadata: { kind: "gift_card", orderId: "ord_1" } }))).toBeNull();
    untouched();
  });
  it("a cancelled order stays cancelled", async () => {
    h.state.orders.get("ord_1")!.status = "canceled";
    expect(await confirmOrderPaymentSession(session())).toBeNull();
    expect(h.state.orders.get("ord_1")?.status).toBe("canceled");
    expect(h.state.payments).toHaveLength(0);
  });
});

describe("a catering payment", () => {
  const catering = (kind: string, amount: number) => session({ amount_total: amount, metadata: { orderId: "ord_c", cateringRequestId: "req_1", kind } });
  beforeEach(() => {
    h.state.orders.set("ord_c", { id: "ord_c", businessId: "b1", type: "catering", status: "pending", totalCents: 100_000, giftRedeemedCents: 0, stripePaymentIntentId: "cs_1" });
    h.state.requests.set("req_1", { id: "req_1", businessId: "b1", orderId: "ord_c", token: "tok_1234567890abcdef", email: "client@example.com", name: "Dana Lee", eventDate: new Date("2027-03-20T17:00:00Z"), balanceDueAt: null });
  });

  it("a deposit is counted once and emails the balance once, however many times it is confirmed", async () => {
    h.recordCateringPayment.mockResolvedValueOnce({ ok: true, orderId: "ord_c", settled: false, amountCents: 30_000 }).mockResolvedValue({ ok: true, orderId: "ord_c", settled: false, amountCents: 0 });
    h.state.payments.push({ orderId: "ord_c", stripePaymentIntentId: "pi_1", amountCents: 30_000, status: "succeeded" });
    const first = await confirmOrderPaymentSession(catering("catering_deposit", 30_000), "b1");
    const second = await confirmOrderPaymentSession(catering("catering_deposit", 30_000));
    expect(h.recordCateringPayment).toHaveBeenCalledWith("req_1", "b1", { amountCents: 30_000, stripePaymentIntentId: "pi_1" });
    expect(first).toMatchObject({ orderId: "ord_c", recorded: true, catering: { settled: false, outstandingCents: 70_000 } });
    expect(second).toMatchObject({ orderId: "ord_c", recorded: false, catering: { settled: false, outstandingCents: 70_000 } });
    expect(h.sendCateringBalanceDue).toHaveBeenCalledTimes(1);
    expect(h.sendCateringBalanceDue.mock.calls[0][0]).toMatchObject({ to: "client@example.com", balanceCents: 70_000, businessId: "b1" });
    expect(h.sendOwnerNewOrder).toHaveBeenCalledTimes(1);
    expect(h.sendOrderConfirmation).not.toHaveBeenCalled();
    expect(h.state.requests.get("req_1")?.balanceDueAt).toBeInstanceOf(Date);
  });

  it("a full payment confirms the customer and tells the kitchen, once", async () => {
    h.recordCateringPayment.mockResolvedValueOnce({ ok: true, orderId: "ord_c", settled: true, amountCents: 100_000 }).mockResolvedValue({ ok: true, orderId: "ord_c", settled: true, amountCents: 0 });
    h.state.payments.push({ orderId: "ord_c", stripePaymentIntentId: "pi_1", amountCents: 100_000, status: "succeeded" });
    await confirmOrderPaymentSession(catering("catering_full", 100_000));
    const again = await confirmOrderPaymentSession(catering("catering_full", 100_000), "b1");
    expect(again).toMatchObject({ recorded: false, catering: { settled: true, outstandingCents: 0 } });
    expect(h.sendOrderConfirmation).toHaveBeenCalledTimes(1);
    expect(h.sendOwnerNewOrder).toHaveBeenCalledTimes(1);
    expect(h.sendCateringBalanceDue).not.toHaveBeenCalled();
  });

  it("is refused for another kitchen, a request that is not this order's, or no payment intent", async () => {
    expect(await confirmOrderPaymentSession(catering("catering_deposit", 30_000), "b2")).toBeNull();
    expect(await confirmOrderPaymentSession(session({ amount_total: 30_000, metadata: { orderId: "ord_1", cateringRequestId: "req_1", kind: "catering_deposit" } }))).toBeNull();
    expect(await confirmOrderPaymentSession({ ...catering("catering_deposit", 30_000), payment_intent: null } as Stripe.Checkout.Session)).toBeNull();
    expect(h.recordCateringPayment).not.toHaveBeenCalled();
    expect(h.sendCateringBalanceDue).not.toHaveBeenCalled();
  });

  it("a deposit session can never settle the whole event as a plain order", async () => {
    // Same session with its catering labels stripped is not a plain order payment either.
    expect(await confirmOrderPaymentSession(session({ amount_total: 30_000, metadata: { orderId: "ord_c" } }))).toBeNull();
    expect(h.state.orders.get("ord_c")?.status).toBe("pending");
    expect(h.state.payments).toHaveLength(0);
  });
});
