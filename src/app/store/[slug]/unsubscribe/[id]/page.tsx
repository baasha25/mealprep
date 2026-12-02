import Link from "next/link";
import { notFound } from "next/navigation";
import { Leaf, MailX, MailCheck } from "lucide-react";
import { db } from "@/lib/db";
import { getStorefrontBusiness } from "@/lib/storefront";
import { setMarketingPreference } from "../../../unsubscribe-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Email preferences", robots: { index: false, follow: false } };

/** "j•••@example.com" — enough to recognise, not enough to harvest. */
function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!domain) return "your address";
  return `${user.slice(0, 1)}•••@${domain}`;
}

/**
 * The Unsubscribe link in every marketing email lands here. One button stops
 * this kitchen's campaigns, win-back offers and weekly menu; receipts and
 * reminders about an order or plan still arrive.
 */
export default async function UnsubscribePage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const business = await getStorefrontBusiness(slug);
  if (!business) notFound();
  const customer = await db.customer.findFirst({ where: { id, businessId: business.id }, select: { id: true, email: true, marketingOptOut: true } });
  if (!customer) notFound();
  const out = customer.marketingOptOut;

  return (
    <div className="min-h-screen" style={{ background: "var(--paper)", "--pine": business.brandColor ?? "#2f4536" } as React.CSSProperties}>
      <header className="border-b" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center gap-2.5">
          <div className="grid place-items-center w-8 h-8 rounded-md" style={{ background: "var(--pine)" }}>
            <Leaf size={17} color="#f4f2ec" />
          </div>
          <div className="disp text-[18px] font-medium" style={{ color: "var(--ink)" }}>{business.name}</div>
        </div>
      </header>
      <main className="max-w-md mx-auto px-6 py-16 text-center fade">
        <div className="grid place-items-center w-14 h-14 rounded-full mx-auto mb-5" style={{ background: "color-mix(in srgb, var(--pine) 14%, transparent)" }}>
          {out ? <MailX size={24} style={{ color: "var(--pine)" }} /> : <MailCheck size={24} style={{ color: "var(--pine)" }} />}
        </div>
        <h1 className="disp text-[26px] font-medium" style={{ color: "var(--ink)" }}>
          {out ? "You're unsubscribed" : "Email preferences"}
        </h1>
        <p className="text-[14px] mt-2" style={{ color: "var(--ink-soft)" }}>
          {out
            ? `${maskEmail(customer.email)} won't get menus or offers from ${business.name} any more. Receipts and reminders about your own orders still arrive.`
            : `${maskEmail(customer.email)} gets menus and offers from ${business.name}. Stop them here; receipts and reminders about your own orders still arrive.`}
        </p>
        <form action={setMarketingPreference} className="mt-6">
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="customerId" value={customer.id} />
          <input type="hidden" name="optOut" value={out ? "0" : "1"} />
          <button
            type="submit"
            className="px-5 py-2.5 rounded-lg text-[14px] font-medium"
            style={out ? { border: "1px solid var(--line)", color: "var(--ink)", background: "var(--surface)" } : { background: "var(--pine)", color: "#f4f2ec" }}
          >
            {out ? "Subscribe again" : "Unsubscribe"}
          </button>
        </form>
        <Link href={`/store/${slug}`} className="inline-block mt-5 text-[13px] underline" style={{ color: "var(--muted)" }}>
          Back to {business.name}
        </Link>
      </main>
    </div>
  );
}
