import Link from "next/link";
import { Leaf, Check, AlertTriangle } from "lucide-react";
import { stripe, STRIPE_ENABLED } from "@/lib/stripe";
import { getStorefrontBusiness } from "@/lib/storefront";
import { confirmOrderPaymentSession } from "@/lib/order-payment-data";
import { formatCents } from "@/lib/money";
import { PushPrompt } from "@/components/push-prompt";

export const dynamic = "force-dynamic";
// Personal pages: never in search results.
export const metadata = { robots: { index: false, follow: false } };

export default async function CheckoutSuccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ session_id?: string }>;
}) {
  const { slug } = await params;
  const { session_id } = await searchParams;
  const business = await getStorefrontBusiness(slug);

  let paid = false;
  let amountCents = 0;
  let code = "";
  let buyerEmail: string | null = null;
  let whenLabel = "You\u2019ll get your meals on the next delivery.";

  if (STRIPE_ENABLED && session_id) {
    try {
      const session = await stripe.checkout.sessions.retrieve(session_id);
      amountCents = session.amount_total ?? 0;
      buyerEmail = session.customer_details?.email ?? session.customer_email ?? null;
      // One shared, idempotent confirmation (the Stripe webhook calls the same
      // function, so an order is confirmed even if this page never loads). It
      // checks the session is paid, for the right amount, for an order of this
      // storefront, and sends the emails only on the first confirmation.
      const done = business ? await confirmOrderPaymentSession(session, business.id) : null;
      if (done) {
        paid = true;
        code = done.orderId.slice(-6);
        if (done.catering) {
          const eventLabel = new Intl.DateTimeFormat("en-US", { timeZone: done.catering.timezone, weekday: "long", month: "long", day: "numeric" }).format(done.catering.eventDate);
          whenLabel = done.catering.settled
            ? `Your catering order is confirmed for ${eventLabel}.`
            : `Your deposit confirms ${eventLabel}. The remaining ${formatCents(done.catering.outstandingCents)} is ${done.catering.dueLabel}; we'll email you a link.`;
        }
      }
    } catch (err) {
      console.error("[checkout:success] could not confirm payment", err);
      paid = false;
    }
  }

  return (
    <div className="min-h-screen" style={{ background: "var(--paper)", "--pine": business?.brandColor ?? "#2f4536" } as React.CSSProperties}>
      <header className="border-b" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center gap-2.5">
          <div className="grid place-items-center w-8 h-8 rounded-md" style={{ background: "var(--pine)" }}>
            <Leaf size={17} color="#f4f2ec" />
          </div>
          <div className="disp text-[18px] font-medium" style={{ color: "var(--ink)" }}>{business?.name ?? "PrepFlow"}</div>
        </div>
      </header>

      <main className="max-w-md mx-auto px-6 py-20 text-center fade">
        {paid ? (
          <>
            <div className="grid place-items-center w-14 h-14 rounded-full mx-auto mb-5" style={{ background: "color-mix(in srgb, var(--pine) 14%, transparent)" }}>
              <Check size={26} style={{ color: "var(--pine)" }} />
            </div>
            <h1 className="disp text-[28px] font-medium" style={{ color: "var(--ink)" }}>Payment received</h1>
            <p className="text-[14px] mt-2" style={{ color: "var(--ink-soft)" }}>
              Thanks! We&apos;ve charged {formatCents(amountCents)} and your order{code ? ` #${code}` : ""} is confirmed. {whenLabel}
            </p>
          </>
        ) : (
          <>
            <div className="grid place-items-center w-14 h-14 rounded-full mx-auto mb-5" style={{ background: "color-mix(in srgb, var(--clay) 12%, transparent)" }}>
              <AlertTriangle size={24} style={{ color: "var(--clay)" }} />
            </div>
            <h1 className="disp text-[24px] font-medium" style={{ color: "var(--ink)" }}>Payment not confirmed</h1>
            <p className="text-[14px] mt-2" style={{ color: "var(--ink-soft)" }}>
              We couldn&apos;t confirm this payment. If you were charged, contact the kitchen — otherwise please try again.
            </p>
          </>
        )}
        <Link href={`/store/${slug}`} className="inline-block mt-7 px-5 py-2.5 rounded-lg text-[14px] font-medium" style={{ background: "var(--pine)", color: "#f4f2ec" }}>
          Back to the store
        </Link>
        {paid && business && <PushPrompt slug={slug} email={buyerEmail} businessName={business.name} enabled={Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) && (business.settings?.notifyPush ?? true)} />}
      </main>
    </div>
  );
}
