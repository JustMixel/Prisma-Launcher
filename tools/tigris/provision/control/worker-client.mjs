import { withRetry } from "../util/retry.mjs";
import { redactText } from "../util/redact.mjs";
import { StageError, ERROR_CODES } from "../contracts.mjs";

function isTransient(error) {
  const msg = String(error?.message || error || "");
  return /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|network|502|503|504/i.test(msg);
}

export function createWorkerClient({ baseUrl, token, fetchImpl = fetch, log = () => {} }) {
  const base = String(baseUrl || "").replace(/\/$/, "");

  async function request(pathname, { method = "GET", body = null, timeoutMs = 30000 } = {}) {
    return withRetry(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(`${base}${pathname}`, {
          method,
          headers: {
            Accept: "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body != null ? { "Content-Type": "application/json" } : {}),
          },
          body: body == null ? undefined : JSON.stringify(body),
          signal: controller.signal,
        });
        const text = await res.text();
        let data = {};
        try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: redactText(text) }; }
        if (!res.ok) {
          const msg = String(data?.error || data?.message || text || "");
          const isLease = res.status === 409 && /lease/i.test(msg);
          const err = new StageError({
            stage: "worker",
            code: isLease ? ERROR_CODES.LEASE_EXPIRED : ERROR_CODES.WORKER_TRANSIENT,
            message: `worker ${res.status} ${pathname}`,
            retryable: !isLease && (res.status >= 500 || res.status === 429),
            diagnostics: { status: res.status, path: pathname, lease: isLease || undefined },
          });
          err.status = res.status;
          throw err;
        }
        return data;
      } catch (error) {
        if (error instanceof StageError) throw error;
        throw new StageError({
          stage: "worker",
          code: ERROR_CODES.WORKER_TRANSIENT,
          message: `worker request failed: ${redactText(error?.message || error)}`,
          retryable: true,
          diagnostics: { path: pathname, method },
          cause: error,
        });
      } finally {
        clearTimeout(timer);
      }
    }, {
      attempts: 4,
      baseMs: 1000,
      maxMs: 8000,
      shouldRetry: (err) => Boolean(err?.retryable) || isTransient(err),
      onRetry: ({ attempt, delayMs, error }) => log("worker", `transitorio ${pathname}; intento ${attempt}; reintentando en ${delayMs}ms`, { code: error?.code }),
    });
  }

  return {
    request,
    next: ({ agentId } = {}) => {
      const qs = agentId ? `?agentId=${encodeURIComponent(agentId)}` : "";
      return request(`/api/admin/provision/next${qs}`);
    },
    heartbeat: ({ itemId, leaseToken }) => request("/api/admin/provision/heartbeat", {
      method: "POST",
      body: { itemId, leaseToken },
      timeoutMs: 15000,
    }),
    complete: (itemId, body) => request(`/api/admin/provision/items/${itemId}/complete`, { method: "POST", body }),
    fail: (itemId, body) => request(`/api/admin/provision/items/${itemId}/fail`, { method: "POST", body }),
    status: () => request("/api/admin/provision/status"),
  };
}
