"use client";

import { useState } from "react";
import { Plus, Minus } from "lucide-react";

const ITEMS: [string, string][] = [
  ["Is there a free trial?", "Yes — every kitchen starts with 30 days free and full access to the whole platform, no credit card required. Run real production and delivery cycles, see your true margins, and only pick a plan when your trial ends. You can upgrade anytime as you grow."],
  ["How much does PrepFlow cost?", "After your 30-day free trial, plans are $79/mo (Starter, up to 150 orders), $199/mo (Growth, unlimited), and $349/mo (Pro, unlimited) — billed monthly or annually. On top of that is a small platform fee that shrinks as you grow: 1.5% on Starter, 1.25% on Growth, 1.0% on Pro. Card processing is passed through at Stripe's cost — we never mark it up."],
  ["How long does it take to switch from another platform?", "We migrate your menu, customers, and active subscriptions with you — no manual re-entry. Most kitchens finish the data import in an afternoon and run their first guided production cycle within the first week."],
  ["What makes the margin/waste tools different?", "PrepFlow is trim-aware: it turns each ingredient's purchase price into its true usable-yield cost. So your purchasing quantities, recipe costs, and margins reflect what actually happens in the kitchen — instead of quietly overstating your margin the way invoice-weight costing does."],
  ["Do I need my own payment processor?", "You connect your own Stripe account, so customer payments go straight into your bank. PrepFlow takes its small platform fee automatically, and we never hold your money. Take Interac e-Transfers today? Keep them: switch on Pay by e-transfer and those orders carry no card fee and no platform fee."],
  ["Can customers subscribe and manage their own plans?", "Yes. Diners order from your branded storefront, subscribe weekly or biweekly, and skip, pause, or swap meals themselves before your cut-off."],
  ["What if it doesn't work out?", "Your first 30 days are free. After that, if PrepFlow isn't right for your kitchen, tell us within 90 days of your first paid invoice and we refund the subscription fees you paid. The guarantee covers your PrepFlow subscription; order fees and card processing on orders already taken aren't included."],
  ["Is there a long-term contract?", "No. After your 30-day free trial, plans are month-to-month (annual billing saves you about two months), and you can upgrade or downgrade anytime as your order volume changes."],
];

export function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="max-w-3xl mx-auto divide-y" style={{ borderColor: "var(--line)" }}>
      {ITEMS.map(([q, a], i) => {
        const on = open === i;
        return (
          <div key={i} style={{ borderColor: "var(--line)" }} className="border-t first:border-t-0">
            <button onClick={() => setOpen(on ? null : i)} className="w-full flex items-center justify-between gap-4 py-4 text-left">
              <span className="text-[15px] font-medium" style={{ color: "var(--ink)" }}>{q}</span>
              <span className="grid place-items-center w-7 h-7 rounded-full shrink-0" style={{ background: on ? "var(--pine)" : "var(--sand)" }}>
                {on ? <Minus size={14} color="#f4f2ec" /> : <Plus size={14} style={{ color: "var(--ink)" }} />}
              </span>
            </button>
            {on && <p className="pb-4 text-[14px] leading-relaxed" style={{ color: "var(--ink-soft)" }}>{a}</p>}
          </div>
        );
      })}
    </div>
  );
}
