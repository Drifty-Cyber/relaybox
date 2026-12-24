import { ImageResponse } from "next/og";

export const alt = "Relaybox: a webhook's journey from received to verified, stored, retried, delivered and replayed";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const ROWS: [string, string, string][] = [
  ["received", "#1d5a9e", "POST /api/ingest  stripe  charge.succeeded"],
  ["verified", "#0a6b4d", "HMAC-SHA256 matches, timestamp within 300 s"],
  ["stored", "#0a6b4d", "event and delivery committed, 200 sent"],
  ["attempt 1", "#a8251a", "receiver answered 503"],
  ["attempt 2", "#0a6b4d", "200, signature verified by receiver"],
  ["replayed", "#1d5a9e", "same Idempotency-Key, kind=replay"],
];

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: "#f4f2ec", color: "#15171c", padding: "64px 72px", fontFamily: "monospace" }}>
        <div style={{ display: "flex", fontSize: 30, fontWeight: 700 }}>
          relaybox<span style={{ color: "#0a6b4d" }}>_</span>
        </div>
        <div style={{ display: "flex", fontSize: 54, fontWeight: 700, marginTop: 28, lineHeight: 1.1, fontFamily: "sans-serif", maxWidth: 980 }}>
          Your receiver went down. The webhook did not get lost.
        </div>
        <div style={{ display: "flex", flexDirection: "column", marginTop: 40, border: "2px solid #dcd7cb", borderRadius: 12, background: "#fffdf8", padding: "18px 26px" }}>
          {ROWS.map(([stage, colour, text]) => (
            <div key={stage} style={{ display: "flex", alignItems: "center", fontSize: 24, padding: "6px 0" }}>
              <div style={{ width: 12, height: 12, borderRadius: 6, background: colour, marginRight: 16 }} />
              <div style={{ width: 170, color: colour, fontWeight: 700 }}>{stage}</div>
              <div style={{ display: "flex", color: "#3d4148" }}>{text}</div>
            </div>
          ))}
        </div>
      </div>
    ),
    size,
  );
}
