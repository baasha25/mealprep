import { requireOwner } from "@/lib/auth";
import { db } from "@/lib/db";
import { Page, Head } from "@/components/ui";
import { PlansManager, type PlanRow } from "./plans-manager";
import { planListPerMealCents } from "@/lib/discounts";

export const dynamic = "force-dynamic";

export default async function PlansPage() {
  const { business } = await requireOwner();
  const [plans, settings] = await Promise.all([
    db.plan.findMany({
      where: { businessId: business.id },
      orderBy: { mealsPerWeek: "asc" },
      include: { _count: { select: { subscriptions: true } } },
    }),
    db.businessSettings.findUnique({ where: { businessId: business.id }, select: { planDiscountBps: true } }),
  ]);

  const rows: PlanRow[] = plans.map((p) => ({
    id: p.id,
    name: p.name,
    mealsPerWeek: p.mealsPerWeek,
    perMealPriceCents: p.perMealPriceCents,
    listPerMealPriceCents: planListPerMealCents(p),
    active: p.active,
    subscriberCount: p._count.subscriptions,
  }));

  return (
    <Page>
      <Head
        kicker="Selling"
        title="Meal Plans"
        sub="Name and price the subscription plans customers can choose on your storefront."
      />
      <PlansManager plans={rows} planDiscountBps={settings?.planDiscountBps ?? 0} />
    </Page>
  );
}
