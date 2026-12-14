import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getStorefrontBusiness } from "@/lib/storefront";
import { kitchenListed, NOINDEX } from "@/lib/storefront-visibility";
import { kitchenCardBlocked } from "@/lib/card-payments";
import { STRIPE_ENABLED } from "@/lib/stripe";
import { giftCardsPurchasable, GIFT_MIN_CENTS, GIFT_MAX_CENTS, GIFT_PRESET_CENTS } from "@/lib/gift-cards";
import { nounsFor } from "@/lib/nouns";
import { StoreHeader } from "../store-header";
import { GiftCardForm } from "./gift-card-form";

export const dynamic = "force-dynamic";

async function load(slug: string) {
  const business = await getStorefrontBusiness(slug);
  if (!business?.settings) return null;
  const open = giftCardsPurchasable({ enabled: business.settings.giftCardsOnline, isDemo: business.isDemo, cardBlocked: kitchenCardBlocked(business), stripeEnabled: STRIPE_ENABLED });
  return open ? business : null;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const business = await load(slug);
  if (!business) return { title: "Gift cards" };
  return {
    title: `Gift cards · ${business.name}`,
    description: `Give ${business.name} as a gift. Choose an amount, add a note, and the gift card is emailed to them to spend on any order.`,
    robots: kitchenListed(business) ? undefined : NOINDEX,
  };
}

/** Public page: buy a gift card for someone and pay by card. */
export default async function GiftCardPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ canceled?: string }>;
}) {
  const { slug } = await params;
  const { canceled } = await searchParams;
  const business = await load(slug);
  if (!business?.settings) notFound();
  const s = business.settings;
  const nouns = nounsFor(s.itemNoun);

  return (
    <div className="min-h-screen" style={{ background: "var(--paper)", "--pine": business.brandColor } as React.CSSProperties}>
      <StoreHeader slug={slug} name={business.name} logoUrl={business.logoUrl} tagline={s.storeTagline} />
      <main className="max-w-2xl mx-auto px-6 py-8 fade">
        <Link href={`/store/${slug}`} className="inline-flex items-center gap-1.5 text-[13px] font-medium mb-5" style={{ color: "var(--pine)" }}>
          <ArrowLeft size={14} /> Back to the menu
        </Link>
        <h1 className="disp text-[30px] leading-none font-medium" style={{ color: "var(--ink)" }}>
          Give {business.name} as a gift
        </h1>
        <p className="text-[14px] mt-3 leading-relaxed" style={{ color: "var(--ink-soft)" }}>
          Choose an amount and tell us who it&apos;s for. We email them a gift card code as soon as you&apos;ve paid. They use it at checkout on any order of {nouns.many}, and anything left over stays on the card.
        </p>
        {canceled && (
          <p className="text-[13px] mt-4 px-3.5 py-2.5 rounded-lg border" style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--ink-soft)" }}>
            The payment was cancelled and nothing was charged. You can try again below.
          </p>
        )}
        <GiftCardForm slug={slug} businessName={business.name} presets={[...GIFT_PRESET_CENTS]} minCents={GIFT_MIN_CENTS} maxCents={GIFT_MAX_CENTS} isDemo={business.isDemo} />
      </main>
    </div>
  );
}
