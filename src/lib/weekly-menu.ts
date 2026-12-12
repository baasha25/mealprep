// "This week's menu" — the weekly automatic email (opt-in per kitchen).
//
// Runs inside the daily notifications cron. On the weekday the kitchen chose,
// every customer who hasn't unsubscribed and has an existing relationship with
// the kitchen (an order in the last two years, or a plan) gets the menu for the
// coming deliveries: one section per delivery day when the kitchen runs day
// menus, otherwise one list. Idempotent per customer per day via SentNotification.

import { DEFAULT_TIMEZONE, nextCutoffAt, upcomingDeliveries, formatDeliveryLabel } from "@/lib/cutoff";
import { enabledDeliveryDays } from "@/lib/delivery-days";
import { kitchenDaysWithZones } from "@/lib/zones";
import { weekStartFor, isCustomWeek } from "@/lib/menu-week";
import { hasDayMenus, weekdayAbbr, mealOnDay, dayTabs } from "@/lib/menu-days";

export type WeeklyMenuSummary = { kitchens: number; sent: number };
type Section = { title: string | null; meals: { name: string; priceCents: number; description?: string | null }[] };

const RELATIONSHIP_DAYS = 730; // implied consent window: a purchase in the last two years
const MAX_RECIPIENTS = 2000;
const MAX_MEALS_PER_SECTION = 14;

/** YYYY-MM-DD of `d` on the kitchen's calendar. */
function localDateKey(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** What the email lists for one kitchen right now (also used by the settings preview). */
export async function weeklyMenuSections(businessId: string, now: Date = new Date()): Promise<{ sections: Section[]; note: string | null }> {
  const { db } = await import("@/lib/db");
  const [settings, zoneRows, meals] = await Promise.all([
    db.businessSettings.findUnique({ where: { businessId }, select: { timezone: true, cutoff: true, deliveryDays: true } }),
    db.deliveryZone.findMany({ where: { businessId, active: true }, select: { deliveryDays: true } }),
    db.meal.findMany({
      where: { businessId, active: true, perGuest: false },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, description: true, priceCents: true, deliveryDays: true, isAddOn: true },
    }),
  ]);
  const tz = settings?.timezone || DEFAULT_TIMEZONE;
  const dayMap = kitchenDaysWithZones((settings?.deliveryDays ?? {}) as Record<string, boolean>, zoneRows.map((z) => ({ deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> })));
  const anchor = nextCutoffAt(settings?.cutoff ?? "", tz, now) ?? now;
  const dates = upcomingDeliveries(enabledDeliveryDays(dayMap), anchor, tz, 8, "weekly").map((d) => ({ value: d.toISOString(), label: formatDeliveryLabel(d, tz), day: weekdayAbbr(d, tz), date: d }));
  const tabs = dayTabs(dates);
  const main = meals.filter((m) => !m.isAddOn);

  // The weekly schedule of each date's week (a Sunday and the Wednesday after can fall in two).
  const weekStarts = [...new Map((tabs.length ? tabs : [{ date: now }]).map((t) => weekStartFor(t.date, tz)).map((d) => [d.getTime(), d])).values()];
  const weeks = await db.menuWeek.findMany({ where: { businessId, weekStart: { in: weekStarts } }, select: { weekStart: true, mealIds: true, note: true } });
  const weekFor = (d: Date) => weeks.find((w) => w.weekStart.getTime() === weekStartFor(d, tz).getTime()) ?? null;
  const inWeek = (m: { id: string }, d: Date) => {
    const w = weekFor(d);
    return !isCustomWeek(w, meals.length) || w!.mealIds.includes(m.id);
  };
  const row = (m: (typeof main)[number]) => ({ name: m.name, priceCents: m.priceCents, description: m.description });
  const first = tabs[0]?.date ?? now;
  const note = weekFor(first)?.note ?? null;

  if (hasDayMenus(meals) && tabs.length > 1) {
    const sections = tabs
      .map((t) => ({ title: t.label, meals: main.filter((m) => mealOnDay(m.deliveryDays, t.day) && inWeek(m, t.date)).slice(0, MAX_MEALS_PER_SECTION).map(row) }))
      .filter((s) => s.meals.length > 0);
    return { sections, note };
  }
  const list = main.filter((m) => inWeek(m, first)).slice(0, MAX_MEALS_PER_SECTION).map(row);
  return { sections: list.length ? [{ title: tabs[0] ? `For ${tabs[0].label}` : null, meals: list }] : [], note };
}

export async function runWeeklyMenuEmails(now: Date = new Date()): Promise<WeeklyMenuSummary> {
  const { db } = await import("@/lib/db");
  const { sendWeeklyMenu, unsubscribeUrlFor } = await import("@/lib/email");
  const { appUrl } = await import("@/lib/app-url");
  const origin = await appUrl();
  const summary: WeeklyMenuSummary = { kitchens: 0, sent: 0 };

  const businesses = await db.business.findMany({
    where: { isDemo: false, takenDownAt: null, slug: { not: null }, settings: { is: { notifyNewMenu: true } } },
    select: { id: true, name: true, slug: true, brandColor: true, settings: { select: { timezone: true, newMenuDay: true } } },
  });
  for (const biz of businesses) {
    const tz = biz.settings?.timezone || DEFAULT_TIMEZONE;
    if (weekdayAbbr(now, tz) !== (biz.settings?.newMenuDay ?? "Tue")) continue;
    const { sections, note } = await weeklyMenuSections(biz.id, now);
    if (sections.length === 0) continue;
    summary.kitchens++;

    const since = new Date(now.getTime() - RELATIONSHIP_DAYS * 86_400_000);
    const customers = await db.customer.findMany({
      where: {
        businessId: biz.id,
        marketingOptOut: false,
        OR: [
          { orders: { some: { createdAt: { gte: since }, status: { notIn: ["canceled", "refunded"] } } } },
          { subscriptions: { some: { status: { in: ["active", "paused"] } } } },
        ],
      },
      select: { id: true, name: true, email: true },
      take: MAX_RECIPIENTS,
    });
    const forDate = localDateKey(now, tz);
    const already = new Set(
      (await db.sentNotification.findMany({ where: { type: "weekly_menu", forDate, targetId: { in: customers.map((c) => c.id) } }, select: { targetId: true } })).map((r) => r.targetId),
    );
    const due = customers.filter((c) => c.email && !already.has(c.id));
    for (let i = 0; i < due.length; i += 5) {
      await Promise.all(
        due.slice(i, i + 5).map(async (c) => {
          try {
            await db.sentNotification.create({ data: { businessId: biz.id, type: "weekly_menu", targetId: c.id, forDate } });
          } catch {
            return; // raced by another run
          }
          await sendWeeklyMenu({
            to: c.email,
            customerName: c.name,
            businessId: biz.id,
            businessName: biz.name,
            brandColor: biz.brandColor,
            storeUrl: `${origin}/store/${biz.slug}`,
            note,
            sections,
            unsubscribeUrl: unsubscribeUrlFor(biz.slug, c.id),
          });
          summary.sent++;
        }),
      );
    }
  }
  return summary;
}
