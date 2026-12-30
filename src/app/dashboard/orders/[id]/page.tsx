import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, MapPin, Mail, Phone } from "lucide-react";
import { requireBusiness } from "@/lib/auth";
import { db } from "@/lib/db";
import { Page, Head, Card, CardTitle, Row } from "@/components/ui";
import { formatCents } from "@/lib/money";
import { ORDER_TYPE_LABEL } from "@/lib/order-status";
import { StatusControl } from "../status-control";
import { updateOrderStatus, markEtransferReceived, releaseEtransferOrder } from "../actions";
import { ETRANSFER, isAwaitingEtransfer, etransferAmountCents, etransferReference, etransferDeadline } from "@/lib/etransfer";
import { DEFAULT_TIMEZONE } from "@/lib/cutoff";
import { OrderLossControl } from "./order-loss-control";
import { RefundButton } from "./refund-button";

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { business, role } = await requireBusiness();
  const isStaff = role !== "owner";

  const order = await db.order.findFirst({
    where: { id, businessId: business.id },
    include: {
      customer: true,
      items: true,
    },
  });
  if (!order) notFound();

  const awaitingEtransfer = isAwaitingEtransfer(order);
  const etSettings = awaitingEtransfer
    ? await db.businessSettings.findUnique({ where: { businessId: business.id }, select: { etransferHoldHours: true, timezone: true } })
    : null;
  const etDeadline = awaitingEtransfer
    ? new Intl.DateTimeFormat("en-US", { timeZone: etSettings?.timezone || DEFAULT_TIMEZONE, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(etransferDeadline(order.createdAt, etSettings?.etransferHoldHours))
    : "";

  const firstOrderCents = Math.max(0, order.firstOrderDiscountCents);
  // Everything else that came off (coupon, points, subscribe & save).
  const discountsCents =
    order.subtotalCents + order.taxCents + order.feesCents - order.totalCents - firstOrderCents;

  return (
    <Page>
      <Link
        href="/dashboard/orders"
        className="inline-flex items-center gap-1.5 text-[12.5px] mb-4"
        style={{ color: "var(--muted)" }}
      >
        <ArrowLeft size={14} /> All orders
      </Link>
      <Head
        kicker={ORDER_TYPE_LABEL[order.type] ?? order.type}
        title={`Order #${order.id.slice(-6)}`}
        sub={`Placed ${new Intl.DateTimeFormat("en-US", {
          dateStyle: "medium",
        }).format(order.createdAt)} · ${order.fulfillment}`}
        right={
          <StatusControl orderId={order.id} status={order.status} action={updateOrderStatus} />
        }
      />

      {awaitingEtransfer && (
        <div className="rounded-xl border px-4 py-3.5 mb-4 flex flex-wrap items-center justify-between gap-3" style={{ borderColor: "#e6d59a", background: "#fbf5df" }}>
          <div className="text-[13px] min-w-0" style={{ color: "#5c4a12" }}>
            <div className="font-semibold text-[14px]">Waiting for an e-transfer{isStaff ? "" : ` of ${formatCents(etransferAmountCents(order))}`}</div>
            <div className="mt-0.5">
              Look for <strong>{etransferReference(order.id)}</strong> in the message{order.customer ? `, from ${order.customer.name}` : ""}. Not in production until you mark it paid
              {order.giftRedeemedCents > 0 ? ". A gift card was used, so it won't cancel by itself." : `. Cancels itself ${etDeadline} if nothing arrives.`}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <form action={releaseEtransferOrder}>
              <input type="hidden" name="orderId" value={order.id} />
              <button type="submit" className="text-[12.5px] font-medium px-3 py-2 rounded-lg border" style={{ borderColor: "#d9c47a", color: "#5c4a12", background: "#fffdf8" }}>
                Cancel order
              </button>
            </form>
            <form action={markEtransferReceived}>
              <input type="hidden" name="orderId" value={order.id} />
              <button type="submit" className="text-[13px] font-medium px-3.5 py-2 rounded-lg" style={{ background: "var(--pine)", color: "#f4f2ec" }}>
                Mark paid
              </button>
            </form>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-[1.4fr_1fr] gap-4">
        <Card>
          <CardTitle title="Items" note={`${order.items.length} lines`} />
          <div className="space-y-2.5">
            {(() => {
              const days = new Set(order.items.map((it) => (it.deliveryDate ?? order.deliveryDate)?.toISOString().slice(0, 10) ?? ""));
              if (days.size < 2) return null;
              return <p className="text-[12px] px-2.5 py-1.5 rounded-md" style={{ background: "var(--sand)", color: "var(--muted)" }}>Split delivery — each line shows its day. Routes lists this order as one stop per day.</p>;
            })()}
            {order.items.map((it) => (
              <div key={it.id} className="flex justify-between text-[13.5px]">
                <span style={{ color: "var(--ink)" }}>
                  {it.qty}× {it.nameSnapshot}
                  {it.deliveryDate && order.items.some((x) => (x.deliveryDate?.getTime() ?? 0) !== it.deliveryDate!.getTime()) ? <span className="ml-2 text-[11px]" style={{ color: "var(--muted)" }}>{new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" }).format(it.deliveryDate)}</span> : null}
                </span>
                {!isStaff && (
                  <span style={{ color: "var(--muted)" }}>
                    {formatCents(it.unitPriceCentsSnapshot * it.qty)}
                  </span>
                )}
              </div>
            ))}
          </div>
          {!isStaff && (
          <div
            className="mt-4 pt-4 space-y-1.5 text-[13px]"
            style={{ borderTop: "1px solid var(--line)" }}
          >
            <Row l="Subtotal" v={formatCents(order.subtotalCents)} />
            {firstOrderCents > 0 && (
              <Row l="First-order discount" v={`−${formatCents(firstOrderCents)}`} green />
            )}
            {discountsCents > 0 && (
              <Row l="Discounts" v={`−${formatCents(discountsCents)}`} green />
            )}
            <Row l="Tax" v={formatCents(order.taxCents)} />
            <Row l="Fees" v={formatCents(order.feesCents)} />
            {order.extrasCents > 0 && (
              <Row l={`Beyond plan: ${order.extrasCount ? `${order.extrasCount} extra meal${order.extrasCount === 1 ? "" : "s"}` : "option upgrades"}${order.stripeInvoiceItemId ? " · billed with next plan payment" : " · billing pending"}`} v={formatCents(order.extrasCents)} />
            )}
            <div
              className="flex justify-between pt-2 mt-1"
              style={{ borderTop: "1px solid var(--line)" }}
            >
              <span className="text-[14px] font-semibold" style={{ color: "var(--ink)" }}>
                Total
              </span>
              <span className="disp text-[18px] font-medium" style={{ color: "var(--pine)" }}>
                {formatCents(order.totalCents)}
              </span>
            </div>
            {order.paymentMethod === ETRANSFER && (
              <div className="pt-2 text-[12.5px]" style={{ color: "var(--muted)" }}>
                {awaitingEtransfer ? "Paying by e-transfer · not received yet" : order.status === "canceled" ? "Chose e-transfer · never paid" : "Paid by e-transfer · no card or platform fee"}
              </div>
            )}
            {order.giftRedeemedCents > 0 && (
              <div className="pt-2 space-y-1.5">
                <Row l="Paid by gift card" v={`−${formatCents(order.giftRedeemedCents)}`} green />
                <div className="flex justify-between">
                  <span className="text-[13px] font-medium" style={{ color: "var(--ink)" }}>Amount due</span>
                  <span className="text-[13px] font-semibold" style={{ color: "var(--ink)" }}>
                    {formatCents(Math.max(0, order.totalCents - order.giftRedeemedCents))}
                  </span>
                </div>
              </div>
            )}
          </div>
          )}

          <OrderLossControl
            orderId={order.id}
            items={order.items
              .filter((it) => it.mealId)
              .map((it) => ({ mealId: it.mealId as string, name: it.nameSnapshot, qty: it.qty }))}
          />

          {!isStaff && !awaitingEtransfer && order.status !== "refunded" && order.status !== "canceled" && (
            <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--line)" }}>
              <RefundButton orderId={order.id} amountLabel={formatCents(Math.max(0, order.totalCents - order.giftRedeemedCents))} />
            </div>
          )}
        </Card>

        <Card>
          <CardTitle title="Customer" />
          {order.customer ? (
            <div className="space-y-2 text-[13px]">
              <div className="text-[14px] font-medium" style={{ color: "var(--ink)" }}>
                {order.customer.name}
              </div>
              <div className="flex items-center gap-2" style={{ color: "var(--ink-soft)" }}>
                <Mail size={13} style={{ color: "var(--muted)" }} />
                {order.customer.email}
              </div>
              {order.customer.phone && (
                <div className="flex items-center gap-2" style={{ color: "var(--ink-soft)" }}>
                  <Phone size={13} style={{ color: "var(--muted)" }} />
                  {order.customer.phone}
                </div>
              )}
              {order.address && (
                <div className="flex items-start gap-2" style={{ color: "var(--ink-soft)" }}>
                  <MapPin size={13} style={{ color: "var(--muted)", marginTop: 2 }} />
                  <span>
                    {order.address}
                    {order.zone ? ` · ${order.zone}` : ""}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <p className="text-[13px]" style={{ color: "var(--muted)" }}>
              Guest order — no customer record.
            </p>
          )}
        </Card>
      </div>
    </Page>
  );
}
