import * as allure from "allure-js-commons";
import { afterEach, beforeEach, expect } from "vitest";
import {
  clearExecutionLog,
  getExecutionLog,
  setExecutionTestName
} from "../src/execution-log.js";

beforeEach(async () => {
  clearExecutionLog();
  const testName = expect.getState().currentTestName ?? "unknown test";
  setExecutionTestName(testName);

  const [suiteName, ...titleParts] = testName.split(" > ");
  const title = titleParts.join(" > ") || testName;

  await allure.epic("Subscription Billing Service");
  await allure.feature(suiteName || "Subscription Billing");
  await allure.story(title);
  await allure.suite(suiteName || "Subscription Billing");
  await allure.parameter("Test case", testName);
  await allure.description(
    `Automated validation for: ${title}. Execution evidence includes HTTP request payload, request headers, complete response, duration, and replayable cURL.`
  );

  const tags = ["api", "sdet"];
  if (/webhook|signature|idempot|stale/i.test(testName)) tags.push("webhook");
  if (/lifecycle|transition|active|past_due|canceled|trialing/i.test(testName)) tags.push("lifecycle");
  if (/provider|charge|retry|timeout|decline/i.test(testName)) tags.push("payment-provider");
  if (/persist|invoice|audit|repository/i.test(testName)) tags.push("persistence");
  await allure.tags(...tags);
});

afterEach(async () => {
  const testName = expect.getState().currentTestName ?? "unknown test";
  const exchanges = getExecutionLog();

  await allure.parameter("HTTP exchanges", exchanges.length.toString());

  for (const [index, exchange] of exchanges.entries()) {
    const exchangeName = `HTTP ${index + 1}: ${exchange.method} ${exchange.url} -> ${exchange.status} (${exchange.durationMs} ms)`;

    await allure.step(exchangeName, async () => {
      await allure.parameter("HTTP method", exchange.method);
      await allure.parameter("HTTP URL", exchange.url);
      await allure.parameter("HTTP status", exchange.status.toString());
      await allure.parameter("Duration ms", exchange.durationMs.toString());
    });

    await allure.attachment(
      `HTTP ${index + 1} - Request payload`,
      JSON.stringify(exchange.requestBody ?? null, null, 2),
      { contentType: "application/json" }
    );
    await allure.attachment(
      `HTTP ${index + 1} - Request headers`,
      JSON.stringify(exchange.requestHeaders, null, 2),
      { contentType: "application/json" }
    );
    await allure.attachment(
      `HTTP ${index + 1} - Complete response`,
      JSON.stringify({
        status: exchange.status,
        headers: exchange.responseHeaders,
        body: exchange.responseBody
      }, null, 2),
      { contentType: "application/json" }
    );
    await allure.attachment(
      `HTTP ${index + 1} - Complete cURL`,
      exchange.curl,
      { contentType: "text/plain" }
    );
  }

  await allure.attachment(
    "HTTP exchange log",
    JSON.stringify({ testName, exchanges }, null, 2),
    { contentType: "application/json" }
  );
});
