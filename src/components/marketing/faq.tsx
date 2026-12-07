import { Plus } from "lucide-react";
import { FAQ_ITEMS } from "./faq-items";

/**
 * Homepage FAQ. Native <details> so every answer is in the served HTML (search
 * engines, AI assistants and visitors without JavaScript all get the text) and
 * it opens and closes with no script. The first item starts open.
 */
export function Faq() {
  return (
    <div className="max-w-3xl mx-auto">
      {FAQ_ITEMS.map(([q, a], i) => (
        <details key={q} open={i === 0} className="group border-t first:border-t-0" style={{ borderColor: "var(--line)" }}>
          <summary className="flex items-center justify-between gap-4 py-4 text-left cursor-pointer list-none [&::-webkit-details-marker]:hidden">
            <h3 className="text-[15px] font-medium" style={{ color: "var(--ink)" }}>{q}</h3>
            <span className="grid place-items-center w-7 h-7 rounded-full shrink-0 transition-transform group-open:rotate-45" style={{ background: "var(--sand)", color: "var(--ink)" }}>
              <Plus size={14} />
            </span>
          </summary>
          <p className="pb-4 text-[14px] leading-relaxed" style={{ color: "var(--ink-soft)" }}>{a}</p>
        </details>
      ))}
    </div>
  );
}
