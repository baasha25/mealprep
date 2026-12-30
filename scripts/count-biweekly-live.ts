import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { subscriptionCharge } from "../src/lib/subscription-orders";

// READ-ONLY count of "Every 2 weeks" plan subscribers, per kitchen.
//
// Until a169498 (2026-12-29) an every-2-weeks subscriber was charged two weeks
// of meals and two delivery fees per payment for one box. The code fix covers
// new sign-ups; Stripe keeps the old price on subscriptions made before it.
// This lists who that is, so the owner can decide about re-pricing and refunds.
//
// It changes nothing: every query runs inside one transaction that is set
// READ ONLY first, so the database itself refuses any write. It prints no
// customer names, emails or addresses, and never prints the connection string.
//
// Run it with scripts/count-biweekly-live.sh (asks for the connection string).

const FIX_AT = new Date("2026-12-30T03:32:00Z"); // a169498 went live, 2026-12-29 22:32 Eastern
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "—");

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), log: ["error"] });

  try {
    await db.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");

        const subs = await tx.subscription.findMany({
          where: { frequency: "biweekly" },
          orderBy: [{ businessId: "asc" }, { createdAt: "asc" }],
          select: {
            id: true,
            businessId: true,
            status: true,
            createdAt: true,
            nextDeliveryDate: true,
            deliveryFeeCents: true,
            stripeSubscriptionId: true,
            plan: { select: { name: true, mealsPerWeek: true, perMealPriceCents: true } },
          },
        });
        const weekly = await tx.subscription.count({ where: { frequency: "weekly" } });
        console.log(`\nSubscriptions in the database: ${weekly} weekly, ${subs.length} every 2 weeks.\n`);
        if (subs.length === 0) {
          console.log("No every-2-weeks subscribers. Nobody was double charged; nothing to re-price or refund.\n");
          return;
        }

        const businesses = await tx.business.findMany({
          where: { id: { in: [...new Set(subs.map((s) => s.businessId))] } },
          select: { id: true, name: true, slug: true, isDemo: true, stripeAccountId: true, stripeChargesEnabled: true },
        });
        const bizById = new Map(businesses.map((b) => [b.id, b]));

        // Boxes actually made for each of these subscribers (orders that went ahead).
        const boxes = await tx.order.groupBy({
          by: ["subscriptionId"],
          where: { subscriptionId: { in: subs.map((s) => s.id) }, status: { notIn: ["canceled", "refunded"] } },
          _count: { _all: true },
          _sum: { totalCents: true },
        });
        const boxesBySub = new Map(boxes.map((b) => [b.subscriptionId, b]));

        let affectedActive = 0;
        let affectedEnded = 0;
        for (const b of businesses) {
          const rows = subs.filter((s) => s.businessId === b.id);
          const tag = b.isDemo ? " [sales demo kitchen: no real charges]" : !b.stripeAccountId || !b.stripeChargesEnabled ? " [Stripe not connected]" : "";
          console.log(`== ${b.name} (${b.slug ?? "no storefront"})${tag}`);
          for (const s of rows) {
            const box = subscriptionCharge({ mealsPerWeek: s.plan.mealsPerWeek, perMealPriceCents: s.plan.perMealPriceCents, deliveryFeeCents: s.deliveryFeeCents });
            const made = boxesBySub.get(s.id);
            const billed = Boolean(s.stripeSubscriptionId);
            const before = s.createdAt.getTime() < FIX_AT.getTime();
            const affected = billed && before && !b.isDemo;
            if (affected) {
              if (s.status === "canceled") affectedEnded += 1;
              else affectedActive += 1;
            }
            console.log(
              [
                `  sub …${s.id.slice(-6)}`,
                s.status,
                `signed up ${day(s.createdAt)}`,
                `${s.plan.name} (${s.plan.mealsPerWeek} meals)`,
                `one box ${money(box.totalCents)}`,
                billed ? (before ? `Stripe was set to ${money(box.totalCents * 2)} per payment at today's plan price` : "signed up after the fix: correct price") : "not billed through Stripe (imported or demo)",
                `boxes made ${made?._count._all ?? 0} (orders total ${money(made?._sum.totalCents ?? 0)})`,
                `next delivery ${day(s.nextDeliveryDate)}`,
              ].join(" · "),
            );
          }
          console.log("");
        }

        console.log("Summary");
        console.log(`  Still being charged double (active or paused, billed through Stripe, signed up before the fix): ${affectedActive}`);
        console.log(`  Cancelled, but were charged double while they were subscribed: ${affectedEnded}`);
        console.log("  The exact amount each one paid is in Stripe, not in this database: this list says who, not how much.\n");
      },
      { timeout: 60_000, maxWait: 20_000 },
    );
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  // Never echo the error object whole: a connection error can carry the address.
  console.error("Could not read the database:", err instanceof Error ? err.message.replace(/postgres(ql)?:\/\/\S+/gi, "[connection string hidden]") : "unknown error");
  process.exit(1);
});
