import { Tag, Gift, Trash2, Eye, EyeOff, Mail } from "lucide-react";
import { requireOwner } from "@/lib/auth";
import { db } from "@/lib/db";
import { Page, Head, Card, CardTitle } from "@/components/ui";
import { formatCents } from "@/lib/money";
import { CouponForm, GiftCardForm, CampaignForm } from "./forms";
import { toggleCoupon, deleteCoupon, setGiftCardsOnline } from "./actions";
import { kitchenCardBlocked } from "@/lib/card-payments";
import { STRIPE_ENABLED } from "@/lib/stripe";
import { giftCardsPurchasable, GIFT_MIN_CENTS, GIFT_MAX_CENTS } from "@/lib/gift-cards";
import { topMealNames } from "@/lib/campaign-data";
import { ANTHROPIC_ENABLED } from "@/lib/anthropic";
import { publicStoreUrls } from "@/lib/storefront";
import { templateVars } from "@/lib/campaign-templates";

export default async function MarketingPage() {
  const { business } = await requireOwner();
  const [coupons, giftCards, settings, topMeals, urls] = await Promise.all([
    db.coupon.findMany({ where: { businessId: business.id }, orderBy: { code: "asc" } }),
    db.giftCard.findMany({ where: { businessId: business.id }, orderBy: { createdAt: "desc" } }),
    db.businessSettings.findUnique({ where: { businessId: business.id }, select: { serviceArea: true, cutoff: true, giftCardsOnline: true } }),
    topMealNames(business.id, 2),
    publicStoreUrls(business),
  ]);
  // Facts the seasonal templates are filled with (kitchen name, area, best sellers, cut-off, store link).
  const vars = templateVars({ kitchen: business.name, serviceArea: settings?.serviceArea, storeUrl: urls.order, cutoff: settings?.cutoff ?? "", topMeals });

  const couponLabel = (c: (typeof coupons)[number]) =>
    c.type === "percent" ? `${c.value}% off` : `${formatCents(c.value)} off`;
  const giftOutstanding = giftCards.reduce((s, g) => s + g.balanceCents, 0);
  // Selling online needs a way to take the card payment (the kitchen's own Stripe).
  const giftOnline = settings?.giftCardsOnline ?? false;
  const giftCanSell = giftCardsPurchasable({ enabled: true, isDemo: business.isDemo, cardBlocked: kitchenCardBlocked(business), stripeEnabled: STRIPE_ENABLED });
  const giftPageUrl = `${urls.order}/gift-card`;

  return (
    <Page>
      <Head
        kicker="Marketing"
        title="Promotions"
        sub="Coupons your customers redeem at checkout, and gift cards you issue or sell on your storefront."
      />

      <div className="grid lg:grid-cols-2 gap-4">
        {/* Coupons */}
        <Card>
          <CardTitle icon={<Tag size={15} />} title="Coupons" note={`${coupons.length} total`} />
          <div className="mb-4 pb-4" style={{ borderBottom: "1px solid var(--line)" }}>
            <CouponForm />
          </div>
          {coupons.length === 0 ? (
            <p className="text-[13px]" style={{ color: "var(--muted)" }}>No coupons yet.</p>
          ) : (
            <div className="space-y-2">
              {coupons.map((c) => (
                <div key={c.id} className="flex items-center gap-3 px-3 py-2 rounded-lg" style={{ background: "var(--paper)", border: "1px solid var(--line)", opacity: c.active ? 1 : 0.55 }}>
                  <span className="text-[13px] font-semibold font-mono" style={{ color: "var(--ink)" }}>{c.code}</span>
                  <span className="text-[12px]" style={{ color: "var(--muted)" }}>{couponLabel(c)}</span>
                  {!c.active && <span className="text-[10.5px] px-1.5 py-0.5 rounded" style={{ background: "var(--sand)", color: "var(--muted)" }}>off</span>}
                  <div className="ml-auto flex items-center gap-1.5">
                    <form action={toggleCoupon}>
                      <input type="hidden" name="couponId" value={c.id} />
                      <button type="submit" className="grid place-items-center w-7 h-7 rounded-md" style={{ background: "var(--surface)", border: "1px solid var(--line)" }} aria-label={c.active ? "Disable" : "Enable"}>
                        {c.active ? <EyeOff size={13} style={{ color: "var(--muted)" }} /> : <Eye size={13} style={{ color: "var(--pine)" }} />}
                      </button>
                    </form>
                    <form action={deleteCoupon}>
                      <input type="hidden" name="couponId" value={c.id} />
                      <button type="submit" className="grid place-items-center w-7 h-7 rounded-md" style={{ background: "var(--surface)", border: "1px solid var(--line)" }} aria-label="Delete">
                        <Trash2 size={13} style={{ color: "var(--clay)" }} />
                      </button>
                    </form>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Gift cards */}
        <Card>
          <CardTitle icon={<Gift size={15} />} title="Gift cards" note={`${formatCents(giftOutstanding)} outstanding`} />
          <div className="mb-4 pb-4" style={{ borderBottom: "1px solid var(--line)" }}>
            <div className="flex items-start gap-3">
              <div className="min-w-0">
                <div className="text-[13px] font-medium" style={{ color: "var(--ink)" }}>Sell gift cards on your storefront</div>
                <p className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>
                  {giftOnline && giftCanSell
                    ? <>On. Customers buy one at <a href={giftPageUrl} target="_blank" rel="noreferrer" className="underline" style={{ color: "var(--pine)" }}>your gift card page</a>, {formatCents(GIFT_MIN_CENTS)} to {formatCents(GIFT_MAX_CENTS)}, paid by card. The code is emailed to the person it&apos;s for and you get a notice.</>
                    : giftOnline
                      ? "On, but hidden from customers until your Stripe account is connected (Settings → Payments), because gift cards are paid by card."
                      : "Off. Customers pick an amount, pay by card, and the code is emailed to the person it's for. The money goes to your Stripe account like any order."}
                </p>
              </div>
              <form action={setGiftCardsOnline} className="ml-auto shrink-0">
                <input type="hidden" name="on" value={giftOnline ? "0" : "1"} />
                <button type="submit" className="px-3 py-1.5 rounded-lg text-[12.5px] font-medium" style={giftOnline ? { background: "var(--surface)", border: "1px solid var(--line)", color: "var(--ink)" } : { background: "var(--pine)", color: "#f4f2ec" }}>
                  {giftOnline ? "Turn off" : "Turn on"}
                </button>
              </form>
            </div>
          </div>
          <div className="mb-4 pb-4" style={{ borderBottom: "1px solid var(--line)" }}>
            <div className="text-[12px] font-medium mb-2" style={{ color: "var(--ink-soft)" }}>Issue one yourself</div>
            <GiftCardForm />
          </div>
          {giftCards.length === 0 ? (
            <p className="text-[13px]" style={{ color: "var(--muted)" }}>No gift cards yet.</p>
          ) : (
            <div className="space-y-2">
              {giftCards.map((g) => (
                <div key={g.id} className="flex items-center gap-3 px-3 py-2 rounded-lg" style={{ background: "var(--paper)", border: "1px solid var(--line)" }}>
                  <span className="text-[13px] font-semibold font-mono shrink-0" style={{ color: "var(--ink)" }}>{g.code}</span>
                  <span className="min-w-0">
                    {g.source === "purchased" ? (
                      <>
                        <span className="block text-[11.5px] truncate" style={{ color: "var(--ink-soft)" }}>Bought online by {g.purchaserName ?? "a customer"} for {g.recipientName ?? g.recipientEmail}</span>
                        <span className="block text-[11px] truncate" style={{ color: "var(--muted)" }}>{g.recipientEmail}{g.refundedCents > 0 ? ` · ${formatCents(g.refundedCents)} refunded` : ""}</span>
                      </>
                    ) : (
                      g.recipientEmail && <span className="block text-[11.5px] truncate" style={{ color: "var(--muted)" }}>{g.recipientEmail}</span>
                    )}
                  </span>
                  <div className="ml-auto text-right shrink-0">
                    <div className="text-[13px] font-medium" style={{ color: "var(--ink)" }}>{formatCents(g.balanceCents)}</div>
                    <div className="text-[10.5px]" style={{ color: "var(--muted)" }}>of {formatCents(g.amountCents)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card className="mt-4">
        <CardTitle icon={<Mail size={15} />} title="Email campaign" />
        <p className="text-[12.5px] mb-4" style={{ color: "var(--muted)" }}>
          Send a one-off email to a customer segment — start from a seasonal template, have it written for you, or type your own.
          A template&apos;s coupon is created when you send, so the code in the email works at checkout.
        </p>
        <CampaignForm vars={vars} aiEnabled={ANTHROPIC_ENABLED} existingCoupons={coupons.map((c) => ({ code: c.code, active: c.active }))} />
      </Card>
    </Page>
  );
}
