export type SecretNotice = { secret: string; title: string };

const SECRET_PATTERN = /^rbx_[A-Za-z0-9_-]{8,200}$/;

/**
 * Builds the one-time signing secret notice from an API response body. The
 * notice travels only in the server action result (never a URL or cookie),
 * and is dropped if the value does not look like a Relaybox secret.
 */
export function secretNoticeFrom(body: unknown, title: string): SecretNotice | null {
  if (typeof body !== "object" || body === null) return null;
  const secret = (body as { signing_secret?: unknown }).signing_secret;
  if (typeof secret !== "string" || !SECRET_PATTERN.test(secret)) return null;
  return { secret, title };
}

export const SECRET_WARNING = "Copy this signing secret now. It will not be shown again.";
