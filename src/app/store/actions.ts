"use server";

import { kitchenCardBlocked, CARD_NOT_READY, CARD_NOT_READY_ETRANSFER } from "@/lib/card-payments";
import { z } from "zod";
import { resolveSelections, nameWithOptions } from "@/lib/meal-options";
import { headers } from "next/headers";
import { db } from "@/lib/db";
import { rateLimit, clientIp } from "@/lib/ratelimit";
import { stripe, STRIPE_ENABLED, PLATFORM_CURRENCY } from "@/lib/stripe";
import { getStorefrontBusiness } from "@/lib/storefront";
import { orderLimitStatus } from "@/lib/usage";
import { effectiveTier, type TierKey } from "@/lib/tiers";
import { sendOrderConfirmation, sendOwnerNewOrder, sendEtransferInstructions } from "@/lib/email";
import { ETRANSFER, etransferOffer } from "@/lib/etransfer";
import { computeOrder, type AppliedCoupon } from "@/lib/pricing";
import { firstOrderBpsFor } from "@/lib/first-order";
import { nounsFor } from "@/lib/nouns";
import { nextCutoffAt, upcomingDeliveries, DEFAULT_TIMEZONE } from "@/lib/cutoff";
import { enabledDeliveryDays } from "@/lib/delivery-days";
import { zoneForPostal, zoneDays, zoneFeeCents, kitchenDaysWithZones, type ZoneLike } from "@/lib/zones";
import { mealOnDay, weekdayAbbr, describeMealDays } from "@/lib/menu-days";
import {
  pointsForOrder,
  resolveRedemption,
  referralCodeFrom,
  redeemableValueCents,
} from "@/lib/loyalty";

/* ------------------------------- Loyalty ------------------------------- */

export type LoyaltyLookup =
  | { found: true; points: number; valueCents: number; centsPerPoint: number }
  | { found: false };

/** Look up a returning customer's points by email, for the redemption UI. */
export async function lookupLoyalty(slug: string, rawEmail: string): Promise<LoyaltyLookup> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return { found: false };
  // Email enumeration guard: a stranger can't probe who is a customer here.
  if (!(await rateLimit("store-lookup", await clientIp(), 30, "10 m")).ok) return { found: false };
  const business = await getStorefrontBusiness(slug);
  if (!business?.settings?.loyaltyEnabled) return { found: false };
  const customer = await db.customer.findFirst({
    where: { businessId: business.id, email },
    select: { loyaltyPoints: true },
  });
  if (!customer || customer.loyaltyPoints <= 0) return { found: false };
  const centsPerPoint = business.settings.loyaltyRedeemCentsPerPoint;
  return {
    found: true,
    points: customer.loyaltyPoints,
    valueCents: redeemableValueCents(customer.loyaltyPoints, centsPerPoint),
    centsPerPoint,
  };
}

/* --------------------------- First-order discount --------------------------- */

/**
 * Does this email get the kitchen's automatic first-order discount? Lets the
 * cart show the saving once the customer has typed their email. placeOrder
 * decides again on the server; this is only for display.
 */
export async function lookupFirstOrder(slug: string, rawEmail: string): Promise<{ eligible: boolean }> {
  const email = rawEmail.trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return { eligible: false };
  // Same guard as the points lookup: a stranger can't probe who has ordered here.
  if (!(await rateLimit("store-lookup", await clientIp(), 30, "10 m")).ok) return { eligible: false };
  const business = await getStorefrontBusiness(slug);
  const settingBps = business?.settings?.firstOrderDiscountBps ?? 0;
  if (!business || settingBps <= 0) return { eligible: false };
  return { eligible: (await firstOrderBpsFor({ businessId: business.id, email, settingBps })) > 0 };
}

/* ------------------------------- Coupons ------------------------------- */

export type CouponResult =
  | { valid: true; code: string; type: "percent" | "flat"; value: number; label: string }
  | { valid: false; message: string };

export async function lookupCoupon(slug: string, rawCode: string): Promise<CouponResult> {
  const code = rawCode.trim().toUpperCase();
  if (!code) return { valid: false, message: "Enter a code." };
  // Code-guessing guard (coupon codes are short).
  if (!(await rateLimit("store-lookup", await clientIp(), 30, "10 m")).ok) return { valid: false, message: "Too many attempts. Try again in a few minutes." };

  const business = await getStorefrontBusiness(slug);
  if (!business) return { valid: false, message: "Store unavailable." };

  const coupon = await db.coupon.findFirst({
    where: { businessId: business.id, code, active: true },
  });
  if (!coupon) return { valid: false, message: "That code isn't valid." };

  const label =
    coupon.type === "percent"
      ? `${coupon.value}% off`
      : `$${(coupon.value / 100).toFixed(2)} off`;
  return { valid: true, code, type: coupon.type, value: coupon.value, label };
}

/* ----------------------------- Gift cards ------------------------------ */

export type GiftCardResult =
  | { valid: true; code: string; balanceCents: number }
  | { valid: false; message: string };

export async function lookupGiftCard(slug: string, rawCode: string): Promise<GiftCardResult> {
  const code = rawCode.trim().toUpperCase();
  if (!code) return { valid: false, message: "Enter a code." };
  // Gift cards are stored value: brute-forcing codes must be impossible at scale.
  if (!(await rateLimit("store-lookup", await clientIp(), 30, "10 m")).ok) return { valid: false, message: "Too many attempts. Try again in a few minutes." };

  const business = await getStorefrontBusiness(slug);
  if (!business) return { valid: false, message: "Store unavailable." };

  const gc = await db.giftCard.findFirst({ where: { businessId: business.id, code } });
  if (!gc) return { valid: false, message: "That gift card isn't valid." };
  if (gc.balanceCents <= 0) return { valid: false, message: "This gift card has no balance left." };
  return { valid: true, code, balanceCents: gc.balanceCents };
}

/* ------------------------------- Checkout ------------------------------ */

const PlaceOrderInput = z.object({
  slug: z.string().min(1, "Store unavailable."),
  items: z
    .array(
      z.object({
        mealId: z.string().min(1),
        qty: z.number().int().min(1).max(99),
        // Build-your-own: chosen option ids (validated + priced server-side).
        optionIds: z.array(z.string().min(1)).max(20).optional(),
        // Per-item delivery date when a one-time order is split across two days.
        deliveryDate: z.string().datetime().optional(),
        // True when the customer added it from the checkout "Add to your order" strip.
        upsell: z.boolean().optional(),
      }),
    )
    .min(1, "Your cart is empty."),
  subscribe: z.boolean(),
  couponCode: z.string().optional(),
  giftCardCode: z.string().trim().toUpperCase().max(24).optional(),
  redeemPoints: z.number().int().min(0).max(1_000_000).optional(),
  referralCode: z.string().trim().toUpperCase().max(24).optional(),
  fulfillment: z.enum(["delivery", "pickup"]),
  deliveryDate: z.string().datetime().optional(),
  // How the balance is paid. "etransfer" is honoured only when the kitchen offers it.
  payBy: z.enum(["card", "etransfer"]).optional().default("card"),
  customer: z.object({
    name: z.string().trim().min(1, "Name is required").max(120),
    email: z.string().trim().toLowerCase().email("Enter a valid email"),
    phone: z.string().trim().max(40).optional().default(""),
    smsOptIn: z.boolean().optional().default(false),
    address: z.string().trim().max(200).optional().default(""),
    zone: z.string().trim().max(60).optional().default(""),
    postalCode: z.string().trim().max(20).optional().default(""),
  }),
});

export type PlaceOrderInputT = z.input<typeof PlaceOrderInput>;

export type PlaceOrderResult =
  | { ok: true; orderId: string; totalCents: number; giftRedeemedCents: number; amountDueCents: number; subscription: boolean; checkoutUrl?: string; demo?: boolean; etransfer?: boolean }
  | { ok: false; message: string };

export async function placeOrder(input: PlaceOrderInputT): Promise<PlaceOrderResult> {
  const parsed = PlaceOrderInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid order." };
  }
  // Checkout flood guard: generous for real customers, hostile to scripts.
  if (!(await rateLimit("checkout", await clientIp(), 20, "10 m")).ok) {
    return { ok: false, message: "Too many orders from this connection. Please wait a few minutes and try again." };
  }
  const data = parsed.data;

  const business = await getStorefrontBusiness(data.slug);
  if (!business || !business.settings) {
    return { ok: false, message: "Store is not available." };
  }
  const s = business.settings;

  // Plan order-cap: a kitchen over its monthly allowance can't take new orders
  // until it upgrades. Customer-facing copy stays generic (not a billing pitch).
  const usage = await orderLimitStatus({ id: business.id, tier: effectiveTier({ tier: business.tier as TierKey, trialEndsAt: business.trialEndsAt }) });
  if (usage.atLimit) {
    return { ok: false, message: "This kitchen has paused new orders for now. Please check back soon." };
  }

  // Pay by e-transfer: only when this kitchen has switched it on, and never for
  // a recurring order (there is no card to bill the next cycle).
  const payByEtransfer = data.payBy === "etransfer";
  if (payByEtransfer) {
    if (!etransferOffer(s)) return { ok: false, message: "This kitchen doesn't take e-transfers. Please pay by card." };
    if (data.subscribe) return { ok: false, message: "Subscriptions need a card. Switch off Subscribe & save to pay by e-transfer." };
  }

  if (data.fulfillment === "delivery" && s.fulfillment === "pickup") {
    return { ok: false, message: "This kitchen only offers pickup." };
  }
  if (data.fulfillment === "pickup" && s.fulfillment === "delivery") {
    return { ok: false, message: "This kitchen only offers delivery." };
  }

  // Authoritative pricing: load meals from the DB (never trust client prices).
  const mealIds = data.items.map((i) => i.mealId);
  const meals = await db.meal.findMany({
    where: { id: { in: mealIds }, businessId: business.id, active: true },
    include: {
      optionGroups: {
        orderBy: { sortOrder: "asc" },
        include: { options: { where: { active: true }, orderBy: { sortOrder: "asc" } } },
      },
    },
  });
  const mealById = new Map(meals.map((m) => [m.id, m]));

  // Resolve + validate each line's options against the meal's groups (defaults
  // fill any required group left unchosen). Price and name are frozen from this.
  const resolved = data.items.map((i) => {
    const meal = mealById.get(i.mealId);
    if (!meal) return null;
    return resolveSelections(meal.optionGroups, i.optionIds);
  });
  for (const r of resolved) {
    if (r && !r.ok) return { ok: false, message: r.message };
  }

  // Resolve delivery dates: the order's headline date, plus a per-item date when
  // a one-time order is split across two days. Client dates must match one of the
  // kitchen's upcoming delivery days (never trust an arbitrary date).
  let deliveryDate: Date | null = null;
  const itemDates: (Date | null)[] = data.items.map(() => null);
  // Zone-based delivery: when the kitchen has zones, the postal code must land in
  // one; that zone's days and fee apply. No zones = kitchen defaults as before.
  let zone: ZoneLike | null = null;
  const zoneRows = (await db.deliveryZone.findMany({ where: { businessId: business.id, active: true } })).map((z) => ({ ...z, deliveryDays: (z.deliveryDays ?? {}) as Record<string, boolean> }));
  if (data.fulfillment === "delivery") {
    if (zoneRows.length) {
      zone = zoneForPostal(data.customer.postalCode, zoneRows);
      if (!zone) return { ok: false, message: data.customer.postalCode ? `We don't deliver to ${data.customer.postalCode.toUpperCase()} yet.` : "Enter your postal code so we can find your delivery day." };
    }
  }
  // Pickup never pays the delivery fee.
  const pricing = { ...s, deliveryFeeCents: data.fulfillment === "delivery" ? zoneFeeCents(zone, s.deliveryFeeCents) : 0 };
  const tz = s.timezone || DEFAULT_TIMEZONE;
  // Menus by delivery day: a kitchen that tags meals to weekdays needs a day on
  // every order, pickup included, so each meal is cooked for the right day.
  const dayMenuOrder = meals.some((m) => m.deliveryDays.length > 0);
  const kitchenDayMap = kitchenDaysWithZones((s.deliveryDays ?? {}) as Record<string, boolean>, zoneRows);
  const datedPickup = data.fulfillment === "pickup" && (dayMenuOrder || Boolean(data.deliveryDate) || data.items.some((i) => i.deliveryDate));
  if (data.fulfillment === "delivery" || datedPickup) {
    const enabled = enabledDeliveryDays(data.fulfillment === "delivery" ? zoneDays(zone, kitchenDayMap) : kitchenDayMap);
    const anchor = nextCutoffAt(s.cutoff, tz) ?? new Date();
    const options = upcomingDeliveries(enabled, anchor, tz, 8, "weekly");
    const resolve = (iso?: string): Date | null => {
      if (!iso) return null;
      const wanted = new Date(iso).getTime();
      return options.find((d) => d.getTime() === wanted) ?? null;
    };
    deliveryDate = resolve(data.deliveryDate) ?? options[0] ?? null;
    // Per-item dates for a split order (null = use the order's single date).
    data.items.forEach((it, i) => {
      itemDates[i] = resolve(it.deliveryDate);
    });
    const specified = itemDates.filter((d): d is Date => d != null);
    if (specified.length) {
      deliveryDate = specified.reduce((a, b) => (a.getTime() <= b.getTime() ? a : b));
    }
  }
  // Each meal must go out on a day whose menu it is on.
  for (let i = 0; i < data.items.length; i++) {
    const meal = mealById.get(data.items[i].mealId);
    if (!meal || meal.deliveryDays.length === 0) continue;
    const when = itemDates[i] ?? deliveryDate;
    if (!when || !mealOnDay(meal.deliveryDays, weekdayAbbr(when, tz))) {
      return { ok: false, message: `${meal.name} is only on the ${describeMealDays(meal.deliveryDays)} menu. Choose it from that day's menu.` };
    }
  }

  const lineItems = data.items.map((i, idx) => {
    const meal = mealById.get(i.mealId);
    const r = resolved[idx];
    if (!meal || !r || !r.ok) throw new Error("MEAL_UNAVAILABLE");
    return {
      mealId: meal.id,
      qty: i.qty,
      unitPriceCentsSnapshot: meal.priceCents + r.priceDeltaCents,
      nameSnapshot: nameWithOptions(meal.name, r.picks),
      deliveryDate: itemDates[idx],
      optionsSnapshot: r.picks.length ? r.picks : undefined,
      optionsKey: r.optionsKey || null,
      addedVia: i.upsell ? "upsell" : null,
    };
  });

  // Validate coupon server-side.
  let appliedCoupon: AppliedCoupon | null = null;
  if (data.couponCode) {
    const c = await lookupCoupon(data.slug, data.couponCode);
    if (c.valid) appliedCoupon = { type: c.type, value: c.value };
  }

  // Existing customer (if any) — needed for loyalty balance + referral eligibility.
  const existing = await db.customer.findFirst({
    where: { businessId: business.id, email: data.customer.email },
    select: { id: true, loyaltyPoints: true, referredById: true, referralCode: true },
  });
  const isNewCustomer = !existing;
  // Automatic first-order discount: the kitchen's percent when this email has
  // never ordered here, else 0. Decided here, never taken from the browser.
  const firstOrderBps = await firstOrderBpsFor({ businessId: business.id, email: data.customer.email, settingBps: s.firstOrderDiscountBps });

  // Base totals (pre-redemption) to know how much loyalty can offset.
  const base = computeOrder({
    lines: lineItems.map((li) => ({ priceCents: li.unitPriceCentsSnapshot, qty: li.qty })),
    settings: pricing,
    subscribe: data.subscribe,
    coupon: appliedCoupon,
    firstOrderBps,
  });

  if (base.itemCount === 0) return { ok: false, message: "Your cart is empty." };
  if (base.belowMinimum) {
    return { ok: false, message: `Minimum order is $${(s.minOrderCents / 100).toFixed(2)}.` };
  }
  if (base.belowMinMeals) {
    return { ok: false, message: `Minimum ${s.minMeals} meals per order — add ${base.mealsShort} more.` };
  }

  // Loyalty redemption (only if enabled and the customer already has a balance).
  const balance = existing?.loyaltyPoints ?? 0;
  const redeemCapCents = base.subtotalCents - base.subDiscountCents - base.couponCents - base.firstOrderCents;
  const requestedRedeem = data.redeemPoints ?? 0;
  const redemption =
    s.loyaltyEnabled && balance > 0 && requestedRedeem > 0
      ? resolveRedemption(requestedRedeem, balance, Math.max(0, redeemCapCents), s.loyaltyRedeemCentsPerPoint)
      : { points: 0, cents: 0 };

  const totals = computeOrder({
    lines: lineItems.map((li) => ({ priceCents: li.unitPriceCentsSnapshot, qty: li.qty })),
    settings: pricing,
    subscribe: data.subscribe,
    coupon: appliedCoupon,
    redeemCents: redemption.cents,
    firstOrderBps,
  });

  // Gift card — stored-value tender applied to the final total (capped at balance).
  let giftCard: { id: string; balanceCents: number } | null = null;
  let giftAppliedCents = 0;
  if (data.giftCardCode) {
    const gc = await db.giftCard.findFirst({
      where: { businessId: business.id, code: data.giftCardCode },
      select: { id: true, balanceCents: true },
    });
    if (gc && gc.balanceCents > 0) {
      giftCard = gc;
      giftAppliedCents = Math.min(gc.balanceCents, totals.totalCents);
    }
  }

  // Resolve a referrer (valid code, belongs to this business, not the buyer).
  let referrerId: string | null = null;
  if (isNewCustomer && data.referralCode) {
    const referrer = await db.customer.findFirst({
      where: { businessId: business.id, referralCode: data.referralCode },
      select: { id: true },
    });
    if (referrer) referrerId = referrer.id;
  }

  // Upsert the customer; ensure they have a shareable referral code.
  const customer = await db.customer.upsert({
    where: { businessId_email: { businessId: business.id, email: data.customer.email } },
    create: {
      businessId: business.id,
      name: data.customer.name,
      email: data.customer.email,
      phone: data.customer.phone || null,
      smsOptIn: Boolean(data.customer.smsOptIn && data.customer.phone),
      referredById: referrerId,
      referralCode: referralCodeFrom(data.customer.name, Date.now() % 100000),
    },
    update: { name: data.customer.name, phone: data.customer.phone || null, ...(data.customer.phone ? { smsOptIn: Boolean(data.customer.smsOptIn) } : {}) },
  });

  const amountDueCents = Math.max(0, totals.totalCents - giftAppliedCents);
  // Only an order with money still owing waits on an e-transfer.
  const awaitingEtransfer = payByEtransfer && amountDueCents > 0;

  // A card is needed but this kitchen hasn't connected Stripe: refuse before
  // anything is saved, rather than take the money on PrepFlow's own account.
  if (amountDueCents > 0 && !awaitingEtransfer && kitchenCardBlocked(business)) {
    return { ok: false, message: etransferOffer(s) && !data.subscribe ? CARD_NOT_READY_ETRANSFER : CARD_NOT_READY };
  }

  const order = await db.order.create({
    data: {
      businessId: business.id,
      customerId: customer.id,
      type: data.subscribe ? "subscription" : "one_time",
      status: "pending", // until the card payment clears or the e-transfer is confirmed
      paymentMethod: awaitingEtransfer ? ETRANSFER : null,
      fulfillment: data.fulfillment,
      deliveryDate,
      address: data.customer.address || null,
      zone: zone?.name ?? (data.customer.zone || null),
      postalCode: data.customer.postalCode || null,
      subtotalCents: totals.subtotalCents,
      taxCents: totals.taxCents,
      feesCents: totals.feesCents,
      totalCents: totals.totalCents,
      giftRedeemedCents: giftAppliedCents,
      firstOrderDiscountCents: totals.firstOrderCents,
      items: { create: lineItems },
    },
  });

  // Spend down the gift card balance.
  if (giftCard && giftAppliedCents > 0) {
    await db.giftCard.update({
      where: { id: giftCard.id },
      data: { balanceCents: { decrement: giftAppliedCents } },
    });
  }

  // Loyalty postings: redeemed points spent, points earned, referrer bonus.
  if (s.loyaltyEnabled) {
    const earned = pointsForOrder(totals.subtotalCents, s.loyaltyPointsPerDollar);
    const net = earned - redemption.points;
    if (net !== 0) {
      await db.customer.update({
        where: { id: customer.id },
        data: { loyaltyPoints: { increment: net } },
      });
    }
    if (referrerId) {
      await db.customer.update({
        where: { id: referrerId },
        data: { loyaltyPoints: { increment: s.referralBonusPoints } },
      });
    }
  }

  // Fully covered by gift card / points → nothing to charge; mark it paid and
  // send the receipt now (Stripe's success page won't run for these).
  if (amountDueCents === 0) {
    await db.order.update({ where: { id: order.id }, data: { status: "paid" } });
    await sendOrderConfirmation(order.id);
    await sendOwnerNewOrder(order.id);
  }

  // Pay by e-transfer: nothing to charge. The order waits (out of production)
  // until the owner confirms the money; the customer gets the how-to-pay email
  // and the owner hears about it now. Same in the sales sandbox, so a prospect
  // can try the whole loop (emails are suppressed under the demo cookie).
  if (awaitingEtransfer) {
    await sendEtransferInstructions(order.id);
    await sendOwnerNewOrder(order.id);
    return { ok: true, orderId: order.id, totalCents: totals.totalCents, giftRedeemedCents: giftAppliedCents, amountDueCents, subscription: false, etransfer: true };
  }

  // Sales sandbox: never touch Stripe. Mark the order paid so it lands in Orders,
  // Kitchen OS, Routes and Labels exactly like a real one (emails are suppressed
  // under the demo cookie).
  if (business.isDemo && amountDueCents > 0) {
    await db.order.update({ where: { id: order.id }, data: { status: "paid" } });
    await sendOrderConfirmation(order.id);
    await sendOwnerNewOrder(order.id);
    return { ok: true, orderId: order.id, totalCents: totals.totalCents, giftRedeemedCents: giftAppliedCents, amountDueCents, subscription: data.subscribe, demo: true };
  }

  // Otherwise send the customer to Stripe Checkout (test mode) to pay the balance.
  let checkoutUrl: string | undefined;
  if (amountDueCents > 0 && STRIPE_ENABLED) {
    const h = await headers();
    const origin = h.get("origin") ?? process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
    // Connect: when the kitchen has connected their bank, the charge goes to
    // their account and PrepFlow keeps the platform fee. Otherwise it stays on
    // the platform account (test/demo fallback).
    const connected = business.stripeChargesEnabled && business.stripeAccountId;
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      customer_email: data.customer.email,
      client_reference_id: order.id,
      metadata: { orderId: order.id },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: PLATFORM_CURRENCY,
            unit_amount: amountDueCents,
            product_data: { name: `${business.name} — ${totals.itemCount} ${nounsFor(s.itemNoun).many}`, description: `Order #${order.id.slice(-6)}` },
          },
        },
      ],
      ...(connected
        ? {
            payment_intent_data: {
              // on_behalf_of makes the kitchen the settlement merchant, so Stripe's
              // processing fee comes out of THEIR account (pass-through), not ours.
              on_behalf_of: business.stripeAccountId!,
              application_fee_amount: Math.round((amountDueCents * (s.platformFeeBps ?? 0)) / 10000),
              transfer_data: { destination: business.stripeAccountId! },
            },
          }
        : {}),
      success_url: `${origin}/store/${data.slug}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/store/${data.slug}?canceled=1`,
    });
    await db.order.update({ where: { id: order.id }, data: { stripePaymentIntentId: session.id } });
    checkoutUrl = session.url ?? undefined;
  }

  return {
    ok: true,
    orderId: order.id,
    totalCents: totals.totalCents,
    giftRedeemedCents: giftAppliedCents,
    amountDueCents,
    subscription: data.subscribe,
    checkoutUrl,
  };
}


/** Storefront heart: a signed-in customer favourites (or un-favourites) a meal. */
export async function toggleFavorite(input: { slug: string; mealId: string }): Promise<{ ok: boolean; favorite: boolean }> {
  const business = await getStorefrontBusiness(input.slug);
  if (!business) return { ok: false, favorite: false };
  const { getKitchenCustomer } = await import("@/lib/customer-auth");
  const { customer } = await getKitchenCustomer(business.id);
  if (!customer) return { ok: false, favorite: false };
  const meal = await db.meal.findFirst({ where: { id: input.mealId, businessId: business.id }, select: { id: true } });
  if (!meal) return { ok: false, favorite: false };
  const has = customer.favoriteMealIds.includes(meal.id);
  const next = has ? customer.favoriteMealIds.filter((id) => id !== meal.id) : [...customer.favoriteMealIds, meal.id].slice(-50);
  await db.customer.update({ where: { id: customer.id }, data: { favoriteMealIds: next } });
  return { ok: true, favorite: !has };
}
