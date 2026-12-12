"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireSuperAdmin } from "@/lib/admin";
import { TIERS, type TierKey } from "@/lib/tiers";
import { canRestartTrial, trialEndFrom, TRIAL_EMAIL_STEPS } from "@/lib/trial";
import { canTakeDown } from "@/lib/take-down";
import { canDeleteKitchen, typedNameMatches, kitchenDeleteFacts, deleteKitchenForGood } from "@/lib/delete-kitchen";

/** Change a kitchen's PrepFlow plan tier (and sync its platform fee). Super-admin only. */
export async function setBusinessTier(businessId: string, tier: TierKey): Promise<{ ok: boolean }> {
  await requireSuperAdmin();
  if (!TIERS[tier]) return { ok: false };

  await db.$transaction([
    db.business.update({ where: { id: businessId }, data: { tier } }),
    db.businessSettings.updateMany({
      where: { businessId },
      data: { platformFeeBps: TIERS[tier].platformFeeBps },
    }),
  ]);

  revalidatePath("/admin");
  return { ok: true };
}

/** Toggle complimentary (founding-customer / demo) access for a kitchen. */
export async function setBusinessComped(businessId: string, comped: boolean): Promise<{ ok: boolean }> {
  await requireSuperAdmin();
  await db.business.update({ where: { id: businessId }, data: { billingComped: comped } });
  revalidatePath("/admin");
  revalidatePath(`/admin/${businessId}`);
  return { ok: true };
}

/**
 * Give a kitchen a fresh free trial starting now. For a kitchen set up on a
 * prospect's behalf, whose clock started the day we created it: restart it on
 * the day they take it over. Clears the old trial's reminder records so the new
 * trial sends its own reminders. Super-admin only.
 */
export async function restartTrial(businessId: string): Promise<{ ok: true; endsLabel: string } | { ok: false; message: string }> {
  await requireSuperAdmin();
  const biz = await db.business.findUnique({ where: { id: businessId }, select: { isDemo: true, billingStatus: true, billingSubscriptionId: true } });
  if (!biz) return { ok: false, message: "Kitchen not found." };
  if (!canRestartTrial(biz)) return { ok: false, message: "This kitchen has a subscription, so its trial can't be restarted." };

  const endsAt = trialEndFrom();
  await db.$transaction([
    db.business.update({ where: { id: businessId }, data: { trialEndsAt: endsAt } }),
    db.sentNotification.deleteMany({ where: { targetId: businessId, type: { in: [...TRIAL_EMAIL_STEPS] } } }),
  ]);

  revalidatePath("/admin");
  revalidatePath(`/admin/${businessId}`);
  return { ok: true, endsLabel: endsAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) };
}

/**
 * Take a kitchen down: its storefront goes offline and the scheduled jobs leave
 * it alone. Nothing is deleted (see src/lib/take-down.ts). Refused while any
 * subscriber is being billed for a plan there. Super-admin only.
 */
export async function takeDownKitchen(businessId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  await requireSuperAdmin();
  const biz = await db.business.findUnique({ where: { id: businessId }, select: { isDemo: true, takenDownAt: true } });
  if (!biz) return { ok: false, message: "Kitchen not found." };
  const billedSubscribers = await db.subscription.count({ where: { businessId, status: { in: ["active", "paused"] }, stripeSubscriptionId: { not: null } } });
  const check = canTakeDown({ isDemo: biz.isDemo, alreadyDown: Boolean(biz.takenDownAt), billedSubscribers });
  if (!check.ok) return check;

  await db.business.update({ where: { id: businessId }, data: { takenDownAt: new Date() } });
  revalidatePath("/admin");
  revalidatePath(`/admin/${businessId}`);
  return { ok: true };
}

/** Put a taken-down kitchen back online, exactly as it was. Super-admin only. */
export async function restoreKitchen(businessId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  await requireSuperAdmin();
  const biz = await db.business.findUnique({ where: { id: businessId }, select: { id: true } });
  if (!biz) return { ok: false, message: "Kitchen not found." };
  await db.business.update({ where: { id: businessId }, data: { takenDownAt: null } });
  revalidatePath("/admin");
  revalidatePath(`/admin/${businessId}`);
  return { ok: true };
}

/**
 * Delete a taken-down kitchen and everything in it, for good (see
 * src/lib/delete-kitchen.ts). The kitchen's name must be typed exactly.
 * Refused when it has money records that have to be kept. Super-admin only.
 */
export async function deleteKitchen(businessId: string, typedName: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const admin = await requireSuperAdmin();
  const biz = await db.business.findUnique({ where: { id: businessId }, select: { name: true, slug: true } });
  const facts = biz ? await kitchenDeleteFacts(businessId) : null;
  if (!biz || !facts) return { ok: false, message: "Kitchen not found." };
  const check = canDeleteKitchen(facts);
  if (!check.ok) return check;
  if (!typedNameMatches(typedName, biz.name)) return { ok: false, message: "That doesn't match the kitchen's name." };

  try {
    await deleteKitchenForGood(businessId);
  } catch (err) {
    console.error(`[admin] delete kitchen ${businessId} failed:`, err);
    return { ok: false, message: "Couldn't delete this kitchen. Nothing was removed." };
  }
  console.log(`[admin] kitchen deleted for good: "${biz.name}" (${businessId}, /${biz.slug ?? "-"}) by ${admin}`);
  revalidatePath("/admin");
  return { ok: true };
}
