import { kitchenListed, NOINDEX } from "@/lib/storefront-visibility";
import type { Metadata } from "next";
import Link from "next/link";
import { UtensilsCrossed, Gift } from "lucide-react";
import { toVertical, VERTICAL_META } from "@/lib/verticals";
import { getKitchenCustomer } from "@/lib/customer-auth";
import { weekStartFor, addWeeks, weekLabel, mealsForWeek, isCustomWeek } from "@/lib/menu-week";
import { sanitizeMealDays, hasDayMenus, weekdayAbbr } from "@/lib/menu-days";
import { PushPrompt } from "@/components/push-prompt";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { etransferOffer } from "@/lib/etransfer";
import { kitchenCardBlocked } from "@/lib/card-payments";
import { giftCardsPurchasable } from "@/lib/gift-cards";
import { STRIPE_ENABLED } from "@/lib/stripe";
import { getStorefrontBusiness, publicStoreUrls } from "@/lib/storefront";
import { cldImage, cldSrcSet } from "@/lib/cloudinary";
import { storeTitle, storeDescription, storeJsonLd, jsonLdScript, type SeoMeal } from "@/lib/seo";
import { StoreHeader } from "./store-header";
import {
  nextCutoffAt,
  nextDeliveryAfter,
  upcomingDeliveries,
  formatDeliveryLabel,
  DEFAULT_TIMEZONE,
} from "@/lib/cutoff";
import { enabledDeliveryDays, describeDeliveryDays } from "@/lib/delivery-days";
import { CutoffBanner } from "./cutoff-banner";
import { PlanCards, type PlanZone } from "./plan-cards";
import { Storefront, type StoreMeal, type StoreReview, type StoreSettings, type StoreZone } from "./storefront";
import { zoneDays, kitchenDaysWithZones, zoneFeeCents } from "@/lib/zones";
import { nounsFor } from "@/lib/nouns";

export const dynamic = "force-dynamic";

/** Search + link-preview metadata: the kitchen's own words when set, its facts otherwise. */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const business = await getStorefrontBusiness(slug);
  if (!business || !business.settings) return { title: "Storefront not found" };
  const s = business.settings;
  const [mealCount, firstPhoto, urls] = await Promise.all([
    db.meal.count({ where: { businessId: business.id, active: true } }),
    db.meal.findFirst({ where: { businessId: business.id, active: true, imageUrl: { not: null } }, select: { imageUrl: true }, orderBy: { createdAt: "asc" } }),
    publicStoreUrls(business),
  ]);
  const kitchen = { name: business.name, logoUrl: business.logoUrl, tagline: s.storeTagline, description: s.storeDescription, serviceArea: s.serviceArea };
  const title = storeTitle(kitchen);
  const description = storeDescription(kitchen, {
    mealCount,
    deliveryDaysLabel: s.fulfillment === "pickup" ? null : describeDeliveryDays(enabledDeliveryDays((s.deliveryDays ?? {}) as Record<string, boolean>)),
    pickup: s.fulfillment !== "delivery",
  });
  const image = cldImage(firstPhoto?.imageUrl, { w: 1200, h: 630 }) ?? undefined;
  return {
    manifest: `/store/${slug}/manifest.webmanifest`,
    title,
    description,
    alternates: { canonical: urls.order },
    robots: kitchenListed(business) ? undefined : NOINDEX,
    openGraph: { type: "website", siteName: business.name, title, description, url: urls.order, images: image ? [{ url: image, width: 1200, height: 630 }] : undefined },
    twitter: { card: image ? "summary_large_image" : "summary", title, description, images: image ? [image] : undefined },
  };
}

export default async function StorePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ add?: string }>;
}) {
  const { slug } = await params;
  const { add } = await searchParams;
  const business = await getStorefrontBusiness(slug);
  if (!business || !business.settings) notFound();
  const s = business.settings;
  const vertical = toVertical(business.vertical);
  const cateringFirst = vertical === "catering" && s.cateringEnabled;

  const meals = await db.meal.findMany({
    where: { businessId: business.id, active: true },
    orderBy: { createdAt: "asc" },
    include: {
      optionGroups: {
        orderBy: { sortOrder: "asc" },
        include: { options: { where: { active: true }, orderBy: { sortOrder: "asc" } } },
      },
    },
  });

  const plans = await db.plan.findMany({
    where: { businessId: business.id, active: true },
    orderBy: { mealsPerWeek: "asc" },
  });

  // Public stars + comments count APPROVED reviews only — what a diner sees is
  // always something the kitchen has vetted.
  const ratingAgg = await db.mealReview.groupBy({
    by: ["mealId"],
    where: { businessId: business.id, status: "approved" },
    _avg: { rating: true },
    _count: { rating: true },
  });
  const ratingByMeal = new Map(ratingAgg.map((r) => [r.mealId, { avg: r._avg.rating ?? 0, count: r._count.rating }]));

  // Most recent approved written reviews, up to 3 per meal, with any kitchen reply.
  const recent = await db.mealReview.findMany({
    where: { businessId: business.id, status: "approved", comment: { not: null } },
    orderBy: { createdAt: "desc" },
    select: { mealId: true, rating: true, comment: true, reply: true, createdAt: true, customer: { select: { name: true } } },
  });
  const reviewsByMeal = new Map<string, StoreReview[]>();
  for (const r of recent) {
    const list = reviewsByMeal.get(r.mealId) ?? [];
    if (list.length >= 3) continue;
    list.push({
      name: (r.customer?.name ?? "Customer").split(" ")[0],
      rating: r.rating,
      comment: r.comment ?? "",
      reply: r.reply,
      date: r.createdAt.toISOString().slice(0, 10),
    });
    reviewsByMeal.set(r.mealId, list);
  }

  const storeMeals: StoreMeal[] = meals.map((m) => ({
    id: m.id,
    name: m.name,
    description: m.description,
    diet: m.diet,
    priceCents: m.priceCents,
    swatch: m.swatch,
    imageUrl: cldImage(m.imageUrl, { w: 700, h: 400 }),
    imageSrcSet: cldSrcSet(m.imageUrl, [400, 700, 1000], 400 / 700),
    isAddOn: m.isAddOn,
    days: sanitizeMealDays(m.deliveryDays),
    upsellPrompt: m.upsellPrompt,
    allergens: m.allergens,
    calories: m.calories,
    proteinG: m.proteinG,
    ratingAvg: ratingByMeal.get(m.id)?.avg ?? 0,
    ratingCount: ratingByMeal.get(m.id)?.count ?? 0,
    reviews: reviewsByMeal.get(m.id) ?? [],
    optionGroups: m.optionGroups
      .filter((g) => g.options.length > 0)
      .map((g) => ({
        id: g.id,
        name: g.name,
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        options: g.options.map((o) => ({ id: o.id, name: o.name, priceDeltaCents: o.priceDeltaCents, isDefault: o.isDefault })),
      })),
  }));

  // What search engines read: the kitchen as a FoodEstablishment with its menu
  // (prices, nutrition, verified ratings), on its canonical public address.
  const urls = await publicStoreUrls(business);
  const seoMeals: SeoMeal[] = meals.map((m) => ({
    id: m.id,
    name: m.name,
    description: m.description,
    diet: m.diet,
    priceCents: m.priceCents,
    imageUrl: cldImage(m.imageUrl, { w: 1200, h: 800 }),
    calories: m.calories,
    proteinG: m.proteinG,
    carbsG: m.carbsG,
    fatG: m.fatG,
    allergens: m.allergens,
    ratingAvg: ratingByMeal.get(m.id)?.avg ?? 0,
    ratingCount: ratingByMeal.get(m.id)?.count ?? 0,
    reviews: reviewsByMeal.get(m.id) ?? [],
  }));
  const jsonLd = storeJsonLd(
    { name: business.name, logoUrl: business.logoUrl, tagline: s.storeTagline, description: s.storeDescription, serviceArea: s.serviceArea },
    urls.order,
    seoMeals,
    urls.meal,
  );

  // Live order-cut-off countdown, computed in the kitchen's own timezone.
  const tz = s.timezone || DEFAULT_TIMEZONE;
  const cutoffInstant = nextCutoffAt(s.cutoff, tz);

  // Upcoming delivery dates a one-time order can pick from — the kitchen's
  // enabled delivery days (or, if none are ticked, the union of its zones'
  // days), resolved to concrete dates after the next cut-off.
  const zoneRows = await db.deliveryZone.findMany({ where: { businessId: business.id, active: true }, orderBy: { sortOrder: "asc" } });
  const kitchenDayMap = kitchenDaysWithZones((s.deliveryDays ?? {}) as Record<string, boolean>, zoneRows.map((z) => ({ deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> })));
  const enabledDays = enabledDeliveryDays(kitchenDayMap);
  const deliveryAnchor = cutoffInstant ?? new Date();
  const deliveryDateOptions = upcomingDeliveries(enabledDays, deliveryAnchor, tz, 8, "weekly").map((d) => ({
    value: d.toISOString(),
    label: formatDeliveryLabel(d, tz),
    day: weekdayAbbr(d, tz),
  }));

  // Delivery zones: each gets its own upcoming dates (its days) and fee.
  const zones: StoreZone[] = zoneRows.map((z) => {
    const zDays = enabledDeliveryDays(zoneDays({ ...z, deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> }, kitchenDayMap));
    return {
      id: z.id,
      name: z.name,
      postalPrefixes: z.postalPrefixes,
      deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean>,
      deliveryFeeCents: z.deliveryFeeCents,
      dateOptions: upcomingDeliveries(zDays, deliveryAnchor, tz, 8, "weekly").map((d) => ({ value: d.toISOString(), label: formatDeliveryLabel(d, tz), day: weekdayAbbr(d, tz) })),
      daysLabel: describeDeliveryDays(zDays),
      singleDay: zDays.length === 1,
    };
  });

  // The same zones for the plan picker: days on offer + the weekly fee.
  const planZones: PlanZone[] = zoneRows.map((z) => {
    const zl = { ...z, deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> };
    return {
      id: z.id,
      name: z.name,
      postalPrefixes: z.postalPrefixes,
      deliveryDays: zl.deliveryDays,
      deliveryFeeCents: z.deliveryFeeCents,
      days: enabledDeliveryDays(zoneDays(zl, kitchenDayMap)),
      feeCents: zoneFeeCents(zl, s.deliveryFeeCents),
    };
  });

  const nouns = nounsFor(s.itemNoun);
  // Signed-in customer (if any) for hearts; dev-stub returns a stand-in.
  let favoriteIds: string[] | undefined;
  try {
    const { customer } = await getKitchenCustomer(business.id);
    if (customer) favoriteIds = customer.favoriteMealIds;
  } catch {
    favoriteIds = undefined;
  }
  // Weekly schedule: the menu for the week the next delivery falls in, plus a
  // peek at next week when the kitchen has set it. No rows = the whole menu.
  const menuAnchor = deliveryDateOptions[0]?.value ? new Date(deliveryDateOptions[0].value) : new Date();
  const thisWeekStart = weekStartFor(menuAnchor, tz);
  const nextWeekStart = addWeeks(thisWeekStart, 1);
  const menuWeeks = await db.menuWeek.findMany({ where: { businessId: business.id, weekStart: { in: [thisWeekStart, nextWeekStart] } }, select: { weekStart: true, mealIds: true, note: true } });
  const thisWeek = menuWeeks.find((w) => w.weekStart.getTime() === thisWeekStart.getTime()) ?? null;
  const nextWeek = menuWeeks.find((w) => w.weekStart.getTime() === nextWeekStart.getTime()) ?? null;
  const weekMeals = mealsForWeek(storeMeals, thisWeek);
  // Menus by delivery day: when any meal is tagged to a weekday, the storefront
  // shows one menu per delivery day. Each day's menu also follows the weekly
  // schedule of the week that date falls in (a Sunday and the Wednesday after it
  // can sit in two different schedule weeks).
  const dayMenus = hasDayMenus(meals);
  const menuByDate: Record<string, string[]> = {};
  if (dayMenus) {
    const allDates = [...deliveryDateOptions, ...zones.flatMap((z) => z.dateOptions)].map((o) => o.value);
    const weekOf = new Map(allDates.map((v) => [v, weekStartFor(new Date(v), tz)]));
    const starts = [...new Map([...weekOf.values()].map((d) => [d.getTime(), d])).values()];
    const rows = starts.length ? await db.menuWeek.findMany({ where: { businessId: business.id, weekStart: { in: starts } }, select: { weekStart: true, mealIds: true } }) : [];
    const custom = new Map(rows.filter((w) => isCustomWeek(w, storeMeals.length)).map((w) => [w.weekStart.getTime(), w.mealIds]));
    for (const [v, ws] of weekOf) {
      const ids = custom.get(ws.getTime());
      if (ids) menuByDate[v] = ids;
    }
  }
  const menuNote = thisWeek?.note ?? null;
  const thisWeekLabel = isCustomWeek(thisWeek, storeMeals.length) ? weekLabel(thisWeekStart, tz) : null;
  const nextWeekNames = nextWeek && isCustomWeek(nextWeek, storeMeals.length) ? storeMeals.filter((m) => nextWeek.mealIds.includes(m.id)).map((m) => m.name) : [];
  const nextWeekLabel = weekLabel(nextWeekStart, tz);
  const etransfer = etransferOffer(s);
  const settings: StoreSettings = {
    nouns,
    dayMenus,
    menuByDate,
    // The address itself is only shown after an order is placed.
    etransfer: etransfer ? { holdHours: etransfer.holdHours } : null,
    cardUnavailable: kitchenCardBlocked(business),
    smsAvailable: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM) && s.notifyCutoffSms,
    subscriptionsOnly: s.subscriptionsOnly,
    firstOrderDiscountBps: s.firstOrderDiscountBps,
    isDemo: business.isDemo,
    demoPostal: business.isDemo ? (zoneRows[0]?.postalPrefixes[0] ? `${zoneRows[0].postalPrefixes[0]} 1A2` : "") : undefined,
    subDiscountBps: s.subDiscountBps,
    taxRateBps: s.taxRateBps,
    deliveryFeeCents: s.deliveryFeeCents,
    processingFeeCents: s.processingFeeCents,
    minOrderCents: s.minOrderCents,
    minMeals: s.minMeals,
    fulfillment: s.fulfillment,
    pickupLocations: s.pickupLocations,
    deliveryDateOptions,
    deliveryDaysLabel: describeDeliveryDays(enabledDays),
    singleDeliveryDay: enabledDays.length === 1,
    zones,
  };

  const giftCardsOpen = giftCardsPurchasable({ enabled: s.giftCardsOnline, isDemo: business.isDemo, cardBlocked: kitchenCardBlocked(business), stripeEnabled: STRIPE_ENABLED });
  const cutoffISO = cutoffInstant?.toISOString() ?? null;
  const deliveryInstant = cutoffInstant
    ? nextDeliveryAfter(kitchenDayMap, cutoffInstant, tz)
    : null;
  const deliveryLabel = deliveryInstant ? formatDeliveryLabel(deliveryInstant, tz) : null;

  return (
    <div
      className="min-h-screen"
      style={{ background: "var(--paper)", "--pine": business.brandColor } as React.CSSProperties}
    >
      {cutoffISO && (
        <CutoffBanner
          cutoffISO={cutoffISO}
          cutoffLabel={s.cutoff}
          deliveryLabel={deliveryLabel}
          brandColor={business.brandColor}
        />
      )}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(jsonLd) }} />
      <StoreHeader slug={slug} name={business.name} logoUrl={business.logoUrl} tagline={s.storeTagline} />

      <main className="max-w-6xl mx-auto px-6 py-8 fade">
        <div className="mb-7">
          <h1 className="disp text-[30px] leading-none font-medium" style={{ color: "var(--ink)" }}>
            {cateringFirst ? "Catering & large orders" : nouns.key === "meal" ? "Order Fresh Meals" : `Order Fresh ${nouns.Many}`}{s.serviceArea ? <span style={{ color: "var(--ink-soft)" }}> · {s.serviceArea}</span> : null}
          </h1>
          <p className="text-[13.5px] mt-2.5" style={{ color: "var(--ink-soft)" }}>
            {s.storeTagline || (cateringFirst ? VERTICAL_META.catering.storeBlurb : s.subscriptionsOnly ? `Choose a plan, then pick your ${nouns.many} each week from the menu below.` : VERTICAL_META[vertical].storeBlurb)}
          </p>
          {(menuNote || thisWeekLabel) && (
            <div className="mt-3 rounded-xl border px-4 py-3 max-w-2xl" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
              {thisWeekLabel && <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>This week&apos;s menu · {thisWeekLabel}</div>}
              {menuNote && <p className="text-[13.5px] mt-0.5" style={{ color: "var(--ink)" }}><span className="font-semibold">From the kitchen:</span> {menuNote}</p>}
              {nextWeekNames.length > 0 && <p className="text-[12.5px] mt-1" style={{ color: "var(--muted)" }}>Next week ({nextWeekLabel}): {nextWeekNames.slice(0, 6).join(", ")}{nextWeekNames.length > 6 ? ` and ${nextWeekNames.length - 6} more` : ""}.</p>}
            </div>
          )}
          {s.cateringEnabled && (
            // A catering kitchen leads with the request form; everyone else offers it beside the menu.
            <Link
              href={`/store/${slug}/catering`}
              className="inline-flex items-center gap-2.5 mt-4 pl-3.5 pr-4 py-2.5 rounded-xl border text-[14px] font-medium transition-colors hover:brightness-95"
              style={cateringFirst
                ? { borderColor: "var(--pine)", background: "var(--pine)", color: "#f4f2ec" }
                : { borderColor: "color-mix(in srgb, var(--pine) 35%, transparent)", background: "color-mix(in srgb, var(--pine) 9%, var(--surface))", color: "var(--pine)" }}
            >
              <UtensilsCrossed size={16} />
              {cateringFirst
                ? <span>Request a quote<span className="font-normal" style={{ opacity: 0.85 }}> · date, headcount, menu</span></span>
                : <span>Feeding a group?<span className="font-normal" style={{ color: "var(--ink-soft)" }}> Catering &amp; large orders, quoted first</span></span>}
              <span aria-hidden>→</span>
            </Link>
          )}
          {giftCardsOpen && (
            <Link
              href={`/store/${slug}/gift-card`}
              className={`inline-flex items-center gap-2.5 mt-4 pl-3.5 pr-4 py-2.5 rounded-xl border text-[14px] font-medium transition-colors hover:brightness-95${s.cateringEnabled ? " sm:ml-2.5" : ""}`}
              style={{ borderColor: "color-mix(in srgb, var(--pine) 35%, transparent)", background: "color-mix(in srgb, var(--pine) 9%, var(--surface))", color: "var(--pine)" }}
            >
              <Gift size={16} />
              <span>Gift cards<span className="font-normal" style={{ color: "var(--ink-soft)" }}> · emailed to them in minutes</span></span>
              <span aria-hidden>→</span>
            </Link>
          )}
          {cateringFirst && (
            <p className="text-[12.5px] mt-3" style={{ color: "var(--muted)" }}>Ordering for yourself? The menu below is available for pickup or delivery.</p>
          )}
        </div>

        {plans.length > 0 && (
          <PlanCards
            slug={slug}
            plans={plans.map((p) => ({
              id: p.id,
              name: p.name,
              mealsPerWeek: p.mealsPerWeek,
              perMealPriceCents: p.perMealPriceCents,
              listPerMealPriceCents: p.listPerMealPriceCents ?? p.perMealPriceCents,
            }))}
            subDiscountPct={Math.round(s.subDiscountBps / 100)}
            deliveryDays={enabledDays}
            zones={planZones}
            nouns={nouns}
            planDiscountBps={s.planDiscountBps}
            // The sandbox starts a plan with no payment, so there is nothing to take a first-order discount off.
            firstOrderBps={business.isDemo ? 0 : s.firstOrderDiscountBps}
          />
        )}

        <Storefront slug={slug} businessName={business.name} meals={dayMenus ? storeMeals : weekMeals} settings={settings} initialAdd={add} favoriteIds={favoriteIds} />
      </main>
      <PushPrompt slug={slug} businessName={business.name} enabled={Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) && s.notifyPush} />
    </div>
  );
}
