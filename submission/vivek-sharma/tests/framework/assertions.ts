import type { Repositories } from './repositories';
import type { MockPaymentProvider } from './doubles';
import type { ChargeRequest } from '../../src/ports';
import type { SubscriptionStatus } from '../../src/stateMachine';

/** Assertions over HTTP responses (status + payload shape). */
export class ApiAssertions {
  static expectStatus(res: { status: number; body: unknown }, status: number): void {
    expect(res.status, `unexpected status, body=${JSON.stringify(res.body)}`).toBe(status);
  }

  static expectSubscriptionShape(body: unknown): void {
    expect(body).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        customer_id: expect.any(String),
        plan: expect.any(String),
        status: expect.stringMatching(/^(trialing|active|past_due|canceled)$/),
      }),
    );
  }

  static expectError(body: unknown): void {
    expect(body).toEqual(expect.objectContaining({ error: expect.any(String) }));
  }
}

/** Assertions over provider interactions: call count AND arguments. */
export class ProviderAssertions {
  static expectNoCharges(provider: MockPaymentProvider): void {
    expect(provider.callCount(), 'provider must not be called').toBe(0);
  }

  static expectChargedOnce(provider: MockPaymentProvider, expected: Partial<ChargeRequest>): void {
    expect(provider.callCount(), 'provider must be called exactly once').toBe(1);
    expect(provider.lastCall()).toEqual(expect.objectContaining(expected));
  }

  static expectChargeCount(provider: MockPaymentProvider, n: number): void {
    expect(provider.callCount()).toBe(n);
  }
}

/** Assertions over persisted state (through the repository, never inline SQL). */
export class DbAssertions {
  constructor(private readonly repos: Repositories) {}

  expectSubscriptionStatus(id: string, status: SubscriptionStatus): void {
    expect(this.repos.subscription(id)?.status).toBe(status);
  }

  expectNoSubscriptions(): void {
    expect(this.repos.subscriptionCount(), 'no subscription rows should exist').toBe(0);
  }

  expectInvoiceCount(subscriptionId: string, n: number): void {
    expect(this.repos.invoicesFor(subscriptionId)).toHaveLength(n);
  }

  expectNoInvoices(): void {
    expect(this.repos.invoiceCount(), 'no invoice rows should exist').toBe(0);
  }

  /** Duplicate delivery: exactly one "processed" row plus N "duplicate_noop" rows. */
  expectWebhookProcessedOnce(eventId: string, expectedDuplicates: number): void {
    const rows = this.repos.webhookEvents(eventId);
    expect(rows.filter((r) => r.outcome === 'processed')).toHaveLength(1);
    expect(rows.filter((r) => r.outcome === 'duplicate_noop')).toHaveLength(expectedDuplicates);
  }

  expectAuditTransitions(subscriptionId: string, expected: Array<[from: string | null, to: string]>): void {
    const rows = this.repos.auditFor(subscriptionId);
    expect(rows.map((r) => [r.from_status, r.to_status])).toEqual(expected);
  }
}

/**
 * Cross-cutting business invariants. Call `expectAll(subscriptionId)` at the end of
 * every scenario to catch contradictory persisted records.
 */
export class InvariantAssertions {
  constructor(private readonly repos: Repositories) {}

  /**
   * Never `active` without >= 1 successful, persisted payment record.
   * A refunded invoice was successfully paid first, so it still counts as a success record.
   */
  activeImpliesPaidInvoice(subscriptionId: string): void {
    if (this.repos.subscription(subscriptionId)?.status !== 'active') return;
    const succeeded = this.repos.invoicesFor(subscriptionId).filter((i) => i.status === 'paid' || i.status === 'refunded');
    expect(succeeded.length, 'active subscription must have a paid invoice').toBeGreaterThanOrEqual(1);
  }

  /** A canceled subscription is terminal: it has canceled_at and its last audit row is the cancellation. */
  canceledIsTerminal(subscriptionId: string): void {
    const sub = this.repos.subscription(subscriptionId);
    if (sub?.status !== 'canceled') return;
    expect(sub.canceled_at).not.toBeNull();
    expect(this.repos.auditFor(subscriptionId).at(-1)?.to_status).toBe('canceled');
  }

  timestampsCoherent(subscriptionId: string): void {
    const sub = this.repos.subscription(subscriptionId);
    if (!sub) return;
    expect(new Date(sub.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(sub.created_at).getTime());
  }

  /** Every state change has exactly one audit row; the chain is unbroken and ends at the current status. */
  auditChainConsistent(subscriptionId: string): void {
    const sub = this.repos.subscription(subscriptionId);
    const audit = this.repos.auditFor(subscriptionId);
    if (!sub || audit.length === 0) return;
    for (let i = 1; i < audit.length; i++) {
      expect(audit[i]?.from_status).toBe(audit[i - 1]?.to_status);
    }
    expect(audit.at(-1)?.to_status).toBe(sub.status);
  }

  /** A webhook event_id is never "processed" more than once. */
  noDuplicateProcessing(): void {
    const ids = this.repos
      .webhookEvents()
      .filter((e) => e.outcome !== 'duplicate_noop')
      .map((e) => e.event_id);
    expect(new Set(ids).size).toBe(ids.length);
  }

  expectAll(subscriptionId: string): void {
    this.activeImpliesPaidInvoice(subscriptionId);
    this.canceledIsTerminal(subscriptionId);
    this.timestampsCoherent(subscriptionId);
    this.auditChainConsistent(subscriptionId);
    this.noDuplicateProcessing();
  }
}
