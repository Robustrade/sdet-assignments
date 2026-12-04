import crypto from "node:crypto";

export function isValidWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) {
    return false;
  }

  // Expected format: sha256=<hex digest>
  const prefix = "sha256=";

  if (!signatureHeader.startsWith(prefix)) {
    return false;
  }

  const receivedSignature = signatureHeader.slice(prefix.length);

  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");

  // Reject malformed or incorrect-length signatures.
  if (
    !/^[a-fA-F0-9]{64}$/.test(receivedSignature) ||
    receivedSignature.length !== expectedSignature.length
  ) {
    return false;
  }

  return crypto.timingSafeEqual(
    Buffer.from(receivedSignature, "hex"),
    Buffer.from(expectedSignature, "hex")
  );
}