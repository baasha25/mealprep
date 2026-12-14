"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Gift } from "lucide-react";
import { formatCents, formatCents0 } from "@/lib/money";
import { parseGiftAmount, GIFT_MESSAGE_MAX } from "@/lib/gift-cards";
import { buyGiftCard } from "../../gift-card-actions";

const inputStyle = { borderColor: "var(--line)", background: "var(--paper)", color: "var(--ink)" } as const;
const INP = "w-full px-3 py-2 rounded-md border text-[14px] outline-none";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[12px] font-medium mb-1" style={{ color: "var(--ink-soft)" }}>{label}</span>
      {children}
    </label>
  );
}

export function GiftCardForm({
  slug,
  businessName,
  presets,
  minCents,
  maxCents,
  isDemo,
}: {
  slug: string;
  businessName: string;
  presets: number[];
  minCents: number;
  maxCents: number;
  isDemo: boolean;
}) {
  const router = useRouter();
  const [preset, setPreset] = useState<number | null>(presets[1] ?? presets[0] ?? null);
  const [custom, setCustom] = useState("");
  const [form, setForm] = useState({ recipientName: "", recipientEmail: "", purchaserName: "", purchaserEmail: "", message: "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // The amount is the typed one when there is one, otherwise the chosen button.
  const typed = custom.trim() ? parseGiftAmount(custom) : null;
  const amountCents = typed ? (typed.ok ? typed.cents : null) : preset;
  const amountError = typed && !typed.ok ? typed.message : null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!amountCents) return setError(amountError ?? "Choose an amount.");
    start(async () => {
      const res = await buyGiftCard({ slug, amountCents, ...form });
      if (!res.ok) return setError(res.message);
      if ("checkoutUrl" in res) window.location.assign(res.checkoutUrl);
      else router.push(`/store/${slug}/gift-card/thanks?demo=${res.demoCardId}`);
    });
  }

  return (
    <form onSubmit={submit} className="mt-6 rounded-xl border p-5 space-y-5" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
      <div>
        <div className="text-[12px] font-medium mb-2" style={{ color: "var(--ink-soft)" }}>Amount</div>
        <div className="flex flex-wrap gap-2">
          {presets.map((c) => {
            const on = !custom.trim() && preset === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => { setPreset(c); setCustom(""); }}
                aria-pressed={on}
                className="px-4 py-2 rounded-lg text-[14px] font-medium border"
                style={{ borderColor: on ? "var(--pine)" : "var(--line)", background: on ? "var(--pine)" : "var(--paper)", color: on ? "#f4f2ec" : "var(--ink)" }}
              >
                {formatCents0(c)}
              </button>
            );
          })}
          <div className="flex items-center gap-1.5">
            <span className="text-[14px]" style={{ color: "var(--muted)" }}>or $</span>
            <input
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              inputMode="decimal"
              placeholder="Other"
              aria-label="Another amount in dollars"
              className="w-24 px-3 py-2 rounded-md border text-[14px] outline-none"
              style={inputStyle}
            />
          </div>
        </div>
        <p className="text-[12px] mt-2" style={{ color: amountError ? "var(--clay)" : "var(--muted)" }}>
          {amountError ?? `Any amount from ${formatCents0(minCents)} to ${formatCents0(maxCents)}. No tax on a gift card.`}
        </p>
      </div>

      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Who is it for?">
          <input value={form.recipientName} onChange={set("recipientName")} required maxLength={80} placeholder="Their name" className={INP} style={inputStyle} />
        </Field>
        <Field label="Their email">
          <input value={form.recipientEmail} onChange={set("recipientEmail")} required type="email" placeholder="them@email.com" className={INP} style={inputStyle} />
        </Field>
        <Field label="Your name">
          <input value={form.purchaserName} onChange={set("purchaserName")} required maxLength={80} placeholder="Shown as who it's from" className={INP} style={inputStyle} />
        </Field>
        <Field label="Your email">
          <input value={form.purchaserEmail} onChange={set("purchaserEmail")} required type="email" placeholder="For your receipt" className={INP} style={inputStyle} />
        </Field>
      </div>

      <Field label="A note for them (optional)">
        <textarea value={form.message} onChange={set("message")} maxLength={GIFT_MESSAGE_MAX} rows={3} placeholder="Merry Christmas! Dinner's on me." className={INP} style={inputStyle} />
      </Field>

      {error && <p className="text-[13px]" style={{ color: "var(--clay)" }} role="alert">{error}</p>}

      <button
        type="submit"
        disabled={pending || !amountCents}
        className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-lg text-[14.5px] font-medium disabled:opacity-60"
        style={{ background: "var(--pine)", color: "#f4f2ec" }}
      >
        <Gift size={16} />
        {pending ? "One moment…" : amountCents ? `Pay ${formatCents(amountCents)} by card` : "Choose an amount"}
      </button>
      <p className="text-[12px] text-center" style={{ color: "var(--muted)" }}>
        {isDemo
          ? "Demo store: nothing is charged and no email is sent."
          : `Paid securely by card. The gift card is emailed to them straight away, and can only be spent at ${businessName}.`}
      </p>
    </form>
  );
}
