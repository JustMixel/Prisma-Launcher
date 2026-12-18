import {
    AUTHENTICATED_RATE_LIMIT_MAX,
    PROVISION_AGENT_LOST_DISCARD_ERROR,
    PROVISION_AGENT_LOST_ERROR,
    PROVISION_BUCKET_NAME_UNAVAILABLE_ERROR,
    PROVISION_BUCKET_ORPHANED_ERROR,
    PROVISION_BUCKET_UNCONFIRMED_ERROR,
    PROVISION_LEGACY_AGENT_LOST_ERROR,
    PROVISION_LEASE_GRACE_SECONDS,
    PROVISION_MAX_ATTEMPTS,
    PROVISION_MAX_NEXT_POOL_INDEX,
    PROVISION_RESOLUTION_EXHAUSTED_ERROR,
    PROVISION_REVIVE_CLAIM_GRACE_SECONDS,
    PROVISION_STALE_CLAIM_MINUTES,
    PROVISION_VERIFY_DISCARD_ERROR,
    PROVISION_VERIFY_TIMEOUT_RETRY_MS,
    provisionBackoffMs
} from "../config.js";
import { verifyUserPassword } from "./auth.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { badRequest, conflict, notFound } from "./errors.js";
import { json, rateLimit, readJson } from "./http.js";
import { uuid } from "./ids.js";
import {
    validateProvisionBucketShape,
    validateProvisionCompleteInput,
    validateProvisionConfigInput,
    validateProvisionFailInput,
    validateProvisionHeartbeatInput,
    validateProvisionRunInput
} from "./validation.js";

const ITEM_PATH = /^\/api\/admin\/provision\/items\/([^/]+)\/(complete|fail|reveal|retry)$/;
const VERIFY_TIMEOUT_FAILURE = /^verify:\s*verificaci[oó]n no completada en \d+s$/;
// El agente aborta cuando el pool no tiene ninguna salida sana. No es un fallo
// del bucket: reintentarlo o pasar al siguiente sólo repite el aborto, así que
// el /fail cierra la corrida completa en vez de reencolar.
const PROXY_POOL_EXHAUSTED_FAILURE = /^proxy:\s*sin salidas (?:sanas para el registro|utilizables para el navegador)\b/i;
const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

function audit(repository, user, action, targetType, targetId, metadata = {}) {
    return repository.insertAudit({
        id: uuid(),
        actorId: String(user.id),
        action,
        targetType,
        targetId: targetId || null,
        metadata,
        createdAt: new Date().toISOString()
    });
}

function publicJob(job) {
    if (!job) return null;
    return {
        id: job.id,
        status: job.status,
        requestedCount: Number(job.requested_count ?? job.requestedCount ?? 0),
        createdCount: Number(job.created_count ?? job.createdCount ?? 0),
        failedCount: Number(job.failed_count ?? job.failedCount ?? 0),
        createdBy: job.created_by ?? job.createdBy ?? null,
        createdAt: job.created_at ?? job.createdAt,
        startedAt: job.started_at ?? job.startedAt ?? null,
        finishedAt: job.finished_at ?? job.finishedAt ?? null,
        nextRunAt: job.next_run_at ?? job.nextRunAt ?? null,
        cancelRequested: Number(job.cancel_requested ?? job.cancelRequested ?? 0) === 1
    };
}

function publicItem(item, { includeLeaseToken = false } = {}) {
    if (!item) return null;
    const out = {
        id: item.id,
        jobId: item.job_id || item.jobId,
        poolIndex: Number(item.pool_index ?? item.poolIndex ?? 0),
        bucket: item.bucket,
        email: item.email || null,
        status: item.status,
        attempts: Number(item.attempts || 0),
        accountId: item.account_id || null,
        error: item.error || null,
        nextRunAt: item.next_run_at || null,
        claimedAt: item.claimed_at || null,
        completedAt: item.completed_at || null,
        agentId: item.agent_id || null,
        heartbeatAt: item.heartbeat_at || null,
        leaseExpiresAt: item.lease_expires_at || null,
        createdAt: item.created_at,
        updatedAt: item.updated_at
    };
    if (includeLeaseToken) out.leaseToken = item.lease_token || null;
    return out;
}

function nextPoolIndex(accounts, items) {
    let index = accounts.length + 1;
    for (const account of accounts) {
        const match = /^Prisma Pool Bucket (\d+)$/.exec(String(account.name || ""));
        if (match) index = Math.max(index, Number(match[1]) + 1);
    }
    for (const item of items) {
        index = Math.max(index, Number(item.pool_index || 0) + 1);
    }
    return index;
}

function bucketCandidates(config, startIndex, count, usedBuckets, usedIndices = new Set()) {
    const candidates = [];
    let poolIndex = Math.max(1, startIndex);
    while (candidates.length < count) {
        const bucket = `${config.bucketPrefix}${poolIndex}${config.bucketSuffix}`;
        if (!usedBuckets.has(bucket) && !usedIndices.has(poolIndex)) {
            if (bucket.length < 3 || bucket.length > 63 || !BUCKET_RE.test(bucket)) {
                throw badRequest("La configuración actual genera un bucket no válido.");
            }
            candidates.push({ poolIndex, bucket });
            usedBuckets.add(bucket);
            usedIndices.add(poolIndex);
        }
        poolIndex += 1;
        if (poolIndex > PROVISION_MAX_NEXT_POOL_INDEX) {
            throw conflict("No quedan índices de pool disponibles.");
        }
    }
    return candidates;
}

function jobProgress(job) {
    return {
        requested: Number(job.requested_count ?? job.requestedCount ?? 0),
        done: Number(job.created_count ?? job.createdCount ?? 0) +
            Number(job.failed_count ?? job.failedCount ?? 0)
    };
}

async function nextBucketCandidate(repository, config, { excludeJobId = null } = {}) {
    const accounts = await repository.listAccounts();
    const existingItems = await repository.listProvisionItems({ limit: 1000 });
    // Un intento cerrado sin cuenta de otro job no quema su bucket: se reencola.
    // Cuentas reales, tareas abiertas, agentes caídos y nombres rechazados por
    // el namespace global sí reservan bucket. El índice nunca se reutiliza
    // dentro del job que acaba de agotar sus intentos.
    const blockedErrors = [
        PROVISION_AGENT_LOST_ERROR,
        PROVISION_LEGACY_AGENT_LOST_ERROR,
        PROVISION_RESOLUTION_EXHAUSTED_ERROR,
        PROVISION_BUCKET_NAME_UNAVAILABLE_ERROR,
        PROVISION_BUCKET_ORPHANED_ERROR,
        PROVISION_BUCKET_UNCONFIRMED_ERROR
    ];
    const floorIndex = Number(config.nextPoolIndex || 1);
    const expectedBucket = (index) => `${config.bucketPrefix}${index}${config.bucketSuffix}`;
    const reusableItems = existingItems
        .filter((item) => {
            const index = Number(item.pool_index || 0);
            const jobId = String(item.job_id || item.jobId || "");
            return index >= floorIndex &&
                !item.account_id &&
                ["failed", "cancelled"].includes(item.status) &&
                jobId !== String(excludeJobId || "") &&
                !blockedErrors.some((marker) => String(item.error || "").includes(marker)) &&
                String(item.bucket || "") === expectedBucket(index);
        })
        .sort((left, right) =>
            Number(left.pool_index || 0) - Number(right.pool_index || 0));
    const reusableIndices = new Set(reusableItems.map((item) => Number(item.pool_index || 0)));
    const usedBuckets = new Set(accounts.map((account) => String(account.bucket || "")));
    const usedIndices = new Set();
    for (const item of existingItems) {
        const index = Number(item.pool_index || 0);
        if (!reusableIndices.has(index)) usedBuckets.add(String(item.bucket || ""));
        usedIndices.add(index);
    }
    for (const item of reusableItems) {
        const bucket = String(item.bucket || "");
        if (usedBuckets.has(bucket)) continue;
        return {
            poolIndex: Number(item.pool_index || 0),
            bucket,
            reuseItemId: item.id
        };
    }
    const startIndex = Math.max(
        nextPoolIndex(accounts, existingItems),
        floorIndex
    );
    return bucketCandidates(config, startIndex, 1, usedBuckets, usedIndices)[0];
}

async function queueProvisionCandidate(repository, jobId, candidate) {
    if (candidate.reuseItemId && typeof repository.reuseProvisionItem === "function") {
        const reused = await repository.reuseProvisionItem(candidate.reuseItemId, {
            jobId,
            now: new Date().toISOString()
        });
        if (reused) return reused;
    }
    const item = {
        id: uuid(),
        jobId,
        poolIndex: candidate.poolIndex,
        bucket: candidate.bucket
    };
    await repository.insertProvisionItems([item]);
    return item;
}

// Sólo existe una tarea activa por job. La siguiente se encola cuando la
// anterior termina en éxito o agota sus intentos; nunca se crean N items.
async function appendNextItem(repository, config, job, user, reason) {
    if (!job || job.status === "cancelled" ||
        Number(job.cancel_requested ?? job.cancelRequested ?? 0) === 1) {
        return null;
    }
    const progress = jobProgress(job);
    if (progress.done >= progress.requested) return null;
    const candidate = await nextBucketCandidate(repository, config, {
        excludeJobId: job.id
    });
    const item = await queueProvisionCandidate(repository, job.id, candidate);
    if (typeof repository.reopenProvisionJob === "function") {
        await repository.reopenProvisionJob(job.id, new Date().toISOString());
    }
    await audit(repository, user, "provision.item.queued", "provision-item", item.id, {
        bucket: item.bucket,
        poolIndex: item.poolIndex,
        reused: Boolean(candidate.reuseItemId),
        reason
    });
    return item;
}

async function advanceProvisionJob(repository, config, jobId, user, reason) {
    const job = await repository.getProvisionJob(jobId);
    const item = await appendNextItem(repository, config, job, user, reason);
    if (!item && job && job.status !== "cancelled") {
        await repository.finalizeProvisionJob(jobId, new Date().toISOString());
    }
    return item;
}

// Cierre compartido de /stop y del fallo terminal por pool agotado: cancela
// jobs/items activos, conserva `enabled` y reprograma la próxima corrida.
async function stopProvisionRun(repository, user, now, reason = "manual") {
    const config = await repository.getProvisionConfig();
    const stamp = new Date(now).toISOString();
    const nextRunAt = new Date(
        new Date(stamp).getTime() + Number(config.intervalHours) * 60 * 60 * 1000
    ).toISOString();
    const counts = typeof repository.stopProvision === "function"
        ? await repository.stopProvision(stamp, nextRunAt)
        : await repository.cancelProvision(stamp);
    await audit(repository, user, "provision.stopped", "provision-config", "default", {
        jobs: counts.jobs,
        items: counts.items,
        reason
    });
    return counts;
}

// Piso monotonico: el indice del item completado nunca se recicla aunque se
// limpie el historial. Se persiste antes de encolar el siguiente candidato.
async function persistPoolIndexFloor(repository, config, poolIndex) {
    const current = Number(config?.nextPoolIndex || 1);
    const floor = Math.min(
        PROVISION_MAX_NEXT_POOL_INDEX,
        Math.max(current, Number(poolIndex || 0) + 1)
    );
    if (floor <= current) return config;
    const updated = await repository.upsertProvisionConfig({ ...config, nextPoolIndex: floor });
    return updated || { ...config, nextPoolIndex: floor };
}

async function listJobItems(repository, jobId) {
    const items = await repository.listProvisionItems({ jobId });
    return items.map(publicItem);
}

// Un agente que deja de reportar no reclaima su tarea: el bucket vuelve a la
// cola con backoff. Al tope se conserva el mismo bucket con buzón nuevo.
async function closeDeadAgents(repository, user) {
    if (typeof repository.expireStaleProvisionItems !== "function") return;
    const now = Date.now();
    const staleBefore = new Date(
        now - PROVISION_STALE_CLAIM_MINUTES * 60 * 1000
    ).toISOString();
    const expired = await repository.expireStaleProvisionItems(
        new Date(now).toISOString(),
        staleBefore
    );
    for (const entry of expired) {
        await audit(repository, user, "provision.item.agent_lost", "provision-job", entry.jobId, {
            itemId: entry.itemId,
            final: entry.final,
            discarded: Boolean(entry.discarded),
            staleBefore
        });
    }
    await reconcileUnresolvedBuckets(repository, user);
}

// El cliente confirma que el proceso local murió. Los claims recientes se
// liberan de inmediato; cada muerte cuenta como un intento del mismo bucket.
async function reviveDeadAgents(repository, user) {
    if (typeof repository.releaseProvisionClaims !== "function") {
        return { released: [], requeued: [] };
    }
    const now = new Date();
    const staleBefore = new Date(
        now.getTime() - PROVISION_REVIVE_CLAIM_GRACE_SECONDS * 1000
    ).toISOString();
    const released = await repository.releaseProvisionClaims(now.toISOString(), staleBefore);
    for (const entry of released) {
        await audit(repository, user, "provision.item.agent_revived", "provision-job", entry.jobId, {
            itemId: entry.itemId,
            final: entry.final,
            discarded: Boolean(entry.discarded),
            staleBefore
        });
    }
    const requeued = await reconcileUnresolvedBuckets(repository, user);
    return { released, requeued };
}

// Check posterior al cierre del agente: todo bucket con error de desconexión
// y sin cuenta real vuelve a intentarse. El reemplazo creado mientras tanto
// se cancela para mantener una sola tarea activa por job.
async function reconcileUnresolvedBuckets(repository, user) {
    if (typeof repository.listUnresolvedProvisionItems !== "function" ||
        typeof repository.requeueUnresolvedProvisionItem !== "function") {
        return [];
    }
    const nowIso = new Date().toISOString();
    const unresolved = await repository.listUnresolvedProvisionItems();
    const requeued = [];
    for (const item of unresolved) {
        const result = await repository.requeueUnresolvedProvisionItem(item.id, {
            now: nowIso,
            nextRunAt: nowIso
        });
        if (!result) continue;
        requeued.push(result);
        await audit(repository, user, "provision.item.resolution_queued", "provision-item", item.id, {
            bucket: item.bucket,
            poolIndex: Number(item.pool_index || 0)
        });
    }
    return requeued;
}

async function enqueue(request, env, repository, user, input = {}, { scheduled = false } = {}) {
    const config = await repository.getProvisionConfig();
    const count = input.count || config.batchSize;
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    if (typeof repository.cancelEmptyProvisionJobs === "function") {
        await repository.cancelEmptyProvisionJobs(now.toISOString());
    }
    const usedToday = await repository.countProvisionJobsSince(`${day}T00:00:00.000Z`);
    if (usedToday + count > config.maxPerDay) {
        throw conflict("El lote excede el tope diario de cuentas configurado.");
    }

    const active = await repository.activeProvisionJob();
    if (active) {
        return {
            job: publicJob(active),
            items: await listJobItems(repository, active.id),
            created: false,
            reason: "active-job"
        };
    }

    const idempotencyKey = input.idempotencyKey ||
        (scheduled ? `scheduled:${day}:${count}` : `manual:${uuid()}`);
    const inserted = await repository.insertProvisionJob({
        id: uuid(),
        idempotencyKey,
        requestedCount: count,
        createdBy: scheduled ? "scheduler" : String(user.id),
        createdAt: now.toISOString(),
        nextRunAt: now.toISOString()
    });

    if (!inserted.created) {
        const job = await repository.getProvisionJob(inserted.job.id);
        return {
            job: publicJob(job),
            items: await listJobItems(repository, job.id),
            created: false,
            reason: "idempotent"
        };
    }

    const candidate = await nextBucketCandidate(repository, config, {
        excludeJobId: inserted.job.id
    });
    const item = await queueProvisionCandidate(repository, inserted.job.id, candidate);
    const items = [item];

    await audit(repository, user, "provision.run.created", "provision-job", inserted.job.id, {
        requestedCount: count,
        scheduled,
        bucketPrefix: config.bucketPrefix,
        bucketSuffix: config.bucketSuffix
    });

    return {
        job: publicJob(await repository.getProvisionJob(inserted.job.id)),
        items: await listJobItems(repository, inserted.job.id),
        created: true
    };
}

async function ensureBucketIsFree(repository, bucket) {
    const accounts = await repository.listAccounts();
    if (accounts.some((account) => String(account.bucket || "") === String(bucket || ""))) {
        throw conflict("El bucket ya pertenece a una cuenta del pool.");
    }
}

async function ensureEmailIsFree(repository, email, currentItemId) {
    const accounts = await repository.listAccounts();
    const normalized = String(email).toLowerCase();
    if (accounts.some((account) => String(account.email || "").toLowerCase() === normalized)) {
        throw conflict("El email ya pertenece a una cuenta del pool.");
    }
    const items = await repository.listProvisionItems({ limit: 1000 });
    if (items.some((item) => item.id !== currentItemId &&
        String(item.email || "").toLowerCase() === normalized)) {
        throw conflict("El email ya está asignado a otra tarea del pool.");
    }
}

export async function handleProvision(request, env, repository, provider, pathname, user) {
    if (!pathname.startsWith("/api/admin/provision/")) return null;
    rateLimit(request, "provision", AUTHENTICATED_RATE_LIMIT_MAX);

    if (pathname === "/api/admin/provision/config" && request.method === "GET") {
        return json(request, env, { config: await repository.getProvisionConfig() });
    }

    if (pathname === "/api/admin/provision/config" && request.method === "PATCH") {
        const patch = validateProvisionConfigInput(await readJson(request));
        const current = await repository.getProvisionConfig();
        const next = { ...current, ...patch };
        validateProvisionBucketShape(next.bucketPrefix, next.bucketSuffix);
        if (next.enabled && !current.enabled && !next.nextRunAt) {
            next.nextRunAt = new Date().toISOString();
        }
        next.updatedAt = new Date().toISOString();
        next.updatedBy = String(user.id);
        const config = await repository.upsertProvisionConfig(next);
        await audit(repository, user, "provision.config.updated", "provision-config", "default", {
            fields: Object.keys(patch)
        });
        return json(request, env, { config });
    }

    if (pathname === "/api/admin/provision/run" && request.method === "POST") {
        const input = validateProvisionRunInput(await readJson(request));
        return json(request, env, await enqueue(request, env, repository, user, input));
    }

    if (pathname === "/api/admin/provision/status" && request.method === "GET") {
        const config = await repository.getProvisionConfig();
        const jobs = (await repository.listProvisionJobs()).map(publicJob);
        const items = (await repository.listProvisionItems()).map((item) => publicItem(item));
        const running = jobs.filter((job) => ["pending", "running"].includes(job.status)).length;
        const completed = items.filter((item) => item.status === "completed").length;
        const failed = items.filter((item) => item.status === "failed").length;
        const cancelled = items.filter((item) => item.status === "cancelled").length;
        return json(request, env, {
            config,
            jobs,
            items,
            totals: { jobs: jobs.length, running, completed, failed, cancelled }
        });
    }

    if (pathname === "/api/admin/provision/next" && request.method === "GET") {
        const config = await repository.getProvisionConfig();
        const now = Date.now();
        const nowIso = new Date(now).toISOString();
        if (config.enabled) {
            const due = !config.nextRunAt || Date.parse(config.nextRunAt) <= now;
            if (due) {
                const nextRunAt = new Date(now + config.intervalHours * 60 * 60 * 1000).toISOString();
                await repository.markProvisionRunScheduled(nextRunAt);
                await enqueue(request, env, repository, user, { count: config.batchSize }, { scheduled: true });
            }
        }
        await closeDeadAgents(repository, user);
        const url = new URL(request.url);
        const agentId = String(
            url.searchParams.get("agentId") ||
            request.headers.get("x-provision-agent-id") ||
            ""
        ).trim().slice(0, 120) || null;
        const item = await repository.claimProvisionItem(nowIso, { agentId });
        const job = item
            ? await repository.getProvisionJob(item.job_id)
            : await repository.activeProvisionJob();
        return json(request, env, {
            item: publicItem(item, { includeLeaseToken: true }),
            job: publicJob(job),
            config: await repository.getProvisionConfig()
        });
    }

    if (pathname === "/api/admin/provision/heartbeat" && request.method === "POST") {
        const input = validateProvisionHeartbeatInput(await readJson(request));
        const item = await repository.heartbeatProvisionItem(
            input.itemId,
            input.leaseToken,
            new Date().toISOString()
        );
        return json(request, env, { ok: true, item: publicItem(item, { includeLeaseToken: true }) });
    }

    if (pathname === "/api/admin/provision/revive" && request.method === "POST") {
        await readJson(request);
        const result = await reviveDeadAgents(repository, user);
        return json(request, env, { ok: true, released: result.released, requeued: result.requeued });
    }

    if (pathname === "/api/admin/provision/stop" && request.method === "POST") {
        await readJson(request);
        const counts = await stopProvisionRun(repository, user, new Date(), "manual");
        return json(request, env, { ok: true, ...counts, config: await repository.getProvisionConfig() });
    }

    if (pathname === "/api/admin/provision/cancel" && request.method === "POST") {
        await readJson(request);
        const counts = await repository.cancelProvision(new Date().toISOString());
        const config = await repository.getProvisionConfig();
        await audit(repository, user, "provision.cancelled", "provision-config", "default", {
            jobs: counts.jobs,
            items: counts.items
        });
        return json(request, env, { ok: true, ...counts, config });
    }

    if (pathname === "/api/admin/provision/history" && request.method === "DELETE") {
        await readJson(request);
        const counts = await repository.clearProvisionHistory();
        await audit(repository, user, "provision.history.cleared", "provision-config", "default", counts);
        return json(request, env, { ok: true, ...counts });
    }

    const match = ITEM_PATH.exec(pathname);
    if (match) {
        const [, itemId, action] = match;
        const item = await repository.getProvisionItem(itemId);
        if (!item) throw notFound("La tarea de aprovisionamiento no existe.");

        if (action === "retry" && request.method === "POST") {
            await readJson(request);
            await ensureBucketIsFree(repository, item.bucket);
            const now = new Date().toISOString();
            const staleBefore = new Date(
                Date.now() - PROVISION_STALE_CLAIM_MINUTES * 60 * 1000
            ).toISOString();
            const leaseBefore = new Date(
                Date.now() - PROVISION_LEASE_GRACE_SECONDS * 1000
            ).toISOString();
            const retried = await repository.retryProvisionItem(item.id, { now, staleBefore, leaseBefore });
            await audit(repository, user, "provision.item.manual_retry", "provision-item", item.id, {
                bucket: item.bucket,
                poolIndex: Number(item.pool_index),
                previousStatus: item.status
            });
            return json(request, env, {
                item: publicItem(retried),
                job: publicJob(await repository.getProvisionJob(item.job_id))
            });
        }

        if (action === "complete" && request.method === "POST") {
            const input = validateProvisionCompleteInput(await readJson(request));
            if (input.accountId) {
                throw badRequest("El aprovisionamiento siempre crea una cuenta nueva.");
            }
            await ensureBucketIsFree(repository, item.bucket);
            await ensureEmailIsFree(repository, input.email, item.id);
            await provider.verifyCredentials(input.accessKeyId, input.secretAccessKey, item.bucket);
            const [password, secret] = await Promise.all([
                encryptSecret(env, input.password),
                encryptSecret(env, input.secretAccessKey)
            ]);
            const completed = await repository.completeProvisionItem(item.id, {
                email: input.email,
                password,
                secret,
                accessKeyId: input.accessKeyId,
                leaseToken: input.leaseToken || null
            });
            await audit(repository, user, "provision.item.completed", "provision-item", item.id, {
                bucket: item.bucket,
                poolIndex: Number(item.pool_index)
            });
            const configForNextItem = await persistPoolIndexFloor(
                repository,
                await repository.getProvisionConfig(),
                item.pool_index
            );
            await advanceProvisionJob(
                repository,
                configForNextItem,
                item.job_id,
                user,
                "completed"
            );
            return json(request, env, { item: publicItem(completed) });
        }

        if (action === "fail" && request.method === "POST") {
            const input = validateProvisionFailInput(await readJson(request));
            const attempts = Number(item.attempts || 0);
            const errorText = String(input.error || "");
            const blockedBucketFailure = [PROVISION_BUCKET_NAME_UNAVAILABLE_ERROR, PROVISION_BUCKET_UNCONFIRMED_ERROR, PROVISION_BUCKET_ORPHANED_ERROR]
                .some((marker) => errorText.includes(marker));
            const proxyPoolExhausted = PROXY_POOL_EXHAUSTED_FAILURE.test(errorText.trim());
            const final = proxyPoolExhausted || blockedBucketFailure || attempts >= PROVISION_MAX_ATTEMPTS;
            const now = new Date().toISOString();
            const timeoutFailure = VERIFY_TIMEOUT_FAILURE.test(errorText.trim());
            // El agente marca la ventana del rate limit de Auth0 en el error.
            // Reintentar antes de esa hora sólo quema intentos del item.
            const rateLimitUntil = (() => {
                const match = /rate-limited-until=([0-9T:.Z-]+)/i.exec(errorText);
                const at = match ? Date.parse(match[1]) : NaN;
                return Number.isFinite(at) ? at : 0;
            })();
            const retryAt = Date.now() + (timeoutFailure
                ? PROVISION_VERIFY_TIMEOUT_RETRY_MS
                : provisionBackoffMs(attempts));
            const nextRunAt = new Date(Math.max(retryAt, rateLimitUntil)).toISOString();
            if (blockedBucketFailure) {
                await persistPoolIndexFloor(
                    repository,
                    await repository.getProvisionConfig(),
                    item.pool_index
                );
            }
            const verificationFailure = /^verify:/.test(String(input.error || ""));
            let discarded = false;
            let failed = null;
            if (final && verificationFailure &&
                typeof repository.discardProvisionAccount === "function") {
                failed = await repository.discardProvisionAccount(item.id, {
                    error: PROVISION_VERIFY_DISCARD_ERROR,
                    nextRunAt,
                    now
                });
                discarded = Boolean(failed);
            }
            if (!failed) {
                failed = await repository.failProvisionItem(item.id, {
                    error: input.error,
                    nextRunAt,
                    final,
                    leaseToken: input.leaseToken || null
                });
            }
            await audit(repository, user,
                discarded ? "provision.item.discarded" : final ? "provision.item.failed" : "provision.item.retried",
                "provision-item", item.id, {
                    attempts: Number(failed.attempts || 0),
                    timeout: timeoutFailure
                });
            if (proxyPoolExhausted) {
                // El item queda cerrado con su error y la corrida completa se
                // detiene: el agente sale del loop y la UI no ofrece revive.
                const counts = await stopProvisionRun(repository, user, now, "proxy-pool-exhausted");
                return json(request, env, { item: publicItem(failed), stopped: true, ...counts });
            }
            if (final && !discarded) {
                await advanceProvisionJob(
                    repository,
                    await repository.getProvisionConfig(),
                    item.job_id,
                    user,
                    "failed"
                );
            }
            return json(request, env, { item: publicItem(failed) });
        }

        if (action === "reveal" && request.method === "POST") {
            const body = await readJson(request);
            if (!await verifyUserPassword(env, repository, user, body.confirmPassword)) {
                throw badRequest("La confirmación de identidad no es válida.");
            }
            const stored = await repository.getProvisionSecrets(item.id);
            if (!stored) throw notFound("La tarea todavía no tiene credenciales registradas.");
            const [password, secretAccessKey] = await Promise.all([
                decryptSecret(env, {
                    ciphertext: stored.password_ciphertext,
                    iv: stored.password_iv
                }),
                decryptSecret(env, {
                    ciphertext: stored.secret_ciphertext,
                    iv: stored.secret_iv
                })
            ]);
            await audit(repository, user, "provision.secrets.revealed", "provision-item", item.id);
            return json(request, env, {
                email: item.email || "",
                password,
                accessKeyId: stored.access_key_id,
                secretAccessKey
            });
        }
    }

    return json(request, env, { error: "NOT_FOUND", message: "Ruta de aprovisionamiento no encontrada." }, 404);
}
