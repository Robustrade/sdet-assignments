import { createHmac } from "node:crypto";

export class WebhookSigner {
  constructor(private secret: string) {}

  sign(rawBody: string): string {
    return createHmac("sha256", this.secret).update(rawBody).digest("hex");
  }
}
