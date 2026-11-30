import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ApiError } from '../domain/billing-policy.js';
import type { Notifier, PaymentProvider } from '../domain/types.js';
import { PlanCatalog } from '../domain/plans.js';
import { RecordingNotifier } from '../notifications/recording-notifier.js';
import {
  AuditLogRepository,
  CustomerRepository,
  InvoiceRepository,
  MemoryDatabase,
  SubscriptionRepository,
  WebhookEventRepository,
} from '../persistence/repositories.js';
import { BillingService } from './billing-service.js';

export interface AppDependencies {
  database?: MemoryDatabase;
  provider: PaymentProvider;
  notifier?: Notifier;
  plans?: PlanCatalog;
  webhookSecret: string;
}

export interface RunningApp {
  baseUrl: string;
  port: number;
  database: MemoryDatabase;
  service: BillingService;
  close: () => Promise<void>;
}

export async function startBillingApp(dependencies: AppDependencies): Promise<RunningApp> {
  const database = dependencies.database ?? new MemoryDatabase();
  const notifier = dependencies.notifier ?? new RecordingNotifier();
  const service = new BillingService({
    customers: new CustomerRepository(database),
    subscriptions: new SubscriptionRepository(database),
    invoices: new InvoiceRepository(database),
    webhooks: new WebhookEventRepository(database),
    audit: new AuditLogRepository(database),
    plans: dependencies.plans ?? PlanCatalog.createDefault(),
    payments: dependencies.provider,
    notifier,
    webhookSecret: dependencies.webhookSecret,
  });

  const server = createServer((request, response) => {
    void handleRequest(service, request, response);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Billing app did not bind to a TCP port');
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
    database,
    service,
    close: () => closeServer(server),
  };
}

async function handleRequest(service: BillingService, request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const body = await readBody(request);
    const result = await dispatch(service, request.method ?? 'GET', url.pathname, body, readSignature(request));
    sendJson(response, result.status, result.body);
  } catch (error) {
    if (error instanceof ApiError) {
      sendJson(response, error.status, { error: error.code, message: error.message });
      return;
    }
    const message = error instanceof Error ? error.message : 'Unexpected error';
    sendJson(response, 500, { error: 'internal_error', message });
  }
}

async function dispatch(
  service: BillingService,
  method: string,
  pathname: string,
  body: string,
  signature: string | undefined,
): Promise<{ status: number; body: unknown }> {
  if (method === 'POST' && pathname === '/subscriptions') {
    const created = await service.createSubscription(parseJsonObject(body));
    return { status: 201, body: created };
  }

  if (method === 'POST' && pathname === '/webhooks/payment-provider') {
    return { status: 200, body: service.handleWebhook(body, signature) };
  }

  const match = pathname.match(/^\/subscriptions\/([^/]+)(?:\/(cancel|bill))?$/);
  if (!match) {
    return { status: 404, body: { error: 'not_found', message: `No route for ${pathname}` } };
  }

  const id = decodeURIComponent(match[1]);
  const action = match[2];
  if (!action && method === 'GET') {
    return { status: 200, body: service.getSubscription(id) };
  }
  if (action === 'cancel' && method === 'POST') {
    return { status: 200, body: service.cancelSubscription(id) };
  }
  if (action === 'bill' && method === 'POST') {
    return { status: 200, body: await service.billSubscription(id) };
  }
  return { status: 405, body: { error: 'method_not_allowed', message: `${method} ${pathname} is not supported` } };
}

function parseJsonObject(body: string): unknown {
  if (body.trim() === '') {
    throw new ApiError(400, 'validation_error', 'Request body must be a JSON object');
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ApiError(400, 'validation_error', 'Request body is not valid JSON');
  }
}

function readSignature(request: IncomingMessage): string | undefined {
  const header = request.headers['x-provider-signature'];
  if (Array.isArray(header)) {
    return header[0];
  }
  return header;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
