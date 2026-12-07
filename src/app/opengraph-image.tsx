import { ImageResponse } from "next/og";

// The card shown when prepflow.ca is shared in a message or on social media.
export const alt = "PrepFlow: meal prep software for independent kitchens";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#2f4536", color: "#f4f2ec", padding: "72px 80px", fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", alignItems: "center", fontSize: 38, fontWeight: 600 }}>PrepFlow</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 76, fontWeight: 600, lineHeight: 1.06, letterSpacing: -1.5 }}>Run your meal-prep business in one place.</div>
          <div style={{ fontSize: 30, marginTop: 28, color: "#d5ddd4", lineHeight: 1.35 }}>Storefront, subscriptions, payments, kitchen ops and delivery for independent kitchens.</div>
        </div>
        <div style={{ display: "flex", fontSize: 26, color: "#bcd0bd" }}>prepflow.ca · 30-day free trial · no card required</div>
      </div>
    ),
    size,
  );
}
