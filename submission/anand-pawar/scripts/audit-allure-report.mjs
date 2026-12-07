import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const resultsDirectory = "allure-results";
const resultFiles = readdirSync(resultsDirectory).filter((name) => name.endsWith("-result.json"));

if (resultFiles.length === 0) {
  throw new Error("Allure audit failed: no test result files found.");
}

function flattenAttachments(steps, attachments = []) {
  for (const step of steps ?? []) {
    for (const attachment of step.attachments ?? []) {
      attachments.push(attachment);
    }
    flattenAttachments(step.steps, attachments);
  }
  return attachments;
}

let humanReadableTests = 0;
let httpEvidenceTests = 0;

for (const resultFile of resultFiles) {
  const result = JSON.parse(readFileSync(join(resultsDirectory, resultFile), "utf8"));

  if (!result.name || /^[0-9a-f-]{36}$/i.test(result.name)) {
    throw new Error(`Allure audit failed: test name is not human-readable in ${basename(resultFile)}.`);
  }

  if (!result.description) {
    throw new Error(`Allure audit failed: test description is missing for '${result.name}'.`);
  }

  humanReadableTests += 1;

  const labels = Object.fromEntries((result.labels ?? []).map((label) => [label.name, label.value]));
  if (!labels.feature || !labels.story || !labels.suite) {
    throw new Error(`Allure audit failed: suite metadata is incomplete for '${result.name}'.`);
  }

  const hasHttpParameters = (result.parameters ?? []).some((parameter) => parameter.name === "HTTP URL");
  if (!hasHttpParameters) continue;

  const attachments = flattenAttachments(result.steps);
  const names = attachments.map((attachment) => attachment.name);

  const hasPayload = names.some((name) => /Request payload/i.test(name));
  const hasResponse = names.some((name) => /Complete response/i.test(name));
  const hasCurl = names.some((name) => /Complete cURL/i.test(name));

  if (!hasPayload || !hasResponse || !hasCurl) {
    throw new Error(
      `Allure audit failed: HTTP evidence is incomplete for '${result.name}'. ` +
      `payload=${hasPayload}, response=${hasResponse}, curl=${hasCurl}.`
    );
  }

  httpEvidenceTests += 1;
}

console.log(
  `Allure audit passed: ${humanReadableTests} human-readable test results, ` +
  `${httpEvidenceTests} HTTP tests with payload, response, and cURL attachments.`
);
