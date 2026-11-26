import {
    PROVISION_BACKOFF_BASE_MINUTES,
    PROVISION_BACKOFF_MAX_MINUTES,
    PROVISION_MAX_ATTEMPTS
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
    validateProvisionRunInput
} from "./validation.js";

const ITEM_PATH = /^\/api\/admin\/provision\/items\/([^/]+)\/(complete|fail|reveal)$/;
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

function publicItem(item) {
    if (!item) return null;
    return {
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
        createdAt: item.created_at,
        updatedAt: item.updated_at
    };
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

function bucketCandidates(config, startIndex, count, usedBuckets) {
    const candidates = [];
    let poolIndex = Math.max(1, startIndex);
    while (candidates.length < count) {
        const bucket = `${config.bucketPrefix}${poolIndex}${config.bucketSuffix}`;
        if (!usedBuckets.has(bucket)) {
            if (bucket.length < 3 || bucket.length > 63 || !BUCKET_RE.test(bucket)) {
                throw badRequest("La configuración actual genera un bucket no válido.");
            }
            candidates.push({ poolIndex, bucket });
            usedBuckets.add(bucket);
        }
        poolIndex += 1;
        if (poolIndex > 100000) throw conflict("No quedan índices de pool disponibles.");
    }
    return candidates;
}

async function listJobItems(repository, jobId) {
    const items = await repository.listProvisionItems({ jobId });
    return items.map(publicItem);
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

    const accounts = await repository.listAccounts();
    const existingItems = await repository.listProvisionItems({ limit: 1000 });
    const usedBuckets = new Set(accounts.map((account) => String(account.bucket || "")));
    for (const item of existingItems) usedBuckets.add(String(item.bucket || ""));
    const startIndex = nextPoolIndex(accounts, existingItems);
    const candidates = bucketCandidates(config, startIndex, count, usedBuckets);
    const items = candidates.map((candidate) => ({
        id: uuid(),
        jobId: inserted.job.id,
        poolIndex: candidate.poolIndex,
        bucket: candidate.bucket
    }));
    await repository.insertProvisionItems(items);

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
    rateLimit(request, "provision");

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
        const items = (await repository.listProvisionItems()).map(publicItem);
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
        if (config.enabled) {
            const due = !config.nextRunAt || Date.parse(config.nextRunAt) <= now;
            if (due) {
                const nextRunAt = new Date(now + config.intervalHours * 60 * 60 * 1000).toISOString();
                await repository.markProvisionRunScheduled(nextRunAt);
                await enqueue(request, env, repository, user, { count: config.batchSize }, { scheduled: true });
            }
        }
        const item = await repository.claimProvisionItem(new Date().toISOString());
        const job = item ? await repository.getProvisionJob(item.job_id) : null;
        return json(request, env, {
            item: publicItem(item),
            job: publicJob(job),
            config: await repository.getProvisionConfig()
        });
    }

    if (pathname === "/api/admin/provision/stop" && request.method === "POST") {
        await readJson(request);
        const now = new Date();
        const config = await repository.getProvisionConfig();
        const nextRunAt = new Date(
            now.getTime() + Number(config.intervalHours) * 60 * 60 * 1000
        ).toISOString();
        const counts = typeof repository.stopProvision === "function"
            ? await repository.stopProvision(now.toISOString(), nextRunAt)
            : await repository.cancelProvision(now.toISOString());
        await audit(repository, user, "provision.stopped", "provision-config", "default", {
            jobs: counts.jobs,
            items: counts.items
        });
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

    const match = ITEM_PATH.exec(pathname);
    if (match) {
        const [, itemId, action] = match;
        const item = await repository.getProvisionItem(itemId);
        if (!item) throw notFound("La tarea de aprovisionamiento no existe.");

        if (action === "complete" && request.method === "POST") {
            const input = validateProvisionCompleteInput(await readJson(request));
            if (input.accountId) {
                throw badRequest("El aprovisionamiento siempre crea una cuenta nueva.");
            }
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
                accessKeyId: input.accessKeyId
            });
            await audit(repository, user, "provision.item.completed", "provision-item", item.id, {
                bucket: item.bucket,
                poolIndex: Number(item.pool_index)
            });
            return json(request, env, { item: publicItem(completed) });
        }

        if (action === "fail" && request.method === "POST") {
            const input = validateProvisionFailInput(await readJson(request));
            const final = Number(item.attempts || 0) >= PROVISION_MAX_ATTEMPTS;
            const minutes = Math.min(
                PROVISION_BACKOFF_MAX_MINUTES,
                PROVISION_BACKOFF_BASE_MINUTES * (2 ** Math.max(0, Number(item.attempts || 1) - 1))
            );
            const failed = await repository.failProvisionItem(item.id, {
                error: input.error,
                nextRunAt: new Date(Date.now() + minutes * 60 * 1000).toISOString(),
                final
            });
            await audit(repository, user, final ? "provision.item.failed" : "provision.item.retried",
                "provision-item", item.id, { attempts: Number(failed.attempts || 0) });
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
