import Link from "next/link";
import { Check, AlertTriangle } from "lucide-react";
import { db } from "@/lib/db";
import { stripe, STRIPE_ENABLED } from "@/lib/stripe";
import { getStorefrontBusiness } from "@/lib/storefront";
import { fulfilGiftCardSession } from "@/lib/gift-card-purchase";
import { formatCents } from "@/lib/money";
import { StoreHeader } from "../../store-header";

export const dynamic = "force-dynamic";
// Personal page: never in search results.
export const metadata = { robots: { index: false, follow: false } };

/**
 * Where Stripe sends the buyer back. Confirms the payment with Stripe and makes
 * the gift card if the webhook has not already (same function, safe to run twice).
 */
export default async function GiftCardThanksPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ session_id?: string; demo?: string }>;
}) {
  const { slug } = await params;
  const { session_id, demo } = await searchParams;
  const business = await getStorefrontBusiness(slug);

  let card: { code: string; amountCents: number; recipientName: string | null; recipientEmail: string | null } | null = null;

  if (business && session_id && STRIPE_ENABLED) {
    try {
      const session = await stripe.checkout.sessions.retrieve(session_id);
      card = await fulfilGiftCardSession(session, business.id);
    } catch (err) {
      console.error("[gift-card:thanks] could not confirm payment", err);
    }
  } else if (business?.isDemo && demo) {
    // Sales sandbox only: the card was made without Stripe.
    card = await db.giftCard.findFirst({
      where: { id: demo, businessId: business.id, source: "purchased" },
      select: { code: true, amountCents: true, recipientName: true, recipientEmail: true },
    });
  }

  return (
    <div className="min-h-screen" style={{ background: "var(--paper)", "--pine": business?.brandColor ?? "#2f4536" } as React.CSSProperties}>
      {business && <StoreHeader slug={slug} name={business.name} logoUrl={business.logoUrl} tagline={business.settings?.storeTagline ?? null} />}
      <main className="max-w-md mx-auto px-6 py-16 text-center fade">
        {card ? (
          <>
            <div className="grid place-items-center w-14 h-14 rounded-full mx-auto mb-5" style={{ background: "color-mix(in srgb, var(--pine) 14%, transparent)" }}>
              <Check size={26} style={{ color: "var(--pine)" }} />
            </div>
            <h1 className="disp text-[28px] font-medium" style={{ color: "var(--ink)" }}>Gift card sent</h1>
            <p className="text-[14px] mt-2" style={{ color: "var(--ink-soft)" }}>
              {business?.isDemo
                ? `Demo store, so nothing was charged and no email was sent. In a live store ${card.recipientName ?? "they"} would get this ${formatCents(card.amountCents)} gift card by email, the buyer a receipt, and the kitchen a notice.`
                : `We charged ${formatCents(card.amountCents)}. ${card.recipientName ?? "They"} will get a ${formatCents(card.amountCents)} gift card${card.recipientEmail ? ` at ${card.recipientEmail}` : ""}, and your receipt is on its way to you.`}
            </p>
            <div className="mt-6 rounded-xl border px-4 py-4" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
              <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>The code, if you&apos;d like to hand it over yourself</div>
              <div className="font-mono text-[20px] font-bold tracking-widest mt-1.5" style={{ color: "var(--ink)" }}>{card.code}</div>
            </div>
          </>
        ) : (
          <>
            <div className="grid place-items-center w-14 h-14 rounded-full mx-auto mb-5" style={{ background: "color-mix(in srgb, var(--clay) 12%, transparent)" }}>
              <AlertTriangle size={24} style={{ color: "var(--clay)" }} />
            </div>
            <h1 className="disp text-[24px] font-medium" style={{ color: "var(--ink)" }}>Payment not confirmed</h1>
            <p className="text-[14px] mt-2" style={{ color: "var(--ink-soft)" }}>
              We couldn&apos;t confirm this payment. If you were charged, the gift card will be emailed within a few minutes; if it doesn&apos;t arrive, contact the kitchen. Otherwise please try again.
            </p>
          </>
        )}
        <Link href={`/store/${slug}`} className="inline-block mt-7 px-5 py-2.5 rounded-lg text-[14px] font-medium" style={{ background: "var(--pine)", color: "#f4f2ec" }}>
          Back to the store
        </Link>
      </main>
    </div>
  );
}
