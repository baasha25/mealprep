// Taking a kitchen down (Admin only, reversible).
//
// For a kitchen that should no longer be public: a prospect's kitchen we built
// for them that they did not go ahead with, or one that has left. Its storefront
// stops existing for the public (every storefront page and action treats it as
// not found, and it leaves the sitemap), and the scheduled jobs stop emailing
// its customers or making its subscriber orders. Nothing is deleted: the menu,
// plans, photos and settings are all still there, and "Put back online" restores
// it exactly as it was.
//
// Not allowed while customers are being billed for a plan: they would keep
// paying with no storefront, no reminders and no orders being made.

/** Pure (tested). */
export function canTakeDown(o: { isDemo: boolean; alreadyDown: boolean; billedSubscribers: number }): { ok: true } | { ok: false; message: string } {
  if (o.isDemo) return { ok: false, message: "Sales sandboxes clean themselves up." };
  if (o.alreadyDown) return { ok: false, message: "This kitchen is already taken down." };
  if (o.billedSubscribers > 0) {
    const n = o.billedSubscribers;
    return { ok: false, message: `${n} subscriber${n === 1 ? " is" : "s are"} being billed for a plan here. Cancel ${n === 1 ? "that plan" : "those plans"} first.` };
  }
  return { ok: true };
}

/** Ids of kitchens that are taken down, for jobs that scan across kitchens by businessId. */
export async function takenDownBusinessIds(): Promise<string[]> {
  const { db } = await import("@/lib/db");
  return (await db.business.findMany({ where: { takenDownAt: { not: null } }, select: { id: true } })).map((b) => b.id);
}
