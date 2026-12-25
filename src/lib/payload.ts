export type FormattedPayload = { kind: "json" | "text"; text: string };

/** Pretty-prints JSON bodies; anything else is returned untouched. Always plain text. */
export function formatPayload(raw: string): FormattedPayload {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object") {
      return { kind: "json", text: JSON.stringify(parsed, null, 2) };
    }
  } catch {
    // not JSON, fall through
  }
  return { kind: "text", text: raw };
}
