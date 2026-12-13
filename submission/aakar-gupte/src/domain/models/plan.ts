export class Plan {
  constructor(
    public readonly id: string,
    public readonly priceMinorUnits: number,
    public readonly trialDurationDays: number,
  ) {
    if (id.trim().length === 0) {
      throw new Error("Plan id must not be empty");
    }

    if (!Number.isSafeInteger(priceMinorUnits) || priceMinorUnits < 0) {
      throw new RangeError("Plan price must be a non-negative safe integer");
    }

    if (!Number.isSafeInteger(trialDurationDays) || trialDurationDays < 0) {
      throw new RangeError("Trial duration must be a non-negative safe integer");
    }
  }
}
