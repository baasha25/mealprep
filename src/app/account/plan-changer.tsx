"use client";

import { useState, useTransition } from "react";
import { Layers, Check } from "lucide-react";
import { formatCents } from "@/lib/money";
import { mealsCadence } from "@/lib/plan-change";
import type { Nouns } from "@/lib/nouns";
import { previewPlanChange, changePlan } from "./actions";

export type PlanChoice = { id: string; name: string; mealsPerWeek: number; chargeCents: number };

/**
 * "Change plan" on the customer's account: pick another of the kitchen's plans,
 * read what it does to the next payment, then confirm. Nothing changes until
 * the confirm button.
 */
export function PlanChanger({
  subscriptionId,
  currentPlanId,
  plans,
  everyLabel,
  paused,
  nouns,
  onResult,
}: {
  subscriptionId: string;
  currentPlanId: string;
  /** The kitchen's active plans and what each costs per payment. */
  plans: PlanChoice[];
  everyLabel: string; // "week" | "2 weeks"
  paused: boolean;
  nouns: Nouns;
  onResult: (r: { ok: boolean; message: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ lines: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const current = plans.find((p) => p.id === currentPlanId);
  const others = plans.filter((p) => p.id !== currentPlanId);
  if (others.length === 0) return null;

  const describe = (p: PlanChoice) => `${p.mealsPerWeek} ${p.mealsPerWeek === 1 ? nouns.one : nouns.many} ${mealsCadence(everyLabel)} · ${formatCents(p.chargeCents)} every ${everyLabel}`;

  const close = () => {
    setOpen(false);
    setPicked(null);
    setPreview(null);
    setError(null);
  };
  const pick = (planId: string) => {
    setPicked(planId);
    setPreview(null);
    setError(null);
    startTransition(async () => {
      const r = await previewPlanChange({ subscriptionId, planId });
      if (r.ok) setPreview({ lines: r.lines });
      else setError(r.message);
    });
  };
  const confirm = () => {
    if (!picked) return;
    startTransition(async () => {
      const r = await changePlan({ subscriptionId, planId: picked });
      if (r.ok) {
        close();
        onResult(r);
      } else {
        setPreview(null);
        setError(r.message);
      }
    });
  };

  return (
    <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--line)" }}>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-2.5">
          <Layers size={16} style={{ color: "var(--muted)" }} />
          <div>
            <div className="text-[13.5px] font-medium" style={{ color: "var(--ink)" }}>
              Plan size
            </div>
            <div className="text-[11.5px]" style={{ color: "var(--muted)" }}>
              {current ? describe(current) : "Your current plan"}
            </div>
          </div>
        </div>
        {!open && (
          <button
            onClick={() => setOpen(true)}
            disabled={paused}
            className="px-3 py-1.5 rounded-md text-[12.5px] font-medium border disabled:opacity-50"
            style={{ borderColor: "var(--line)", color: "var(--ink)" }}
            title={paused ? "Resume your plan first, then change it" : "Move to a bigger or smaller plan"}
          >
            Change plan
          </button>
        )}
      </div>

      {open && (
        <div className="mt-3">
          <div className="space-y-2" role="radiogroup" aria-label="Choose a plan">
            {others.map((p) => {
              const on = picked === p.id;
              return (
                <button
                  key={p.id}
                  role="radio"
                  aria-checked={on}
                  onClick={() => pick(p.id)}
                  disabled={pending}
                  className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border text-left disabled:opacity-70"
                  style={{
                    borderColor: on ? "var(--pine)" : "var(--line)",
                    background: on ? "color-mix(in srgb, var(--pine) 7%, transparent)" : "transparent",
                  }}
                >
                  <span>
                    <span className="block text-[13.5px] font-medium" style={{ color: "var(--ink)" }}>
                      {p.name}
                    </span>
                    <span className="block text-[12px]" style={{ color: "var(--muted)" }}>
                      {describe(p)}
                    </span>
                  </span>
                  <span
                    className="grid place-items-center w-5 h-5 rounded-full border shrink-0"
                    style={{ borderColor: on ? "var(--pine)" : "var(--line)", background: on ? "var(--pine)" : "transparent" }}
                  >
                    {on && <Check size={12} color="#f4f2ec" />}
                  </span>
                </button>
              );
            })}
          </div>

          {picked && !preview && !error && (
            <div className="mt-3 text-[12.5px]" style={{ color: "var(--muted)" }}>
              Working out your next payment…
            </div>
          )}
          {error && (
            <div className="mt-3 text-[12.5px]" style={{ color: "var(--clay)" }} role="alert">
              {error}
            </div>
          )}
          {preview && (
            <ul className="mt-3 space-y-1.5 text-[12.5px]" style={{ color: "var(--ink-soft)" }}>
              {preview.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}

          <div className="mt-3 flex items-center gap-2 flex-wrap">
            <button
              onClick={confirm}
              disabled={pending || !preview}
              className="px-3.5 py-2 rounded-lg text-[13px] font-medium disabled:opacity-50"
              style={{ background: "var(--pine)", color: "#f4f2ec" }}
            >
              {pending && preview ? "Changing…" : "Confirm change"}
            </button>
            <button
              onClick={close}
              disabled={pending}
              className="px-3.5 py-2 rounded-lg text-[13px] font-medium border disabled:opacity-60"
              style={{ borderColor: "var(--line)", color: "var(--ink)" }}
            >
              Keep my plan
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
