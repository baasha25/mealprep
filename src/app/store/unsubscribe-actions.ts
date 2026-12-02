"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { getStorefrontBusiness } from "@/lib/storefront";
import { rateLimit, clientIp } from "@/lib/ratelimit";

/** A customer stops (or restarts) a kitchen's marketing email from the link in its footer. */
export async function setMarketingPreference(formData: FormData): Promise<void> {
  const slug = String(formData.get("slug") ?? "");
  const customerId = String(formData.get("customerId") ?? "");
  const optOut = formData.get("optOut") === "1";
  if (!slug || !customerId) return;
  if (!(await rateLimit("unsubscribe", await clientIp(), 30, "10 m")).ok) return;
  const business = await getStorefrontBusiness(slug);
  if (!business) return;
  // Tenant guard: the customer must belong to this kitchen.
  await db.customer.updateMany({ where: { id: customerId, businessId: business.id }, data: { marketingOptOut: optOut } });
  revalidatePath(`/store/${slug}/unsubscribe/${customerId}`);
}
