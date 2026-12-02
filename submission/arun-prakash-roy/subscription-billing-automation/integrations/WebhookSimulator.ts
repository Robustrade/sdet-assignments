import type { WebhooksApi } from "../clients/WebhooksApi.js";
import type { WebhookPayload } from "../src/types/billing.types.js";
import type { WebhookSigner } from "../helpers/WebhookSigner.js";

export class WebhookSimulator {
  constructor(
    private webhooksApi: WebhooksApi,
    private signer: WebhookSigner
  ) {}

  async deliver(payload: WebhookPayload) {
    const rawBody = JSON.stringify(payload);
    return this.webhooksApi.send(payload, this.signer.sign(rawBody));
  }

  async deliverWithSignature(
    payload: WebhookPayload,
    signature: string
  ) {
    return this.webhooksApi.send(payload, signature);
  }

  async deliverRaw(rawBody: string) {
    return this.webhooksApi.sendRaw(rawBody, this.signer.sign(rawBody));
  }
}
