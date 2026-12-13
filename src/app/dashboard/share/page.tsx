import { headers } from "next/headers";
import { requireBusiness } from "@/lib/auth";
import { Page, Head } from "@/components/ui";
import { ShareLinks, type ShareLink } from "./share-links";
import { parseDomainMap, activeStorefrontOrigin, storefrontUrls } from "@/lib/custom-domains";
import { kitchenListed } from "@/lib/storefront-visibility";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function SharePage() {
  const { business } = await requireBusiness();

  // Build absolute URLs from the current host so the links work in any environment.
  const h = await headers();
  const host = h.get("host") ?? "mealprepsoftware.netlify.app";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const base = `${proto}://${host}`;
  const slug = business.slug ?? "";

  // Once a kitchen's own domain is live (Settings → Brand + concierge activation),
  // every link and button here points at order.theirbrand.com instead of /store/<slug>.
  const customOrigin = activeStorefrontOrigin(business.customDomain, slug, parseDomainMap(process.env.CUSTOM_DOMAINS));
  const urls = storefrontUrls(base, slug, customOrigin);
  const domainStatus: "active" | "pending" | null = customOrigin ? "active" : business.customDomain ? "pending" : null;

  // A storefront that can't take an order yet is kept out of search engines.
  const payment = await db.businessSettings.findUnique({ where: { businessId: business.id }, select: { etransferEnabled: true, etransferEmail: true, etransferNote: true, etransferHoldHours: true } });
  const listed = kitchenListed({ ...business, settings: payment });

  const links: ShareLink[] = [
    {
      key: "order",
      label: "Order / Storefront",
      description: "Your menu and checkout. The main link to share for taking orders.",
      url: urls.order,
      buttonText: "Order Now",
    },
    {
      key: "signin",
      label: "Customer login & account",
      description: "Returning customers sign in to manage their subscription and loyalty.",
      url: urls.account,
      buttonText: "My Account",
    },
    {
      key: "signup",
      label: "Customer sign-up",
      description: "New customers create an account (opens straight to sign-up).",
      url: urls.signup,
      buttonText: "Sign Up",
    },
  ];

  return (
    <Page>
      <Head
        kicker="Grow"
        title="Share links"
        sub="Copy these onto your own website or socials — no separate customer site to build."
      />
      {slug && !listed && !business.isDemo && (
        <div className="rounded-xl border px-4 py-3 mb-4 text-[13px]" style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--ink)" }}>
          <strong>Your storefront isn&rsquo;t on Google yet.</strong> The links below work for anyone you send them to, but search engines are told to skip your store until customers can pay. Connect your bank in Payouts, or switch on Pay by e-transfer in Settings, and it lists itself.
        </div>
      )}
      {slug ? (
        <ShareLinks
          links={links}
          brandColor={business.brandColor}
          domainStatus={domainStatus}
          customDomain={business.customDomain}
          sitemapUrl={urls.sitemap}
        />
      ) : (
        <p className="text-[14px]" style={{ color: "var(--muted)" }}>
          Your storefront link isn&apos;t ready yet. Finish setup in Settings and it&apos;ll appear here.
        </p>
      )}
    </Page>
  );
}
