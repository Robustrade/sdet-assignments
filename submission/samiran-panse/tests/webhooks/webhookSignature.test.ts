import { describe, it, expect } from "vitest";
import crypto from "node:crypto";

import { isValidWebhookSignature } from "../../src/api/webhookSignature";

const WEBHOOK_SECRET = "test-webhook-secret";

function generateSignature(
  rawBody: Buffer,
  secret: string = WEBHOOK_SECRET
): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");

  return `sha256=${digest}`;
}

describe("Webhook Signature Validation", () => {
  const payload = {
    event_id: "evt_123",
    type: "payment.succeeded",
    subscription_id: "sub_123",
    invoice_id: "inv_123",
    amount: 1900,
    currency: "USD",
  };

  const rawBody = Buffer.from(JSON.stringify(payload));

  it("should accept a valid HMAC signature", () => {
    const signature = generateSignature(rawBody);

    const result = isValidWebhookSignature(
      rawBody,
      signature,
      WEBHOOK_SECRET
    );

    expect(result).toBe(true);
  });

  it("should reject an invalid signature", () => {
    const invalidSignature = "sha256=" + "a".repeat(64);

    const result = isValidWebhookSignature(
      rawBody,
      invalidSignature,
      WEBHOOK_SECRET
    );

    expect(result).toBe(false);
  });

  it("should reject a missing signature", () => {
    const result = isValidWebhookSignature(
      rawBody,
      undefined,
      WEBHOOK_SECRET
    );

    expect(result).toBe(false);
  });

  it("should reject a signature generated with the wrong secret", () => {
    const signature = generateSignature(
      rawBody,
      "incorrect-secret"
    );

    const result = isValidWebhookSignature(
      rawBody,
      signature,
      WEBHOOK_SECRET
    );

    expect(result).toBe(false);
  });

  it("should reject a body that was modified after signing", () => {
    const signature = generateSignature(rawBody);

    const modifiedBody = Buffer.from(
      JSON.stringify({
        ...payload,
        amount: 4900,
      })
    );

    const result = isValidWebhookSignature(
      modifiedBody,
      signature,
      WEBHOOK_SECRET
    );

    expect(result).toBe(false);
  });

  it("should reject a signature with an incorrect format", () => {
    const result = isValidWebhookSignature(
      rawBody,
      "invalid-signature-format",
      WEBHOOK_SECRET
    );

    expect(result).toBe(false);
  });
});