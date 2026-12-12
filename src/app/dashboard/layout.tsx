import Link from "next/link";
import { Eye, AlertTriangle, ArrowUpCircle, Clock, Sparkles } from "lucide-react";
import { requireBusiness } from "@/lib/auth";
import { exitDemo } from "../demo/[rep]/enter/actions";
import { orderLimitStatus } from "@/lib/usage";
import { TIERS, effectiveTier, type TierKey } from "@/lib/tiers";
import { trialStatus } from "@/lib/trial";
import { kitchenAccess, KITCHEN_BILLING_ENABLED, type BillingStatus } from "@/lib/kitchen-billing";
import { Lock } from "lucide-react";
import { DashboardSidebar } from "@/components/dashboard-sidebar";
import { hiddenNavFor, toVertical } from "@/lib/verticals";
import { db } from "@/lib/db";
import { sidebarUrgentCount } from "@/lib/alerts-data";
import { cldLogo } from "@/lib/cloudinary";
import { exitStaffPreview } from "./staff/actions";

// The dashboard is authenticated, per-tenant, live data — render on request,
// never prerender at build (the build has no database). Applies to all /dashboard/* routes.
export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { business, role } = await requireBusiness();
  // A throwaway sales-demo tenant: swap all billing/trial/cap chrome for a single
  // "you're in a demo" bar so the app looks clean while a rep shows it off.
  const isDemo = business.isDemo;

  // One query for the whole shell: order usage (also powers the sidebar footer
  // and cap banner). The old cosmetic "N menu items · N orders" counts were two
  // extra DB round-trips on every dashboard page — dropped.
  const usage = await orderLimitStatus({ id: business.id, tier: effectiveTier({ tier: business.tier as TierKey, trialEndsAt: business.trialEndsAt }) });
  const showCap = role === "owner" && (usage.atLimit || usage.nearLimit) && !isDemo;
  // Sidebar dot: is anything URGENT right now (meals losing money, failed
  // subscriber cards)? One light query for owners only; the dashboard page
  // computes the full list.
  let urgent = 0;
  if (role === "owner") {
    try {
      urgent = await sidebarUrgentCount(business.id); // cached 5 min per kitchen
    } catch { urgent = 0; }
  }
  // What the vertical hides from the sidebar until the feature is on. One light
  // query (settings flags + whether any plan exists), cheap next to the page itself.
  const vertical = toVertical(business.vertical);
  const [navSettings, planCount] = await Promise.all([
    db.businessSettings.findUnique({ where: { businessId: business.id }, select: { cateringEnabled: true, subscriptionsOnly: true } }),
    db.plan.count({ where: { businessId: business.id } }),
  ]);
  const hiddenHrefs = hiddenNavFor(vertical, { cateringEnabled: navSettings?.cateringEnabled ?? false, hasPlans: planCount > 0, subscriptionsOnly: navSettings?.subscriptionsOnly ?? false });
  const planLabel = TIERS[usage.tier].name;
  // Free-trial countdown (owner-only, informational — no lockout until billing).
  const trial = trialStatus(business.trialEndsAt);
  const access = kitchenAccess({
    trialEndsAt: business.trialEndsAt,
    billingStatus: business.billingStatus as BillingStatus,
    billingComped: business.billingComped,
    billingSubscriptionId: business.billingSubscriptionId,
  });
  // The lock only bites once billing is switched on (otherwise there's no way
  // to pay). Until then the trial is purely informational.
  const locked = access.locked && KITCHEN_BILLING_ENABLED;
  const showLock = role === "owner" && locked && !isDemo;
  const showTrial = role === "owner" && trial.active && !locked && !isDemo;
  // Staff never see plan/order metrics — give them a neutral footer line.
  const sidebarStats =
    role !== "owner"
      ? "Staff access · kitchen & fulfillment"
      : usage.limit === null
        ? `${planLabel} plan · ${usage.used} orders this month`
        : `${planLabel} · ${usage.used}/${usage.limit} orders this month`;

  return (
    // Inject the per-business brand color so --pine cascades through the dashboard.
    <div
      className="w-full min-h-screen flex"
      style={
        {
          background: "var(--paper)",
          "--pine": business.brandColor,
        } as React.CSSProperties
      }
    >
      <DashboardSidebar
        businessName={business.name}
        logoUrl={business.logoUrl ? (cldLogo(business.logoUrl, { h: 28 }) ?? business.logoUrl) : null}
        stats={sidebarStats}
        role={role}
        authEnabled={Boolean(process.env.CLERK_SECRET_KEY)}
        urgent={urgent}
        hiddenHrefs={hiddenHrefs}
      />
      <main className="flex-1 min-w-0">
        {isDemo && (
          <div
            className="no-print flex items-center gap-3 px-6 py-2.5 text-[13px] flex-wrap"
            style={{ background: "var(--pine)", color: "#f4f2ec" }}
          >
            <span className="flex items-center gap-1.5 font-medium">
              <Sparkles size={14} /> You&apos;re in a live demo.
            </span>
            <span style={{ color: "#ffffffcc" }}>
              This is a sandbox kitchen — add anything you like, nothing here is saved or charged.
            </span>
            <div className="ml-auto flex items-center gap-2">
              {business.slug && (
                <a href={`/store/${business.slug}`} target="_blank" rel="noreferrer" className="px-3 py-1 rounded-md text-[12.5px] font-medium" style={{ background: "#ffffff1a", color: "#f4f2ec" }}>
                  Order as a customer ↗
                </a>
              )}
              <form action={exitDemo}>
                <button
                  type="submit"
                  className="px-3 py-1 rounded-md text-[12.5px] font-medium"
                  style={{ background: "#ffffff1a", color: "#f4f2ec" }}
                >
                  Exit demo
                </button>
              </form>
              <Link
                href="/sign-up?utm_source=demo&utm_medium=sales"
                className="flex items-center gap-1.5 px-3 py-1 rounded-md text-[12.5px] font-medium"
                style={{ background: "#f4f2ec", color: "var(--pine)" }}
              >
                <ArrowUpCircle size={14} /> Claim your kitchen
              </Link>
            </div>
          </div>
        )}
        {/* Owner "preview as staff" is a dev-only affordance (cookie-based).
            With real auth, staff are actually staff — no preview banner. */}
        {role === "staff" && !process.env.CLERK_SECRET_KEY && (
          <div
            className="no-print flex items-center gap-3 px-6 py-2.5 text-[13px] flex-wrap"
            style={{ background: "var(--sidebar)", color: "#f4f2ec" }}
          >
            <span className="flex items-center gap-1.5 font-medium">
              <Eye size={14} style={{ color: "var(--clay)" }} /> Staff view
            </span>
            <span style={{ color: "#ffffff9a" }}>
              You&apos;re previewing what a staff member sees — money, customers, and settings are hidden.
            </span>
            <form action={exitStaffPreview} className="ml-auto">
              <button type="submit" className="px-3 py-1 rounded-md text-[12.5px] font-medium" style={{ background: "#ffffff1a", color: "#f4f2ec" }}>
                Exit staff view
              </button>
            </form>
          </div>
        )}
        {business.takenDownAt && !isDemo && (
          <div className="no-print flex items-center gap-3 px-6 py-2.5 text-[13px] flex-wrap" style={{ background: "var(--ink)", color: "#fff" }}>
            <span className="font-medium">This kitchen&rsquo;s storefront is offline.</span>
            <span style={{ color: "#ffffffcc" }}>Customers can&rsquo;t see it or order. Nothing was deleted. Contact PrepFlow to put it back online.</span>
          </div>
        )}
        {showLock && (
          <div
            className="no-print flex items-center gap-3 px-6 py-2.5 text-[13px] flex-wrap"
            style={{ background: "var(--clay)", color: "#fff" }}
          >
            <span className="flex items-center gap-1.5 font-medium">
              <Lock size={14} /> Your free trial has ended.
            </span>
            <span style={{ color: "#ffffffcc" }}>
              Your storefront and existing orders are still live — pick a plan to make changes again.
            </span>
            <Link
              href="/dashboard/billing"
              className="ml-auto flex items-center gap-1.5 px-3 py-1 rounded-md text-[12.5px] font-medium"
              style={{ background: "#ffffff26", color: "#f4f2ec" }}
            >
              <ArrowUpCircle size={14} /> Reactivate
            </Link>
          </div>
        )}
        {showTrial && (
          <div
            className="no-print flex items-center gap-3 px-6 py-2.5 text-[13px] flex-wrap"
            style={{
              background: trial.nudge ? "var(--sand)" : "color-mix(in srgb, var(--pine) 8%, transparent)",
              color: "var(--ink)",
            }}
          >
            <span className="flex items-center gap-1.5 font-medium">
              <Clock size={14} style={{ color: trial.nudge ? "var(--clay)" : "var(--pine)" }} />
              {trial.daysLeft === 1 ? "1 day left in your free trial" : `${trial.daysLeft} days left in your free trial`}
            </span>
            <span style={{ color: "var(--muted)" }}>
              {trial.nudge
                ? `Pick your plan before it ends to keep ${business.name} running without a break.`
                : `Every feature unlocked — you're on full Pro-level access for your 30-day free trial.`}
            </span>
            <Link
              href="/dashboard/billing"
              className="ml-auto flex items-center gap-1.5 px-3 py-1 rounded-md text-[12.5px] font-medium"
              style={{ background: "var(--pine)", color: "#f4f2ec" }}
            >
              See plans
            </Link>
          </div>
        )}
        {showCap && (
          <div
            className="no-print flex items-center gap-3 px-6 py-2.5 text-[13px] flex-wrap"
            style={{
              background: usage.atLimit ? "var(--clay)" : "var(--sand)",
              color: usage.atLimit ? "#fff" : "var(--ink)",
            }}
          >
            <span className="flex items-center gap-1.5 font-medium">
              <AlertTriangle size={14} />
              {usage.atLimit
                ? `You've reached your ${usage.tier} plan limit of ${usage.limit} orders this month.`
                : `You've used ${usage.used} of ${usage.limit} orders this month.`}
            </span>
            <span style={{ color: usage.atLimit ? "#ffffffcc" : "var(--muted)" }}>
              {usage.atLimit
                ? "New orders are paused until you upgrade."
                : "Upgrade for unlimited orders before you hit the cap."}
            </span>
            <Link
              href="/dashboard/billing"
              className="ml-auto flex items-center gap-1.5 px-3 py-1 rounded-md text-[12.5px] font-medium"
              style={{
                background: usage.atLimit ? "#ffffff26" : "var(--pine)",
                color: "#f4f2ec",
              }}
            >
              <ArrowUpCircle size={14} /> Upgrade plan
            </Link>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
