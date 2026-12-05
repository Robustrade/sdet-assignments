/** Injected time source (A10). */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
