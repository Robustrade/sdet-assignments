import { ChargeRequest, ChargeResult, PaymentProvider } from '../../src/service/paymentProviders';

type ProviderBehavior = 'succeed' | 'decline' | 'timeout';

export class FakePaymentProvider implements PaymentProvider {
  private behavior: ProviderBehavior = 'succeed';
  public readonly recordedCharges: ChargeRequest[] = [];

  willSucceed(): void {
    this.behavior = 'succeed';
  }

  willDecline(): void {
    this.behavior = 'decline';
  }

  willTimeout(): void {
    this.behavior = 'timeout';
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    this.recordedCharges.push(request);

    if (this.behavior === 'timeout') {
      throw new Error('ETIMEDOUT: Payment gateway timed out');
    }

    if (this.behavior === 'decline') {
      return { status: 'declined', declineReason: 'insufficient_funds' };
    }

    return {
      status: 'succeeded',
      providerRef: `ch_mock_${this.recordedCharges.length}`,
    };
  }
}