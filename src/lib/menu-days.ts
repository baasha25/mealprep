// Menus by delivery day — pure rules (tested).
//
// Some kitchens cook a different menu for each delivery day (a Sunday menu and
// a Wednesday menu). A meal can be tagged with the weekdays it is offered for;
// no tags means every delivery day, so a kitchen that never tags sees no change.

import { DELIVERY_DAY_ORDER, dayFullName, type DayAbbr } from "@/lib/delivery-days";

/** Clean a list of weekday tags: known days only, de-duplicated, in week order. */
export function sanitizeMealDays(input: readonly unknown[] | null | undefined): DayAbbr[] {
  const picked = new Set((input ?? []).map((d) => String(d)));
  return DELIVERY_DAY_ORDER.filter((d) => picked.has(d));
}

/** Is a meal with these tags offered for delivery on `day`? Untagged = always. */
export function mealOnDay(mealDays: readonly string[] | null | undefined, day: string | null | undefined): boolean {
  if (!mealDays || mealDays.length === 0) return true;
  return day != null && mealDays.includes(day);
}

/** Does any meal carry a day tag (i.e. should the storefront show day menus)? */
export function hasDayMenus(meals: readonly { deliveryDays?: readonly string[] | null }[]): boolean {
  return meals.some((m) => (m.deliveryDays?.length ?? 0) > 0);
}

/** The weekday ("Sun") a moment falls on in the kitchen's time zone. */
export function weekdayAbbr(d: Date, tz: string): DayAbbr {
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(d);
  return (DELIVERY_DAY_ORDER as readonly string[]).includes(wd) ? (wd as DayAbbr) : "Mon";
}

/** "Sunday" · "Sunday & Wednesday" · "" (every day). */
export function describeMealDays(mealDays: readonly string[] | null | undefined): string {
  const days = sanitizeMealDays(mealDays ?? []).map(dayFullName);
  if (days.length <= 1) return days[0] ?? "";
  return `${days.slice(0, -1).join(", ")} & ${days[days.length - 1]}`;
}

export type DayOption = { value: string; label: string; day: string };

/**
 * The day menus on offer: the soonest upcoming date for each delivery weekday,
 * in date order. One order covers the coming cycle (this Sunday, this Wednesday).
 */
export function dayTabs<T extends DayOption>(options: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const o of options) {
    if (seen.has(o.day)) continue;
    seen.add(o.day);
    out.push(o);
  }
  return out;
}

/** Flip one weekday tag on a meal. */
export function toggleMealDay(current: readonly string[] | null | undefined, day: string): DayAbbr[] {
  const cur = sanitizeMealDays(current ?? []);
  const has = (cur as string[]).includes(day);
  return sanitizeMealDays(has ? cur.filter((d) => d !== day) : [...cur, day]);
}

/**
 * The date a cart line should go out on: the one it was added for if that is
 * still offered and the meal is on that day's menu, else the soonest day the
 * meal is offered, else null (not available for this customer's delivery days).
 */
export function lineDateFor(mealDays: readonly string[] | null | undefined, wanted: string | undefined, tabs: readonly DayOption[]): string | null {
  const ok = (o: DayOption) => mealOnDay(mealDays, o.day);
  const want = wanted ? tabs.find((o) => o.value === wanted) : undefined;
  if (want && ok(want)) return want.value;
  return tabs.find(ok)?.value ?? null;
}
