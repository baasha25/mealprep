"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import {
  Plus,
  Minus,
  ShoppingBag,
  Repeat,
  Tag,
  Check,
  Leaf,
  Wheat,
  Milk,
  Nut,
  Fish,
  Star,
  Gift,
  type LucideIcon,
  Heart,
  CreditCard,
  Send,
} from "lucide-react";
import { formatCents } from "@/lib/money";
import { resolveSelections, optionsKeyOf, nameWithOptions } from "@/lib/meal-options";
import { computeOrder, type PricingSettings } from "@/lib/pricing";
import { bpsLabel } from "@/lib/discounts";
import { zoneForPostal, postalLooksComplete } from "@/lib/zones";
import { countNoun, nounsFor, type Nouns } from "@/lib/nouns";
import { mealOnDay, dayTabs, lineDateFor, describeMealDays } from "@/lib/menu-days";
import {
  lookupCoupon,
  lookupGiftCard,
  lookupLoyalty,
  lookupFirstOrder,
  placeOrder,
  type CouponResult,
  type GiftCardResult,
  type LoyaltyLookup,
  toggleFavorite,
} from "../actions";

const ALLERGEN_ICON: Record<string, LucideIcon> = {
  gluten: Wheat,
  dairy: Milk,
  nuts: Nut,
  fish: Fish,
};

export type StoreReview = { name: string; rating: number; comment: string; reply: string | null; date: string };
export type StoreOption = { id: string; name: string; priceDeltaCents: number; isDefault: boolean };
export type StoreOptionGroup = { id: string; name: string; minSelect: number; maxSelect: number; options: StoreOption[] };

export type StoreMeal = {
  id: string;
  name: string;
  description: string | null;
  diet: string | null;
  priceCents: number;
  swatch: string;
  imageUrl: string | null;
  /** Several widths of the photo for phones vs desktops (Cloudinary photos only). */
  imageSrcSet?: string;
  isAddOn: boolean;
  /** Weekdays this meal is offered for ("Sun", "Wed"); empty or missing = every delivery day. */
  days?: string[];
  upsellPrompt: string | null;
  allergens: string[];
  calories: number;
  proteinG: number;
  ratingAvg: number;
  ratingCount: number;
  reviews: StoreReview[];
  optionGroups: StoreOptionGroup[];
};

export type StoreZone = {
  id: string;
  name: string;
  postalPrefixes: string[];
  deliveryDays: Record<string, boolean>;
  deliveryFeeCents: number | null;
  dateOptions: { value: string; label: string; day?: string }[];
  daysLabel: string;
  singleDay: boolean;
};

export type StoreSettings = PricingSettings & {
  /** Kitchen sends cut-off texts and the platform has SMS configured: show the consent box. */
  smsAvailable: boolean;
  /** Pay by Interac e-Transfer is on for this kitchen (null = card only). */
  etransfer?: { holdHours: number } | null;
  /** The kitchen hasn't connected Stripe yet, so it can't take a card (see card-payments.ts). */
  cardUnavailable?: boolean;
  /** What this kitchen sells, in its customers' words (meals, portions, bottles…). */
  nouns?: Nouns;
  // Plans-only kitchens: the menu is what subscribers pick from each week; there
  // is no one-time cart (no Add buttons, no checkout panel).
  subscriptionsOnly?: boolean;
  /** The kitchen's automatic first-order discount, in basis points (0 = off). */
  firstOrderDiscountBps?: number;
  // Sales sandbox: offer a one-tap demo customer and say plainly that nothing is charged.
  isDemo?: boolean;
  demoPostal?: string;
  fulfillment: string; // "delivery" | "pickup" | "both"
  pickupLocations: string[];
  // Upcoming delivery dates a one-time order can choose from (kitchen's enabled
  // delivery days, resolved to concrete dates). Empty = no days configured.
  deliveryDateOptions: { value: string; label: string; day?: string }[];
  /** Menus by delivery day: some meals are tagged to weekdays, so the menu is shown one day at a time. */
  dayMenus?: boolean;
  /** Day menus + weekly schedule: for a date whose week names a custom menu, the meal ids on it. */
  menuByDate?: Record<string, string[]>;
  deliveryDaysLabel: string; // e.g. "Mondays" or "Mondays & Thursdays"
  singleDeliveryDay: boolean; // kitchen runs exactly one delivery weekday
  // Zone-based delivery (empty = off): postal code → zone → that zone's days + fee.
  zones: StoreZone[];
};

/** The option chooser's starting state for a build-your-own meal: its defaults ticked. */
function defaultChooser(m: StoreMeal) {
  const picks: Record<string, string[]> = {};
  for (const g of m.optionGroups) picks[g.id] = g.options.filter((o) => o.isDefault).slice(0, g.maxSelect).map((o) => o.id);
  return { mealId: m.id, picks, error: null as string | null };
}

const cardStyle = {
  borderColor: "var(--line)",
  background: "var(--surface)",
  boxShadow: "0 1px 2px rgba(31,30,26,.03)",
} as const;
const inputStyle = {
  borderColor: "var(--line)",
  background: "var(--paper)",
  color: "var(--ink)",
} as const;

export function Storefront({
  slug,
  businessName,
  meals,
  settings,
  initialAdd,
  favoriteIds,
}: {
  slug: string;
  businessName: string;
  meals: StoreMeal[];
  settings: StoreSettings;
  /** Meal id(s) from ?add= (a meal page's "Add to order", or a reorder: comma-separated, repeats = quantity) — added once on load. */
  initialAdd?: string;
  /** Signed-in customer's hearts; undefined = not signed in (no heart shown). */
  favoriteIds?: string[];
}) {
  const diets = useMemo(
    () => ["All", ...Array.from(new Set(meals.map((m) => m.diet).filter(Boolean) as string[]))],
    [meals],
  );
  const [diet, setDiet] = useState("All");
  // Arriving from a meal page (?add=<id>): that meal starts in the cart, or its
  // option chooser starts open. Seeded here (not in an effect) so there is no re-render.
  const initialIds = (initialAdd ?? "").split(",").filter(Boolean);
  const initialMeal = initialIds.length ? meals.find((m) => m.id === initialIds[0]) : undefined;
  const [cart, setCart] = useState<Record<string, number>>(() => {
    const c: Record<string, number> = {};
    for (const id of initialIds) {
      const m = meals.find((x) => x.id === id);
      if (m && !m.optionGroups.length) c[id] = (c[id] ?? 0) + 1;
    }
    return c;
  });
  // Hearts (signed-in customers only), optimistic.
  const [favs, setFavs] = useState<Set<string>>(() => new Set(favoriteIds ?? []));
  const toggleHeart = (mealId: string) => {
    setFavs((cur) => {
      const n = new Set(cur);
      if (n.has(mealId)) n.delete(mealId);
      else n.add(mealId);
      return n;
    });
    toggleFavorite({ slug, mealId }).then((r) => {
      if (!r.ok) setFavs((cur) => { const n = new Set(cur); if (n.has(mealId)) n.delete(mealId); else n.add(mealId); return n; });
    });
  };
  // Build-your-own: cart keys for configured meals are "<mealId>|<optionsKey>";
  // plain meals keep their mealId as the key. cartOpts remembers each key's option ids.
  const [cartOpts, setCartOpts] = useState<Record<string, string[]>>({});
  // Cart keys that were added from the "Add to your order" strip (for attach-rate analytics).
  const [upsellKeys, setUpsellKeys] = useState<Set<string>>(new Set());
  const [chooser, setChooser] = useState<{ mealId: string; picks: Record<string, string[]>; error: string | null } | null>(() =>
    initialMeal && initialMeal.optionGroups.length ? defaultChooser(initialMeal) : null,
  );
  const mealOfKey = (key: string) => mealById.get(key.split("|")[0]);
  const optionPicksOfKey = (key: string) => {
    const m = mealOfKey(key);
    if (!m || !m.optionGroups.length) return [];
    const r = resolveSelections(m.optionGroups, cartOpts[key] ?? []);
    return r.ok ? r.picks : [];
  };
  const unitPriceOfKey = (key: string) => {
    const m = mealOfKey(key);
    if (!m) return 0;
    return m.priceCents + optionPicksOfKey(key).reduce((s, p) => s + p.priceDeltaCents, 0);
  };
  const labelOfKey = (key: string) => {
    const m = mealOfKey(key);
    return m ? nameWithOptions(m.name, optionPicksOfKey(key)) : "";
  };
  const openChooser = (m: StoreMeal) => setChooser(defaultChooser(m));
  const confirmChooser = () => {
    if (!chooser) return;
    const m = mealById.get(chooser.mealId);
    if (!m) return;
    const ids = Object.values(chooser.picks).flat();
    const r = resolveSelections(m.optionGroups, ids);
    if (!r.ok) return setChooser({ ...chooser, error: r.message });
    const key = r.optionsKey ? `${m.id}|${r.optionsKey}` : m.id;
    setCartOpts((o) => ({ ...o, [key]: r.picks.map((p) => p.optionId) }));
    stampLine(key);
    setCart((c) => ({ ...c, [key]: (c[key] || 0) + 1 }));
    setChooser(null);
  };
  const [subscribe, setSubscribe] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState<CouponResult | null>(null);
  const [giftInput, setGiftInput] = useState("");
  const [giftCard, setGiftCard] = useState<GiftCardResult | null>(null);
  const [fulfillment, setFulfillment] = useState<"delivery" | "pickup">(
    settings.fulfillment === "pickup" ? "pickup" : "delivery",
  );
  // Chosen delivery date for a one-time order — defaults to the soonest.
  const [pickedDate, setDeliveryDate] = useState<string>(
    settings.deliveryDateOptions[0]?.value ?? "",
  );
  // Optional: split the order across two delivery days, assigning each meal.
  const [splitDelivery, setSplitDelivery] = useState(false);
  const [pickedDayB, setDayB] = useState<string>(settings.deliveryDateOptions[1]?.value ?? "");
  const [form, setForm] = useState({ name: "", email: "", phone: "", address: "", zone: "", postal: "" });
  const [smsOptIn, setSmsOptIn] = useState(false);
  const [payBy, setPayBy] = useState<"card" | "etransfer">(settings.cardUnavailable && settings.etransfer ? "etransfer" : "card");
  // Zone-based delivery: the postal code picks the zone, the zone picks the
  // dates and the fee. Outside every zone = no delivery (pickup may still work).
  const zonesOn = settings.zones.length > 0;
  const zone = zonesOn ? zoneForPostal(form.postal, settings.zones) : null;
  const outsideZones = zonesOn && postalLooksComplete(form.postal) && !zone;
  const dateOptions = zone ? zone.dateOptions : settings.deliveryDateOptions;
  const singleDeliveryDay = zone ? zone.singleDay : settings.singleDeliveryDay;
  const deliveryDaysLabel = zone ? zone.daysLabel : settings.deliveryDaysLabel;
  const canSplit = !singleDeliveryDay && dateOptions.length >= 2;
  // The picked dates only count if they exist for the active zone; else the soonest.
  const deliveryDate = dateOptions.some((o) => o.value === pickedDate) ? pickedDate : dateOptions[0]?.value ?? "";
  const dayB = dateOptions.some((o) => o.value === pickedDayB && o.value !== deliveryDate) ? pickedDayB : dateOptions.find((o) => o.value !== deliveryDate)?.value ?? "";
  // Pickup never pays the delivery fee; a delivery pays its zone's fee when the zone sets one.
  const pricingSettings: StoreSettings =
    fulfillment === "pickup"
      ? { ...settings, deliveryFeeCents: 0 }
      : zone && zone.deliveryFeeCents != null
        ? { ...settings, deliveryFeeCents: zone.deliveryFeeCents }
        : settings;
  const [itemDay, setItemDay] = useState<Record<string, "A" | "B">>({});
  // Menus by delivery day: one tab per delivery day (the soonest date for each
  // weekday), and every cart line goes out on the day it was added for.
  const dayMode = Boolean(settings.dayMenus);
  const tabs = dayMode ? dayTabs(dateOptions.map((o) => ({ ...o, day: o.day ?? "" }))) : [];
  const [pickedMenuDay, setMenuDay] = useState<string>("");
  const menuDay = tabs.find((t) => t.value === pickedMenuDay) ?? tabs[0] ?? null;
  const [lineDate, setLineDate] = useState<Record<string, string>>({});
  const onMenu = (m: StoreMeal, t: { value: string; day: string }) => {
    const week = settings.menuByDate?.[t.value];
    return mealOnDay(m.days, t.day) && (!week || week.includes(m.id));
  };
  /** The date a cart line goes out on in day-menu mode (null = not offered on this customer's days). */
  const dayOfLine = (key: string): string | null => {
    const m = mealById.get(key.split("|")[0]);
    if (!m) return null;
    const open = tabs.filter((t) => onMenu(m, t));
    return lineDateFor([], lineDate[key], open);
  };
  const stampLine = (key: string) => {
    if (dayMode && menuDay) setLineDate((d) => (cart[key] ? d : { ...d, [key]: menuDay.value }));
  };
  const dateOf = (mealId: string) =>
    splitDelivery && itemDay[mealId] === "B" ? dayB : deliveryDate;
  const labelFor = (v: string) =>
    dateOptions.find((o) => o.value === v)?.label ?? v;
  const [loyalty, setLoyalty] = useState<LoyaltyLookup | null>(null);
  const [applyLoyalty, setApplyLoyalty] = useState(false);
  // First-order discount: which email we last asked about, and the answer. The
  // discount shows only once the server has said this email is a new customer.
  const firstOrderBpsSetting = settings.firstOrderDiscountBps ?? 0;
  const [firstOrder, setFirstOrder] = useState<{ email: string; eligible: boolean } | null>(null);
  const [referralInput, setReferralInput] = useState("");
  const [placed, setPlaced] = useState<{ orderId: string; subscription: boolean; demo?: boolean } | null>(null);
  const fillDemoCustomer = () =>
    setForm({ name: "Jordan Demo", email: "jordan.demo@example.com", phone: "416 555 0142", address: "88 Harbour St, Toronto, ON", zone: "", postal: settings.demoPostal ?? "" });
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  const mealById = useMemo(() => new Map(meals.map((m) => [m.id, m])), [meals]);
  const list = meals.filter((m) => (diet === "All" || m.diet === diet) && (!dayMode || !menuDay || onMenu(m, menuDay)));

  // After a ?add= arrival: bring the menu into view and drop the query so a
  // refresh doesn't add the meal again. (The cart itself was seeded above.)
  useEffect(() => {
    if (!initialAdd) return;
    document.getElementById("menu")?.scrollIntoView({ block: "start" });
    window.history.replaceState(null, "", window.location.pathname);
  }, [initialAdd]);

  const add = (id: string) => {
    stampLine(id);
    setCart((c) => ({ ...c, [id]: (c[id] || 0) + 1 }));
  };
  const sub = (id: string) =>
    setCart((c) => {
      const n = (c[id] || 0) - 1;
      const x = { ...c };
      if (n <= 0) delete x[id];
      else x[id] = n;
      return x;
    });

  const lines = Object.entries(cart).map(([id, qty]) => ({
    priceCents: unitPriceOfKey(id),
    qty,
  }));
  const appliedCoupon =
    coupon && coupon.valid ? { type: coupon.type, value: coupon.value } : null;
  const redeemCents = applyLoyalty && loyalty?.found ? loyalty.valueCents : 0;
  const emailNow = form.email.trim().toLowerCase();
  const firstOrderEligible = firstOrderBpsSetting > 0 && firstOrder?.email === emailNow && firstOrder.eligible;
  const totals = computeOrder({ lines, settings: pricingSettings, subscribe, coupon: appliedCoupon, redeemCents, firstOrderBps: firstOrderEligible ? firstOrderBpsSetting : 0 });
  // Gift card is stored-value tender applied to the final total.
  const giftAppliedCents = giftCard?.valid ? Math.min(giftCard.balanceCents, totals.totalCents) : 0;
  const amountDueCents = Math.max(0, totals.totalCents - giftAppliedCents);

  const applyCoupon = () => {
    startTransition(async () => {
      const result = await lookupCoupon(slug, couponInput);
      setCoupon(result);
    });
  };

  const applyGift = () => {
    startTransition(async () => {
      const result = await lookupGiftCard(slug, giftInput);
      setGiftCard(result);
    });
  };

  // Look up a returning customer's points when they enter their email.
  const checkLoyalty = () => {
    if (!/\S+@\S+\.\S+/.test(form.email)) return;
    startTransition(async () => {
      const r = await lookupLoyalty(slug, form.email);
      setLoyalty(r);
      if (!r.found) setApplyLoyalty(false);
    });
  };

  // First-order discount: once a full email is in the box (typed, pre-filled or
  // the demo customer), ask whether it is a new customer. Waits for a pause in
  // typing, and a late answer for an email since changed is ignored.
  useEffect(() => {
    if (firstOrderBpsSetting <= 0 || !/^\S+@\S+\.\S+$/.test(emailNow) || firstOrder?.email === emailNow) return;
    let stale = false;
    const t = setTimeout(async () => {
      const r = await lookupFirstOrder(slug, emailNow);
      if (!stale) setFirstOrder({ email: emailNow, eligible: r.eligible });
    }, 500);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [emailNow, firstOrderBpsSetting, firstOrder?.email, slug]);

  // Day-menu mode: the cart grouped by the day each line goes out, and any line
  // that isn't offered on one of this customer's delivery days.
  const cartKeys = Object.keys(cart);
  const orderDays = dayMode ? tabs.filter((t) => cartKeys.some((k) => dayOfLine(k) === t.value)) : [];
  const strandedKeys = dayMode ? cartKeys.filter((k) => dayOfLine(k) === null) : [];

  // E-transfer is a one-time-order choice: a recurring order needs a card on file.
  const payingByEtransfer = Boolean(settings.etransfer) && !subscribe && payBy === "etransfer";
  const holdLabel = settings.etransfer ? (settings.etransfer.holdHours % 24 === 0 && settings.etransfer.holdHours >= 48 ? `${settings.etransfer.holdHours / 24} days` : `${settings.etransfer.holdHours} hours`) : "";

  const checkout = () => {
    setError("");
    startTransition(async () => {
      const result = await placeOrder({
        slug,
        items: Object.entries(cart).map(([key, qty]) => ({
          mealId: key.split("|")[0],
          optionIds: cartOpts[key] ?? [],
          qty,
          upsell: upsellKeys.has(key) || undefined,
          // Per-item delivery date only when splitting; else the order's single date.
          deliveryDate: dayMode
            ? dayOfLine(key) ?? undefined
            : fulfillment === "delivery" && splitDelivery && deliveryDate ? dateOf(key) : undefined,
        })),
        subscribe,
        couponCode: coupon?.valid ? coupon.code : undefined,
        giftCardCode: giftCard?.valid ? giftCard.code : undefined,
        redeemPoints: applyLoyalty && loyalty?.found ? loyalty.points : 0,
        referralCode: referralInput.trim() || undefined,
        fulfillment,
        deliveryDate: dayMode ? orderDays[0]?.value : fulfillment === "delivery" && deliveryDate ? deliveryDate : undefined,
        payBy: payingByEtransfer ? "etransfer" : "card",
        customer: { ...form, postalCode: form.postal, smsOptIn: smsOptIn && !!form.phone.trim() },
      });
      if (result.ok) {
        // Pay by e-transfer → the page that says what to send, where and by when.
        if (result.etransfer) {
          window.location.href = `/store/${slug}/etransfer/${result.orderId}`;
          return;
        }
        // Balance due → hand off to Stripe Checkout.
        if (result.checkoutUrl) {
          window.location.href = result.checkoutUrl;
          return;
        }
        // Fully covered by gift card / points → confirm inline.
        setPlaced({ orderId: result.orderId, subscription: result.subscription, demo: result.demo });
        setCart({});
        setCoupon(null);
        setCouponInput("");
        setGiftCard(null);
        setGiftInput("");
        setLoyalty(null);
        setApplyLoyalty(false);
        setFirstOrder(null); // they have ordered now: ask again before showing it
        setReferralInput("");
      } else {
        setError(result.message);
      }
    });
  };

  const subPercent = Math.round(settings.subDiscountBps / 100);
  const canDelivery = settings.fulfillment !== "pickup";
  const canPickup = settings.fulfillment !== "delivery";
  const formValid = (form.name.trim() && /\S+@\S+\.\S+/.test(form.email)) && !(fulfillment === "delivery" && zonesOn && !zone) && strandedKeys.length === 0;

  if (placed) {
    return (
      // Bring the confirmation into view: the page above it (plans, intro) is tall,
      // and the cart the customer was looking at has just been replaced.
      <div className="max-w-md mx-auto text-center py-20 fade" ref={(el) => { el?.scrollIntoView({ block: "center" }); }}>
        <div
          className="grid place-items-center w-14 h-14 rounded-full mx-auto mb-5"
          style={{ background: "color-mix(in srgb, var(--pine) 14%, transparent)" }}
        >
          <Check size={26} style={{ color: "var(--pine)" }} />
        </div>
        <h2 className="disp text-[26px] font-medium" style={{ color: "var(--ink)" }}>
          Order confirmed
        </h2>
        <p className="text-[14px] mt-2" style={{ color: "var(--ink-soft)" }}>
          Thanks, {form.name.split(" ")[0] || "friend"}! Your{" "}
          {placed.subscription ? "subscription" : "order"} is in. Confirmation #
          {placed.orderId.slice(-6)}.
          {placed.subscription
            ? " You'll be billed each cycle once payment is set up."
            : ""}
        </p>
        {placed.demo && (
          <p className="text-[12.5px] mt-3 px-3 py-2 rounded-lg inline-block" style={{ background: "color-mix(in srgb, var(--pine) 9%, transparent)", color: "var(--pine)" }}>
            Demo order: no card was charged. It&apos;s now in the kitchen&apos;s Orders, Kitchen OS and Routes.
          </p>
        )}
        <button
          onClick={() => {
            setPlaced(null);
            setForm({ name: "", email: "", phone: "", address: "", zone: "", postal: "" });
          }}
          className="mt-6 px-4 py-2 rounded-lg text-[13px] font-medium"
          style={{ background: "var(--pine)", color: "#f4f2ec" }}
        >
          Start another order
        </button>
      </div>
    );
  }

  const plansOnly = Boolean(settings.subscriptionsOnly);
  const N = settings.nouns ?? nounsFor("meal");

  return (
    <div className={plansOnly ? "" : "grid lg:grid-cols-[1fr_356px] gap-6"}>
      <div>
        {plansOnly && (
          <div className="mb-4">
            <h2 className="text-[15px] font-semibold" style={{ color: "var(--ink)" }}>This week&apos;s menu</h2>
            <p className="text-[12.5px] mt-0.5" style={{ color: "var(--muted)" }}>
              Subscribers choose their {N.many} from this menu each week in their account.{" "}
              <a href="#plans" className="font-medium" style={{ color: "var(--pine)" }}>Choose a plan</a> to get started.
            </p>
          </div>
        )}
        <div className="flex gap-1.5 mb-5 flex-wrap">
          {diets.map((d) => (
            <button
              key={d}
              onClick={() => setDiet(d)}
              className="px-3 py-1.5 rounded-md text-[12.5px] font-medium border transition-colors"
              style={{
                background: diet === d ? "var(--ink)" : "var(--surface)",
                color: diet === d ? "#f4f2ec" : "var(--ink-soft)",
                borderColor: diet === d ? "var(--ink)" : "var(--line)",
              }}
            >
              {d}
            </button>
          ))}
        </div>

        {chooser && (() => {
          const cm = mealById.get(chooser.mealId);
          if (!cm) return null;
          const ids = Object.values(chooser.picks).flat();
          const r = resolveSelections(cm.optionGroups, ids);
          const price = cm.priceCents + (r.ok ? r.priceDeltaCents : 0);
          const togglePick = (g: StoreOptionGroup, optId: string) =>
            setChooser((c) => {
              if (!c) return c;
              const cur = c.picks[g.id] ?? [];
              let next: string[];
              if (g.maxSelect <= 1) next = cur[0] === optId && g.minSelect === 0 ? [] : [optId];
              else next = cur.includes(optId) ? cur.filter((x) => x !== optId) : cur.length < g.maxSelect ? [...cur, optId] : cur;
              return { ...c, picks: { ...c.picks, [g.id]: next }, error: null };
            });
          return (
            <div className="fixed inset-0 z-50 grid place-items-center p-4" style={{ background: "rgba(31,30,26,.45)" }} onClick={() => setChooser(null)}>
              <div className="w-full max-w-md rounded-2xl border p-5 max-h-[90vh] overflow-auto" style={{ ...cardStyle, background: "var(--surface)" }} onClick={(e) => e.stopPropagation()}>
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div>
                    <h3 className="text-[16px] font-semibold" style={{ color: "var(--ink)" }}>{cm.name}</h3>
                    <p className="text-[12px]" style={{ color: "var(--muted)" }}>Make it yours</p>
                  </div>
                  <button onClick={() => setChooser(null)} aria-label="Close" className="text-[18px] leading-none px-1" style={{ color: "var(--muted)" }}>×</button>
                </div>
                <div className="space-y-4">
                  {cm.optionGroups.map((g) => (
                    <div key={g.id}>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[12.5px] font-semibold" style={{ color: "var(--ink)" }}>{g.name}</span>
                        <span className="text-[11px]" style={{ color: "var(--muted)" }}>
                          {g.maxSelect <= 1 ? (g.minSelect >= 1 ? "Pick one" : "Optional") : `Pick up to ${g.maxSelect}`}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {g.options.map((o) => {
                          const on = (chooser.picks[g.id] ?? []).includes(o.id);
                          return (
                            <button
                              key={o.id}
                              type="button"
                              onClick={() => togglePick(g, o.id)}
                              aria-pressed={on}
                              className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13px] text-left"
                              style={{ border: `1px solid ${on ? "var(--pine)" : "var(--line)"}`, background: on ? "color-mix(in srgb, var(--pine) 8%, transparent)" : "var(--paper)", color: "var(--ink)" }}
                            >
                              <span className="truncate">{o.name}</span>
                              <span className="text-[11.5px] shrink-0" style={{ color: "var(--muted)" }}>
                                {o.priceDeltaCents === 0 ? "" : (o.priceDeltaCents > 0 ? "+" : "−") + formatCents(Math.abs(o.priceDeltaCents))}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                {chooser.error && <p className="text-[12.5px] mt-3" style={{ color: "var(--clay)" }}>{chooser.error}</p>}
                <button
                  onClick={confirmChooser}
                  className="w-full mt-4 py-2.5 rounded-lg text-[14px] font-medium flex items-center justify-center gap-2"
                  style={{ background: "var(--pine)", color: "#f4f2ec" }}
                >
                  <Plus size={15} /> Add to cart · {formatCents(price)}
                </button>
              </div>
            </div>
          );
        })()}

        {dayMode && tabs.length > 0 && (
          <div className="mb-4">
            <div className="text-[12px] font-medium mb-1.5" style={{ color: "var(--ink)" }}>
              {tabs.length > 1 ? "Each delivery day has its own menu. Pick a day:" : "Menu for"}
            </div>
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Menu by delivery day">
              {tabs.map((t) => {
                const on = menuDay?.value === t.value;
                const inCartCount = cartKeys.filter((k) => dayOfLine(k) === t.value).reduce((n, k) => n + (cart[k] || 0), 0);
                return (
                  <button
                    key={t.value}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => setMenuDay(t.value)}
                    className="px-3.5 py-2 rounded-lg border text-[13px] font-medium transition-colors"
                    style={{ borderColor: on ? "var(--pine)" : "var(--line)", background: on ? "var(--pine)" : "var(--surface)", color: on ? "#f4f2ec" : "var(--ink)" }}
                  >
                    {t.label}
                    {inCartCount > 0 && <span className="ml-1.5 text-[11px] px-1.5 py-0.5 rounded-full" style={{ background: on ? "rgba(244,242,236,.22)" : "var(--sand)", color: on ? "#f4f2ec" : "var(--muted)" }}>{inCartCount}</span>}
                  </button>
                );
              })}
            </div>
            {list.length === 0 && menuDay && (
              <p className="text-[13px] mt-3" style={{ color: "var(--muted)" }}>Nothing on the menu for {menuDay.label} yet.</p>
            )}
          </div>
        )}

        <div id="menu" className="grid sm:grid-cols-2 gap-4 scroll-mt-6">
          {list.map((m) => {
            const hasOptions = m.optionGroups.length > 0;
            const qty = hasOptions
              ? Object.entries(cart).filter(([k]) => k.split("|")[0] === m.id).reduce((s, [, q]) => s + q, 0)
              : cart[m.id] || 0;
            return (
              <div key={m.id} className="rounded-xl border overflow-hidden flex flex-col" style={cardStyle}>
                <div
                  className={`${m.imageUrl ? "h-40" : "h-24"} relative grid place-items-center`}
                  style={{ background: `${m.swatch}10` }}
                >
                  {favoriteIds !== undefined && (
                    <button
                      type="button"
                      onClick={() => toggleHeart(m.id)}
                      aria-label={favs.has(m.id) ? "Remove from favourites" : "Add to favourites"}
                      aria-pressed={favs.has(m.id)}
                      className="absolute top-2 right-2 z-10 grid place-items-center w-8 h-8 rounded-full"
                      style={{ background: "rgba(255,253,248,.92)", color: favs.has(m.id) ? "var(--clay)" : "var(--muted)", border: "1px solid var(--line)" }}
                    >
                      <Heart size={15} fill={favs.has(m.id) ? "currentColor" : "none"} />
                    </button>
                  )}
                  {m.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={m.imageUrl}
                      srcSet={m.imageSrcSet}
                      sizes={m.imageSrcSet ? "(min-width: 640px) 380px, 100vw" : undefined}
                      alt={m.name}
                      loading="lazy"
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                  ) : (
                    <Leaf size={26} style={{ color: m.swatch, opacity: 0.5 }} />
                  )}
                  {m.diet && (
                    <span
                      className="absolute top-3 left-3 text-[10.5px] px-2 py-0.5 rounded shadow-sm"
                      style={{
                        background: "var(--surface)",
                        color: m.swatch,
                        border: `1px solid ${m.swatch}33`,
                      }}
                    >
                      {m.diet}
                    </span>
                  )}
                  {m.allergens.length > 0 && (
                    <div className="absolute top-2.5 right-2.5 flex gap-1">
                      {m.allergens.map((a) => {
                        const I = ALLERGEN_ICON[a];
                        return I ? (
                          <span
                            key={a}
                            className="grid place-items-center w-6 h-6 rounded-full shadow-sm"
                            style={{ background: "#fff", border: "1px solid var(--line)" }}
                            title={`Contains ${a}`}
                          >
                            <I size={14} color="var(--clay)" strokeWidth={2.4} />
                          </span>
                        ) : null;
                      })}
                    </div>
                  )}
                </div>
                <div className="p-4 flex flex-col flex-1">
                  <h3 className="text-[14px] font-semibold leading-snug" style={{ color: "var(--ink)" }}>
                    <Link href={`/store/${slug}/meal/${m.id}`} className="hover:underline" prefetch={false}>
                      {m.name}
                    </Link>
                  </h3>
                  {m.description && (
                    <p className="text-[12px] mt-1 mb-2 leading-snug" style={{ color: "var(--muted)" }}>
                      {m.description}
                    </p>
                  )}
                  <div className="text-[11.5px] mb-3 flex items-center gap-2" style={{ color: "var(--muted)" }}>
                    {m.ratingCount > 0 && (
                      <span className="flex items-center gap-0.5" style={{ color: "#c98a2b" }}>
                        <Star size={12} fill="#e0a53f" style={{ color: "#e0a53f" }} />
                        {m.ratingAvg.toFixed(1)}
                        <span style={{ color: "var(--muted)" }}>({m.ratingCount})</span>
                      </span>
                    )}
                    <span>{m.calories} cal · {m.proteinG}g protein</span>
                  </div>
                  {m.reviews.length > 0 && (
                    <details className="mb-3 -mt-1">
                      <summary className="cursor-pointer text-[11.5px] font-medium select-none" style={{ color: "var(--pine)" }}>
                        What customers say ({m.reviews.length})
                      </summary>
                      <div className="mt-2 space-y-2">
                        {m.reviews.map((r, i) => (
                          <div key={i} className="rounded-lg px-2.5 py-2" style={{ background: "var(--paper)", border: "1px solid var(--line)" }}>
                            <div className="flex items-center gap-1.5 text-[11px]">
                              <span style={{ color: "#c98a2b", letterSpacing: 1 }}>{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</span>
                              <span className="font-medium" style={{ color: "var(--ink)" }}>{r.name}</span>
                              <span className="px-1.5 py-px rounded" style={{ background: "color-mix(in srgb, var(--pine) 10%, transparent)", color: "var(--pine)", fontSize: 9.5 }}>Verified order</span>
                            </div>
                            <p className="text-[12px] mt-1 leading-snug" style={{ color: "var(--ink-soft)" }}>{r.comment}</p>
                            {r.reply && (
                              <p className="text-[11.5px] mt-1.5 pl-2 leading-snug" style={{ color: "var(--muted)", borderLeft: "2px solid var(--line)" }}>
                                <span className="font-medium" style={{ color: "var(--ink)" }}>Kitchen reply:</span> {r.reply}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                  <div className="flex items-center justify-between mt-auto">
                    <span className="disp text-[17px] font-medium" style={{ color: "var(--ink)" }}>
                      {plansOnly ? "" : formatCents(m.priceCents)}
                    </span>
                    {plansOnly ? (
                      <span className="text-[11.5px]" style={{ color: "var(--muted)" }}>Pick it in your account</span>
                    ) : hasOptions ? (
                      <button
                        onClick={() => openChooser(m)}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-md text-[13px] font-medium"
                        style={{ background: "var(--pine)", color: "#f4f2ec" }}
                      >
                        <Plus size={14} /> {qty > 0 ? `Add another (${qty} in cart)` : "Customize"}
                      </button>
                    ) : qty === 0 ? (
                      <button
                        onClick={() => add(m.id)}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-md text-[13px] font-medium"
                        style={{ background: "var(--pine)", color: "#f4f2ec" }}
                      >
                        <Plus size={14} /> Add
                      </button>
                    ) : (
                      <div
                        className="flex items-center gap-3 px-2 py-1 rounded-md"
                        style={{ background: "var(--paper)", border: "1px solid var(--line)" }}
                      >
                        <button onClick={() => sub(m.id)} aria-label="Remove one">
                          <Minus size={15} style={{ color: "var(--ink)" }} />
                        </button>
                        <span className="text-[13px] font-semibold w-4 text-center" style={{ color: "var(--ink)" }}>
                          {qty}
                        </span>
                        <button onClick={() => add(m.id)} aria-label="Add one">
                          <Plus size={15} style={{ color: "var(--ink)" }} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Cart + checkout */}
      {!plansOnly && <aside className="lg:sticky lg:top-6 h-fit">
        <div className="rounded-xl border p-5" style={cardStyle}>
          <div className="flex items-center gap-2 mb-4">
            <ShoppingBag size={16} style={{ color: "var(--pine)" }} />
            <h2 className="text-[15px] font-semibold" style={{ color: "var(--ink)" }}>
              Your order
            </h2>
            {totals.itemCount > 0 && (
              <span className="ml-auto text-[12.5px]" style={{ color: "var(--muted)" }}>
                {countNoun(totals.itemCount, N)}
              </span>
            )}
          </div>

          {totals.itemCount === 0 ? (
            <p className="text-[13px] py-9 text-center" style={{ color: "var(--muted)" }}>
              Add {N.many} to start your order.
            </p>
          ) : (
            <>
              <div className="space-y-2 mb-4 max-h-40 overflow-auto">
                {Object.entries(cart).map(([id, q]) => {
                  const m = mealOfKey(id);
                  return m ? (
                    <div key={id} className="flex items-center justify-between text-[13px] gap-2">
                      <span className="truncate pr-1 flex-1" style={{ color: "var(--ink)" }}>
                        {q}× {labelOfKey(id)}
                        {dayMode && (() => {
                          const d = dayOfLine(id);
                          const t = tabs.find((x) => x.value === d);
                          return (
                            <span className="block text-[11px]" style={{ color: t ? "var(--muted)" : "var(--clay)" }}>
                              {t ? t.label : `Only on ${describeMealDays(m.days) || "other days"}: not offered for your area`}
                            </span>
                          );
                        })()}
                      </span>
                      <span style={{ color: "var(--muted)" }}>{formatCents(unitPriceOfKey(id) * q)}</span>
                      <button onClick={() => sub(id)} aria-label="Remove one" className="text-[12px] px-1.5 rounded" style={{ color: "var(--muted)", border: "1px solid var(--line)" }}>−</button>
                    </div>
                  ) : null;
                })}
              </div>

              {(() => {
                const inCart = new Set(Object.keys(cart).map((k) => k.split("|")[0]));
                const addOns = meals.filter((m) => m.isAddOn && !inCart.has(m.id) && m.optionGroups.length === 0).sort((a, b) => a.priceCents - b.priceCents).slice(0, 3);
                if (addOns.length === 0) return null;
                return (
                  <div className="rounded-lg border p-3 mb-3" style={{ borderColor: "var(--line)", background: "var(--paper)" }}>
                    <div className="text-[11px] font-semibold uppercase tracking-wide mb-2" style={{ color: "var(--muted)" }}>Add to your order</div>
                    <div className="space-y-1.5">
                      {addOns.map((m) => (
                        <div key={m.id} className="flex items-center gap-2 text-[13px]">
                          <div className="flex-1 min-w-0">
                            <div className="truncate" style={{ color: "var(--ink)" }}>{m.name} <span style={{ color: "var(--muted)" }}>· {formatCents(m.priceCents)}</span></div>
                            {m.upsellPrompt && <div className="text-[11.5px] truncate" style={{ color: "var(--muted)" }}>{m.upsellPrompt}</div>}
                          </div>
                          <button
                            type="button"
                            onClick={() => { add(m.id); setUpsellKeys((k) => new Set(k).add(m.id)); }}
                            className="text-[12px] font-medium px-2.5 py-1 rounded-md"
                            style={{ background: "var(--pine)", color: "#f4f2ec" }}
                          >
                            + Add
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}

              <button
                onClick={() => setSubscribe((s) => !s)}
                className="w-full flex items-center gap-3 p-3 rounded-lg border mb-3 text-left transition-colors"
                style={{
                  borderColor: subscribe ? "var(--pine)" : "var(--line)",
                  background: subscribe
                    ? "color-mix(in srgb, var(--pine) 6%, transparent)"
                    : "transparent",
                }}
              >
                <div
                  className="grid place-items-center w-8 h-8 rounded-md shrink-0"
                  style={{ background: subscribe ? "var(--pine)" : "var(--sand)" }}
                >
                  <Repeat size={15} color={subscribe ? "#f4f2ec" : "var(--muted)"} />
                </div>
                <div className="flex-1">
                  <div className="text-[13px] font-medium" style={{ color: "var(--ink)" }}>
                    Weekly subscription
                  </div>
                  <div className="text-[12px]" style={{ color: "var(--muted)" }}>
                    Save {subPercent}% every week
                  </div>
                </div>
                <div
                  className="w-9 h-5 rounded-full p-0.5 transition-colors"
                  style={{ background: subscribe ? "var(--pine)" : "#cfc8b5" }}
                >
                  <div
                    className="w-4 h-4 rounded-full bg-white transition-transform"
                    style={{ transform: subscribe ? "translateX(16px)" : "none" }}
                  />
                </div>
              </button>

              <div className="flex gap-2 mb-3">
                <input
                  value={couponInput}
                  onChange={(e) => setCouponInput(e.target.value)}
                  placeholder="Coupon — try FRESH10"
                  className="flex-1 px-3 py-2 rounded-md border text-[13px] outline-none"
                  style={inputStyle}
                />
                <button
                  onClick={applyCoupon}
                  disabled={pending}
                  className="px-3 rounded-md text-[13px] font-medium"
                  style={{ background: "var(--sand)", color: "var(--ink)" }}
                >
                  Apply
                </button>
              </div>
              {coupon?.valid && (
                <p className="text-[12px] mb-2 flex items-center gap-1" style={{ color: "var(--pine)" }}>
                  <Tag size={12} />
                  {coupon.code} — {coupon.label}
                </p>
              )}
              {coupon && !coupon.valid && (
                <p className="text-[12px] mb-2" style={{ color: "var(--clay)" }}>
                  {coupon.message}
                </p>
              )}

              <div className="flex gap-2 mb-3">
                <input
                  value={giftInput}
                  onChange={(e) => setGiftInput(e.target.value)}
                  placeholder="Gift card — try GIFT-7K2P"
                  className="flex-1 px-3 py-2 rounded-md border text-[13px] outline-none"
                  style={inputStyle}
                />
                <button
                  onClick={applyGift}
                  disabled={pending}
                  className="px-3 rounded-md text-[13px] font-medium"
                  style={{ background: "var(--sand)", color: "var(--ink)" }}
                >
                  Apply
                </button>
              </div>
              {giftCard?.valid && (
                <p className="text-[12px] mb-2 flex items-center gap-1" style={{ color: "var(--pine)" }}>
                  <Gift size={12} />
                  {giftCard.code} — {formatCents(giftCard.balanceCents)} balance
                </p>
              )}
              {giftCard && !giftCard.valid && (
                <p className="text-[12px] mb-2" style={{ color: "var(--clay)" }}>
                  {giftCard.message}
                </p>
              )}

              <div
                className="space-y-1.5 text-[13px] py-3 border-t border-b mb-3"
                style={{ borderColor: "var(--line)" }}
              >
                <Line l="Subtotal" v={formatCents(totals.subtotalCents)} />
                {totals.subDiscountCents > 0 && (
                  <Line l={`Subscription −${subPercent}%`} v={`−${formatCents(totals.subDiscountCents)}`} green />
                )}
                {totals.firstOrderCents > 0 && (
                  <Line l={`First order −${bpsLabel(firstOrderBpsSetting)}%`} v={`−${formatCents(totals.firstOrderCents)}`} green />
                )}
                {totals.couponCents > 0 && (
                  <Line l="Coupon" v={`−${formatCents(totals.couponCents)}`} green />
                )}
                {totals.redeemCents > 0 && (
                  <Line l="Points redeemed" v={`−${formatCents(totals.redeemCents)}`} green />
                )}
                <Line l="Tax" v={formatCents(totals.taxCents)} />
                {fulfillment === "delivery" && <Line l="Delivery" v={formatCents(totals.deliveryFeeCents)} />}
                <Line l="Processing" v={formatCents(totals.processingFeeCents)} />
              </div>
              {firstOrderBpsSetting > 0 && firstOrder?.email !== emailNow && (
                <p className="text-[12px] mb-3" style={{ color: "var(--pine)" }}>
                  New here? {bpsLabel(firstOrderBpsSetting)}% off your first order. It comes off by itself once you enter your email at checkout.
                </p>
              )}
              <div className="flex justify-between items-baseline mb-3">
                <span className="text-[14px] font-semibold" style={{ color: "var(--ink)" }}>
                  Total
                </span>
                <span className="disp text-[22px] font-medium" style={{ color: "var(--pine)" }}>
                  {formatCents(totals.totalCents)}
                </span>
              </div>
              {giftAppliedCents > 0 && (
                <div className="mb-3">
                  <div className="flex justify-between text-[13px]">
                    <span style={{ color: "var(--muted)" }}>Gift card</span>
                    <span style={{ color: "var(--pine)" }}>−{formatCents(giftAppliedCents)}</span>
                  </div>
                  <div className="flex justify-between items-baseline mt-1">
                    <span className="text-[14px] font-semibold" style={{ color: "var(--ink)" }}>Amount due</span>
                    <span className="disp text-[20px] font-medium" style={{ color: "var(--ink)" }}>{formatCents(amountDueCents)}</span>
                  </div>
                </div>
              )}

              {totals.belowMinimum && (
                <p
                  className="text-[12px] mb-2.5 px-3 py-2 rounded-md"
                  style={{
                    background: "color-mix(in srgb, var(--clay) 9%, transparent)",
                    color: "var(--clay)",
                  }}
                >
                  Minimum order is {formatCents(settings.minOrderCents)} — add{" "}
                  {formatCents(settings.minOrderCents - totals.subtotalCents)} more.
                </p>
              )}
              {totals.belowMinMeals && (
                <p
                  className="text-[12px] mb-2.5 px-3 py-2 rounded-md"
                  style={{
                    background: "color-mix(in srgb, var(--clay) 9%, transparent)",
                    color: "var(--clay)",
                  }}
                >
                  Minimum {settings.minMeals} {N.many} per order — add {totals.mealsShort} more.
                </p>
              )}

              {/* Fulfillment */}
              {canDelivery && canPickup && (
                <div className="flex gap-2 mb-3">
                  {(["delivery", "pickup"] as const).map((f) => (
                    <button
                      key={f}
                      onClick={() => setFulfillment(f)}
                      className="flex-1 py-1.5 rounded-md text-[12.5px] font-medium border capitalize"
                      style={{
                        background: fulfillment === f ? "var(--ink)" : "transparent",
                        color: fulfillment === f ? "#f4f2ec" : "var(--ink-soft)",
                        borderColor: fulfillment === f ? "var(--ink)" : "var(--line)",
                      }}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              )}

              {/* Delivery day — the kitchen's delivery days as concrete dates */}
              {fulfillment === "delivery" && zonesOn && (
                <div className="mb-3">
                  <label className="text-[12px] font-medium block mb-1.5" style={{ color: "var(--ink)" }}>
                    Postal code
                  </label>
                  <input
                    value={form.postal}
                    onChange={(e) => setForm({ ...form, postal: e.target.value })}
                    placeholder="L4C 1A2"
                    autoComplete="postal-code"
                    className="w-full px-3 py-2 rounded-md border text-[13px] outline-none"
                    style={inputStyle}
                  />
                  {zone ? (
                    <p className="text-[12px] mt-1.5" style={{ color: "var(--pine)" }}>
                      {zone.name}: delivered {zone.daysLabel}
                      {zone.deliveryFeeCents != null ? ` · ${zone.deliveryFeeCents === 0 ? "free delivery" : `${formatCents(zone.deliveryFeeCents)} delivery`}` : ""}
                    </p>
                  ) : outsideZones ? (
                    <p className="text-[12px] mt-1.5" style={{ color: "var(--clay)" }}>
                      We don&apos;t deliver to {form.postal.trim().toUpperCase()} yet.{canPickup ? " Pickup is available." : ""}
                    </p>
                  ) : (
                    <p className="text-[11.5px] mt-1.5" style={{ color: "var(--muted)" }}>Your postal code sets your delivery day and fee.</p>
                  )}
                </div>
              )}

              {dayMode && orderDays.length > 0 && (fulfillment === "pickup" || !zonesOn || zone) && (
                <div className="mb-3 rounded-lg border p-3" style={{ borderColor: "var(--line)", background: "var(--paper)" }}>
                  <div className="text-[12px] font-medium mb-1" style={{ color: "var(--ink)" }}>
                    {fulfillment === "pickup" ? "Pickup" : "Delivery"} {orderDays.length > 1 ? "days" : "day"}
                  </div>
                  {orderDays.map((t) => {
                    const count = cartKeys.filter((k) => dayOfLine(k) === t.value).reduce((n, k) => n + (cart[k] || 0), 0);
                    return (
                      <div key={t.value} className="flex justify-between text-[12.5px]" style={{ color: "var(--ink-soft)" }}>
                        <span>{t.label}</span>
                        <span style={{ color: "var(--muted)" }}>{countNoun(count, N)}</span>
                      </div>
                    );
                  })}
                  {orderDays.length > 1 && (
                    <p className="text-[11.5px] mt-1.5" style={{ color: "var(--muted)" }}>
                      One order, {orderDays.length} {fulfillment === "pickup" ? "pickups" : "deliveries"}: each {N.one} comes on the day whose menu you chose it from.
                    </p>
                  )}
                </div>
              )}
              {dayMode && strandedKeys.length > 0 && (
                <p className="text-[12px] mb-3" style={{ color: "var(--clay)" }}>
                  {strandedKeys.length === 1 ? "One item" : `${strandedKeys.length} items`} in your order {strandedKeys.length === 1 ? "isn't" : "aren't"} offered on your delivery days. Remove {strandedKeys.length === 1 ? "it" : "them"} to continue.
                </p>
              )}

              {!dayMode && fulfillment === "delivery" && (!zonesOn || zone) && dateOptions.length > 0 && (
                <div className="mb-3">
                  <label className="text-[12px] font-medium block mb-1.5" style={{ color: "var(--ink)" }}>
                    Delivery day
                  </label>
                  {singleDeliveryDay ? (
                    // One delivery weekday: nothing to choose between — show it, and
                    // pick the soonest date (still editable if several are upcoming).
                    <>
                      <p className="text-[12px] mb-1.5" style={{ color: "var(--muted)" }}>
                        {businessName} delivers on {deliveryDaysLabel}.
                      </p>
                      <select
                        value={deliveryDate}
                        onChange={(e) => setDeliveryDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-md border text-[13px] outline-none"
                        style={inputStyle}
                      >
                        {dateOptions.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <>
                      <select
                        value={deliveryDate}
                        onChange={(e) => setDeliveryDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-md border text-[13px] outline-none"
                        style={inputStyle}
                      >
                        {dateOptions.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <p className="text-[11.5px] mt-1" style={{ color: "var(--muted)" }}>
                        We deliver on {deliveryDaysLabel}.
                      </p>
                    </>
                  )}

                  {/* Split across two delivery days — assign each meal to a day */}
                  {canSplit && (
                    <div className="mt-2.5">
                      <label className="flex items-center gap-2 text-[12.5px] cursor-pointer select-none" style={{ color: "var(--ink)" }}>
                        <input
                          type="checkbox"
                          checked={splitDelivery}
                          onChange={(e) => setSplitDelivery(e.target.checked)}
                        />
                        Split my order across two delivery days
                      </label>
                      {splitDelivery && (
                        <div className="mt-2 rounded-lg border p-3" style={{ borderColor: "var(--line)", background: "var(--paper)" }}>
                          <label className="text-[11.5px] block mb-1" style={{ color: "var(--muted)" }}>
                            Second delivery day
                          </label>
                          <select
                            value={dayB}
                            onChange={(e) => setDayB(e.target.value)}
                            className="w-full px-3 py-2 rounded-md border text-[13px] outline-none mb-2.5"
                            style={inputStyle}
                          >
                            {dateOptions
                              .filter((o) => o.value !== deliveryDate)
                              .map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                          </select>
                          <div className="text-[11.5px] mb-1.5" style={{ color: "var(--muted)" }}>
                            Which day for each {N.one}?
                          </div>
                          <div className="space-y-1.5">
                            {Object.entries(cart).map(([id, q]) => {
                              const m = mealOfKey(id);
                              if (!m) return null;
                              const onB = itemDay[id] === "B";
                              return (
                                <div key={id} className="flex items-center justify-between gap-2 text-[12.5px]">
                                  <span className="truncate" style={{ color: "var(--ink)" }}>
                                    {q}× {labelOfKey(id)}
                                  </span>
                                  <div className="inline-flex rounded-md border p-0.5 shrink-0" style={{ borderColor: "var(--line)" }}>
                                    {(["A", "B"] as const).map((slot) => {
                                      const active = (slot === "B") === onB;
                                      return (
                                        <button
                                          key={slot}
                                          type="button"
                                          onClick={() => setItemDay((d) => ({ ...d, [id]: slot }))}
                                          className="px-2 py-1 rounded text-[11px] font-medium"
                                          style={{
                                            background: active ? "var(--pine)" : "transparent",
                                            color: active ? "#f4f2ec" : "var(--muted)",
                                          }}
                                        >
                                          {labelFor(slot === "B" ? dayB : deliveryDate)}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Customer details */}
              {settings.isDemo && (
                <button
                  type="button"
                  onClick={fillDemoCustomer}
                  className="w-full mb-2 px-3 py-2 rounded-md text-[12.5px] font-medium border text-left"
                  style={{ borderColor: "var(--pine)", color: "var(--pine)", background: "color-mix(in srgb, var(--pine) 6%, transparent)" }}
                >
                  Fill in as a demo customer (no card needed)
                </button>
              )}
              <div className="space-y-2 mb-3">
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Full name"
                  className="w-full px-3 py-2 rounded-md border text-[13px] outline-none"
                  style={inputStyle}
                />
                <input
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  onBlur={checkLoyalty}
                  placeholder="Email"
                  type="email"
                  className="w-full px-3 py-2 rounded-md border text-[13px] outline-none"
                  style={inputStyle}
                />
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  placeholder={settings.smsAvailable ? "Mobile number (for cut-off texts)" : "Phone (optional)"}
                  type="tel"
                  autoComplete="tel"
                  className="w-full px-3 py-2 rounded-md border text-[13px] outline-none"
                  style={inputStyle}
                />
                {settings.smsAvailable && (
                  <label className="flex items-start gap-2 cursor-pointer text-[12px]" style={{ color: "var(--ink-soft)" }}>
                    <input type="checkbox" checked={smsOptIn} onChange={(e) => setSmsOptIn(e.target.checked)} className="mt-0.5" />
                    <span>Text me before my picks lock. At most two texts a week; reply STOP any time.</span>
                  </label>
                )}
                {fulfillment === "delivery" && (
                  <input
                    value={form.address}
                    onChange={(e) => setForm({ ...form, address: e.target.value })}
                    placeholder="Delivery address"
                    className="w-full px-3 py-2 rounded-md border text-[13px] outline-none"
                    style={inputStyle}
                  />
                )}
                <input
                  value={referralInput}
                  onChange={(e) => setReferralInput(e.target.value)}
                  placeholder="Referral code (optional)"
                  className="w-full px-3 py-2 rounded-md border text-[13px] outline-none"
                  style={inputStyle}
                />
              </div>

              {/* Loyalty redemption — shown when a returning customer has points */}
              {loyalty?.found && (
                <button
                  onClick={() => setApplyLoyalty((v) => !v)}
                  className="w-full flex items-center gap-3 p-3 rounded-lg border mb-3 text-left transition-colors"
                  style={{
                    borderColor: applyLoyalty ? "var(--pine)" : "var(--line)",
                    background: applyLoyalty ? "color-mix(in srgb, var(--pine) 6%, transparent)" : "transparent",
                  }}
                >
                  <div className="grid place-items-center w-8 h-8 rounded-md shrink-0" style={{ background: applyLoyalty ? "var(--pine)" : "var(--sand)" }}>
                    <Star size={15} color={applyLoyalty ? "#f4f2ec" : "var(--muted)"} />
                  </div>
                  <div className="flex-1">
                    <div className="text-[13px] font-medium" style={{ color: "var(--ink)" }}>
                      Redeem {loyalty.points} points
                    </div>
                    <div className="text-[12px]" style={{ color: "var(--muted)" }}>
                      Save up to {formatCents(loyalty.valueCents)} on this order
                    </div>
                  </div>
                  <div className="w-9 h-5 rounded-full p-0.5 transition-colors" style={{ background: applyLoyalty ? "var(--pine)" : "#cfc8b5" }}>
                    <div className="w-4 h-4 rounded-full bg-white transition-transform" style={{ transform: applyLoyalty ? "translateX(16px)" : "none" }} />
                  </div>
                </button>
              )}

              {settings.etransfer && !subscribe && (
                <div className="mb-3">
                  <div className="text-[12px] font-medium mb-1.5" style={{ color: "var(--ink)" }}>How would you like to pay?</div>
                  <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Payment method">
                    {(["card", "etransfer"] as const).map((k) => {
                      const on = payBy === k;
                      return (
                        <button
                          type="button"
                          key={k}
                          role="radio"
                          aria-checked={on}
                          onClick={() => setPayBy(k)}
                          className="px-3 py-2 rounded-lg border text-[13px] font-medium flex items-center justify-center gap-1.5 transition-colors"
                          style={{ borderColor: on ? "var(--pine)" : "var(--line)", background: on ? "color-mix(in srgb, var(--pine) 6%, transparent)" : "transparent", color: on ? "var(--pine)" : "var(--ink)" }}
                        >
                          {k === "card" ? <CreditCard size={14} /> : <Send size={14} />}
                          {k === "card" ? "Card" : "E-transfer"}
                        </button>
                      );
                    })}
                  </div>
                  {payingByEtransfer && (
                    <p className="text-[11.5px] mt-1.5" style={{ color: "var(--muted)" }}>
                      Place your order, then send an Interac e-Transfer. We hold it for {holdLabel} and confirm it as soon as your payment arrives.
                    </p>
                  )}
                </div>
              )}

              {settings.cardUnavailable && !payingByEtransfer && !error && (
                <p className="text-[12px] mb-2" style={{ color: "var(--muted)" }}>
                  This kitchen isn&rsquo;t taking card payments yet{settings.etransfer && !subscribe ? ". Choose E-transfer to order now." : ". Please check back soon."}
                </p>
              )}

              {error && (
                <p className="text-[12px] mb-2" style={{ color: "var(--clay)" }}>
                  {error}
                </p>
              )}

              <button
                onClick={checkout}
                disabled={pending || totals.belowMinimum || totals.belowMinMeals || !formValid}
                className="w-full py-2.5 rounded-lg font-medium text-[13.5px] flex items-center justify-center gap-2 disabled:opacity-60"
                style={{
                  background: totals.belowMinimum || totals.belowMinMeals || !formValid ? "var(--sand)" : "var(--pine)",
                  color: totals.belowMinimum || totals.belowMinMeals || !formValid ? "#b3ada0" : "#f4f2ec",
                }}
              >
                {pending ? "Placing…" : subscribe ? "Start subscription" : payingByEtransfer ? "Place order · pay by e-transfer" : "Place order"}
              </button>
              <p className="text-[11px] mt-2 text-center" style={{ color: "var(--muted)" }}>
                {payingByEtransfer ? "You'll see where to send it on the next screen, and we'll email it to you." : settings.isDemo ? "Demo kitchen: orders are marked paid, no card is charged." : "Payment is collected once Stripe is connected."}
              </p>
            </>
          )}
        </div>
        <p className="text-[11px] mt-3 text-center" style={{ color: "var(--muted)" }}>
          Ordering from {businessName} ·{" "}
          <a href="/terms" target="_blank" rel="noreferrer" className="underline">Terms</a> ·{" "}
          <a href="/privacy" target="_blank" rel="noreferrer" className="underline">Privacy</a>
        </p>
      </aside>}
    </div>
  );
}

function Line({ l, v, green }: { l: string; v: string; green?: boolean }) {
  return (
    <div className="flex justify-between">
      <span style={{ color: "var(--muted)" }}>{l}</span>
      <span style={{ color: green ? "var(--pine)" : "var(--ink)" }}>{v}</span>
    </div>
  );
}
