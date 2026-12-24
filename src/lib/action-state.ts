import { ApiError } from "./api";
import type { SecretNotice } from "./secret";

export type ActionState = {
  ok?: boolean;
  message?: string;
  error?: string;
  fieldErrors?: Record<string, string[]>;
  values?: Record<string, string>;
  secret?: SecretNotice;
  replayed?: boolean;
};

export function describeApiError(error: unknown): Pick<ActionState, "error" | "fieldErrors"> {
  if (!(error instanceof ApiError)) return { error: "Something went wrong. Please try again." };
  if (error.status === 429) {
    const wait = error.retryAfter ? ` Try again in ${error.retryAfter} seconds.` : " Wait a moment and try again.";
    return { error: `Too many requests.${wait}` };
  }
  if (error.status === 422) return { error: error.message, fieldErrors: error.fieldErrors };
  if (error.status === 403 || error.status === 404) return { error: "That item was not found or is not yours." };
  return { error: error.message };
}
