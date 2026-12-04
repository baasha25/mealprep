"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";

type Pos = { left: number; top: number; width: number; above: boolean };

/**
 * A small info icon (ⓘ) that explains a field or term. Click or tap pins the
 * explanation open; hovering or tabbing to it shows it too. Click anywhere
 * else, press Escape, or scroll to close.
 *
 * The bubble is drawn at the page level (a portal, fixed position) so it is
 * never clipped by a card's rounded corners and never inherits the label's
 * uppercase styling. It replaced a native `title` tooltip, which only appeared
 * after a slow hover and never on a click or a touch screen.
 */
export function Hint({ text }: { text: string }) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pos, setPos] = useState<Pos | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  const shown = (pinned || hovered) && pos !== null;

  /** Work out where the bubble goes: centred on the icon, kept on screen, above it when there is no room below. */
  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(264, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - 8));
    const above = r.bottom + 140 > window.innerHeight && r.top > 140;
    setPos({ left, top: above ? r.top - 7 : r.bottom + 7, width, above });
  };

  // While pinned: a click elsewhere, Escape, or any scroll/resize closes it.
  useEffect(() => {
    if (!pinned) return;
    const close = () => setPinned(false);
    const onDown = (e: PointerEvent) => {
      if (btn.current && e.target instanceof Node && btn.current.contains(e.target)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [pinned]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label="More info"
        aria-expanded={shown}
        aria-describedby={shown ? id : undefined}
        onClick={(e) => {
          // Inside a <label>, a click would otherwise jump to the field.
          e.preventDefault();
          e.stopPropagation();
          place();
          setPinned((v) => !v);
        }}
        onMouseEnter={() => {
          place();
          setHovered(true);
        }}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => {
          place();
          setHovered(true);
        }}
        onBlur={() => setHovered(false)}
        className="inline-grid place-items-center align-middle w-[18px] h-[18px] -my-1 rounded-full cursor-help outline-none focus-visible:ring-2"
        style={{ color: pinned ? "var(--pine)" : "var(--muted)", background: "transparent" }}
      >
        <Info size={12} aria-hidden />
      </button>
      {shown &&
        createPortal(
          <span
            id={id}
            role="tooltip"
            style={{
              position: "fixed",
              left: pos.left,
              top: pos.top,
              width: pos.width,
              transform: pos.above ? "translateY(-100%)" : undefined,
              zIndex: 80,
              background: "#1f1e1a",
              color: "#f4f2ec",
              borderRadius: 8,
              padding: "8px 10px",
              fontSize: 12.5,
              lineHeight: 1.45,
              fontWeight: 400,
              letterSpacing: "normal",
              textTransform: "none",
              textAlign: "left",
              boxShadow: "0 6px 20px rgba(31,30,26,.22)",
              pointerEvents: "none",
            }}
          >
            {text}
          </span>,
          document.body,
        )}
    </>
  );
}
