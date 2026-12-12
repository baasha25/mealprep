"use client";

import { useState, useTransition } from "react";
import { RotateCcw } from "lucide-react";
import { restartTrial } from "./actions";

/**
 * Give a kitchen a fresh free trial starting now. For a kitchen we set up on a
 * prospect's behalf: the trial clock started when we created it, so restart it
 * on the day they take it over. Two clicks, so it can't be hit by accident.
 */
export function RestartTrial({ businessId, days }: { businessId: string; days: number }) {
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const base = "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium border disabled:opacity-60";

  if (!confirming) {
    return (
      <span className="inline-flex items-center gap-2">
        <button type="button" onClick={() => { setNote(null); setConfirming(true); }} className={base} style={{ background: "var(--paper)", color: "var(--ink)", borderColor: "var(--line)" }}>
          <RotateCcw size={14} /> Restart trial
        </button>
        {note && <span className="text-[12px]" style={{ color: "var(--muted)" }}>{note}</span>}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const res = await restartTrial(businessId);
            setNote(res.ok ? `New trial ends ${res.endsLabel}.` : res.message);
            setConfirming(false);
          })
        }
        className={base}
        style={{ background: "var(--pine)", color: "#f4f2ec", borderColor: "var(--pine)" }}
      >
        <RotateCcw size={14} /> Start a new {days}-day trial today
      </button>
      <button type="button" disabled={pending} onClick={() => setConfirming(false)} className="text-[12.5px] underline" style={{ color: "var(--muted)" }}>
        Keep as is
      </button>
    </span>
  );
}
