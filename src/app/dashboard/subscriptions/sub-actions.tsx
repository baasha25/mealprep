"use client";

import { useState, useTransition } from "react";
import { MoreHorizontal, XCircle, RotateCcw, Loader2, Layers } from "lucide-react";
import { formatCents } from "@/lib/money";
import { loadSubscriptionBilling, cancelSubscriptionByOwner, refundLastPaymentByOwner, previewPlanChangeByOwner, changePlanByOwner, type SubBilling, type OwnerPlanPreview } from "./actions";

export type PlanOption = { id: string; name: string; mealsPerWeek: number };

/** Per-subscriber owner controls: change the plan size, refund the last payment, cancel the plan. */
export function SubActions({ subscriptionId, customerName, status, planId, plans }: { subscriptionId: string; customerName: string; status: string; planId: string; plans: PlanOption[] }) {
  const [open, setOpen] = useState(false);
  const [billing, setBilling] = useState<SubBilling | null>(null);
  const [note, setNote] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();
  const canceled = status === "canceled";
  // Change plan: pick another plan, see what it does to their payments, confirm.
  const [changing, setChanging] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [preview, setPreview] = useState<OwnerPlanPreview | null>(null);
  const otherPlans = plans.filter((p) => p.id !== planId);
  const pick = (id: string) => {
    setTarget(id);
    setPreview(null);
    start(async () => setPreview(await previewPlanChangeByOwner(subscriptionId, id)));
  };
  const closeChange = () => { setChanging(false); setTarget(null); setPreview(null); };

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !billing) start(async () => setBilling(await loadSubscriptionBilling(subscriptionId)));
  };
  const refundable = billing?.lastPayment && billing.lastPayment.refundedCents < billing.lastPayment.amountCents ? billing.lastPayment.amountCents - billing.lastPayment.refundedCents : 0;

  return (
    <div className="relative inline-block text-left">
      <button type="button" onClick={toggle} aria-label={`Actions for ${customerName}`} className="p-1.5 rounded-md border" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
        <MoreHorizontal size={14} />
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-1 w-72 rounded-xl border p-3 text-left shadow-lg" style={{ borderColor: "var(--line)", background: "var(--surface)" }} onMouseLeave={() => { if (!changing) setOpen(false); }}>
          <div className="text-[12px] mb-2" style={{ color: "var(--muted)" }}>
            {pending && !billing ? (
              <span className="inline-flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Checking Stripe…</span>
            ) : billing?.lastPayment ? (
              <>Last payment {formatCents(billing.lastPayment.amountCents)} on {billing.lastPayment.date}{billing.lastPayment.refundedCents > 0 ? ` · ${formatCents(billing.lastPayment.refundedCents)} refunded` : ""}</>
            ) : billing && !billing.stripe ? (
              "No card payments on this plan."
            ) : billing ? (
              "No payment found yet."
            ) : null}
          </div>
          {note && (
            <p className="text-[12px] mb-2 px-2.5 py-1.5 rounded-md" style={{ background: note.ok ? "color-mix(in srgb, var(--pine) 9%, transparent)" : "color-mix(in srgb, var(--clay) 10%, transparent)", color: note.ok ? "var(--pine)" : "var(--clay)" }}>
              {note.message}
            </p>
          )}
          <div className="space-y-1.5">
            {status === "active" && otherPlans.length > 0 && !changing && (
              <button
                type="button"
                disabled={pending}
                onClick={() => { setNote(null); setChanging(true); }}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] font-medium border disabled:opacity-40"
                style={{ borderColor: "var(--line)", color: "var(--ink)" }}
              >
                <Layers size={13} /> Change plan
              </button>
            )}
            {changing && (
              <div className="rounded-md border p-2 space-y-1.5" style={{ borderColor: "var(--line)" }}>
                <div className="text-[11.5px] font-medium" style={{ color: "var(--muted)" }}>Move {customerName} to</div>
                {otherPlans.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={pending}
                    onClick={() => pick(p.id)}
                    aria-pressed={target === p.id}
                    className="w-full text-left px-2.5 py-1.5 rounded-md text-[12.5px] border disabled:opacity-60"
                    style={{ borderColor: target === p.id ? "var(--pine)" : "var(--line)", color: "var(--ink)", background: target === p.id ? "color-mix(in srgb, var(--pine) 8%, transparent)" : "transparent" }}
                  >
                    <span className="font-medium">{p.name}</span> <span style={{ color: "var(--muted)" }}>· {p.mealsPerWeek} a week</span>
                  </button>
                ))}
                {target && !preview && <p className="text-[12px] inline-flex items-center gap-1" style={{ color: "var(--muted)" }}><Loader2 size={12} className="animate-spin" /> Working it out…</p>}
                {preview && !preview.ok && <p className="text-[12px]" style={{ color: "var(--clay)" }}>{preview.message}</p>}
                {preview?.ok && (
                  <ul className="text-[12px] space-y-1" style={{ color: "var(--ink)" }}>
                    {preview.lines.map((l) => <li key={l}>{l}</li>)}
                  </ul>
                )}
                <div className="flex gap-1.5 pt-0.5">
                  <button
                    type="button"
                    disabled={pending || !target || !preview?.ok}
                    onClick={() => {
                      if (!target) return;
                      start(async () => { const r = await changePlanByOwner(subscriptionId, target); setNote(r); if (r.ok) closeChange(); else setPreview({ ok: false, message: r.message }); });
                    }}
                    className="px-2.5 py-1.5 rounded-md text-[12.5px] font-medium disabled:opacity-40"
                    style={{ background: "var(--pine)", color: "var(--paper)" }}
                  >
                    Confirm change
                  </button>
                  <button type="button" disabled={pending} onClick={closeChange} className="px-2.5 py-1.5 rounded-md text-[12.5px] border" style={{ borderColor: "var(--line)", color: "var(--ink)" }}>
                    Keep their plan
                  </button>
                </div>
              </div>
            )}
            <button
              type="button"
              disabled={pending || refundable <= 0}
              onClick={() => {
                if (!confirm(`Refund ${formatCents(refundable)} to ${customerName}? The transfer to your account is reversed and PrepFlow's fee is returned.`)) return;
                start(async () => { const r = await refundLastPaymentByOwner(subscriptionId); setNote(r); if (r.ok) setBilling(await loadSubscriptionBilling(subscriptionId)); });
              }}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] font-medium border disabled:opacity-40"
              style={{ borderColor: "var(--line)", color: "var(--ink)" }}
            >
              <RotateCcw size={13} /> Refund last payment{refundable > 0 ? ` (${formatCents(refundable)})` : ""}
            </button>
            <button
              type="button"
              disabled={pending || canceled}
              onClick={() => {
                const owed = billing?.cancelRefundCents ?? 0;
                if (!confirm(`Cancel ${customerName}'s plan now? No further charges; deliveries not yet out are cancelled too.${owed > 0 ? ` ${formatCents(owed)} they are owed from moving to a smaller plan is refunded to their card.` : ""}`)) return;
                start(async () => { const r = await cancelSubscriptionByOwner(subscriptionId); setNote(r); if (r.ok) setBilling(await loadSubscriptionBilling(subscriptionId)); });
              }}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] font-medium disabled:opacity-40"
              style={{ color: "var(--clay)", border: "1px solid color-mix(in srgb, var(--clay) 35%, transparent)" }}
            >
              <XCircle size={13} /> {canceled ? "Already cancelled" : "Cancel subscription"}
            </button>
          </div>
          <p className="text-[11px] mt-2" style={{ color: "var(--muted)" }}>Plan payments run through PrepFlow&rsquo;s Stripe and are passed to your account, so this is where you refund or cancel them &mdash; not in your Stripe dashboard.</p>
        </div>
      )}
    </div>
  );
}
