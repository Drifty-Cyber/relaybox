import "server-only";
import { ValidationError } from "./http";

/**
 * Tiny validator that collects Laravel-style field errors. Every field starts
 * as untrusted input; only values returned from these methods are used.
 */
export class Validator {
  private errors: Record<string, string[]> = {};

  constructor(private input: Record<string, unknown>) {}

  has(field: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.input, field) && this.input[field] !== undefined;
  }

  fail(field: string, message: string): void {
    (this.errors[field] ??= []).push(message);
  }

  string(field: string, opts: { required?: boolean; min?: number; max: number; pattern?: RegExp; trim?: boolean }): string | undefined {
    const raw = this.input[field];
    if (raw === undefined || raw === null || raw === "") {
      if (opts.required) this.fail(field, `The ${field.replace(/_/g, " ")} field is required.`);
      return undefined;
    }
    if (typeof raw !== "string") {
      this.fail(field, `The ${field.replace(/_/g, " ")} field must be a string.`);
      return undefined;
    }
    const value = opts.trim === false ? raw : raw.trim();
    if (value.length < (opts.min ?? (opts.required ? 1 : 0))) this.fail(field, `The ${field.replace(/_/g, " ")} field must be at least ${opts.min} characters.`);
    else if (value.length > opts.max) this.fail(field, `The ${field.replace(/_/g, " ")} field must not be greater than ${opts.max} characters.`);
    else if (opts.pattern && !opts.pattern.test(value)) this.fail(field, `The ${field.replace(/_/g, " ")} field format is invalid.`);
    else return value;
    return undefined;
  }

  email(field: string, required = true): string | undefined {
    const value = this.string(field, { required, max: 254 });
    if (value === undefined) return undefined;
    if (!/^[^\s@<>()[\]\\,;:"]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(value)) {
      this.fail(field, `The ${field} field must be a valid email address.`);
      return undefined;
    }
    return value.toLowerCase();
  }

  int(field: string, opts: { required?: boolean; min: number; max: number }): number | undefined {
    const raw = this.input[field];
    if (raw === undefined || raw === null || raw === "") {
      if (opts.required) this.fail(field, `The ${field.replace(/_/g, " ")} field is required.`);
      return undefined;
    }
    const value = typeof raw === "number" ? raw : typeof raw === "string" && /^-?\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(value)) this.fail(field, `The ${field.replace(/_/g, " ")} field must be an integer.`);
    else if (value < opts.min || value > opts.max) this.fail(field, `The ${field.replace(/_/g, " ")} field must be between ${opts.min} and ${opts.max}.`);
    else return value;
    return undefined;
  }

  bool(field: string): boolean | undefined {
    const raw = this.input[field];
    if (raw === undefined) return undefined;
    if (raw === true || raw === false) return raw;
    if (raw === 1 || raw === "1" || raw === "true") return true;
    if (raw === 0 || raw === "0" || raw === "false") return false;
    this.fail(field, `The ${field.replace(/_/g, " ")} field must be true or false.`);
    return undefined;
  }

  oneOf<T extends string>(field: string, allowed: readonly T[], required = true): T | undefined {
    const raw = this.input[field];
    if (raw === undefined || raw === null || raw === "") {
      if (required) this.fail(field, `The ${field.replace(/_/g, " ")} field is required.`);
      return undefined;
    }
    if (typeof raw === "string" && (allowed as readonly string[]).includes(raw)) return raw as T;
    this.fail(field, `The selected ${field.replace(/_/g, " ")} is invalid.`);
    return undefined;
  }

  /** Throws a 422 if any check failed. */
  validate(): void {
    if (Object.keys(this.errors).length > 0) throw new ValidationError(this.errors);
  }
}
