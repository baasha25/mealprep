"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { deleteKitchen } from "./actions";

/**
 * Delete a taken-down kitchen for good. Shows what will go, and needs the
 * kitchen's name typed exactly. When the kitchen has records that must be kept,
 * shows why it can't be deleted instead.
 */
export function DeleteKitchen({ businessId, name, blocked, counts }: { businessId: string; name: string; blocked: string | null; counts: { meals: number; plans: number; customers: number; orders: number } }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const matches = typed.trim() === name.trim();
  const n = (v: number, one: string, many: string) => `${v.toLocaleString("en-US")} ${v === 1 ? one : many}`;

  return (
    <div className="rounded-xl border p-4 mt-6" style={{ borderColor: "var(--clay)", background: "var(--surface)" }}>
      <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: "var(--clay)" }}>Delete for good</div>
      {blocked ? (
        <p className="text-[13px] mt-2" style={{ color: "var(--ink)" }}>{blocked}</p>
      ) : !open ? (
        <div className="flex items-center justify-between gap-3 flex-wrap mt-2">
          <p className="text-[13px]" style={{ color: "var(--ink)" }}>
            This kitchen is taken down and nothing has been deleted. Deleting removes it and everything in it, and cannot be undone.
          </p>
          <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium border" style={{ background: "var(--paper)", color: "var(--clay)", borderColor: "var(--clay)" }}>
            <Trash2 size={14} /> Delete for good
          </button>
        </div>
      ) : (
        <div className="mt-2">
          <p className="text-[13px]" style={{ color: "var(--ink)" }}>
            This permanently deletes <strong>{name}</strong>: {n(counts.meals, "meal", "meals")}, {n(counts.plans, "plan", "plans")}, {n(counts.customers, "customer", "customers")}, {n(counts.orders, "order", "orders")}, its settings and its logins. It cannot be undone or put back.
          </p>
          <label className="block text-[12px] font-medium mt-3 mb-1" style={{ color: "var(--ink)" }} htmlFor="delete-kitchen-name">
            Type the kitchen&rsquo;s name to confirm: {name}
          </label>
          <div className="flex items-center gap-2 flex-wrap">
            <input
              id="delete-kitchen-name"
              value={typed}
              onChange={(e) => { setTyped(e.target.value); setError(null); }}
              autoComplete="off"
              className="px-3 py-1.5 rounded-lg border text-[13px] w-[260px] max-w-full"
              style={{ borderColor: "var(--line)", background: "var(--paper)", color: "var(--ink)" }}
            />
            <button
              type="button"
              disabled={!matches || pending}
              onClick={() =>
                start(async () => {
                  const res = await deleteKitchen(businessId, typed);
                  if (res.ok) router.push("/admin");
                  else setError(res.message);
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium border disabled:opacity-50"
              style={{ background: "var(--clay)", color: "#fff", borderColor: "var(--clay)" }}
            >
              <Trash2 size={14} /> {pending ? "Deleting…" : "Delete this kitchen for good"}
            </button>
            <button type="button" disabled={pending} onClick={() => { setOpen(false); setTyped(""); setError(null); }} className="text-[12.5px] underline" style={{ color: "var(--muted)" }}>
              Keep it
            </button>
          </div>
          {error && <p className="text-[12px] mt-2" style={{ color: "var(--clay)" }}>{error}</p>}
        </div>
      )}
    </div>
  );
}
