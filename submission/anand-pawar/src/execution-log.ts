import pino from "pino";
import { mkdirSync, writeFileSync } from "node:fs";

export interface HttpExchange {
  testName: string;
  timestamp: string;
  durationMs: number;
  method: string;
  url: string;
  requestHeaders: Record<string, string | string[] | undefined>;
  requestBody: unknown;
  status: number;
  responseHeaders: Record<string, string | string[] | number | undefined>;
  responseBody: unknown;
  curl: string;
}

mkdirSync("logs", { recursive: true });
writeFileSync("logs/test-execution.ndjson", "");

const logger = pino(
  { level: "info", base: null, timestamp: pino.stdTimeFunctions.isoTime },
  pino.destination({ dest: "logs/test-execution.ndjson", sync: true })
);

let currentTestName = "setup";
const exchanges: HttpExchange[] = [];

export function setExecutionTestName(testName: string): void {
  currentTestName = testName;
}

export function clearExecutionLog(): void {
  exchanges.length = 0;
}

export function getExecutionLog(): HttpExchange[] {
  return [...exchanges];
}

function serializeBody(body: unknown): string {
  if (body === undefined) return "";
  if (typeof body === "string") return body;
  return JSON.stringify(body, null, 2);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function recordHttpExchange(exchange: Omit<HttpExchange, "testName" | "timestamp" | "curl"> & {
  timestamp?: string;
  curl?: string;
}): HttpExchange {
  const requestBodyText = serializeBody(exchange.requestBody);
  const headers = Object.entries(exchange.requestHeaders)
    .filter(([name]) => !["host", "connection", "content-length"].includes(name.toLowerCase()))
    .map(([name, value]) => `-H ${shellQuote(`${name}: ${Array.isArray(value) ? value.join(", ") : value ?? ""}`)}`);
  const curl = [
    "curl",
    "--request",
    exchange.method,
    shellQuote(exchange.url),
    ...headers,
    requestBodyText ? `--data-raw ${shellQuote(requestBodyText)}` : ""
  ].filter(Boolean).join(" ");

  const complete: HttpExchange = {
    testName: currentTestName,
    timestamp: exchange.timestamp ?? new Date().toISOString(),
    durationMs: exchange.durationMs,
    method: exchange.method,
    url: exchange.url,
    requestHeaders: exchange.requestHeaders,
    requestBody: exchange.requestBody,
    status: exchange.status,
    responseHeaders: exchange.responseHeaders,
    responseBody: exchange.responseBody,
    curl
  };

  exchanges.push(complete);
  logger.info(complete, "http exchange");
  return complete;
}
