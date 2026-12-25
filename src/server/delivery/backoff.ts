import "server-only";
import { randomInt } from "node:crypto";

/** Returns an integer in the inclusive range [min, max]. */
export type RandomInt = (min: number, max: number) => number;

const csprng: RandomInt = (min, max) => randomInt(min, max + 1);

/**
 * Exponential backoff with full jitter: random(0, min(cap, base * 2^(n-1))),
 * floored at 1 second. Full jitter spreads retries from many deliveries that
 * failed together, so a recovering receiver is not hit by a synchronized wave.
 */
export class Backoff {
  constructor(
    private readonly baseSeconds: number,
    private readonly capSeconds: number,
    private readonly random: RandomInt = csprng,
  ) {}

  ceiling(attempt: number): number {
    const exp = Math.min(Math.max(attempt, 1) - 1, 30);
    return Math.min(this.capSeconds, this.baseSeconds * 2 ** exp);
  }

  delay(attempt: number): number {
    return Math.max(1, this.random(0, this.ceiling(attempt)));
  }
}
