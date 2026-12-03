import { sleep } from "./timeout.mjs";

export async function withRetry(fn, {
  attempts = 3,
  baseMs = 1000,
  maxMs = 8000,
  factor = 2,
  shouldRetry = () => true,
  onRetry = null,
  signal = null,
} = {}) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    if (signal?.aborted) throw signal.reason || new Error("aborted");
    try {
      return await fn(i);
    } catch (error) {
      lastError = error;
      const retry = i < attempts - 1 && shouldRetry(error, i);
      if (!retry) throw error;
      const delay = Math.min(maxMs, baseMs * factor ** i);
      if (onRetry) onRetry({ error, attempt: i + 1, delayMs: delay });
      await sleep(delay, signal);
    }
  }
  throw lastError;
}
