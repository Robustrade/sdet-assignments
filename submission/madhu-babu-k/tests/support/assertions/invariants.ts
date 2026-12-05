import { isDeepStrictEqual } from 'node:util';
import type { TestContext } from '../context';

/** Plan prices from STRATEGY.md 4.1, kept here so the check does not trust the service's catalog. */
const PLAN_PRICES: Record<string, number> = { basic: 999, pro: 2999 };

type Rows = { id: string }[];
const ids = (rows: Rows) => rows.map((r) => r.id).join(', ');

/** The 7 global invariants of STRATEGY.md 9. Collects every violation, then throws once. */
export async function assertInvariants(ctx: TestContext): Promise<void> {
  const problems = [
    ...activeHasSuccessfulPayment(ctx),
    ...canceledIsTerminal(ctx),
    ...idsAreUnique(ctx),
    ...providerCallsMatchInvoices(ctx),
    ...(await apiMatchesDatabase(ctx)),
    ...activeHasNoFailedLatestInvoice(ctx),
    ...statusMatchesAuditLog(ctx),
  ];
  if (problems.length > 0) throw new Error(`Invariants broken:\n- ${problems.join('\n- ')}`);
}

/** 1. A refunded payment still counts as a successful one (A7). */
function activeHasSuccessfulPayment({ inspect }: TestContext): string[] {
  const rows = inspect.query<{ id: string }>(
    `SELECT s.id FROM subscriptions s
     WHERE s.status = 'active' AND NOT EXISTS (
       SELECT 1 FROM payments p JOIN invoices i ON i.id = p.invoice_id
       WHERE i.subscription_id = s.id AND p.status IN ('succeeded', 'refunded'))`,
  );
  return rows.length ? [`Invariant 1: active without a successful payment: ${ids(rows)}`] : [];
}

/** 2. */
function canceledIsTerminal({ inspect }: TestContext): string[] {
  const rows = inspect.query<{ id: string }>(
    `SELECT DISTINCT subscription_id AS id FROM subscription_transitions WHERE from_status = 'canceled'`,
  );
  return rows.length ? [`Invariant 2: transition out of canceled: ${ids(rows)}`] : [];
}

/** 3. Also enforced by the schema; checked here so a schema change cannot drop it silently. */
function idsAreUnique({ inspect }: TestContext): string[] {
  const events = inspect.query<{ id: string }>(
    'SELECT event_id AS id FROM webhook_events GROUP BY event_id HAVING COUNT(*) > 1',
  );
  const charges = inspect.query<{ id: string }>(
    `SELECT provider_charge_id AS id FROM payments WHERE provider_charge_id IS NOT NULL
     GROUP BY provider_charge_id HAVING COUNT(*) > 1`,
  );
  const problems = [];
  if (events.length) problems.push(`Invariant 3: duplicate webhook event_id: ${ids(events)}`);
  if (charges.length) problems.push(`Invariant 3: duplicate provider_charge_id: ${ids(charges)}`);
  return problems;
}

/** 4. Every invoice is one billing attempt: exactly one call, same amount, equal to the plan price. */
function providerCallsMatchInvoices({ inspect, provider }: TestContext): string[] {
  const invoices = inspect.query<{ id: string; amount: number; planId: string }>(
    `SELECT i.id, i.amount, s.plan_id AS planId FROM invoices i JOIN subscriptions s ON s.id = i.subscription_id`,
  );
  const problems = [];
  if (provider.calls.length !== invoices.length) {
    problems.push(`Invariant 4: ${provider.calls.length} provider calls for ${invoices.length} invoices`);
  }
  for (const invoice of invoices) {
    const calls = provider.calls.filter((c) => c.idempotencyKey === invoice.id);
    if (calls.length !== 1) {
      problems.push(`Invariant 4: invoice ${invoice.id} has ${calls.length} provider calls`);
    } else if (calls[0].amount !== invoice.amount || invoice.amount !== PLAN_PRICES[invoice.planId]) {
      problems.push(
        `Invariant 4: invoice ${invoice.id} amount ${invoice.amount}, call ${calls[0].amount}, plan ${invoice.planId} price ${PLAN_PRICES[invoice.planId]}`,
      );
    }
  }
  return problems;
}

/** 5. */
async function apiMatchesDatabase({ inspect, api }: TestContext): Promise<string[]> {
  const problems = [];
  for (const row of inspect.subscriptions()) {
    const latest = inspect.invoicesFor(row.id).at(-1);
    const expected = {
      id: row.id,
      customerId: row.customerId,
      planId: row.planId,
      status: row.status,
      trialEndsAt: row.trialEndsAt,
      canceledAt: row.canceledAt,
      latestInvoice: latest ? { id: latest.id, amount: latest.amount, currency: latest.currency, status: latest.status } : null,
    };
    const res = await api.get(row.id);
    if (res.status !== 200 || !isDeepStrictEqual(res.body, expected)) {
      problems.push(`Invariant 5: GET ${row.id} returned ${res.status} ${JSON.stringify(res.body)}, database has ${JSON.stringify(expected)}`);
    }
  }
  return problems;
}

/** 6. */
function activeHasNoFailedLatestInvoice({ inspect }: TestContext): string[] {
  const rows = inspect.query<{ id: string }>(
    `SELECT s.id FROM subscriptions s
     WHERE s.status = 'active'
       AND (SELECT status FROM invoices WHERE subscription_id = s.id ORDER BY rowid DESC LIMIT 1) = 'failed'`,
  );
  return rows.length ? [`Invariant 6: active with a failed latest invoice: ${ids(rows)}`] : [];
}

/** 7. */
function statusMatchesAuditLog({ inspect }: TestContext): string[] {
  const rows = inspect.query<{ id: string; status: string; lastTo: string | null }>(
    `SELECT s.id, s.status,
       (SELECT to_status FROM subscription_transitions t WHERE t.subscription_id = s.id ORDER BY t.id DESC LIMIT 1) AS lastTo
     FROM subscriptions s`,
  );
  return rows
    .filter((r) => r.lastTo !== r.status)
    .map((r) => `Invariant 7: ${r.id} status ${r.status} but last audit row says ${r.lastTo}`);
}
