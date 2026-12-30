import { db } from "@/lib/db";
import { resend, EMAIL_ENABLED as ENABLED, PLATFORM_FROM } from "@/lib/resend-client";
import { senderFor, type Sender } from "@/lib/sender";
import { nounsFor } from "@/lib/nouns";
import { formatCents } from "@/lib/money";
import { cldImage } from "@/lib/cloudinary";
import { ETRANSFER, isAwaitingEtransfer, etransferAmountCents, etransferReference, etransferDeadline } from "@/lib/etransfer";

// Transactional email via Resend. Gated on the key so the app runs without it —
// when disabled we log what would have been sent instead of failing.
export const EMAIL_ENABLED = ENABLED;

// Who a kitchen's mail comes from: its own verified domain, else "<Kitchen> via
// PrepFlow" from PLATFORM_FROM. Replies always go to the kitchen (reply-to).
const FROM = PLATFORM_FROM;
async function resolveSender(businessId?: string): Promise<Sender> {
  if (!businessId) return { from: FROM };
  try {
    const b = await db.business.findUnique({
      where: { id: businessId },
      select: { name: true, emailDomain: true, emailDomainStatus: true, emailFromLocal: true, emailReplyTo: true, users: { where: { role: "owner" }, select: { email: true }, take: 1 } },
    });
    if (!b) return { from: FROM };
    return senderFor({ businessName: b.name, emailDomain: b.emailDomain, emailDomainStatus: b.emailDomainStatus, emailFromLocal: b.emailFromLocal, replyTo: b.emailReplyTo ?? b.users[0]?.email ?? null, fallbackFrom: FROM });
  } catch {
    return { from: FROM };
  }
}
const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "https://mealprepsoftware.netlify.app";

/* ----------------------------- Shared layout ---------------------------- */

const INK = "#1f1e1a";
const SOFT = "#8a887f";
const LINE = "#e7e4db";

/** One branded shell every email reuses: pine header bar, white card, footer. */
function layout(opts: {
  businessName: string;
  brandColor?: string;
  heading: string;
  subheading?: string;
  bodyHtml: string;
  unsubscribeUrl?: string;
}): string {
  const pine = opts.brandColor || "#2f4536";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(opts.businessName)}</title></head><body style="margin:0;background:#f4f2ec;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <div style="background:#ffffff;border:1px solid ${LINE};border-radius:14px;overflow:hidden;">
        <div style="background:${pine};padding:20px 24px;">
          <div style="color:#f4f2ec;font-size:18px;font-weight:600;">${escapeHtml(opts.businessName)}</div>
        </div>
        <div style="padding:24px;">
          <h1 style="margin:0 0 4px;font-size:22px;color:${INK};">${opts.heading}</h1>
          ${opts.subheading ? `<p style="margin:0 0 20px;color:${SOFT};font-size:14px;">${opts.subheading}</p>` : ""}
          ${opts.bodyHtml}
        </div>
      </div>
      ${opts.unsubscribeUrl ? `<p style="text-align:center;color:#8a887f;font-size:11.5px;margin-top:16px;">You're getting this because you ordered from ${escapeHtml(opts.businessName)}. <a href="${opts.unsubscribeUrl}" style="color:#8a887f;text-decoration:underline;">Unsubscribe</a></p>` : ""}
      <p style="text-align:center;color:#b3b0a6;font-size:11px;margin-top:${opts.unsubscribeUrl ? "6" : "16"}px;">Powered by PrepFlow</p>
    </div>
  </body></html>`;
}

/** Send one email through the shared layout. Gated + never throws. */
async function send(opts: {
  to: string | string[];
  subject: string;
  /** The kitchen this mail is from — picks its verified sending domain and reply-to. */
  businessId?: string;
  businessName: string;
  brandColor?: string;
  heading: string;
  subheading?: string;
  bodyHtml: string;
  /** Marketing mail only: shows an Unsubscribe link in the footer and sets List-Unsubscribe. */
  unsubscribeUrl?: string;
}): Promise<void> {
  try {
    if (!opts.to || (Array.isArray(opts.to) && opts.to.length === 0)) return;
    // Never send real email from a demo session. Only demo tenants carry the
    // pf_demo cookie; a real owner never does. (Best-effort: outside a request
    // scope cookies() throws and we proceed normally.)
    try {
      const { cookies } = await import("next/headers");
      if ((await cookies()).get("pf_demo")?.value) {
        console.log(`[email:demo] suppressed "${opts.subject}"`);
        return;
      }
    } catch {
      /* not in a request scope (cron/background) — send as normal */
    }
    const html = layout(opts);
    // Dev/preview: EMAIL_PREVIEW_DIR writes the rendered email to disk instead of
    // sending, so templates can be eyeballed exactly as a customer sees them.
    if (process.env.EMAIL_PREVIEW_DIR && process.env.NODE_ENV !== "production") {
      const { writeFile, mkdir } = await import("node:fs/promises");
      const path = await import("node:path");
      await mkdir(process.env.EMAIL_PREVIEW_DIR, { recursive: true });
      const name = opts.subject.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "email";
      await writeFile(path.join(process.env.EMAIL_PREVIEW_DIR, `${name}.html`), html);
      console.log(`[email:preview] wrote ${name}.html`);
      return;
    }
    if (!resend) {
      console.log(`[email:disabled] would send "${opts.subject}" to ${opts.to}`);
      return;
    }
    const sender = await resolveSender(opts.businessId);
    await resend.emails.send({ from: sender.from, to: opts.to, subject: opts.subject, html, ...(sender.replyTo ? { replyTo: sender.replyTo } : {}), ...(opts.unsubscribeUrl ? { headers: { "List-Unsubscribe": `<${opts.unsubscribeUrl}>` } } : {}) });
  } catch (err) {
    console.error(`[email] send failed ("${opts.subject}"):`, err);
  }
}

/* ------------------------------- Support -------------------------------- */

/**
 * A merchant's help request from the dashboard. Emails the PrepFlow support
 * inbox (SUPPORT_EMAIL) with the message and who sent it, reply-to set to the
 * merchant so we can respond directly. Gated + never throws; returns false only
 * when a configured send actually failed (a disabled/unconfigured env logs and
 * returns true, so the merchant still gets a "we got it" — see the action).
 */
export async function sendSupportRequest(opts: {
  businessId: string;
  businessName: string;
  fromName: string;
  fromEmail: string;
  subject: string;
  message: string;
}): Promise<boolean> {
  const to = process.env.SUPPORT_EMAIL || "";
  const rows = [
    ["From", `${opts.fromName} &lt;${escapeHtml(opts.fromEmail)}&gt;`],
    ["Business", `${escapeHtml(opts.businessName)} (${escapeHtml(opts.businessId)})`],
    ["Subject", escapeHtml(opts.subject)],
  ]
    .map(
      ([k, v]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:${SOFT};font-size:13px;">${k}</td><td style="padding:4px 0;color:${INK};font-size:13px;">${v}</td></tr>`,
    )
    .join("");
  const bodyHtml = `
    <table style="width:100%;margin-bottom:16px;">${rows}</table>
    <div style="white-space:pre-wrap;color:${INK};font-size:14px;line-height:1.5;border-top:1px solid ${LINE};padding-top:16px;">${escapeHtml(opts.message)}</div>`;
  const html = layout({
    businessName: "PrepFlow Support",
    heading: "New support request",
    subheading: `${escapeHtml(opts.businessName)} needs a hand`,
    bodyHtml,
  });

  try {
    if (!resend || !to) {
      console.log(
        `[support] request from ${opts.businessName} <${opts.fromEmail}>: ${opts.subject}\n${opts.message}`,
      );
      return true; // treat as received; owner must set SUPPORT_EMAIL for real delivery
    }
    await resend.emails.send({
      from: FROM,
      to,
      replyTo: opts.fromEmail,
      subject: `[Support] ${opts.businessName}: ${opts.subject}`.slice(0, 180),
      html,
    });
    return true;
  } catch (err) {
    console.error("[support] send failed:", err);
    return false;
  }
}

/* ------------------------- Order-shaped helpers ------------------------- */

type OrderRow = {
  id: string;
  businessId: string;
  type: string;
  fulfillment: string;
  address: string | null;
  deliveryDate: Date | null;
  subtotalCents: number;
  taxCents: number;
  feesCents: number;
  totalCents: number;
  giftRedeemedCents: number;
  firstOrderDiscountCents?: number;
  extrasCount?: number;
  extrasCents?: number;
  status?: string;
  paymentMethod?: string | null;
  createdAt?: Date;
  items: { nameSnapshot: string; qty: number; unitPriceCentsSnapshot: number; addedVia?: string | null }[];
  customer: { name: string; email: string; phone: string | null } | null;
  business: { name: string; slug?: string | null; brandColor: string; settings?: { itemNoun: string; timezone?: string; etransferEmail?: string | null; etransferNote?: string | null; etransferHoldHours?: number } | null };
};

function itemsTable(items: OrderRow["items"]): string {
  const rows = items
    .map(
      (it) => `
      <tr>
        <td style="padding:8px 0;color:${INK};font-size:14px;">${escapeHtml(it.nameSnapshot)} <span style="color:${SOFT};">× ${it.qty}</span></td>
        <td style="padding:8px 0;color:${INK};font-size:14px;text-align:right;">${formatCents(it.unitPriceCentsSnapshot * it.qty)}</td>
      </tr>`,
    )
    .join("");
  return `<table style="width:100%;border-collapse:collapse;border-top:1px solid ${LINE};border-bottom:1px solid ${LINE};margin-bottom:16px;">${rows}</table>`;
}

function totalsTable(o: OrderRow, chargedLabel: string): string {
  const amount = Math.max(0, o.totalCents - o.giftRedeemedCents);
  // What came off between the subtotal and the total: the automatic first-order
  // discount on its own line, anything else (coupon, points, subscribe & save) together.
  const firstOrder = Math.max(0, o.firstOrderDiscountCents ?? 0);
  const otherDiscounts = o.subtotalCents + o.taxCents + o.feesCents - o.totalCents - firstOrder;
  const line = (label: string, value: string, strong = false) => `
    <tr>
      <td style="padding:4px 0;color:${strong ? INK : SOFT};font-size:${strong ? "15px" : "13px"};font-weight:${strong ? "600" : "400"};">${label}</td>
      <td style="padding:4px 0;color:${strong ? INK : SOFT};font-size:${strong ? "15px" : "13px"};font-weight:${strong ? "600" : "400"};text-align:right;">${value}</td>
    </tr>`;
  return `<table style="width:100%;border-collapse:collapse;">
    ${line("Subtotal", formatCents(o.subtotalCents))}
    ${firstOrder > 0 ? line("First-order discount", `− ${formatCents(firstOrder)}`) : ""}
    ${otherDiscounts > 0 ? line("Discounts", `− ${formatCents(otherDiscounts)}`) : ""}
    ${o.feesCents ? line("Fees", formatCents(o.feesCents)) : ""}
    ${o.taxCents ? line("Tax", formatCents(o.taxCents)) : ""}
    ${o.giftRedeemedCents ? line("Gift card", `− ${formatCents(o.giftRedeemedCents)}`) : ""}
    ${line(chargedLabel, formatCents(amount), true)}
  </table>`;
}

async function loadOrder(orderId: string): Promise<OrderRow | null> {
  return db.order.findUnique({
    where: { id: orderId },
    include: { items: true, customer: true, business: { include: { settings: { select: { itemNoun: true, timezone: true, etransferEmail: true, etransferNote: true, etransferHoldHours: true } } } } },
  }) as unknown as OrderRow | null;
}

/* ------------------------------- Senders -------------------------------- */

/** Customer receipt — sent on the first transition to paid. */
export async function sendOrderConfirmation(orderId: string): Promise<void> {
  const o = await loadOrder(orderId);
  if (!o || !o.customer?.email) return;
  const code = o.id.slice(-6).toUpperCase();
  const firstName = o.customer.name?.split(" ")[0] ?? "there";
  const fulfil = o.fulfillment === "pickup" ? "Pickup" : "Delivery";
  const when = o.deliveryDate ? new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(o.deliveryDate) : null;
  const closing =
    o.type === "catering"
      ? `Your catering order is confirmed${when ? ` for ${when}` : ""}. We'll be in touch if we need anything before then.`
      : when
        ? `We'll have your ${nounsFor(o.business.settings?.itemNoun).many} ready for ${o.fulfillment === "pickup" ? "pickup" : "delivery"} on ${when}.`
        : `We'll have your ${nounsFor(o.business.settings?.itemNoun).many} ready for your next ${o.fulfillment === "pickup" ? "pickup" : "delivery"}.`;
  const isSub = o.type === "subscription";
  const N = nounsFor(o.business.settings?.itemNoun);
  const autoPicked = isSub && o.items.length > 0 && o.items.every((i) => i.addedVia === "chef_choice");
  const autoNote = autoPicked
    ? `<p style="margin:12px 0 0;color:${INK};font-size:13px;">The cut-off passed before you picked, so we chose these for you from meals you've enjoyed before. You can pick next week's meals any time before the cut-off.</p>`
    : "";
  const extrasNote = isSub && (o.extrasCents ?? 0) > 0
    ? `<p style="margin:12px 0 0;color:${INK};font-size:13px;">Includes <strong>${o.extrasCount ? `${o.extrasCount} extra ${o.extrasCount === 1 ? N.one : N.many}` : "option upgrades"}</strong> beyond your plan (${formatCents(o.extrasCents ?? 0)}${o.extrasCount ? ", including any option upgrades" : ""}), billed with your next plan payment. No extra delivery fee.</p>`
    : "";
  await send({
    to: o.customer.email,
    businessId: o.businessId,
    subject: isSub ? `Your ${o.business.name} meals for ${when ?? "this week"} are set` : `Your ${o.business.name} order is confirmed`,
    businessName: o.business.name,
    brandColor: o.business.brandColor,
    heading: isSub ? (autoPicked ? `We picked your box, ${escapeHtml(firstName)}` : `Your box is set, ${escapeHtml(firstName)}`) : `Thanks, ${escapeHtml(firstName)} — your order is confirmed`,
    subheading: `Order #${code} · ${fulfil}${when ? ` · ${when}` : ""}${o.address ? ` · ${escapeHtml(o.address)}` : ""}`,
    bodyHtml: `${itemsTable(o.items)}${totalsTable(o, isSub ? "Covered by your plan" : o.paymentMethod === ETRANSFER ? "Paid by e-transfer" : "Total charged")}${autoNote}${extrasNote}
      <p style="margin:20px 0 0;color:${SOFT};font-size:13px;">${closing} Questions? Just reply to this email.</p>`,
  });
}

/** Owner alert — a new order came in, sent to the kitchen's owner(s). */
export async function sendOwnerNewOrder(orderId: string): Promise<void> {
  const o = await loadOrder(orderId);
  if (!o) return;
  const owner = await db.user.findFirst({
    where: { businessId: o.businessId, role: "owner" },
    select: { email: true },
  });
  if (!owner?.email) return;

  const code = o.id.slice(-6).toUpperCase();
  const fulfil = `${o.fulfillment === "pickup" ? "Pickup" : "Delivery"}${o.deliveryDate ? ` · ${new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" }).format(o.deliveryDate)}` : ""}${o.type === "catering" ? " · Catering" : ""}`;
  const contact = o.customer
    ? `${escapeHtml(o.customer.name)} · ${escapeHtml(o.customer.email)}${o.customer.phone ? ` · ${escapeHtml(o.customer.phone)}` : ""}`
    : "—";
  // Pay by e-transfer: the order is in, the money is not. Tell the owner what to
  // watch for and that nothing is cooked until they confirm it.
  const awaiting = isAwaitingEtransfer({ status: o.status ?? "", paymentMethod: o.paymentMethod });
  const due = formatCents(etransferAmountCents(o));
  const awaitingNote = awaiting
    ? `<p style="margin:0 0 14px;padding:12px 14px;border-radius:8px;background:#f3e9c9;color:#5c4a12;font-size:13.5px;"><strong>Paying by e-transfer.</strong> Watch for ${due} from ${o.customer ? escapeHtml(o.customer.name) : "this customer"}, with <strong>${etransferReference(o.id)}</strong> in the message. When it arrives, open the order and press <strong>Mark paid</strong>. It joins production only then${o.createdAt ? `, and cancels itself on ${whenLabel(etransferDeadline(o.createdAt, o.business.settings?.etransferHoldHours), o.business.settings?.timezone)} if nothing comes in` : ""}.</p>`
    : "";
  await send({
    to: owner.email,
    businessId: o.businessId,
    subject: awaiting ? `New order #${code} — awaiting e-transfer of ${due}` : `New order #${code} — ${o.business.name}`,
    businessName: o.business.name,
    brandColor: o.business.brandColor,
    heading: awaiting ? `New order · ${due} by e-transfer` : `New order · ${formatCents(Math.max(0, o.totalCents - o.giftRedeemedCents))}`,
    subheading: `Order #${code} · ${fulfil}`,
    bodyHtml: `
      ${awaitingNote}
      <p style="margin:0 0 14px;color:${INK};font-size:14px;"><strong>Customer:</strong> ${contact}</p>
      ${o.address ? `<p style="margin:0 0 14px;color:${INK};font-size:14px;"><strong>Address:</strong> ${escapeHtml(o.address)}</p>` : ""}
      ${itemsTable(o.items)}${totalsTable(o, "Order total")}
      <a href="${APP_URL}/dashboard/orders" style="display:inline-block;margin-top:20px;background:${o.business.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">View in dashboard</a>`,
  });
}

/**
 * Tell the kitchen that a subscriber changed their plan size or cancelled from
 * their own account (wording from owner-sub-notice.ts). Goes to every owner
 * login on the kitchen. Gated + never throws.
 */
export async function sendOwnerSubscriptionNotice(opts: { businessId: string; subject: string; heading: string; customerName: string; customerEmail: string; lines: string[] }): Promise<void> {
  try {
    const business = await db.business.findUnique({ where: { id: opts.businessId }, select: { name: true, brandColor: true, users: { where: { role: "owner" }, select: { email: true } } } });
    const to = [...new Set((business?.users ?? []).map((u) => u.email).filter(Boolean))];
    if (!business || to.length === 0) return;
    await send({
      to,
      businessId: opts.businessId,
      subject: `${opts.subject} — ${business.name}`,
      businessName: business.name,
      brandColor: business.brandColor,
      heading: opts.heading,
      subheading: `${escapeHtml(opts.customerName)} · ${escapeHtml(opts.customerEmail)}`,
      bodyHtml: `
        ${opts.lines.map((l) => `<p style="margin:0 0 12px;color:${INK};font-size:14px;">${escapeHtml(l)}</p>`).join("")}
        <a href="${APP_URL}/dashboard/subscriptions" style="display:inline-block;margin-top:8px;background:${business.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Open Subscriptions</a>`,
    });
  } catch (err) {
    console.error("[email] owner subscription notice failed:", err);
  }
}

/** "Thursday, November 26 at 3:00 PM" in the kitchen's time zone. */
function whenLabel(d: Date, tz?: string | null): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz || "America/Toronto", weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
}

/**
 * Pay by e-transfer: the order is placed but unpaid. Tell the customer exactly
 * what to send, where, what to write in the message, and by when.
 */
export async function sendEtransferInstructions(orderId: string): Promise<void> {
  const o = await loadOrder(orderId);
  const st = o?.business.settings;
  if (!o || !o.customer?.email || !st?.etransferEmail) return;
  const code = etransferReference(o.id);
  const firstName = o.customer.name?.split(" ")[0] ?? "there";
  const amount = formatCents(etransferAmountCents(o));
  const deadline = o.createdAt ? whenLabel(etransferDeadline(o.createdAt, st.etransferHoldHours), st.timezone) : null;
  const payUrl = o.business.slug ? `${APP_URL}/store/${o.business.slug}/etransfer/${o.id}` : null;
  const row = (label: string, value: string) => `
    <tr>
      <td style="padding:7px 0;color:${SOFT};font-size:13px;width:38%;">${label}</td>
      <td style="padding:7px 0;color:${INK};font-size:15px;font-weight:600;">${value}</td>
    </tr>`;
  await send({
    to: o.customer.email,
    businessId: o.businessId,
    subject: `Send ${amount} by e-transfer to confirm your ${o.business.name} order`,
    businessName: o.business.name,
    brandColor: o.business.brandColor,
    heading: `One step left, ${escapeHtml(firstName)}: send your e-transfer`,
    subheading: `Order #${code} · held for you${deadline ? ` until ${deadline}` : ""}`,
    bodyHtml: `
      <table style="width:100%;border-collapse:collapse;border:1px solid ${LINE};border-radius:10px;margin-bottom:18px;"><tr><td style="padding:10px 16px;">
        <table style="width:100%;border-collapse:collapse;">
          ${row("Amount", amount)}
          ${row("Send to", escapeHtml(st.etransferEmail))}
          ${row("Message", code)}
        </table>
      </td></tr></table>
      ${st.etransferNote ? `<p style="margin:0 0 14px;color:${INK};font-size:13.5px;">${escapeHtml(st.etransferNote)}</p>` : ""}
      <p style="margin:0 0 16px;color:${SOFT};font-size:13px;">Put <strong style="color:${INK};">${code}</strong> in the e-transfer message so ${escapeHtml(o.business.name)} can match it to your order. You'll get a confirmation as soon as they receive it.${deadline ? ` If nothing arrives by ${deadline}, the order is released.` : ""}</p>
      ${itemsTable(o.items)}${totalsTable(o, "Amount to send")}
      ${payUrl ? `<a href="${payUrl}" style="display:inline-block;margin-top:20px;background:${o.business.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">View payment details</a>` : ""}`,
  });
}

/** The hold window passed with no e-transfer: the order was released. */
export async function sendEtransferExpired(orderId: string): Promise<void> {
  const o = await loadOrder(orderId);
  if (!o || !o.customer?.email) return;
  const code = etransferReference(o.id);
  const firstName = o.customer.name?.split(" ")[0] ?? "there";
  const storeUrl = o.business.slug ? `${APP_URL}/store/${o.business.slug}` : null;
  await send({
    to: o.customer.email,
    businessId: o.businessId,
    subject: `Your ${o.business.name} order #${code} was released`,
    businessName: o.business.name,
    brandColor: o.business.brandColor,
    heading: `We released order #${code}, ${escapeHtml(firstName)}`,
    subheading: "No e-transfer arrived in time",
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">We held your order but didn't receive the e-transfer, so it has been cancelled and nothing is owed. Please don't send payment for this order now.</p>
      <p style="margin:0 0 4px;color:${SOFT};font-size:13px;">Still hungry? You can place it again any time. If you did send the money, just reply to this email and ${escapeHtml(o.business.name)} will sort it out.</p>
      ${storeUrl ? `<a href="${storeUrl}" style="display:inline-block;margin-top:18px;background:${o.business.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Order again</a>` : ""}`,
  });
}

/** Welcome email — sent when a new kitchen is created at onboarding. */
export async function sendWelcome(opts: {
  to: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
}): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Welcome to PrepFlow — ${opts.businessName} is live`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `Your kitchen is live 🌿`,
    subheading: `Welcome to PrepFlow. Here's how to get your first orders in.`,
    bodyHtml: `
      <table style="width:100%;border-collapse:collapse;margin-bottom:8px;">
        <tr><td style="padding:6px 0;color:${INK};font-size:14px;">1 · Add your meals in <strong>Menu</strong></td></tr>
        <tr><td style="padding:6px 0;color:${INK};font-size:14px;">2 · Set fees, tax & delivery days in <strong>Settings</strong></td></tr>
        <tr><td style="padding:6px 0;color:${INK};font-size:14px;">3 · Share your storefront link and start taking orders</td></tr>
      </table>
      <a href="${APP_URL}/dashboard" style="display:inline-block;margin-top:16px;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Go to your dashboard</a>
      <p style="margin:20px 0 0;color:${SOFT};font-size:13px;">Need a hand? Just reply — we're happy to help you get set up.</p>`,
  });
}

/** Free-trial reminders to the kitchen owner — 5 days out, last day, and just after it ends. From PrepFlow, not the kitchen. */
export async function sendTrialReminder(opts: {
  to: string;
  businessName: string;
  step: "trial_5d" | "trial_1d" | "trial_ended";
  endsAt: Date;
  planName: string;
  planPriceLabel: string;
  daysLeft: number;
}): Promise<void> {
  const when = new Intl.DateTimeFormat("en-CA", { weekday: "long", month: "long", day: "numeric" }).format(opts.endsAt);
  const billing = `${APP_URL}/dashboard/billing`;
  const name = escapeHtml(opts.businessName);
  const plan = `<strong>${escapeHtml(opts.planName)}</strong> (${escapeHtml(opts.planPriceLabel)}/month)`;
  const copy = {
    trial_5d: {
      subject: `${opts.daysLeft} days left in your PrepFlow trial`,
      heading: `${opts.daysLeft} days left in your free trial`,
      sub: `${name}'s trial ends ${when}.`,
      body: `<p style="margin:0 0 12px;color:${INK};font-size:14px;">Add a card now and nothing changes until ${when} — the first charge lands on that day, not today. Your plan is ${plan}; you can switch plans any time.</p>
      <p style="margin:0 0 12px;color:${INK};font-size:14px;">If you do nothing, your dashboard goes read-only when the trial ends. Your storefront and your customers' subscriptions keep running either way.</p>`,
      cta: "Add a card · keep the trial",
    },
    trial_1d: {
      subject: `Your PrepFlow trial ends tomorrow`,
      heading: `Last day of your free trial`,
      sub: `${name}'s trial ends ${when}.`,
      body: `<p style="margin:0 0 12px;color:${INK};font-size:14px;">Tomorrow your dashboard goes read-only until a plan is chosen. Orders, your storefront and your subscribers are not affected — only your side of PrepFlow pauses.</p>
      <p style="margin:0 0 12px;color:${INK};font-size:14px;">Choosing ${plan} takes a minute and bills from ${when}.</p>`,
      cta: "Choose a plan",
    },
    trial_ended: {
      subject: `Your PrepFlow trial has ended — pick a plan to keep going`,
      heading: `Your free trial has ended`,
      sub: `${name}'s dashboard is read-only until a plan is chosen.`,
      body: `<p style="margin:0 0 12px;color:${INK};font-size:14px;">Everything you set up is still there, and your storefront is still taking orders. Choose a plan and your dashboard unlocks straight away.</p>
      <p style="margin:0 0 12px;color:${INK};font-size:14px;">Not the right time? Reply to this email and tell us — we'd rather talk than lose you.</p>`,
      cta: "Choose a plan",
    },
  }[opts.step];
  await send({
    to: opts.to,
    subject: copy.subject,
    businessName: "PrepFlow",
    heading: copy.heading,
    subheading: copy.sub,
    bodyHtml: `${copy.body}
      <a href="${billing}" style="display:inline-block;margin-top:12px;background:#2f4536;color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">${copy.cta}</a>
      <p style="margin:20px 0 0;color:${SOFT};font-size:13px;">Questions about plans or pricing? Just reply.</p>`,
  });
}

/**
 * Internal alert to the platform operator(s) — fired when a new kitchen signs
 * up. Recipients come from the ADMIN_EMAILS allowlist (same list that gates
 * /admin), so no customer/kitchen ever receives it. Best-effort; never throws.
 */
export async function sendNewKitchenAdminAlert(opts: {
  kitchenName: string;
  ownerEmail: string;
  planName: string;
  slug: string;
  adminUrl: string;
}): Promise<void> {
  const admins = (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  if (admins.length === 0) return;

  const row = (label: string, value: string, strong = false) => `
    <tr>
      <td style="padding:8px 0;color:${SOFT};font-size:13px;">${label}</td>
      <td style="padding:8px 0;color:${INK};font-size:14px;text-align:right;font-weight:${strong ? "600" : "400"};">${value}</td>
    </tr>`;

  await send({
    to: admins,
    subject: `🎉 New kitchen on PrepFlow — ${opts.kitchenName}`,
    businessName: "PrepFlow",
    heading: "New kitchen signed up 🎉",
    subheading: `${escapeHtml(opts.kitchenName)} just created an account.`,
    bodyHtml: `
      <table style="width:100%;border-collapse:collapse;border-top:1px solid ${LINE};border-bottom:1px solid ${LINE};margin-bottom:16px;">
        ${row("Kitchen", escapeHtml(opts.kitchenName), true)}
        ${row("Owner", escapeHtml(opts.ownerEmail))}
        ${row("Plan", escapeHtml(opts.planName))}
        ${row("Storefront", `/${escapeHtml(opts.slug)}`)}
      </table>
      <a href="${opts.adminUrl}" style="display:inline-block;background:#2f4536;color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Open admin panel</a>`,
  });
}

/** Dunning to the KITCHEN OWNER when their PrepFlow software charge fails. */
export async function sendKitchenBillingPaymentFailed(opts: {
  to: string;
  kitchenName: string;
  billingUrl: string;
}): Promise<void> {
  await send({
    to: opts.to,
    subject: "Action needed — your PrepFlow payment didn't go through",
    businessName: "PrepFlow",
    heading: "We couldn't process your payment",
    subheading: `${escapeHtml(opts.kitchenName)} · PrepFlow subscription`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">Your latest PrepFlow subscription charge didn't go through. Please update your card so your dashboard stays active — we'll retry automatically. Your storefront and customer orders are unaffected.</p>
      <a href="${opts.billingUrl}" style="display:inline-block;background:#2f4536;color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Update payment</a>`,
  });
}

/** Owner nudge: a customer left a review that's waiting for approval. */
export async function sendNewReviewNotice(opts: {
  to: string;
  kitchenName: string;
  mealName: string;
  rating: number;
  comment: string | null;
  reviewsUrl: string;
}): Promise<void> {
  const stars = "★".repeat(Math.max(1, Math.min(5, opts.rating))) + "☆".repeat(5 - Math.max(1, Math.min(5, opts.rating)));
  await send({
    to: opts.to,
    subject: `New review to approve — ${opts.mealName}`,
    businessName: "PrepFlow",
    heading: "A customer left a review",
    subheading: `${escapeHtml(opts.kitchenName)} · ${escapeHtml(opts.mealName)}`,
    bodyHtml: `
      <p style="margin:0 0 6px;color:#c98a2b;font-size:16px;letter-spacing:2px;">${stars}</p>
      ${opts.comment ? `<p style="margin:0 0 14px;color:${INK};font-size:14px;font-style:italic;">“${escapeHtml(opts.comment)}”</p>` : `<p style="margin:0 0 14px;color:${INK};font-size:14px;">(Rating only, no written comment.)</p>`}
      <p style="margin:0 0 14px;color:${INK};font-size:13px;">It won't show on your storefront until you approve it. You can also hide it, or post a public reply.</p>
      <a href="${opts.reviewsUrl}" style="display:inline-block;background:#2f4536;color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Review &amp; approve</a>`,
  });
}

/** Nudge: a customer started checkout but never paid. One per order. */
export async function sendAbandonedCheckout(opts: {
  to: string;
  customerName: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  storeUrl: string;
  itemsSummary: string;
}): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Your ${opts.businessName} order is still waiting`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "Still hungry? 🍽️",
    subheading: "Your cart is saved — finish in a minute.",
    bodyHtml: `
      <p style="margin:0 0 10px;color:${INK};font-size:14px;">Hi ${escapeHtml(opts.customerName)}, you were putting together an order with ${escapeHtml(opts.businessName)} and didn't quite finish.</p>
      ${opts.itemsSummary ? `<p style="margin:0 0 14px;color:${INK};font-size:13px;background:#f4f2ec;padding:10px 12px;border-radius:8px;">${escapeHtml(opts.itemsSummary)}</p>` : ""}
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">Spots on this week's delivery fill up — grab yours before ordering closes.</p>
      <a href="${opts.storeUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Finish my order</a>`,
  });
}

/** Win-back: a lapsed customer with no active plan, after N quiet days. */
export async function sendWinBack(opts: {
  to: string;
  customerName: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  storeUrl: string;
  couponCode?: string | null;
  days: number;
  unsubscribeUrl?: string;
}): Promise<void> {
  const first = opts.customerName.split(" ")[0] || "there";
  await send({
    unsubscribeUrl: opts.unsubscribeUrl,
    to: opts.to,
    businessId: opts.businessId,
    subject: `We've missed you, ${first} — this week's menu is up`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `It's been a while, ${escapeHtml(first)} 👋`,
    subheading: `New meals on the ${escapeHtml(opts.businessName)} menu this week.`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">It's been about ${opts.days} days since your last order. We'd love to cook for you again — the menu's been refreshed and delivery spots are open this week.</p>
      ${opts.couponCode ? `<p style="margin:0 0 14px;color:${INK};font-size:14px;">Use code <strong style="letter-spacing:1px;">${escapeHtml(opts.couponCode)}</strong> at checkout for a welcome-back treat on us.</p>` : ""}
      <a href="${opts.storeUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">See this week's menu</a>`,
  });
}

/** Review request — a few days after a delivered order, ask for a public Google review. */
export async function sendReviewRequest(opts: {
  to: string;
  customerName: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  googleReviewUrl: string;
  storeUrl: string;
  itemsSummary: string;
}): Promise<void> {
  const first = opts.customerName.split(" ")[0] || "there";
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `How was your ${opts.businessName} order, ${first}?`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `How was it, ${escapeHtml(first)}?`,
    subheading: `${escapeHtml(opts.itemsSummary)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">We're a small kitchen, and a short Google review from you helps more than you'd think. It takes about a minute.</p>
      <a href="${opts.googleReviewUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Leave a Google review</a>
      <p style="margin:16px 0 0;color:#6b6656;font-size:12.5px;">Prefer to rate the meals themselves? You can do that any time from <a href="${opts.storeUrl}/account" style="color:${opts.brandColor || "#2f4536"};">your account</a>. If something wasn't right, just reply to this email and we'll make it right.</p>`,
  });
}

/** Recurring-charge receipt — sent when a subscription invoice is paid. */
export async function sendSubscriptionReceipt(opts: {
  to: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  planName: string;
  amountCents: number;
  nextDeliveryLabel?: string;
}): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Your ${opts.businessName} subscription renewed`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `Subscription renewed`,
    subheading: `${escapeHtml(opts.planName)} · ${formatCents(opts.amountCents)}`,
    bodyHtml: `
      <p style="margin:0 0 8px;color:${INK};font-size:14px;">Thanks — we've charged ${formatCents(opts.amountCents)} for your next cycle.</p>
      ${opts.nextDeliveryLabel ? `<p style="margin:0 0 14px;color:${SOFT};font-size:13px;">Next delivery: ${escapeHtml(opts.nextDeliveryLabel)}</p>` : ""}
      <p style="margin:12px 0 0;color:${SOFT};font-size:13px;">Manage or pause your plan anytime from your account. Questions? Just reply.</p>`,
  });
}

/** Sent the moment a customer subscribes (not webhook-dependent). */
export async function sendSubscriptionConfirmation(opts: {
  to: string;
  customerName: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  planName: string;
  nextDeliveryLabel: string;
  accountUrl: string;
  /** e.g. "Vancouver + North Shore · Sundays · $7.00 delivery each week" (zone kitchens). */
  deliveryLine?: string | null;
}): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `You're subscribed to ${opts.businessName} 🎉`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "You're all set 🎉",
    subheading: `${escapeHtml(opts.planName)} · first delivery ${escapeHtml(opts.nextDeliveryLabel)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">Hi ${escapeHtml(opts.customerName)}, thanks for subscribing to ${escapeHtml(opts.businessName)}! Your <strong>${escapeHtml(opts.planName)}</strong> plan is active and your first delivery is set for ${escapeHtml(opts.nextDeliveryLabel)}.</p>
      ${opts.deliveryLine ? `<p style="margin:0 0 14px;color:${INK};font-size:13px;"><strong>Delivery:</strong> ${escapeHtml(opts.deliveryLine)}</p>` : ""}
      <p style="margin:0 0 16px;color:${SOFT};font-size:13px;">Head to your account to pick your meals for each delivery — you can skip, pause, or cancel anytime before the cut-off.</p>
      <a href="${opts.accountUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Pick my meals</a>`,
  });
}

/** Kitchen cancelled the subscriber's plan from the dashboard. */
export async function sendSubscriptionCanceledByKitchen(opts: { to: string; businessId?: string; businessName: string; brandColor?: string; customerName: string; planName: string }): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Your ${opts.businessName} plan has been cancelled`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "Your plan is cancelled",
    subheading: escapeHtml(opts.planName),
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">Hi ${escapeHtml(opts.customerName.split(" ")[0] || "there")}, ${escapeHtml(opts.businessName)} has cancelled your ${escapeHtml(opts.planName)} plan. You won't be charged again, and no further deliveries are scheduled.</p>
      <p style="margin:0;color:${SOFT};font-size:13px;">If this is a surprise, just reply to this email and the kitchen will sort it out.</p>`,
  });
}

/** Kitchen changed the subscriber's plan from the dashboard: what it is now and what it does to their payments. */
export async function sendPlanChangedByKitchen(opts: { to: string; businessId?: string; businessName: string; brandColor?: string; customerName: string; oldPlanName: string; newPlanName: string; lines: string[]; accountUrl: string }): Promise<void> {
  try {
    await send({
      to: opts.to,
      businessId: opts.businessId,
      subject: `Your ${opts.businessName} plan is now ${opts.newPlanName}`,
      businessName: opts.businessName,
      brandColor: opts.brandColor,
      heading: `Your plan is now ${escapeHtml(opts.newPlanName)}`,
      subheading: `Changed from ${escapeHtml(opts.oldPlanName)}`,
      bodyHtml: `
        <p style="margin:0 0 14px;color:${INK};font-size:14px;">Hi ${escapeHtml(opts.customerName.split(" ")[0] || "there")}, ${escapeHtml(opts.businessName)} has changed your plan from ${escapeHtml(opts.oldPlanName)} to ${escapeHtml(opts.newPlanName)}.</p>
        ${opts.lines.map((l) => `<p style="margin:0 0 12px;color:${INK};font-size:14px;">${escapeHtml(l)}</p>`).join("")}
        <a href="${opts.accountUrl}" style="display:inline-block;margin:8px 0 16px;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">View your plan</a>
        <p style="margin:0;color:${SOFT};font-size:13px;">You can change your plan size yourself from your account at any time. If this is a surprise, just reply to this email and the kitchen will sort it out.</p>`,
    });
  } catch (err) {
    console.error("[email] plan-changed-by-kitchen failed:", err);
  }
}

/** Kitchen refunded the subscriber's last payment from the dashboard. */
export async function sendSubscriptionRefund(opts: { to: string; businessId?: string; businessName: string; brandColor?: string; customerName: string; amountCents: number; /** Why, in one sentence (plain text). */ note?: string }): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Refund of ${formatCents(opts.amountCents)} from ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `Refund issued · ${formatCents(opts.amountCents)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">Hi ${escapeHtml(opts.customerName.split(" ")[0] || "there")}, ${escapeHtml(opts.businessName)} has refunded ${formatCents(opts.amountCents)} to your card. It usually shows on your statement within 5 to 10 business days.</p>
      ${opts.note ? `<p style="margin:0 0 14px;color:${INK};font-size:14px;">${escapeHtml(opts.note)}</p>` : ""}
      <p style="margin:0;color:${SOFT};font-size:13px;">Questions? Just reply to this email.</p>`,
  });
}

/** Dunning — sent when a subscription payment fails. */
export async function sendPaymentFailed(opts: {
  to: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  planName: string;
  accountUrl: string;
}): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Payment failed — ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `We couldn't process your payment`,
    subheading: escapeHtml(opts.planName),
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">Your latest subscription charge didn't go through. Please update your payment method so your meals keep coming — we'll retry automatically.</p>
      <a href="${opts.accountUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Update payment</a>`,
  });
}

/** Reminder: an upcoming delivery's edit cut-off is approaching. */
export async function sendCutoffReminder(opts: {
  to: string;
  customerName: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  deliveryLabel: string;
  accountUrl: string;
}): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Pick your meals for ${escapeHtml(opts.deliveryLabel)} — ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "Time to pick your meals 🥗",
    subheading: `Choose before ordering closes for ${escapeHtml(opts.deliveryLabel)}.`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">Hi ${escapeHtml(opts.customerName)}, your next ${escapeHtml(opts.businessName)} box is coming up on ${escapeHtml(opts.deliveryLabel)}. Head to your account to <strong>pick your meals</strong> for this delivery — you can also skip, swap, or pause. Ordering closes in about 48 hours, and after that this box is locked in.</p>
      <a href="${opts.accountUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Pick my meals</a>`,
  });
}

/**
 * A delivery was skipped because the subscriber picked nothing (the kitchen's
 * "Skip them that week" setting, or nothing on the menu to auto-pick), and the
 * payment for that week was credited. Sent once, when the credit is given.
 */
export async function sendNoPickSkipped(opts: {
  to: string;
  customerName: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  /** e.g. "Friday, December 11" */
  deliveryLabel: string;
  creditCents: number;
  /** The kitchen's weekly cut-off as they wrote it, e.g. "Sat 8:00 PM". */
  cutoffLabel?: string | null;
  accountUrl: string;
}): Promise<void> {
  const first = opts.customerName.trim().split(/\s+/)[0] || "there";
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `No charge for your skipped ${opts.deliveryLabel} delivery — ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "This delivery was skipped",
    subheading: `${escapeHtml(opts.deliveryLabel)} · ${formatCents(opts.creditCents)} credited`,
    bodyHtml: `
      <p style="margin:0 0 12px;color:${INK};font-size:14px;">Hi ${escapeHtml(first)}, no meals were picked for your ${escapeHtml(opts.deliveryLabel)} delivery before ordering closed, so ${escapeHtml(opts.businessName)} skipped it.</p>
      <p style="margin:0 0 12px;color:${INK};font-size:14px;"><strong>You don't pay for a week you didn't get.</strong> ${formatCents(opts.creditCents)} has been credited and comes off your next plan payment.</p>
      <p style="margin:0 0 16px;color:${SOFT};font-size:13px;">Your plan carries on as normal. To get your next delivery, pick your meals each week before ordering closes${opts.cutoffLabel ? ` (${escapeHtml(opts.cutoffLabel)})` : ""}. You can also pause or cancel anytime from your account.</p>
      <a href="${opts.accountUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Go to my account</a>`,
  });
}

/** Reminder: today is this subscriber's delivery day. */
export async function sendDeliveryDayReminder(opts: {
  to: string;
  customerName: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  deliveryLabel: string;
  accountUrl: string;
}): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Your ${opts.businessName} meals arrive today`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "Your meals arrive today 🍱",
    subheading: `${escapeHtml(opts.deliveryLabel)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">Hi ${escapeHtml(opts.customerName)}, heads up — your ${escapeHtml(opts.businessName)} box is scheduled for delivery today. Enjoy your meals!</p>
      <a href="${opts.accountUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">View my plan</a>`,
  });
}

/**
 * Sent to a gift-card recipient: when the kitchen issues one with their email,
 * or when someone buys one for them on the storefront (then it says who from,
 * with their note).
 */
export async function sendGiftCard(opts: {
  to: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  code: string;
  amountLabel: string;
  storeUrl: string;
  recipientName?: string | null;
  fromName?: string | null;
  message?: string | null;
}): Promise<void> {
  const from = opts.fromName?.trim();
  const note = opts.message?.trim();
  const hello = opts.recipientName?.trim() ? `${escapeHtml(opts.recipientName.trim().split(" ")[0])}, ` : "";
  const lead = from
    ? `${hello}${escapeHtml(from)} has sent you a ${escapeHtml(opts.businessName)} gift card worth <strong>${escapeHtml(opts.amountLabel)}</strong>.`
    : `You've been sent a ${escapeHtml(opts.businessName)} gift card worth <strong>${escapeHtml(opts.amountLabel)}</strong>.`;
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: from ? `${from} sent you a ${opts.businessName} gift card 🎁` : `You've received a ${opts.businessName} gift card 🎁`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "You've got a gift card 🎁",
    subheading: `${escapeHtml(opts.amountLabel)} to spend at ${escapeHtml(opts.businessName)}`,
    bodyHtml: `
      <p style="margin:0 0 12px;color:${INK};font-size:14px;">${lead}</p>
      ${note ? `<p style="margin:0 0 14px;padding:10px 14px;border-left:3px solid ${opts.brandColor || "#2f4536"};background:#f4f2ec;color:${INK};font-size:14px;font-style:italic;white-space:pre-line;">${escapeHtml(note)}</p>` : ""}
      <p style="margin:0 0 12px;color:${INK};font-size:14px;">Use this code at checkout:</p>
      <div style="font-family:monospace;font-size:20px;font-weight:700;letter-spacing:2px;color:${INK};background:#f4f2ec;border:1px solid ${LINE};border-radius:8px;padding:12px 16px;text-align:center;margin:0 0 16px;">${escapeHtml(opts.code)}</div>
      <p style="margin:0 0 16px;color:${SOFT};font-size:13px;">It comes off your order total. Anything left over stays on the card for next time.</p>
      <a href="${opts.storeUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Order now</a>`,
  });
}

/** Receipt to the person who bought a gift card on the storefront. Carries the code too, in case the recipient's email goes astray. */
export async function sendGiftCardReceipt(opts: {
  to: string;
  businessName: string;
  businessId: string;
  brandColor?: string;
  code: string;
  amountLabel: string;
  recipientName: string;
  recipientEmail: string;
  storeUrl: string;
}): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Your ${opts.businessName} gift card for ${opts.recipientName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "Gift card sent",
    subheading: `${escapeHtml(opts.amountLabel)} for ${escapeHtml(opts.recipientName)}`,
    bodyHtml: `
      <p style="margin:0 0 12px;color:${INK};font-size:14px;">Thank you. We charged your card <strong>${escapeHtml(opts.amountLabel)}</strong> and emailed the gift card to ${escapeHtml(opts.recipientName)} at ${escapeHtml(opts.recipientEmail)}.</p>
      <p style="margin:0 0 12px;color:${INK};font-size:14px;">Here is the code as well, in case you'd like to hand it over yourself:</p>
      <div style="font-family:monospace;font-size:20px;font-weight:700;letter-spacing:2px;color:${INK};background:#f4f2ec;border:1px solid ${LINE};border-radius:8px;padding:12px 16px;text-align:center;margin:0 0 16px;">${escapeHtml(opts.code)}</div>
      <p style="margin:0 0 16px;color:${SOFT};font-size:13px;">It is used at checkout on ${escapeHtml(opts.businessName)}'s ordering page and comes off the order total. No tax was charged on the gift card itself.</p>
      <a href="${opts.storeUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Visit the store</a>`,
  });
}

/** Tell the kitchen's owner(s) a gift card was bought on their storefront. */
export async function sendOwnerGiftCardSold(opts: {
  businessId: string;
  code: string;
  amountLabel: string;
  purchaserName: string;
  purchaserEmail: string;
  recipientName: string;
  recipientEmail: string;
}): Promise<void> {
  try {
    const business = await db.business.findUnique({ where: { id: opts.businessId }, select: { name: true, brandColor: true, users: { where: { role: "owner" }, select: { email: true } } } });
    const to = [...new Set((business?.users ?? []).map((u) => u.email).filter(Boolean))];
    if (!business || to.length === 0) return;
    await send({
      to,
      businessId: opts.businessId,
      subject: `Gift card sold · ${opts.amountLabel} — ${business.name}`,
      businessName: business.name,
      brandColor: business.brandColor,
      heading: `Gift card sold · ${escapeHtml(opts.amountLabel)}`,
      subheading: `${escapeHtml(opts.purchaserName)} · ${escapeHtml(opts.purchaserEmail)}`,
      bodyHtml: `
        <p style="margin:0 0 12px;color:${INK};font-size:14px;">${escapeHtml(opts.purchaserName)} bought a ${escapeHtml(opts.amountLabel)} gift card on your storefront for ${escapeHtml(opts.recipientName)} (${escapeHtml(opts.recipientEmail)}). It is paid for, and the code ${escapeHtml(opts.code)} has been emailed to them.</p>
        <p style="margin:0 0 12px;color:${INK};font-size:14px;">Nothing for you to do. The money is not a sale yet: it counts when the card is spent on an order.</p>
        <a href="${APP_URL}/dashboard/marketing" style="display:inline-block;margin-top:8px;background:${business.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Open gift cards</a>`,
    });
  } catch (err) {
    console.error("[email] owner gift card notice failed:", err);
  }
}

/** Sent to a staff member when the owner adds them to the team. */
export async function sendStaffInvite(opts: {
  to: string;
  businessName: string;
  brandColor?: string;
  role: string;
  signInUrl: string;
}): Promise<void> {
  await send({
    to: opts.to,
    subject: `You've been added to ${opts.businessName} on PrepFlow`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "You're on the team 👋",
    subheading: `${escapeHtml(opts.role)} access to ${escapeHtml(opts.businessName)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;">${escapeHtml(opts.businessName)} has added you to their PrepFlow workspace as <strong>${escapeHtml(opts.role)}</strong>. Create your account using <strong>this email address</strong> and you'll be taken straight to their kitchen.</p>
      <a href="${opts.signInUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Set up my account</a>`,
  });
}

/** Owner marketing campaign — a free-text email to a customer segment. */
export async function sendCampaignEmail(opts: {
  to: string;
  businessName: string;
  businessId?: string;
  brandColor?: string;
  subject: string;
  message: string;
  imageUrl?: string;
  unsubscribeUrl?: string;
}): Promise<void> {
  // Optional banner image at the top (Cloudinary-optimized).
  const img = cldImage(opts.imageUrl, { w: 1000 });
  const imgHtml = img
    ? `<img src="${escapeHtml(img)}" alt="" style="width:100%;max-width:560px;border-radius:8px;display:block;margin:0 0 16px;" />`
    : "";
  const bodyHtml =
    imgHtml +
    opts.message
      .split(/\n\n+/)
      .map(
        (p) =>
          `<p style="margin:0 0 12px;color:${INK};font-size:14px;line-height:1.55;">${formatCampaignText(p)}</p>`,
      )
      .join("");
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: opts.subject,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: escapeHtml(opts.subject),
    bodyHtml,
    unsubscribeUrl: opts.unsubscribeUrl,
  });
}

/** Where a customer stops (or restarts) a kitchen's marketing email. */
export function unsubscribeUrlFor(slug: string | null | undefined, customerId: string): string | undefined {
  return slug ? `${APP_URL}/store/${slug}/unsubscribe/${customerId}` : undefined;
}

/**
 * "This week's menu" — the weekly automatic email. One section per delivery day
 * when the kitchen runs day menus, the kitchen's note for the week, and a
 * button to the storefront.
 */
export async function sendWeeklyMenu(opts: {
  to: string;
  customerName: string;
  businessId: string;
  businessName: string;
  brandColor?: string;
  storeUrl: string;
  note?: string | null;
  sections: { title: string | null; meals: { name: string; priceCents: number; description?: string | null }[] }[];
  unsubscribeUrl?: string;
}): Promise<void> {
  const first = opts.customerName.split(" ")[0] || "there";
  const section = (sec: (typeof opts.sections)[number]) => `
    ${sec.title ? `<p style="margin:18px 0 6px;color:${SOFT};font-size:11.5px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;">${escapeHtml(sec.title)}</p>` : ""}
    <table style="width:100%;border-collapse:collapse;border-top:1px solid ${LINE};">
      ${sec.meals
        .map(
          (m) => `<tr>
        <td style="padding:9px 0;border-bottom:1px solid ${LINE};color:${INK};font-size:14px;">${escapeHtml(m.name)}${m.description ? `<div style="color:${SOFT};font-size:12.5px;margin-top:2px;">${escapeHtml(m.description)}</div>` : ""}</td>
        <td style="padding:9px 0;border-bottom:1px solid ${LINE};color:${SOFT};font-size:13.5px;text-align:right;vertical-align:top;white-space:nowrap;">${formatCents(m.priceCents)}</td>
      </tr>`,
        )
        .join("")}
    </table>`;
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `This week's menu from ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `This week's menu is up, ${escapeHtml(first)}`,
    subheading: opts.note ? escapeHtml(opts.note) : `Here's what ${escapeHtml(opts.businessName)} is cooking.`,
    bodyHtml: `${opts.sections.map(section).join("")}
      <a href="${opts.storeUrl}" style="display:inline-block;margin-top:22px;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Order now</a>`,
    unsubscribeUrl: opts.unsubscribeUrl,
  });
}

/**
 * Render a paragraph of campaign text with light Markdown: **bold**, [text](url),
 * and single newlines → <br/>. Escapes first, so the markers are the only markup
 * introduced (no HTML injection). Links must be http(s).
 */
function formatCampaignText(p: string): string {
  let html = escapeHtml(p).replace(/\n/g, "<br/>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" style="color:#2F4536;">$1</a>',
  );
  return html;
}

/* ------------------------------- Utils ---------------------------------- */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}


/* ------------------------------ Catering -------------------------------- */

type CateringEmailBase = { to: string; businessId?: string; businessName: string; brandColor?: string; code: string; eventDateLabel: string };

/** Customer: "we got your request" with a link to watch its status. */
export async function sendCateringRequestReceived(opts: CateringEmailBase & { firstName: string; statusUrl: string; summary: string; leadNote: string }): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `We got your catering request — ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `Thanks, ${escapeHtml(opts.firstName)} — request received`,
    subheading: `Request #${opts.code} · ${escapeHtml(opts.eventDateLabel)} · ${escapeHtml(opts.summary)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;line-height:1.5;">${escapeHtml(opts.businessName)} is reviewing it and will send you a quote to approve. Nothing is charged until you approve the quote.</p>
      <p style="margin:0 0 18px;color:${SOFT};font-size:13px;">${escapeHtml(opts.leadNote)}</p>
      <a href="${opts.statusUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">View your request</a>`,
  });
}

/** Owner: a new catering request landed. */
export async function sendCateringRequestOwner(opts: CateringEmailBase & { name: string; email: string; phone: string | null; company: string | null; summary: string; fulfillment: string; address: string | null; notes: string | null; dashboardUrl: string }): Promise<void> {
  const rows = [
    ["Customer", `${escapeHtml(opts.name)}${opts.company ? ` · ${escapeHtml(opts.company)}` : ""}`],
    ["Contact", `${escapeHtml(opts.email)}${opts.phone ? ` · ${escapeHtml(opts.phone)}` : ""}`],
    ["Event", escapeHtml(opts.eventDateLabel)],
    ["Size", escapeHtml(opts.summary)],
    [opts.fulfillment === "pickup" ? "Pickup" : "Delivery", opts.address ? escapeHtml(opts.address) : opts.fulfillment === "pickup" ? "Customer picks up" : "—"],
  ]
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:${SOFT};font-size:13px;white-space:nowrap;">${k}</td><td style="padding:4px 0;color:${INK};font-size:13px;">${v}</td></tr>`)
    .join("");
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `Catering request #${opts.code} — ${opts.eventDateLabel}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "New catering request",
    subheading: `#${opts.code} · quote it from the dashboard`,
    bodyHtml: `
      <table style="width:100%;margin-bottom:14px;">${rows}</table>
      ${opts.notes ? `<div style="white-space:pre-wrap;color:${INK};font-size:14px;line-height:1.5;border-top:1px solid ${LINE};padding-top:12px;margin-bottom:14px;">${escapeHtml(opts.notes)}</div>` : ""}
      <a href="${opts.dashboardUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Open and send a quote</a>`,
  });
}

/** Customer: the kitchen's quote, with a button to approve and pay. */
export async function sendCateringQuote(opts: CateringEmailBase & { firstName: string; quoteUrl: string; items: { nameSnapshot: string; qty: number; unitPriceCentsSnapshot: number }[]; subtotalCents: number; discountCents: number; taxCents: number; deliveryFeeCents: number; totalCents: number; ownerNote: string | null; resend: boolean; planLine?: string | null; options?: { label: string; totalCents: number }[] }): Promise<void> {
  const line = (label: string, value: string, strong = false) => `
    <tr>
      <td style="padding:4px 0;color:${strong ? INK : SOFT};font-size:${strong ? "15px" : "13px"};font-weight:${strong ? "600" : "400"};">${label}</td>
      <td style="padding:4px 0;color:${strong ? INK : SOFT};font-size:${strong ? "15px" : "13px"};font-weight:${strong ? "600" : "400"};text-align:right;">${value}</td>
    </tr>`;
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `${opts.resend ? "Updated quote" : "Your quote"} #${opts.code} — ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `${opts.resend ? "Updated quote" : "Your catering quote"} · ${formatCents(opts.totalCents)}`,
    subheading: `#${opts.code} · ${escapeHtml(opts.eventDateLabel)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;line-height:1.5;">Hi ${escapeHtml(opts.firstName)}, here is what ${escapeHtml(opts.businessName)} proposes.${opts.options && opts.options.length > 1 ? " There are a few options to choose from on the page." : ""} ${opts.planLine ? escapeHtml(opts.planLine) : "Approve it and pay online to lock in your date."}</p>
      ${opts.ownerNote ? `<div style="white-space:pre-wrap;color:${INK};font-size:14px;line-height:1.5;background:#f4f2ec;border-radius:10px;padding:12px 14px;margin-bottom:14px;">${escapeHtml(opts.ownerNote)}</div>` : ""}
      ${opts.options && opts.options.length > 1 ? `<table style="width:100%;border-collapse:collapse;margin-bottom:12px;">${opts.options.map((o, i) => line(`Option ${i + 1}: ${escapeHtml(o.label)}`, formatCents(o.totalCents))).join("")}</table><p style="margin:0 0 14px;color:${SOFT};font-size:12.5px;">Shown below: option 1. Pick any option on the page.</p>` : ""}
      ${itemsTable(opts.items)}
      <table style="width:100%;border-collapse:collapse;">
        ${line("Subtotal", formatCents(opts.subtotalCents))}
        ${opts.discountCents ? line("Discount", `− ${formatCents(opts.discountCents)}`) : ""}
        ${opts.deliveryFeeCents ? line("Delivery", formatCents(opts.deliveryFeeCents)) : ""}
        ${opts.taxCents ? line("Tax", formatCents(opts.taxCents)) : ""}
        ${line("Total", formatCents(opts.totalCents), true)}
      </table>
      <a href="${opts.quoteUrl}" style="display:inline-block;margin-top:20px;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Review and approve</a>`,
  });
}

/** Customer: the kitchen can't take this one. */
export async function sendCateringDeclined(opts: CateringEmailBase & { firstName: string; reason: string | null; storeUrl: string }): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `About your catering request #${opts.code} — ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: "We can't take this one",
    subheading: `#${opts.code} · ${escapeHtml(opts.eventDateLabel)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;line-height:1.5;">Hi ${escapeHtml(opts.firstName)}, thank you for thinking of ${escapeHtml(opts.businessName)}. Unfortunately we can't take on this request${opts.reason ? `: ${escapeHtml(opts.reason)}` : "."}</p>
      <p style="margin:0 0 18px;color:${SOFT};font-size:13px;">Our regular menu is always open for smaller orders.</p>
      <a href="${opts.storeUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">See the menu</a>`,
  });
}


/** Customer: approved on terms — here is the invoice, its number, due date and how to pay. */
export async function sendCateringInvoice(opts: CateringEmailBase & { firstName: string; invoiceNumber: string; dueLabel: string; termsLabel: string; totalCents: number; outstandingCents: number; invoiceUrl: string; quoteUrl: string; reminder?: boolean }): Promise<void> {
  const overdue = opts.reminder && /overdue/i.test(opts.dueLabel);
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `${opts.reminder ? (overdue ? "Overdue: " : "Reminder: ") : ""}Invoice ${opts.invoiceNumber} — ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: `Invoice ${opts.invoiceNumber} · ${formatCents(opts.outstandingCents)}`,
    subheading: `#${opts.code} · ${escapeHtml(opts.eventDateLabel)} · ${escapeHtml(opts.termsLabel)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;line-height:1.5;">Hi ${escapeHtml(opts.firstName)}, ${opts.reminder ? `a reminder that invoice ${escapeHtml(opts.invoiceNumber)} from ${escapeHtml(opts.businessName)} is ${escapeHtml(opts.dueLabel)}.` : `thank you — your event is confirmed and on the production schedule. Invoice ${escapeHtml(opts.invoiceNumber)} for ${formatCents(opts.totalCents)} is ${escapeHtml(opts.dueLabel)}.`}</p>
      <p style="margin:0 0 18px;color:${SOFT};font-size:13px;line-height:1.5;">Pay by card from the invoice page, or by e-transfer / cheque to ${escapeHtml(opts.businessName)} quoting ${escapeHtml(opts.invoiceNumber)}.</p>
      <a href="${opts.invoiceUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">View invoice</a>
      <a href="${opts.quoteUrl}" style="display:inline-block;margin-left:10px;color:${opts.brandColor || "#2f4536"};text-decoration:none;font-size:13px;font-weight:500;padding:10px 4px;">Your event page</a>`,
  });
}

/** Customer: deposit received — the balance is due by a date; pay by card or e-transfer. */
export async function sendCateringBalanceDue(opts: CateringEmailBase & { firstName: string; balanceCents: number; dueLabel: string; quoteUrl: string; reminder?: boolean }): Promise<void> {
  await send({
    to: opts.to,
    businessId: opts.businessId,
    subject: `${opts.reminder ? "Reminder: balance" : "Deposit received · balance"} ${formatCents(opts.balanceCents)} ${opts.dueLabel} — ${opts.businessName}`,
    businessName: opts.businessName,
    brandColor: opts.brandColor,
    heading: opts.reminder ? `Balance ${formatCents(opts.balanceCents)} ${opts.dueLabel}` : "Deposit received — your date is confirmed",
    subheading: `#${opts.code} · ${escapeHtml(opts.eventDateLabel)}`,
    bodyHtml: `
      <p style="margin:0 0 14px;color:${INK};font-size:14px;line-height:1.5;">Hi ${escapeHtml(opts.firstName)}, ${opts.reminder ? `a quick reminder that the remaining ${formatCents(opts.balanceCents)} for your event with ${escapeHtml(opts.businessName)} is ${escapeHtml(opts.dueLabel)}.` : `thank you — ${escapeHtml(opts.businessName)} has your deposit and your event is on the production schedule. The remaining ${formatCents(opts.balanceCents)} is ${escapeHtml(opts.dueLabel)}.`}</p>
      <p style="margin:0 0 18px;color:${SOFT};font-size:13px;line-height:1.5;">Pay the balance by card from your event page any time before then, or by e-transfer to ${escapeHtml(opts.businessName)}.</p>
      <a href="${opts.quoteUrl}" style="display:inline-block;background:${opts.brandColor || "#2f4536"};color:#f4f2ec;text-decoration:none;font-size:14px;font-weight:500;padding:10px 18px;border-radius:8px;">Pay the balance</a>`,
  });
}
