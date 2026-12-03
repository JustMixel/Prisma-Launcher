import fs from "node:fs";
import { createRequire } from "node:module";
import { loadConfig } from "./config.mjs";
import { createLogger } from "./diagnostics/logger.mjs";
import { createStateStore } from "./state/store.mjs";
import { createWorkerClient } from "./control/worker-client.mjs";
import { acquireLock } from "./util/lock.mjs";
import { ERROR_CODES, makeInitialState } from "./contracts.mjs";
import { sleep } from "./util/timeout.mjs";
import { redactText } from "./util/redact.mjs";

const require = createRequire(import.meta.url);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function isTransientWorkerError(error) {
  const msg = String(error?.message || error || "");
  return /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|network|502|503|504/i.test(msg);
}

async function loginWorker(client, secretsPath) {
  const founder = readJson(secretsPath);
  if (!founder?.username || !founder?.password) {
    throw new Error("el archivo local de Founder está incompleto");
  }
  const session = await client.request("/api/auth/login", {
    method: "POST",
    body: { username: founder.username, password: founder.password },
  });
  if (!session?.token) throw new Error("el Worker no devolvió sesión");
  return session.token;
}

function loadLegacyAgent() {
  // CJS monolith; guarded by require.main === module.
  return require("../provision-agent.cjs");
}

export async function main(config = loadConfig()) {
  const logger = createLogger({ stateDir: config.stateDir, fileName: "agent-v2.log" });
  const log = logger.log;
  const store = createStateStore({ stateDir: config.stateDir });

  log("boot", "provision v2 iniciando", { mode: config.mode, maxItems: config.maxItems });

  let lock;
  try {
    lock = acquireLock({
      stateDir: config.stateDir,
      name: "provision-v2",
      meta: { mode: config.mode, pid: process.pid },
    });
  } catch (error) {
    if (error?.code === "LOCK_HELD") {
      log("lock", "otro runner v2 activo; saliendo sin colisionar", { pid: error.lock?.pid });
      return { ok: false, reason: "lock-held", lock: error.lock };
    }
    throw error;
  }

  let legacy = null;
  try {
    legacy = loadLegacyAgent();
  } catch (error) {
    log("boot", `no se pudo cargar adaptador legacy: ${redactText(error?.message || error)}`);
    lock.release();
    throw error;
  }

  if (config.requireProxy && Array.isArray(legacy.PROXY_LIST) && legacy.PROXY_LIST.length === 0) {
    log("proxy", "sin salidas; agente en espera, no reclama items ni expone la IP del host");
    // Stay alive but idle, same contract as v1.
    for (;;) await sleep(60000);
  }

  // Login with a temporary client, then recreate with token.
  const anonClient = createWorkerClient({ baseUrl: config.baseUrl, token: "", log });
  let token;
  try {
    token = await loginWorker(anonClient, config.secretsPath);
  } catch (error) {
    log("auth", `login falló: ${redactText(error?.message || error)}`);
    lock.release();
    throw error;
  }
  const worker = createWorkerClient({ baseUrl: config.baseUrl, token, log });
  log("worker", "sesión de Founder lista");

  let created = 0;
  let processed = 0;
  let pendingNext = null;
  let pendingWarm = null;
  let workerTransientStreak = 0;

  try {
    while (created < config.maxItems) {
      let data;
      try {
        data = pendingNext || await worker.next({ agentId: config.agentId });
        workerTransientStreak = 0;
      } catch (error) {
        pendingNext = null;
        if (isTransientWorkerError(error) || error?.code === "WORKER_TRANSIENT") {
          workerTransientStreak += 1;
          const delayMs = Math.min(1000 * 2 ** Math.max(0, workerTransientStreak - 1), 60000);
          log("worker", `fetch transitorio /next; reintentando en ${Math.round(delayMs / 1000)}s`, { streak: workerTransientStreak });
          await sleep(delayMs);
          continue;
        }
        throw error;
      }
      pendingNext = null;

      if (data?.job?.cancelRequested) {
        log("cancel", "job cancelado; se detiene el agente");
        break;
      }
      if (!data?.item) {
        if (config.mode !== "loop") break;
        await sleep(config.pollMs);
        continue;
      }

      const item = data.item;
      processed += 1;
      const leaseToken = item.leaseToken || item.lease_token || null;
      log("claim", `item ${item.bucket || item.id}`, { poolIndex: item.poolIndex, attempt: item.attempts, agentId: config.agentId, hasLease: Boolean(leaseToken) });

      // Ensure v2 state record exists / sync with worker item.
      const existing = store.load(item.id);
      const baseState = existing && existing.bucket === item.bucket
        ? { ...existing, attempt: Number(item.attempts || existing.attempt || 0), agentId: config.agentId, leaseToken }
        : makeInitialState({ item, agentId: config.agentId, leaseToken });
      store.save(baseState);

      const claim = legacy.createClaimGuard();
      let result;
      let heartbeatTimer = null;
      let heartbeatChain = Promise.resolve();
      let leaseLost = false;
      const clearHeartbeatTimer = () => {
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
      };
      const heartbeatOnce = async () => {
        heartbeatChain = heartbeatChain.then(async () => {
          if (leaseLost || claim.terminal) return;
          try {
            await worker.heartbeat({ itemId: item.id, leaseToken });
          } catch (error) {
            if (leaseLost || claim.terminal) return;
            const code = String(error?.code || "");
            if (code === ERROR_CODES.LEASE_EXPIRED || error?.status === 409) {
              leaseLost = true;
              claim.aborted = true;
              clearHeartbeatTimer();
              log("lease", "lease perdido durante ejecución; se detendrá el reporte", { itemId: item.id, bucket: item.bucket });
            } else {
              log("lease", `heartbeat falló: ${redactText(error?.message || error)}`, { itemId: item.id });
            }
          }
        }).catch(() => {});
        return heartbeatChain;
      };
      const stopHeartbeat = async () => {
        clearHeartbeatTimer();
        await heartbeatChain;
      };
      if (leaseToken) {
        heartbeatTimer = setInterval(heartbeatOnce, config.leaseHeartbeatMs);
        if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();
      }
      try {
        result = await legacy.withItemTimeout(
          legacy.processItem(config.baseUrl, token, item, pendingWarm, {
            leaseToken, agentId: config.agentId, claim
          }),
          config.itemTimeoutMs,
          `item ${item.bucket || item.id} sin progreso`,
          claim
        );
        pendingWarm = null;
      } catch (error) {
        await stopHeartbeat();
        pendingWarm = null;
        if (error?.itemTimeout) {
          claim.aborted = true;
          log("timeout", redactText(error.message), { itemId: item.id, bucket: item.bucket });
          await legacy.closeAllContexts().catch(() => {});
          if (!leaseLost && !claim.terminal) {
            await legacy.guardedReportFailure(
              claim, config.baseUrl, token, item.id, error, { leaseToken }
            ).catch(() => {});
          }
          result = { ok: false, cancelled: false, restart: false, aborted: true };
        } else if (isTransientWorkerError(error) || error?.code === "WORKER_TRANSIENT") {
          workerTransientStreak += 1;
          const delayMs = Math.min(1000 * 2 ** Math.max(0, workerTransientStreak - 1), 60000);
          log("worker", `fallo transitorio en /next o reporte; reintentando en ${Math.round(delayMs / 1000)}s`);
          await legacy.closeAllContexts().catch(() => {});
          await sleep(delayMs);
          // Let the worker reclaim/expire naturally; do not fake completion.
          continue;
        } else {
          throw error;
        }
      } finally {
        await stopHeartbeat();
      }
      if (leaseLost) {
        log("lease", "item abandonado por lease perdido; el worker lo reclamará", { itemId: item.id });
        await legacy.closeAllContexts().catch(() => {});
        continue;
      }
      if (claim.aborted) continue;

      if (result?.restart) {
        log("restart", "verificación superó el límite; el watchdog/runner debe reiniciar el agente");
        break;
      }
      if (result?.ok) created += 1;
      if (result?.cancelled) {
        log("cancel", "tarea cancelada; se detiene el agente");
        break;
      }
      if (result?.nextData) pendingNext = result.nextData;
      if (result?.warm) pendingWarm = result.warm;

      if (config.mode !== "loop" || created >= config.maxItems) break;
    }
  } finally {
    try { await legacy.closeAllContexts(); } catch {}
    lock.release();
  }

  log("done", `tareas atendidas ${processed} · cuentas creadas ${created}`);
  return { ok: true, processed, created };
}
