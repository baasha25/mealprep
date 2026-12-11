import { describe, it, expect } from "vitest";
import { advanceDeliveryDate, deliveryLockAt, canModifyNextDelivery, nextDeliveryAfterPayment, scheduleIsStale, skipCreditCents, type Frequency } from "./subscriptions";
import { dueDeliveryDates } from "./subscription-orders";
import { nextCutoffAt, upcomingDeliveries, dayBeforeWeekOf } from "./cutoff";

// Payments and deliveries must stay in step: one paid cycle, one delivery.
// These run a subscriber's life hour by hour through the same rules the app
// uses (cut-off lock, hourly order creation, the payment handler, skip, pause,
// resume) and count what was charged against what was cooked.

const TZ = "America/Toronto";
const RULE = { cutoff: "Sat 8:00 PM", timezone: TZ };
const lockAt = (d: Date) => deliveryLockAt(d, RULE);
const H = 3_600_000;
const day = (d: Date) => d.toISOString().slice(0, 10);
const at = (iso: string) => new Date(iso);

type Sim = { skipAt?: Date[]; pauseAt?: Date; resumeAt?: Date; weeks: number; frequency?: Frequency };

/** Signed up Mon Dec 7 2026, 10:00 Toronto. First delivery Wed Dec 16. */
function simulate(o: Sim) {
  const freq = o.frequency ?? "weekly";
  const period = (freq === "weekly" ? 7 : 14) * 24 * H;
  const signup = at("2026-12-07T15:00:00Z");
  let next = at("2026-12-16T17:00:00Z");
  let status: "active" | "paused" = "active";
  let credits = 0; // skip credits waiting on the customer's balance
  const delivered: string[] = [];
  const charged: string[] = [day(signup)]; // the sign-up payment
  const free: string[] = []; // $0 cycles covered by a skip credit
  const existing: Date[] = [];
  const skips = [...(o.skipAt ?? [])];

  for (let t = signup.getTime(); t < signup.getTime() + o.weeks * 7 * 24 * H; t += H) {
    const now = new Date(t);
    // Skip next (customer action): credit one cycle, move the delivery on.
    if (skips.length && t >= skips[0].getTime() && canModifyNextDelivery(status, now, next, RULE)) {
      skips.shift();
      credits++;
      next = advanceDeliveryDate(next, freq);
    }
    if (o.pauseAt && t === o.pauseAt.getTime()) status = "paused";
    if (o.resumeAt && t === o.resumeAt.getTime()) {
      status = "active";
      // resumeSubscription: re-anchor a schedule that fell behind.
      if (scheduleIsStale(now, next, lockAt)) {
        const anchor = nextCutoffAt(RULE.cutoff, TZ, now) ?? now;
        next = upcomingDeliveries(["Wed"], anchor, TZ, 1, freq)[0] ?? next;
      }
    }
    // Hourly: picks past their cut-off become an order (active plans only).
    if (status === "active") {
      for (const d of dueDeliveryDates({ now, nextDeliveryDate: next, chosenDays: ["Wed"], tz: TZ, existing, lockAt })) {
        existing.push(d);
        delivered.push(day(d));
      }
    }
    // Stripe: an invoice an hour after each period boundary. Voided while paused.
    const since = t - signup.getTime();
    if (since > period && since % period === H && status === "active") {
      if (credits > 0) {
        credits--;
        free.push(day(now));
      } else {
        charged.push(day(now));
      }
      // The webhook runs for every paid invoice, $0 or not.
      next = nextDeliveryAfterPayment({ now, nextDeliveryDate: next, frequency: freq, lockAt }).date;
    }
  }
  return { delivered, charged, free, next: day(next) };
}

describe("payments and deliveries stay in step", () => {
  it("with no changes: one delivery for every payment", () => {
    const r = simulate({ weeks: 6 });
    expect(r.delivered).toEqual(["2026-12-16", "2026-12-23", "2026-12-30", "2027-01-06", "2027-01-13", "2027-01-20"]);
    expect(r.charged).toHaveLength(6);
    expect(r.free).toHaveLength(0);
  });

  it("skipping one delivery skips one payment and nothing else", () => {
    const r = simulate({ weeks: 6, skipAt: [at("2026-12-10T15:00:00Z")] });
    // Dec 16 is skipped; every week after it is still delivered.
    expect(r.delivered).toEqual(["2026-12-23", "2026-12-30", "2027-01-06", "2027-01-13", "2027-01-20"]);
    // The payment that would have covered it is the $0 one.
    expect(r.free).toEqual(["2026-12-14"]);
    expect(r.charged).toEqual(["2026-12-07", "2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11"]);
    expect(r.charged.length).toBe(r.delivered.length);
  });

  it("skipping two in a row skips two payments", () => {
    const r = simulate({ weeks: 7, skipAt: [at("2026-12-10T15:00:00Z"), at("2026-12-10T16:00:00Z")] });
    expect(r.delivered).toEqual(["2026-12-30", "2027-01-06", "2027-01-13", "2027-01-20", "2027-01-27"]);
    expect(r.free).toEqual(["2026-12-14", "2026-12-21"]);
    expect(r.charged.length).toBe(r.delivered.length);
  });

  it("a skip in a later week behaves the same", () => {
    const r = simulate({ weeks: 7, skipAt: [at("2026-12-22T15:00:00Z")] }); // skips Dec 30
    expect(r.delivered).toEqual(["2026-12-16", "2026-12-23", "2027-01-06", "2027-01-13", "2027-01-20", "2027-01-27"]);
    expect(r.free).toEqual(["2026-12-28"]);
    expect(r.charged.length).toBe(r.delivered.length);
  });

  it("pausing for two weeks stops charges and deliveries, and both come back on resume", () => {
    const r = simulate({ weeks: 8, pauseAt: at("2026-12-17T15:00:00Z"), resumeAt: at("2026-12-31T15:00:00Z") });
    expect(r.delivered).toEqual(["2026-12-16", "2027-01-06", "2027-01-13", "2027-01-20", "2027-01-27", "2027-02-03"]);
    // Charged at sign-up and Dec 14, nothing while paused, weekly again from Jan 4.
    expect(r.charged).toEqual(["2026-12-07", "2026-12-14", "2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"]);
    // Never more than one paid cycle ahead of what has been cooked.
    expect(r.charged.length - r.delivered.length).toBeLessThanOrEqual(1);
  });

  it("resuming an hour before the next charge does not jump a delivery", () => {
    const r = simulate({ weeks: 8, pauseAt: at("2026-12-17T15:00:00Z"), resumeAt: at("2027-01-04T15:00:00Z") });
    // After the resume there is a delivery every week, starting with the first one still open.
    expect(r.delivered).toEqual(["2026-12-16", "2027-01-13", "2027-01-20", "2027-01-27", "2027-02-03"]);
    expect(r.charged).toEqual(["2026-12-07", "2026-12-14", "2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"]);
    expect(r.charged.length - r.delivered.length).toBeLessThanOrEqual(1);
  });

  it("every-two-weeks plans: a skip skips one payment", () => {
    const base = simulate({ weeks: 10, frequency: "biweekly" });
    expect(base.delivered).toEqual(["2026-12-16", "2026-12-30", "2027-01-13", "2027-01-27", "2027-02-10"]);
    expect(base.charged).toHaveLength(5);
    const r = simulate({ weeks: 10, frequency: "biweekly", skipAt: [at("2026-12-10T15:00:00Z")] });
    expect(r.delivered).toEqual(["2026-12-30", "2027-01-13", "2027-01-27", "2027-02-10"]);
    expect(r.free).toHaveLength(1);
    expect(r.charged.length).toBe(r.delivered.length);
  });
});

describe("the payment rule", () => {
  const next = at("2026-12-23T17:00:00Z"); // Wed Dec 23, locks Sat Dec 19 8:00 PM Toronto
  it("holds the date while the next delivery is still open", () => {
    const r = nextDeliveryAfterPayment({ now: at("2026-12-14T16:00:00Z"), nextDeliveryDate: next, frequency: "weekly", lockAt });
    expect(r.advanced).toBe(false);
    expect(day(r.date)).toBe("2026-12-23");
  });
  it("moves on one cycle once that delivery is locked", () => {
    const r = nextDeliveryAfterPayment({ now: at("2026-12-21T16:00:00Z"), nextDeliveryDate: next, frequency: "weekly", lockAt });
    expect(r.advanced).toBe(true);
    expect(day(r.date)).toBe("2026-12-30");
  });
  it("catches up when a payment clears long after its delivery", () => {
    const r = nextDeliveryAfterPayment({ now: at("2027-01-21T16:00:00Z"), nextDeliveryDate: next, frequency: "weekly", lockAt });
    expect(day(r.date)).toBe("2027-01-27");
  });
  it("knows a schedule that fell behind", () => {
    expect(scheduleIsStale(at("2026-12-18T12:00:00Z"), next, lockAt)).toBe(false);
    expect(scheduleIsStale(at("2026-12-20T12:00:00Z"), next, lockAt)).toBe(true);
    expect(scheduleIsStale(at("2026-12-20T12:00:00Z"), null, lockAt)).toBe(false);
  });
});

describe("the skip credit", () => {
  it("is one full billing period: the plan plus the delivery fee", () => {
    expect(skipCreditCents([{ unitAmountCents: 10500, quantity: 1 }, { unitAmountCents: 499, quantity: 1 }])).toBe(10999);
    expect(skipCreditCents([{ unitAmountCents: 13860, quantity: 1 }])).toBe(13860);
    expect(skipCreditCents([{ unitAmountCents: 10500, quantity: 2 }, { unitAmountCents: 0, quantity: 1 }])).toBe(21000);
  });
  it("is never negative and tolerates missing values", () => {
    expect(skipCreditCents([])).toBe(0);
    expect(skipCreditCents([{ unitAmountCents: null, quantity: null }, { unitAmountCents: -500, quantity: 1 }])).toBe(0);
    expect(skipCreditCents([{ unitAmountCents: 10500, quantity: undefined }])).toBe(10500);
  });
});

describe("changing delivery day after a skip", () => {
  it("looks for the new day from the week of the current next delivery, not earlier", () => {
    // Next delivery was skipped ahead to Wed Dec 23. Floor = Sat Dec 19, so the
    // soonest Monday is Dec 21, never Dec 14.
    const floor = dayBeforeWeekOf(at("2026-12-23T17:00:00Z"), TZ);
    expect(day(floor)).toBe("2026-12-19");
    expect(day(upcomingDeliveries(["Mon"], floor, TZ, 1, "weekly")[0])).toBe("2026-12-21");
    expect(day(upcomingDeliveries(["Fri"], floor, TZ, 1, "weekly")[0])).toBe("2026-12-25");
  });
});
