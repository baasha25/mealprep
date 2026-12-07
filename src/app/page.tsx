import { TierPrice, CurrencyNote } from "@/components/pricing-currency";
import Link from "next/link";
import {
  ArrowRight,
  TrendingDown,
  Upload,
  Star,
  Store,
  ChefHat,
  Wallet,
  BarChart3,
  Truck,
  Check,
  Leaf,
  Sparkles,
  Boxes,
  Monitor,
  Mail,
  CreditCard,
} from "lucide-react";
import { SiteNav } from "@/components/marketing/site-nav";
import type { Metadata } from "next";
import { Faq } from "@/components/marketing/faq";
import { FAQ_ITEMS } from "@/components/marketing/faq-items";
import { FOUNDER, FOUNDER_READY } from "@/lib/founder";

// Static marketing page — prerendered and served from the CDN for an instant
// first load. A signed-in owner is bounced to /dashboard by middleware (so this
// page never needs to run auth or render on demand).

const SITE = process.env.NEXT_PUBLIC_APP_URL || "https://prepflow.ca";
const TITLE = "PrepFlow | Meal Prep Software for Independent Kitchens";
const DESCRIPTION =
  "All-in-one platform for independent meal-prep businesses — storefront, subscriptions, payments, and kitchen operations.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: { title: TITLE, description: DESCRIPTION, url: "/", siteName: "PrepFlow", type: "website", locale: "en_CA" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

// What search engines and AI assistants read about the company, the product and
// its prices, and the FAQ. Prices mirror the plan cards below (CAD).
const JSON_LD = [
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "PrepFlow",
    url: SITE,
    logo: `${SITE}/brand/prepflow-logo.png`,
    description: DESCRIPTION,
    areaServed: "CA",
    contactPoint: { "@type": "ContactPoint", contactType: "customer support", email: "support@prepflow.ca", availableLanguage: "English" },
  },
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "PrepFlow",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: SITE,
    description: DESCRIPTION,
    offers: [
      { "@type": "Offer", name: "Starter", price: "79.00", priceCurrency: "CAD", description: "Up to 150 orders a month, 1.5% platform fee on card orders" },
      { "@type": "Offer", name: "Growth", price: "199.00", priceCurrency: "CAD", description: "Unlimited orders, 1.25% platform fee on card orders" },
      { "@type": "Offer", name: "Pro", price: "349.00", priceCurrency: "CAD", description: "Unlimited orders, 1.0% platform fee on card orders" },
    ],
  },
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ_ITEMS.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

export default function Home() {
  return (
    <div style={{ background: "var(--paper)" }}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD).replace(/</g, "\\u003c") }} />
      <SiteNav />
      <Hero />
      <Logos />
      <HowItWorks />
      <AfterCutoff />
      <Features />
      <Platform />
      <Pricing />
      <FounderNote />
      <section id="faq" className="max-w-6xl mx-auto px-6 py-20 md:py-28">
        <SectionKicker>FAQ</SectionKicker>
        <SectionTitle>Questions, answered</SectionTitle>
        <div className="mt-12">
          <Faq />
        </div>
      </section>
      <CtaBand />
      <Footer />
    </div>
  );
}

/* ------------------------------ primitives ------------------------------ */

function SectionKicker({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[11px] font-semibold tracking-[0.16em] uppercase mb-3 text-center" style={{ color: "var(--clay)" }}>
      {children}
    </div>
  );
}
function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="disp text-[32px] md:text-[40px] leading-[1.1] font-medium text-center max-w-2xl mx-auto" style={{ color: "var(--ink)" }}>
      {children}
    </h2>
  );
}

/* --------------------------------- hero --------------------------------- */

function Hero() {
  return (
    <section className="relative overflow-hidden">
      <div
        className="absolute inset-0 -z-10"
        style={{ background: "radial-gradient(1100px 500px at 70% -10%, color-mix(in srgb, var(--pine) 12%, transparent), transparent 60%)" }}
      />
      <div className="max-w-6xl mx-auto px-6 pt-16 md:pt-24 pb-16 grid lg:grid-cols-[1.05fr_1fr] gap-12 items-center">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full mb-6 text-[12.5px] font-medium" style={{ background: "var(--surface)", border: "1px solid var(--line)", color: "var(--ink-soft)" }}>
            <Sparkles size={14} style={{ color: "var(--clay)" }} /> For independent meal-prep kitchens
          </div>
          <h1 className="disp text-[42px] md:text-[58px] leading-[1.03] font-medium" style={{ color: "var(--ink)" }}>
            Run your meal-prep business in one place.
          </h1>
          <p className="mt-5 text-[16px] md:text-[17px] leading-relaxed max-w-xl" style={{ color: "var(--ink-soft)" }}>
            Storefront, subscriptions, payments, kitchen ops, delivery, and marketing —
            without the duct tape. Built to protect your margins and make switching painless.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/sign-up" className="inline-flex items-center gap-2 px-5 py-3 rounded-xl text-[14.5px] font-medium" style={{ background: "var(--pine)", color: "#f4f2ec" }}>
              Start free <ArrowRight size={17} />
            </Link>
            <a href="https://calendar.google.com/calendar/appointments/schedules/AcZssZ2IVtsCgKAaDwClQGL0ObL7F-2ZsvKvUaQ1jN7_yXGd5dVaRFm2SS6Gnq3iQkYzuhYBoOzbckrw" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 px-5 py-3 rounded-xl text-[14.5px] font-medium border" style={{ borderColor: "var(--line)", color: "var(--ink)", background: "var(--surface)" }}>
              Book a demo
            </a>
          </div>
          <div className="mt-6 flex items-center gap-5 text-[12.5px] flex-wrap" style={{ color: "var(--muted)" }}>
            <span className="flex items-center gap-1.5"><Check size={14} style={{ color: "var(--pine)" }} /> 30-day free trial</span>
            <span className="flex items-center gap-1.5"><Check size={14} style={{ color: "var(--pine)" }} /> No card required</span>
            <span className="flex items-center gap-1.5"><Check size={14} style={{ color: "var(--pine)" }} /> Import in an afternoon</span>
          </div>
        </div>
        <HeroMock />
      </div>
    </section>
  );
}

// Stylized product mock — echoes the real margin/waste dashboard (the flagship feature).
function HeroMock() {
  return (
    <div className="relative">
      <div className="rounded-2xl border p-5 shadow-xl" style={{ borderColor: "var(--line)", background: "var(--surface)", boxShadow: "0 30px 60px -20px rgba(31,30,26,.25)" }}>
        <div className="flex items-center gap-2 mb-4">
          <span className="w-2.5 h-2.5 rounded-full" style={{ background: "#e3b7a8" }} />
          <span className="w-2.5 h-2.5 rounded-full" style={{ background: "#e8dcb0" }} />
          <span className="w-2.5 h-2.5 rounded-full" style={{ background: "#bcd0bd" }} />
          <span className="ml-2 text-[12px] font-medium" style={{ color: "var(--muted)" }}>Purchasing · true cost</span>
        </div>
        <div className="grid grid-cols-3 gap-2.5 mb-4">
          {[["AP purchase", "$154.28", "var(--ink)"], ["Trim & yield", "$18.96", "var(--clay)"], ["Usable yield", "87.7%", "var(--ink)"]].map(([l, v, c]) => (
            <div key={l} className="rounded-lg p-3" style={{ background: "var(--paper)", border: "1px solid var(--line)" }}>
              <div className="text-[10px]" style={{ color: "var(--muted)" }}>{l}</div>
              <div className="disp text-[18px] font-medium mt-1" style={{ color: c as string }}>{v}</div>
            </div>
          ))}
        </div>
        <div className="space-y-2.5">
          {[["Sirloin steak", 1.0, "$7.10"], ["Asparagus", 0.68, "$4.85"], ["Shrimp", 0.61, "$4.30"], ["Broccoli", 0.38, "$2.71"]].map(([name, w, amt]) => (
            <div key={name as string}>
              <div className="flex justify-between text-[11.5px] mb-1">
                <span style={{ color: "var(--ink)" }}>{name}</span>
                <span style={{ color: "var(--clay)" }}>{amt}</span>
              </div>
              <div className="h-2 rounded-full" style={{ background: "var(--sand)" }}>
                <div className="h-2 rounded-full" style={{ width: `${(w as number) * 100}%`, background: "var(--clay)" }} />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="absolute -bottom-5 -left-5 rounded-xl border p-3.5 shadow-lg hidden sm:block" style={{ borderColor: "var(--line)", background: "var(--surface)", boxShadow: "0 16px 30px -12px rgba(31,30,26,.22)" }}>
        <div className="flex items-center gap-2.5">
          <div className="grid place-items-center w-9 h-9 rounded-lg" style={{ background: "color-mix(in srgb, var(--pine) 12%, transparent)" }}>
            <TrendingDown size={17} style={{ color: "var(--pine)" }} />
          </div>
          <div>
            <div className="text-[12.5px] font-semibold" style={{ color: "var(--ink)" }}>+14.0% true cost</div>
            <div className="text-[11px]" style={{ color: "var(--muted)" }}>vs. invoice price</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Logos() {
  return (
    <section className="border-y" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
      <div className="max-w-6xl mx-auto px-6 py-8 flex flex-wrap items-center justify-center gap-x-10 gap-y-3">
        <span className="text-[12px]" style={{ color: "var(--muted)" }}>One platform for the whole kitchen, however you sell</span>
        {["Solo meal-prep", "Fitness & macro", "Family meal plans", "Corporate catering", "Multi-day delivery"].map((n) => (
          <span key={n} className="disp text-[16px] font-medium" style={{ color: "var(--ink-soft)", opacity: 0.75 }}>{n}</span>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------ how it works ---------------------------- */

function HowItWorks() {
  const steps = [
    ["Your next cutoff, on PrepFlow", "Bring your menu, customers, and active subscriptions across from a spreadsheet. Import in an afternoon and take your next weekly cutoff here, not in a group chat.", Upload],
    ["Sell & subscribe", "Open your branded storefront. Diners order, subscribe, and manage their own plans.", Store],
    ["Run the line", "When orders close at your cutoff, the cook counts, shopping list, labels, packing, and routes are already tallied. No Sunday-night spreadsheet.", ChefHat],
  ] as const;
  return (
    <section id="how" className="max-w-6xl mx-auto px-6 py-20 md:py-28">
      <SectionKicker>How it works</SectionKicker>
      <SectionTitle>Live in three steps</SectionTitle>
      <div className="mt-14 grid md:grid-cols-3 gap-6">
        {steps.map(([t, d, Icon], i) => (
          <div key={t} className="relative rounded-2xl border p-6" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
            <div className="absolute top-6 right-6 disp text-[40px] font-medium leading-none" style={{ color: "var(--sand)" }}>{i + 1}</div>
            <div className="grid place-items-center w-11 h-11 rounded-xl mb-4" style={{ background: "color-mix(in srgb, var(--pine) 10%, transparent)", color: "var(--pine)" }}>
              <Icon size={20} />
            </div>
            <h3 className="text-[17px] font-semibold mb-2" style={{ color: "var(--ink)" }}>{t}</h3>
            <p className="text-[14px] leading-relaxed" style={{ color: "var(--ink-soft)" }}>{d}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/* -------------------------------- features ------------------------------ */

function Features() {
  const hero = [
    ["Know your true food cost", "A trim-aware engine that turns purchase prices into the true usable cost of every ingredient — so your quantities, recipe costs, and margins reflect what actually happens in the kitchen.", TrendingDown],
    ["Frictionless migration", "Switching is the part every owner dreads: retyping the menu, losing subscribers in the move. We bring your menu, customers, and subscriptions across from a spreadsheet with you. The import takes an afternoon.", Upload],
    ["Loyalty & referrals", "Turn first-time diners into regulars with built-in points and referral rewards that run themselves.", Star],
  ] as const;
  const rest = [
    ["Storefront & subscriptions", "Branded ordering, weekly & biweekly plans, skip / pause / swap before your cutoff.", Store],
    ["Kitchen OS", "Cook counts by station the moment orders close, plus labels and packing slips for every run.", ChefHat],
    ["Kitchen display", "Station-by-station tickets so the line always knows what's next.", Monitor],
    ["POS terminal", "Ring up walk-in and in-store orders in seconds.", Wallet],
    ["Inventory & purchasing", "Live stock levels and trim-aware shopping lists.", Boxes],
    ["Delivery routes", "Per-zone manifests your drivers can actually follow.", Truck],
    ["Payments via Stripe", "Connect your own account — money lands straight in your bank.", CreditCard],
    ["Marketing", "Email campaigns, coupons, and gift cards built in.", Mail],
    ["Analytics & retention", "Revenue, top meals, and subscriber churn at a glance.", BarChart3],
  ] as const;

  return (
    <section id="features" className="py-20 md:py-28" style={{ background: "var(--surface)", borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)" }}>
      <div className="max-w-6xl mx-auto px-6">
        <SectionKicker>Why PrepFlow</SectionKicker>
        <SectionTitle>Best where it matters most</SectionTitle>
        <p className="text-center text-[15px] mt-4 max-w-xl mx-auto" style={{ color: "var(--ink-soft)" }}>
          We&apos;re unambiguously best at the two things that decide whether your kitchen makes money — and good at everything else.
        </p>

        <div className="mt-14 grid md:grid-cols-3 gap-6">
          {hero.map(([t, d, Icon]) => (
            <div key={t} className="rounded-2xl p-7" style={{ background: "var(--paper)", border: "1px solid var(--line)" }}>
              <div className="grid place-items-center w-12 h-12 rounded-xl mb-5" style={{ background: "var(--pine)", color: "#f4f2ec" }}>
                <Icon size={22} />
              </div>
              <h3 className="text-[18px] font-semibold mb-2" style={{ color: "var(--ink)" }}>{t}</h3>
              <p className="text-[14px] leading-relaxed" style={{ color: "var(--ink-soft)" }}>{d}</p>
            </div>
          ))}
        </div>

        <div className="mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {rest.map(([t, d, Icon]) => (
            <div key={t} className="rounded-xl p-5 flex gap-3.5" style={{ background: "var(--paper)", border: "1px solid var(--line)" }}>
              <div className="grid place-items-center w-9 h-9 rounded-lg shrink-0" style={{ background: "var(--surface)", border: "1px solid var(--line)", color: "var(--pine)" }}>
                <Icon size={17} />
              </div>
              <div>
                <div className="text-[14px] font-semibold" style={{ color: "var(--ink)" }}>{t}</div>
                <p className="text-[12.5px] mt-0.5 leading-snug" style={{ color: "var(--muted)" }}>{d}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Platform() {
  return (
    <section className="max-w-6xl mx-auto px-6 py-20 md:py-24">
      <div className="rounded-3xl px-8 md:px-14 py-12 md:py-16 text-center" style={{ background: "var(--sidebar)" }}>
        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full mb-6 text-[12px] font-medium" style={{ background: "#ffffff12", color: "#ffffffcc" }}>
          <Leaf size={13} /> Replaces your patchwork of tools
        </div>
        <h2 className="disp text-[30px] md:text-[38px] leading-tight font-medium max-w-2xl mx-auto" style={{ color: "#f4f2ec" }}>
          One login instead of six spreadsheets and three logins.
        </h2>
        <p className="mt-4 text-[15px] max-w-xl mx-auto" style={{ color: "#ffffff9a" }}>
          Storefront, POS, kitchen, delivery, marketing, and analytics — designed to work together, priced for independents.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-2.5">
          {["Storefront", "Subscriptions", "Kitchen OS", "Purchasing", "POS", "Routes", "Marketing", "Analytics"].map((t) => (
            <span key={t} className="px-3 py-1.5 rounded-lg text-[12.5px] font-medium" style={{ background: "#ffffff12", color: "#f4f2ec" }}>{t}</span>
          ))}
        </div>
      </div>
    </section>
  );
}

/* -------------------------------- pricing ------------------------------- */

function Pricing() {
  const tiers = [
    {
      name: "Starter",
      priceCents: 7900,
      orders: "Up to 150 orders / mo",
      fee: "1.5% platform fee",
      blurb: "For new & small kitchens finding their feet.",
      highlight: false,
      features: [
        "Branded storefront & meal-plan subscriptions",
        "Kitchen OS: production, labels, packing",
        "Trim-aware purchasing & waste dashboard",
        "One-click migration from your old tool",
        "Loyalty, referrals & email receipts",
      ],
    },
    {
      name: "Growth",
      priceCents: 19900,
      orders: "Unlimited orders",
      fee: "1.25% platform fee",
      blurb: "For kitchens scaling past the early days.",
      highlight: true,
      features: [
        "Everything in Starter",
        "Advanced analytics & retention reports",
        "Delivery zones & route planning",
        "Email campaigns, coupons & gift cards",
        "Priority support",
      ],
    },
    {
      name: "Pro",
      priceCents: 34900,
      orders: "Unlimited orders",
      fee: "1.0% platform fee",
      blurb: "For high-volume & multi-location kitchens.",
      highlight: false,
      features: [
        "Everything in Growth",
        "Invoice scanning — photo to inventory",
        "Lowest platform fee (1.0%)",
        "Priority onboarding & concierge migration",
        "First access to new features as they ship",
      ],
    },
  ] as const;

  return (
    <section id="pricing" className="max-w-6xl mx-auto px-6 py-20 md:py-28">
      <SectionKicker>Pricing</SectionKicker>
      <SectionTitle>Simple pricing that grows with you</SectionTitle>
      <p className="text-center text-[15px] mt-4 max-w-xl mx-auto" style={{ color: "var(--ink-soft)" }}>
        Flat monthly plans. Connect your own Stripe account — payments land straight in your bank.
        A small platform fee that shrinks as you grow, and card processing passed through at cost.
      </p>

      <div className="mt-14 grid md:grid-cols-3 gap-6 items-start">
        {tiers.map((t) => (
          <div
            key={t.name}
            className="rounded-2xl p-7 relative"
            style={{
              background: t.highlight ? "var(--pine)" : "var(--surface)",
              border: `1px solid ${t.highlight ? "var(--pine)" : "var(--line)"}`,
              boxShadow: t.highlight ? "0 24px 50px -20px rgba(47,69,54,.5)" : "none",
            }}
          >
            {t.highlight && (
              <span className="absolute top-5 right-5 px-2.5 py-1 rounded-full text-[10.5px] font-semibold uppercase tracking-wide" style={{ background: "#ffffff22", color: "#f4f2ec" }}>
                Most popular
              </span>
            )}
            <div className="text-[15px] font-semibold mb-1" style={{ color: t.highlight ? "#f4f2ec" : "var(--ink)" }}>{t.name}</div>
            <div className="text-[12.5px] mb-4" style={{ color: t.highlight ? "#ffffffb0" : "var(--muted)" }}>{t.blurb}</div>
            <div className="flex items-end gap-1 mb-1">
              <TierPrice cents={t.priceCents} className="disp text-[40px] font-medium leading-none" style={{ color: t.highlight ? "#f4f2ec" : "var(--ink)" }} />
              <span className="text-[13px] mb-1" style={{ color: t.highlight ? "#ffffffb0" : "var(--muted)" }}>/ month</span>
            </div>
            <div className="text-[12.5px] mb-5" style={{ color: t.highlight ? "#ffffffcc" : "var(--ink-soft)" }}>
              {t.orders} · {t.fee}
            </div>
            <Link
              href="/sign-up"
              className="flex items-center justify-center gap-2 w-full px-4 py-2.5 rounded-xl text-[14px] font-medium mb-6"
              style={t.highlight ? { background: "#f4f2ec", color: "var(--pine)" } : { background: "var(--pine)", color: "#f4f2ec" }}
            >
              Start free <ArrowRight size={16} />
            </Link>
            <div className="space-y-2.5">
              {t.features.map((f) => (
                <div key={f} className="flex items-start gap-2.5">
                  <Check size={16} className="mt-0.5 shrink-0" style={{ color: t.highlight ? "#bcd0bd" : "var(--pine)" }} />
                  <span className="text-[13px] leading-snug" style={{ color: t.highlight ? "#ffffffdd" : "var(--ink-soft)" }}>{f}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-8 max-w-3xl mx-auto rounded-2xl border px-6 py-5 text-center" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
        <p className="text-[14.5px] leading-relaxed" style={{ color: "var(--ink)" }}>
          A kitchen buying $2,000 of protein and produce a week that over-buys by just 5% throws out about $430 a month. Starter is $79.
        </p>
        <p className="text-[12.5px] mt-2" style={{ color: "var(--muted)" }}>
          The platform fee comes out of card orders only. It is never added to what your customer pays, and e-transfer orders carry no fee at all.
        </p>
      </div>

      <PlanTable />

      <p className="text-center text-[12.5px] mt-8" style={{ color: "var(--muted)" }}>
        Annual billing saves about two months. 30-day free trial — no card required. Not right for your kitchen? We refund your subscription within 90 days of your first paid invoice. <CurrencyNote />
      </p>
    </section>
  );
}

/* What each plan includes, side by side. Mirrors the plan cards above. */
function PlanTable() {
  const Y = true, N = false;
  const rows: [string, string | boolean, string | boolean, string | boolean][] = [
    ["Orders a month", "Up to 150", "Unlimited", "Unlimited"],
    ["Platform fee on card orders", "1.5%", "1.25%", "1.0%"],
    ["Fee on e-transfer orders", "None", "None", "None"],
    ["Branded storefront & meal-plan subscriptions", Y, Y, Y],
    ["Kitchen OS: cook counts, labels, packing", Y, Y, Y],
    ["Trim-aware purchasing & waste dashboard", Y, Y, Y],
    ["Migration from your old tool", Y, Y, Y],
    ["Loyalty, referrals & email receipts", Y, Y, Y],
    ["Advanced analytics & retention reports", N, Y, Y],
    ["Delivery zones & route planning", N, Y, Y],
    ["Email campaigns, coupons & gift cards", N, Y, Y],
    ["Priority support", N, Y, Y],
    ["Invoice scanning: photo to inventory", N, N, Y],
    ["Priority onboarding & concierge migration", N, N, Y],
  ];
  const cell = (v: string | boolean) =>
    typeof v === "string" ? (
      <span style={{ color: "var(--ink)" }}>{v}</span>
    ) : v ? (
      <Check size={16} className="inline" style={{ color: "var(--pine)" }} aria-label="Included" />
    ) : (
      <span style={{ color: "var(--muted)" }} aria-label="Not included">–</span>
    );
  return (
    <div className="mt-10 max-w-4xl mx-auto overflow-x-auto">
      <table className="w-full text-[13px]" style={{ borderCollapse: "collapse" }}>
        <caption className="text-[12px] font-semibold uppercase tracking-wide mb-3 text-left" style={{ color: "var(--muted)" }}>Compare plans</caption>
        <thead>
          <tr style={{ borderBottom: "1px solid var(--line)" }}>
            <th className="text-left font-medium py-2.5 pr-3" style={{ color: "var(--muted)" }}>What you get</th>
            {["Starter", "Growth", "Pro"].map((n) => (
              <th key={n} className="text-center font-semibold py-2.5 px-3 w-[18%]" style={{ color: "var(--ink)" }}>{n}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, a, b, c]) => (
            <tr key={label} style={{ borderBottom: "1px solid var(--line)" }}>
              <th scope="row" className="text-left font-normal py-2.5 pr-3" style={{ color: "var(--ink-soft)" }}>{label}</th>
              <td className="text-center py-2.5 px-3">{cell(a)}</td>
              <td className="text-center py-2.5 px-3">{cell(b)}</td>
              <td className="text-center py-2.5 px-3">{cell(c)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* Real screens, so a visitor sees the after-state and not just a list of modules. */
function AfterCutoff() {
  const shots = [
    { src: "/site/cook-counts", w: 1120, h: 880, alt: "PrepFlow production screen: cook counts for the week grouped by station, 14 Vegan Buddha Bowl on the cold station, 25 meals on the grill", title: "Cutoff closes. The cook counts are done.", text: "Every order and every subscriber pick, tallied by station, the moment orders close." },
    { src: "/site/import", w: 1120, h: 880, alt: "PrepFlow import screen with tabs for menu, customers, subscriptions and inventory, and a CSV upload", title: "Moving in is a spreadsheet, not a project.", text: "Menu, customers, subscriptions and stock come across from a CSV. Download the template or paste what you have." },
  ];
  return (
    <section className="max-w-6xl mx-auto px-6 pb-20 md:pb-28">
      <div className="grid md:grid-cols-2 gap-6">
        {shots.map((sh) => (
          <figure key={sh.src} className="rounded-2xl border overflow-hidden" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`${sh.src}.png`}
              srcSet={`${sh.src}-560.png 560w, ${sh.src}.png 1120w`}
              sizes="(min-width: 768px) 560px, 100vw"
              width={sh.w}
              height={sh.h}
              alt={sh.alt}
              loading="lazy"
              className="block w-full h-auto"
              style={{ borderBottom: "1px solid var(--line)" }}
            />
            <figcaption className="p-5">
              <div className="text-[16px] font-semibold" style={{ color: "var(--ink)" }}>{sh.title}</div>
              <p className="text-[13.5px] mt-1 leading-relaxed" style={{ color: "var(--ink-soft)" }}>{sh.text}</p>
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

/* The person behind PrepFlow. Renders nothing until src/lib/founder.ts is filled in with real details. */
function FounderNote() {
  if (!FOUNDER_READY) return null;
  return (
    <section className="py-16" style={{ background: "var(--surface)", borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)" }}>
      <div className="max-w-3xl mx-auto px-6 flex flex-col sm:flex-row gap-6 items-start">
        {FOUNDER.photo && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={FOUNDER.photo} alt={FOUNDER.name} width={96} height={96} loading="lazy" className="w-24 h-24 rounded-full object-cover shrink-0" />
        )}
        <div>
          <div className="text-[11px] font-semibold tracking-[0.16em] uppercase mb-2" style={{ color: "var(--clay)" }}>Why I built this</div>
          {FOUNDER.story.map((para) => (
            <p key={para} className="text-[15px] leading-relaxed mb-3" style={{ color: "var(--ink)" }}>{para}</p>
          ))}
          <div className="text-[13.5px] font-semibold" style={{ color: "var(--ink)" }}>{FOUNDER.name}</div>
          <div className="text-[12px]" style={{ color: "var(--muted)" }}>
            {FOUNDER.role}
            {FOUNDER.linkedin && (
              <>
                {" · "}
                <a href={FOUNDER.linkedin} target="_blank" rel="noopener noreferrer" className="underline">LinkedIn</a>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function CtaBand() {
  return (
    <section className="max-w-6xl mx-auto px-6 py-20 md:py-24">
      <div className="rounded-3xl px-8 md:px-14 py-14 text-center" style={{ background: "linear-gradient(135deg, var(--pine), color-mix(in srgb, var(--pine) 70%, #1b1a16))" }}>
        <h2 className="disp text-[30px] md:text-[40px] leading-tight font-medium" style={{ color: "#f4f2ec" }}>
          Stop losing money you can&apos;t see.
        </h2>
        <p className="mt-4 text-[15px] max-w-lg mx-auto" style={{ color: "#ffffffc0" }}>
          Bring your kitchen onto PrepFlow this week. 30 days free — no card, no contract.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/sign-up" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-[14.5px] font-medium" style={{ background: "#f4f2ec", color: "var(--pine)" }}>
            Start free <ArrowRight size={17} />
          </Link>
          <a href="https://calendar.google.com/calendar/appointments/schedules/AcZssZ2IVtsCgKAaDwClQGL0ObL7F-2ZsvKvUaQ1jN7_yXGd5dVaRFm2SS6Gnq3iQkYzuhYBoOzbckrw" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-[14.5px] font-medium" style={{ border: "1px solid #ffffff40", color: "#f4f2ec" }}>
            Book a demo
          </a>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t" style={{ borderColor: "var(--line)" }}>
      <div className="max-w-6xl mx-auto px-6 py-12 grid sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr] gap-8">
        <div>
          <Link href="/" className="flex items-center gap-2.5 mb-3">
            <div className="grid place-items-center w-8 h-8 rounded-md" style={{ background: "var(--pine)" }}><Leaf size={17} color="#f4f2ec" /></div>
            <span className="disp text-[18px] font-medium" style={{ color: "var(--ink)" }}>PrepFlow</span>
          </Link>
          <p className="text-[13px] max-w-xs" style={{ color: "var(--muted)" }}>The all-in-one platform for independent meal-prep kitchens.</p>
        </div>
        <div>
          <div className="text-[12px] font-semibold uppercase tracking-wide mb-3" style={{ color: "var(--muted)" }}>Product</div>
          <div className="space-y-2 text-[13.5px]" style={{ color: "var(--ink-soft)" }}>
            <a href="#features" className="block">Features</a>
            <a href="#how" className="block">How it works</a>
            <a href="#pricing" className="block">Pricing</a>
          </div>
        </div>
        <div>
          <div className="text-[12px] font-semibold uppercase tracking-wide mb-3" style={{ color: "var(--muted)" }}>Free tools</div>
          <div className="space-y-2 text-[13.5px]" style={{ color: "var(--ink-soft)" }}>
            <Link href="/audit" className="block">Profit Leak Audit</Link>
            <Link href="/calculator" className="block">Recipe Profit Calculator</Link>
          </div>
        </div>
        <div>
          <div className="text-[12px] font-semibold uppercase tracking-wide mb-3" style={{ color: "var(--muted)" }}>Get started</div>
          <div className="space-y-2 text-[13.5px]" style={{ color: "var(--ink-soft)" }}>
            <Link href="/sign-up" className="block">Create account</Link>
            <Link href="/sign-in" className="block">Sign in</Link>
          </div>
        </div>
      </div>
      <div className="border-t" style={{ borderColor: "var(--line)" }}>
        <div className="max-w-6xl mx-auto px-6 py-5 flex items-center justify-between flex-wrap gap-3 text-[12px]" style={{ color: "var(--muted)" }}>
          <span>© 2026 PrepFlow. All rights reserved.</span>
          <span className="flex items-center gap-4">
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
          </span>
        </div>
      </div>
    </footer>
  );
}
