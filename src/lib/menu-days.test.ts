import { describe, it, expect } from "vitest";
import { sanitizeMealDays, mealOnDay, hasDayMenus, weekdayAbbr, describeMealDays, dayTabs, toggleMealDay, lineDateFor } from "./menu-days";

const TZ = "America/Toronto";

describe("menus by delivery day", () => {
  it("keeps only real weekdays, in week order", () => {
    expect(sanitizeMealDays(["Wed", "Sun", "Wed", "Funday", 3])).toEqual(["Wed", "Sun"]);
    expect(sanitizeMealDays(null)).toEqual([]);
  });

  it("offers an untagged meal every day and a tagged meal only on its days", () => {
    expect(mealOnDay([], "Sun")).toBe(true);
    expect(mealOnDay(null, null)).toBe(true);
    expect(mealOnDay(["Sun"], "Sun")).toBe(true);
    expect(mealOnDay(["Sun"], "Wed")).toBe(false);
    expect(mealOnDay(["Sun"], null)).toBe(false); // a day-only meal needs a day
    expect(hasDayMenus([{ deliveryDays: [] }, {}])).toBe(false);
    expect(hasDayMenus([{ deliveryDays: [] }, { deliveryDays: ["Wed"] }])).toBe(true);
  });

  it("reads the weekday in the kitchen's time zone", () => {
    // Monday 02:00 UTC is still Sunday evening in Toronto.
    expect(weekdayAbbr(new Date("2026-12-07T02:00:00Z"), TZ)).toBe("Sun");
    expect(weekdayAbbr(new Date("2026-12-09T17:00:00Z"), TZ)).toBe("Wed");
  });

  it("describes a meal's days", () => {
    expect(describeMealDays([])).toBe("");
    expect(describeMealDays(["Sun"])).toBe("Sunday");
    expect(describeMealDays(["Sun", "Wed"])).toBe("Wednesday & Sunday");
  });

  it("offers the soonest date for each delivery weekday", () => {
    const opts = [
      { value: "d1", label: "Sun Dec 6", day: "Sun" },
      { value: "d2", label: "Wed Dec 9", day: "Wed" },
      { value: "d3", label: "Sun Dec 13", day: "Sun" },
      { value: "d4", label: "Wed Dec 16", day: "Wed" },
    ];
    expect(dayTabs(opts).map((o) => o.value)).toEqual(["d1", "d2"]);
    expect(dayTabs([])).toEqual([]);
  });

  it("toggles a day tag", () => {
    expect(toggleMealDay([], "Sun")).toEqual(["Sun"]);
    expect(toggleMealDay(["Sun"], "Wed")).toEqual(["Wed", "Sun"]);
    expect(toggleMealDay(["Wed", "Sun"], "Sun")).toEqual(["Wed"]);
    expect(toggleMealDay(["Sun"], "Nope")).toEqual(["Sun"]);
  });

  it("places a cart line on the day it was added for, or the soonest day the meal is on", () => {
    const tabs = [
      { value: "sun", label: "Sunday", day: "Sun" },
      { value: "wed", label: "Wednesday", day: "Wed" },
    ];
    expect(lineDateFor([], "wed", tabs)).toBe("wed");
    expect(lineDateFor([], undefined, tabs)).toBe("sun");
    expect(lineDateFor(["Wed"], "sun", tabs)).toBe("wed"); // can't go out Sunday
    expect(lineDateFor(["Wed"], "wed", tabs)).toBe("wed");
    expect(lineDateFor(["Fri"], "sun", tabs)).toBeNull(); // not offered on any of this customer's days
    expect(lineDateFor(["Sun"], "gone", tabs)).toBe("sun"); // the date is no longer on offer
  });
});
