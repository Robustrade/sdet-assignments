import { randomUUID } from "node:crypto";
import type { TestContext } from "../fixtures/testContext.js";

export function createPendingInvoice(
  context: TestContext,
  subscriptionId: string,
  amount = 1900,
  currency = "USD"
): string {
  const invoiceId = `inv_${randomUUID()}`;
  const now = new Date().toISOString();
  context.invoices.create({
    id: invoiceId,
    subscriptionId,
    amount,
    currency,
    status: "pending",
    providerReference: null,
    createdAt: now,
    updatedAt: now,
  });
  return invoiceId;
}

export function getFirstInvoiceId(
  context: TestContext,
  subscriptionId: string
): string {
  const invoice = context.invoices.findBySubscription(subscriptionId)[0];
  if (!invoice) {
    throw new Error(`No invoice found for subscription ${subscriptionId}`);
  }
  return invoice.id;
}
