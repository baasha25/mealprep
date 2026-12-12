"use client";

import { useState, useTransition } from "react";
import { EyeOff, Eye } from "lucide-react";
import { takeDownKitchen, restoreKitchen } from "./actions";

/**
 * Take a kitchen's storefront offline, or put it back. Nothing is deleted.
 * Taking down takes two clicks, so it can't be hit by accident.
 */
export function TakeDown({ businessId, down }: { businessId: string; down: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const base = "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium border disabled:opacity-60";
  const quiet = { background: "var(--paper)", color: "var(--ink)", borderColor: "var(--line)" };
  const noteEl = note && <span className="text-[12px]" style={{ color: "var(--clay)" }}>{note}</span>;

  if (down) {
    return (
      <span className="inline-flex items-center gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => start(async () => { const res = await restoreKitchen(businessId); setNote(res.ok ? null : res.message); })}
          className={base}
          style={quiet}
        >
          <Eye size={14} /> Put back online
        </button>
        {noteEl}
      </span>
    );
  }
  if (!confirming) {
    return (
      <span className="inline-flex items-center gap-2">
        <button type="button" onClick={() => { setNote(null); setConfirming(true); }} className={base} style={quiet}>
          <EyeOff size={14} /> Take down
        </button>
        {noteEl}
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
            const res = await takeDownKitchen(businessId);
            setNote(res.ok ? null : res.message);
            setConfirming(false);
          })
        }
        className={base}
        style={{ background: "var(--clay)", color: "#fff", borderColor: "var(--clay)" }}
      >
        <EyeOff size={14} /> Take the storefront offline
      </button>
      <button type="button" disabled={pending} onClick={() => setConfirming(false)} className="text-[12.5px] underline" style={{ color: "var(--muted)" }}>
        Keep it live
      </button>
    </span>
  );
}
