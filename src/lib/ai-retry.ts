export const AI_RETRY_BUDGET_MS = 90_000;

const AI_BACKOFF_CAP_MS = 10_000;

export function isTransientAiError(error: unknown): boolean {
  return /(429|503|RESOURCE_EXHAUSTED|UNAVAILABLE|overloaded|high demand|model.{0,12}(full|busy)|temporar|timed? ?out|econnreset|rate limit|quota|busy)/i.test(
    String(error || ""),
  );
}

export function isFatalAiError(error: unknown): boolean {
  return /(401|403|unauthori[sz]ed|invalid.{0,12}key|api key)/i.test(
    String(error || ""),
  );
}

export function isExhaustedAiError(error: unknown): boolean {
  return /(exceeded your current quota|check your plan and billing|insufficient_quota|daily limit|model.{0,20}not found|model.{0,20}does not exist|not found for API version|invalid model|does not support|unsupported.{0,20}(model|content|image))/i.test(
    String(error || ""),
  );
}

export function aiBackoffDelay(round: number): number {
  const step = Math.max(0, Math.min(4, Math.floor(round)));
  const base = Math.min(AI_BACKOFF_CAP_MS, 1000 * Math.pow(2, step));
  return base * (0.85 + Math.random() * 0.3);
}
