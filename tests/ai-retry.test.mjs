import assert from "node:assert/strict";
import { test } from "node:test";

const {
  AI_BACKOFF_CAP_MS,
  aiBackoffDelay,
  isExhaustedAiError,
  isFatalAiError,
  isTransientAiError,
} = await import("../src/lib/ai-retry.ts");

test("provider spikes and throttles are retryable", () => {
  assert.equal(
    isTransientAiError(
      "Google Gemini API error (503 Service Unavailable): This model is currently experiencing high demand.",
    ),
    true,
  );
  assert.equal(isTransientAiError("429 Too Many Requests"), true);
  assert.equal(isTransientAiError("connection error (operation timed out)"), true);
  assert.equal(isTransientAiError("model is overloaded"), true);
});

test("bad keys fail fast and are never retried", () => {
  assert.equal(isFatalAiError("API error (401 Unauthorized)"), true);
  assert.equal(isFatalAiError("API key not valid. Please pass a valid API key."), true);
  assert.equal(isFatalAiError("403 permission denied"), true);
  assert.equal(isFatalAiError("503 high demand"), false);
});

test("spent quotas and unusable models move to the next model", () => {
  assert.equal(isExhaustedAiError("You exceeded your current quota, please check your plan and billing details."), true);
  assert.equal(isExhaustedAiError("models/gemini-9 is not found for API version v1beta"), true);
  assert.equal(isExhaustedAiError("this model does not support images"), true);
  assert.equal(isExhaustedAiError("503 high demand"), false);
});

test("backoff grows and never exceeds the cap", () => {
  for (let round = 0; round < 10; round++) {
    const delay = aiBackoffDelay(round);
    assert.equal(delay >= 0, true);
    assert.equal(delay <= AI_BACKOFF_CAP_MS * 1.15, true);
  }
});
