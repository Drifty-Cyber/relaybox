export function parseEventTypes(raw: string): string[] | null {
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const value = part.trim();
    if (value) seen.add(value.slice(0, 200));
  }
  return seen.size === 0 ? null : [...seen].slice(0, 50);
}

/** Empty input means "use the API default". Returns an error string for bad input. */
export function parseOptionalInt(
  raw: FormDataEntryValue | null,
  label: string,
  min: number,
  max: number,
): { value?: number; error?: string } {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text === "") return {};
  if (!/^\d{1,6}$/.test(text)) return { error: `${label} must be a whole number.` };
  const value = Number(text);
  if (value < min || value > max) return { error: `${label} must be between ${min} and ${max}.` };
  return { value };
}

export function formString(data: FormData, name: string, max = 500): string {
  const value = data.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * A password exactly as typed. Never trimmed or shortened: a cut password would
 * be saved or checked as a different one. The server refuses any that is too long.
 */
export function formPassword(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}
