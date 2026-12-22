import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { handleAdmin } from "../worker/src/admin.js";
import { requireFounder, requireRole } from "../worker/src/auth.js";
import { decryptSecret, encryptSecret, hashPassword, signToken, verifyPassword, verifyToken } from "../worker/src/crypto.js";
import { handleAuth } from "../worker/src/auth.js";
import { handleDownload } from "../worker/src/downloads.js";
import { handleProvision } from "../worker/src/provision.js";
import { TigrisStorageProvider } from "../worker/src/provider.js";
import { handleDistributed, planShards } from "../worker/src/distributed.js";
import { changes } from "../worker/src/repository.js";
import { handleUploads } from "../worker/src/uploads.js";
import {
    FEATURE_ROLE_COMBO_ENABLED,
    MAX_FILE_BYTES,
    PART_SIZE_BYTES,
    PRESIGN_SECONDS,
    PROVISION_AGENT_LOST_DISCARD_ERROR,
    PROVISION_AGENT_LOST_ERROR,
    PROVISION_LEGACY_AGENT_LOST_ERROR,
    PROVISION_MAX_ATTEMPTS,
    PROVISION_REPLACED_ERROR,
    PROVISION_RESOLUTION_EXHAUSTED_ERROR,
    PROVISION_VERIFY_DISCARD_ERROR,
    PROVISION_VERIFY_TIMEOUT_RETRY_MS,
    provisionBackoffMs
} from "../worker/config.js";

let failures = 0;

async function record(name, fn) {
    try {
        await fn();
        console.log(`  ✅ ${name}`);
    } catch (error) {
        failures += 1;
        console.log(`  ❌ ${name}: ${error.message}`);
    }
}

function request(path, method = "GET", body = null, headers = {}) {
    const base = { ...headers };
    if (body !== null) base["Content-Type"] = "application/json";
    return new Request(`https://worker.test${path}`, {
        method,
        headers: base,
        body: body === null ? undefined : JSON.stringify(body)
    });
}

function sha(seed) {
    return seed.repeat(64).replace(/[^a-f0-9]/g, "a").slice(0, 64);
}

function base64Sha(seed) {
    const bytes = new Uint8Array(32);
    for (let index = 0; index < 32; index += 1) bytes[index] = seed.charCodeAt(index % seed.length);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

function hexFromBase64(value) {
    return Buffer.from(value, "base64").toString("hex");
}

function makeRepo({ used = 0, capacity = 5_000_000_000, extraAccounts = [] } = {}) {
    const account = {
        id: "acc1",
        name: "Prisma Tigris",
        provider: "tigris",
        email: "ops@prisma.test",
        bucket: "prisma-mods",
        bucket_id: "prisma-mods",
        capacity_bytes: capacity,
        committed_bytes: used,
        reserved_bytes: 0,
        status: "active",
        notes: "",
        inventory_bytes: used,
        inventory_objects: 1,
        inventory_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    };
    const state = {
        accounts: [account, ...extraAccounts.map((extra) => ({
            ...account,
            ...extra,
            committed_bytes: extra.committed_bytes || 0,
            reserved_bytes: 0,
            inventory_bytes: extra.inventory_bytes || 0
        }))],
        credentials: null,
        mods: [],
        distributedObjects: [],
        sessions: [],
        parts: new Map(),
        reservations: new Map(),
        audit: [],
        provisionConfig: {
            id: "default",
            enabled: true,
            intervalHours: 24,
            batchSize: 2,
            maxPerDay: 100,
            bucketPrefix: "prisma-mods-",
            bucketSuffix: "",
            nextPoolIndex: 1,
            nextRunAt: null,
            updatedAt: new Date().toISOString(),
            updatedBy: null
        },
        provisionJobs: [],
        provisionItems: [],
        provisionSecrets: new Map()
    };
    const clone = (value) => value ? { ...value } : null;
    return {
        state,
        async getUserByUsername(username) {
            return username === "member" ? {
                id: "member1",
                username: "member",
                password_hash: env.FOUNDER_PASSWORD_HASH,
                role: "member",
                active: 1
            } : null;
        },
        async getUserById(id) {
            return id === "member1" ? {
                id: "member1",
                username: "member",
                password_hash: env.FOUNDER_PASSWORD_HASH,
                role: "member",
                active: 1
            } : null;
        },
        capacitySnapshot() {
            return state.accounts.map((entry) => {
                const usedBytes = Math.max(
                    Number(entry.committed_bytes || 0),
                    Number(entry.inventory_bytes || 0)
                );
                const reservedBytes = Number(entry.reserved_bytes || 0);
                return {
                    accountId: entry.id,
                    name: entry.name,
                    provider: entry.provider,
                    status: entry.status,
                    capacityBytes: Number(entry.capacity_bytes),
                    usedBytes,
                    reservedBytes,
                    availableBytes: Math.max(
                        0,
                        Number(entry.capacity_bytes) - usedBytes - reservedBytes
                    ),
                    inventoryBytes: Number(entry.inventory_bytes || 0),
                    inventoryObjects: Number(entry.inventory_objects || 0)
                };
            });
        },
        async getModBySha256(value) {
            const mod = state.mods.find((entry) => entry.sha256 === value && entry.status === "available");
            if (mod) return mod;
            return state.distributedObjects.find(
                (entry) => entry.sha256 === value && entry.status === "available"
            ) || null;
        },
        async getModByPublicId(publicId) {
            const mod = state.mods.find((entry) => entry.public_id === publicId && entry.status === "available");
            if (mod) return mod;
            const object = state.distributedObjects.find(
                (entry) => entry.public_id === publicId && entry.status === "available"
            );
            if (!object) return null;
            const shards = await this.listDistributedShards(object.id);
            if (shards.length === 0) return null;
            return {
                id: object.id,
                public_id: object.public_id,
                creator_id: object.creator_id,
                title: object.title,
                storage_account_id: shards[0].storage_account_id,
                provider: shards[0].provider,
                bucket: shards[0].bucket,
                object_key: shards[0].object_key,
                file_name: object.file_name,
                content_type: object.content_type,
                size_bytes: object.size_bytes,
                sha256: object.sha256,
                status: object.status,
                distributed: true
            };
        },
        async insertMod(mod) {
            state.mods.push(mod);
        },
        async insertDistributedObject(object) {
            state.distributedObjects.push({
                ...object,
                id: object.id,
                public_id: object.publicId,
                failure_reason: null,
                created_at: object.createdAt,
                updated_at: object.createdAt
            });
        },
        async getDistributedObject(publicId, status = null) {
            return state.distributedObjects.find((entry) =>
                (entry.public_id === publicId || entry.publicId === publicId) &&
                (!status || entry.status === status)
            ) || null;
        },
        async setDistributedObjectStatus(publicId, status, extra = {}) {
            const object = state.distributedObjects.find((entry) =>
                entry.public_id === publicId || entry.publicId === publicId
            );
            if (!object) return;
            object.status = status;
            object.failure_reason = extra.failureReason || null;
            object.updated_at = new Date().toISOString();
        },
        async listDistributedShards(objectId) {
            return state.sessions
                .filter((entry) => entry.distributed_object_id === objectId || entry.distributedObjectId === objectId)
                .map((entry) => {
                    const accountEntry = state.accounts.find((item) => item.id === entry.storage_account_id);
                    return {
                        ...entry,
                        provider: entry.provider || accountEntry?.provider,
                        bucket: entry.bucket || accountEntry?.bucket
                    };
                })
                .sort((left, right) =>
                    Number(left.shard_index ?? left.shardIndex) - Number(right.shard_index ?? right.shardIndex)
                );
        },
        async reserveDistributedCapacity(reservations) {
            for (const reservation of reservations) {
                const target = state.accounts.find((entry) => entry.id === reservation.accountId);
                const used = Math.max(target.committed_bytes, target.inventory_bytes);
                const available = target.capacity_bytes - used - target.reserved_bytes;
                if (available < reservation.bytes) throw new Error("capacidad distribuida insuficiente");
                target.reserved_bytes += reservation.bytes;
                state.reservations.set(reservation.uploadId, {
                    id: reservation.id,
                    storage_account_id: reservation.accountId,
                    bytes: reservation.bytes,
                    uploadId: reservation.uploadId
                });
            }
        },
        async releaseDistributedReservations(uploadIds) {
            for (const uploadId of uploadIds) await this.releaseReservation(uploadId);
        },
        async commitDistributedReservations(uploadIds) {
            for (const uploadId of uploadIds) await this.commitReservation(uploadId);
        },
        async setModAvailable(publicId, objectKey) {
            const mod = state.mods.find((entry) => entry.public_id === publicId);
            if (mod) {
                mod.status = "available";
                mod.object_key = objectKey;
            }
        },
        async setModFailed(publicId, reason) {
            const mod = state.mods.find((entry) => entry.public_id === publicId);
            if (mod) {
                mod.status = "failed";
                mod.failure_reason = reason;
            }
        },
        async markModDeleted(publicId) {
            const mod = state.mods.find((entry) => entry.public_id === publicId);
            if (!mod) return false;
            mod.status = "deleted";
            const account = state.accounts.find((entry) => entry.id === mod.storage_account_id);
            if (account) {
                account.committed_bytes = Math.max(0, Number(account.committed_bytes || 0) - Number(mod.size_bytes || 0));
            }
            return true;
        },
        async reserveCapacity(reservation) {
            state.reservations.set(reservation.uploadId, reservation);
            const target = state.accounts.find((entry) => entry.id === reservation.accountId) || account;
            target.reserved_bytes += reservation.bytes;
        },
        async releaseReservation(uploadId) {
            const reservation = state.reservations.get(uploadId);
            if (!reservation) return;
            const target = state.accounts.find((entry) => entry.id === reservation.accountId) || account;
            target.reserved_bytes = Math.max(0, target.reserved_bytes - reservation.bytes);
            state.reservations.delete(uploadId);
        },
        async commitReservation(uploadId) {
            const reservation = state.reservations.get(uploadId);
            if (!reservation) throw new Error("reservation missing");
            const target = state.accounts.find((entry) => entry.id === reservation.accountId) || account;
            target.reserved_bytes = Math.max(0, target.reserved_bytes - reservation.bytes);
            target.committed_bytes += reservation.bytes;
            state.reservations.delete(uploadId);
        },
        async insertUploadSession(session) {
            state.sessions.push({
                ...session,
                public_id: session.publicId ?? session.public_id,
                creator_id: session.creatorId ?? session.creator_id,
                storage_account_id: session.accountId ?? session.storage_account_id,
                object_key: session.objectKey ?? session.object_key,
                provider_upload_id: session.providerUploadId ?? session.provider_upload_id,
                file_name: session.fileName ?? session.file_name,
                content_type: session.contentType ?? session.content_type,
                size_bytes: session.sizeBytes ?? session.size_bytes,
                part_size: session.partSize ?? session.part_size,
                total_parts: session.totalParts ?? session.total_parts,
                distributed_object_id: session.distributedObjectId ?? session.distributed_object_id ?? null,
                shard_index: session.shardIndex ?? session.shard_index ?? null,
                created_at: session.createdAt ?? session.created_at,
                updated_at: session.createdAt ?? session.updated_at,
                expires_at: session.expiresAt ?? session.expires_at
            });
        },
        async getUploadSession(uploadId) {
            const session = state.sessions.find((entry) => entry.id === uploadId);
            if (!session) return null;
            const sessionAccount = state.accounts.find(
                (entry) => entry.id === session.storage_account_id
            ) || account;
            return {
                ...session,
                account_status: sessionAccount.status,
                credential_status: state.credentials?.status || "active"
            };
        },
        async setUploadStatus(uploadId, status, extra = {}) {
            const session = state.sessions.find((entry) => entry.id === uploadId);
            if (!session) return;
            session.status = status;
            if (extra.failureReason) session.failure_reason = extra.failureReason;
            if (extra.completedAt) session.completed_at = extra.completedAt;
        },
        async upsertUploadPart(uploadId, part) {
            const key = `${uploadId}:${part.partNumber}`;
            state.parts.set(key, { ...part, upload_session_id: uploadId });
        },
        async listUploadParts(uploadId) {
            return Array.from(state.parts.values())
                .filter((part) => part.upload_session_id === uploadId)
                .map((part) => ({
                    part_number: part.partNumber,
                    etag: part.etag,
                    checksum_sha256: part.checksumSha256,
                    size_bytes: part.sizeBytes
                }))
                .sort((left, right) => left.part_number - right.part_number);
        },
        async updateInventory(accountId, bytes, objects) {
            account.inventory_bytes = bytes;
            account.inventory_objects = objects;
            account.inventory_at = new Date().toISOString();
        },
        async getAccount(accountId) {
            return accountId === account.id ? account : null;
        },
        async listAccounts() {
            return [...state.accounts];
        },
        async insertAccount(value) {
            state.accounts.push(value);
            return value;
        },
        async updateAccount(accountId, patch) {
            Object.assign(account, patch);
            return account;
        },
        async deleteAccount(accountId) {
            const index = state.accounts.findIndex((entry) => entry.id === accountId);
            if (index >= 0) state.accounts.splice(index, 1);
        },
        async countModsForAccount() {
            return 0;
        },
        async getCredentials() {
            return state.credentials;
        },
        async upsertCredentials(value) {
            state.credentials = { ...value, account_id: value.accountId };
            return state.credentials;
        },
        async setCredentialStatus(accountId, status) {
            if (state.credentials) state.credentials.status = status;
        },
        async deleteCredentials() {
            state.credentials = null;
        },
        async getInventory() {
            return {
                bytes: account.inventory_bytes,
                objects: account.inventory_objects,
                updatedAt: account.inventory_at
            };
        },
        async listAudit() {
            return [...state.audit];
        },
        async insertAudit(event) {
            state.audit.push({ ...event, metadata: JSON.stringify(event.metadata || {}) });
        },
        async getProvisionConfig() {
            return clone(state.provisionConfig);
        },
        async upsertProvisionConfig(next) {
            Object.assign(state.provisionConfig, next);
            return clone(state.provisionConfig);
        },
        async markProvisionRunScheduled(nextRunAt) {
            state.provisionConfig.nextRunAt = nextRunAt;
        },
        async listProvisionJobs() {
            return state.provisionJobs.map(clone);
        },
        async getProvisionJob(jobId) {
            return clone(state.provisionJobs.find((job) => job.id === jobId));
        },
        async activeProvisionJob() {
            return clone(state.provisionJobs.find((job) =>
                ["pending", "running"].includes(job.status) && !job.cancelRequested));
        },
        async countProvisionJobsSince(since) {
            return state.provisionJobs.filter((job) =>
                job.created_at >= since && job.status !== "cancelled" && !job.cancelRequested).length;
        },
        async insertProvisionJob(job) {
            const existing = state.provisionJobs.find((entry) => entry.idempotencyKey === job.idempotencyKey);
            if (existing) return { job: clone(existing), created: false };
            const stored = {
                ...job,
                status: "pending",
                created_count: 0,
                failed_count: 0,
                cancelRequested: false,
                started_at: null,
                finished_at: null
            };
            state.provisionJobs.push(stored);
            return { job: clone(stored), created: true };
        },
        async listProvisionItems({ jobId = null, limit = 500 } = {}) {
            return state.provisionItems
                .filter((item) => !jobId || item.job_id === jobId)
                .slice(0, limit)
                .map(clone);
        },
        async getProvisionItem(itemId) {
            return clone(state.provisionItems.find((item) => item.id === itemId));
        },
        async insertProvisionItems(items) {
            const now = new Date().toISOString();
            for (const item of items) {
                state.provisionItems.push({
                    ...item,
                    job_id: item.jobId,
                    pool_index: item.poolIndex,
                    email: null,
                    status: "pending",
                    attempts: 0,
                    account_id: null,
                    error: null,
                    next_run_at: null,
                    claimed_at: null,
                    completed_at: null,
                    agent_id: null,
                    lease_token: null,
                    heartbeat_at: null,
                    lease_expires_at: null,
                    created_at: now,
                    updated_at: now
                });
            }
        },
        async reuseProvisionItem(itemId, { jobId, now }) {
            const item = state.provisionItems.find((entry) => entry.id === itemId);
            if (!item || item.account_id || !["failed", "cancelled"].includes(item.status)) return null;
            item.job_id = jobId;
            item.status = "pending";
            item.attempts = 0;
            item.error = null;
            item.next_run_at = null;
            item.claimed_at = null;
            item.completed_at = null;
            item.updated_at = now;
            return clone(item);
        },
        async claimProvisionItem(now, opts = null) {
            const options = (opts && typeof opts === "object") ? opts : { staleBefore: opts };
            const agentId = options.agentId ? String(options.agentId).slice(0, 120) : null;
            const leaseToken = `lease-${Math.random().toString(36).slice(2)}`;
            const leaseExpiresAt = new Date(Date.parse(now) + 5 * 60 * 1000).toISOString();
            const activeIds = new Set(state.provisionJobs
                .filter((job) => ["pending", "running"].includes(job.status) && !job.cancelRequested)
                .map((job) => job.id));
            const item = state.provisionItems.find((entry) =>
                activeIds.has(entry.job_id) && entry.status === "pending" &&
                (!entry.next_run_at || entry.next_run_at <= now));
            if (!item) return null;
            item.status = "running";
            item.attempts += 1;
            item.claimed_at = now;
            item.error = null;
            item.agent_id = agentId;
            item.lease_token = leaseToken;
            item.heartbeat_at = now;
            item.lease_expires_at = leaseExpiresAt;
            const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
            if (job && job.status === "pending") {
                job.status = "running";
                job.started_at = now;
            }
            return clone(item);
        },
        async heartbeatProvisionItem(itemId, leaseToken, now = new Date().toISOString()) {
            const item = state.provisionItems.find((entry) => entry.id === itemId);
            if (!item) throw new Error("La tarea de aprovisionamiento no existe.");
            if (item.status !== "running") throw new Error("La tarea no está en ejecución.");
            if (item.lease_token && String(leaseToken || "") !== String(item.lease_token)) throw new Error("Lease inválido para la tarea.");
            item.heartbeat_at = now;
            item.lease_expires_at = new Date(Date.parse(now) + 5 * 60 * 1000).toISOString();
            item.updated_at = now;
            return clone(item);
        },
        async expireStaleProvisionItems(now, staleBefore, maxAttempts = PROVISION_MAX_ATTEMPTS) {
            const expired = [];
            for (const item of state.provisionItems) {
                if (item.status !== "running" || !item.claimed_at) continue;
                if (item.lease_expires_at ? item.lease_expires_at > now : item.claimed_at > staleBefore) continue;
                const attempts = Number(item.attempts || 0);
                const final = attempts >= maxAttempts;
                item.status = "pending";
                item.attempts = final ? 0 : attempts;
                item.email = final ? null : item.email;
                item.error = final ? PROVISION_AGENT_LOST_DISCARD_ERROR : PROVISION_AGENT_LOST_ERROR;
                item.next_run_at = final ? now
                    : new Date(Date.now() + provisionBackoffMs(attempts)).toISOString();
                item.claimed_at = null;
                item.agent_id = null;
                item.lease_token = null;
                item.heartbeat_at = null;
                item.lease_expires_at = null;
                if (final) state.provisionSecrets.delete(item.id);
                const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
                if (job) {
                    if (final) {
                        job.status = "running";
                        job.finished_at = null;
                    }
                    expired.push({ jobId: item.job_id, itemId: item.id, final, discarded: final });
                }
            }
            return expired;
        },
        async releaseProvisionClaims(now, staleBefore, maxAttempts = PROVISION_MAX_ATTEMPTS) {
            const released = [];
            for (const item of state.provisionItems) {
                if (item.status !== "running" || !item.claimed_at || item.account_id) continue;
                if (item.lease_expires_at ? item.lease_expires_at > now : item.claimed_at > staleBefore) continue;
                const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
                if (!job || job.status === "cancelled" || job.cancel_requested) continue;
                const attempts = Number(item.attempts || 0);
                const final = attempts >= maxAttempts;
                item.status = "pending";
                item.attempts = final ? 0 : attempts;
                item.email = final ? null : item.email;
                item.error = final ? PROVISION_AGENT_LOST_DISCARD_ERROR : PROVISION_AGENT_LOST_ERROR;
                item.next_run_at = now;
                item.claimed_at = null;
                item.agent_id = null;
                item.lease_token = null;
                item.heartbeat_at = null;
                item.lease_expires_at = null;
                if (final) state.provisionSecrets.delete(item.id);
                job.status = "running";
                job.finished_at = null;
                released.push({ jobId: item.job_id, itemId: item.id, final, discarded: final });
            }
            return released;
        },
        async listUnresolvedProvisionItems() {
            const usedBuckets = new Set(state.accounts.map((entry) => String(entry.bucket || "")));
            return state.provisionItems.filter((item) =>
                ["failed", "cancelled"].includes(item.status) && !item.account_id &&
                [PROVISION_AGENT_LOST_ERROR, PROVISION_LEGACY_AGENT_LOST_ERROR,
                    PROVISION_AGENT_LOST_DISCARD_ERROR].includes(item.error) &&
                !usedBuckets.has(String(item.bucket || "")));
        },
        async requeueUnresolvedProvisionItem(itemId, { now, nextRunAt }) {
            const item = state.provisionItems.find((entry) => entry.id === itemId);
            if (!item || item.account_id ||
                !["failed", "cancelled"].includes(item.status) ||
                ![PROVISION_AGENT_LOST_ERROR, PROVISION_LEGACY_AGENT_LOST_ERROR,
                    PROVISION_AGENT_LOST_DISCARD_ERROR].includes(item.error)) return null;
            for (const replacement of state.provisionItems) {
                if (replacement.job_id === item.job_id && replacement.id !== item.id &&
                    replacement.status === "pending" &&
                    Number(replacement.pool_index) > Number(item.pool_index)) {
                    replacement.status = "cancelled";
                    replacement.error = PROVISION_REPLACED_ERROR;
                    replacement.next_run_at = null;
                }
            }
            item.status = "pending";
            item.attempts = 0;
            item.error = PROVISION_AGENT_LOST_ERROR;
            item.next_run_at = nextRunAt;
            item.claimed_at = null;
            item.updated_at = now;
            const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
            if (job) {
                job.status = "running";
                job.finished_at = null;
                job.failed_count = Math.max(0, job.failed_count - 1);
            }
            return clone(item);
        },
        async retryProvisionItem(itemId, { now, staleBefore, leaseBefore }) {
            const item = state.provisionItems.find((entry) => entry.id === itemId);
            if (!item) throw new Error("item missing");
            if (item.account_id) throw new Error("item has account");
            const previousStatus = item.status;
            if (!["pending", "running", "failed", "cancelled"].includes(previousStatus)) {
                throw new Error("status not retryable");
            }
            if (previousStatus === "running") {
                const leaseExpiresAt = Date.parse(item.lease_expires_at || 0);
                const claimedAt = Date.parse(item.claimed_at || 0);
                const leaseExpired = Number.isFinite(leaseExpiresAt) && leaseExpiresAt > 0 &&
                    (!leaseBefore || leaseExpiresAt <= Date.parse(leaseBefore));
                const legacyClaimStale = !Number.isFinite(leaseExpiresAt) && Number.isFinite(claimedAt) &&
                    claimedAt > 0 && (!staleBefore || claimedAt <= Date.parse(staleBefore));
                if (!leaseExpired && !legacyClaimStale) throw new Error("active claim");
            }
            item.status = "pending";
            item.attempts = 0;
            item.error = null;
            item.next_run_at = now;
            item.claimed_at = null;
            item.lease_token = null;
            item.agent_id = null;
            item.heartbeat_at = null;
            item.lease_expires_at = null;
            item.cancel_requested = false;
            item.updated_at = now;
            const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
            if (job) {
                job.status = "running";
                job.finished_at = null;
                job.cancelRequested = false;
                job.failed_count = Math.max(0, job.failed_count - (previousStatus === "failed" ? 1 : 0));
            }
            return clone(item);
        },
        async reopenProvisionJob(jobId) {
            const job = state.provisionJobs.find((entry) => entry.id === jobId);
            if (!job || job.cancelRequested || ["cancelled", "pending", "running"].includes(job.status)) {
                return clone(job);
            }
            if (job.created_count + job.failed_count >= job.requested_count) return clone(job);
            job.status = "running";
            job.finished_at = null;
            return clone(job);
        },
        async getProvisionSecrets(itemId) {
            const stored = state.provisionSecrets.get(itemId);
            return stored ? { item_id: itemId, ...stored } : null;
        },
        async completeProvisionItem(itemId, data) {
            const item = state.provisionItems.find((entry) => entry.id === itemId);
            if (!item) throw new Error("item missing");
            const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
            if (job?.cancelRequested || item.status === "cancelled") throw new Error("cancelled");
            if (item.status !== "running") throw new Error("not running");
            if (item.lease_token && item.agent_id && data?.leaseToken && String(data.leaseToken) !== String(item.lease_token)) { const e = new Error("lease invalid"); e.status = 409; throw e; }
            if (item.lease_token && item.agent_id && !data?.leaseToken) { const e = new Error("lease required"); e.status = 409; throw e; }
            if (item.account_id) return clone(item);
            const now = new Date().toISOString();
            const accountId = `prov-acc-${state.accounts.length + 1}`;
            state.accounts.push({
                id: accountId,
                name: `Prisma Pool Bucket ${item.poolIndex}`,
                provider: "tigris",
                email: data.email,
                bucket: item.bucket,
                bucket_id: item.bucket,
                capacity_bytes: 5_000_000_000,
                committed_bytes: 0,
                reserved_bytes: 0,
                status: "active",
                notes: "",
                inventory_bytes: 0,
                inventory_objects: 0,
                inventory_at: null,
                created_at: now,
                updated_at: now
            });
            state.credentials = {
                id: `prov-cred-${state.accounts.length}`,
                account_id: accountId,
                access_key_id: data.accessKeyId,
                ciphertext: data.secret.ciphertext,
                iv: data.secret.iv,
                status: "active",
                created_at: now,
                rotated_at: now
            };
            state.provisionSecrets.set(item.id, {
                password_ciphertext: data.password.ciphertext,
                password_iv: data.password.iv,
                access_key_id: data.accessKeyId,
                secret_ciphertext: data.secret.ciphertext,
                secret_iv: data.secret.iv,
                created_at: now,
                updated_at: now
            });
            item.status = "completed";
            item.email = data.email;
            item.account_id = accountId;
            item.error = null;
            item.next_run_at = null;
            item.completed_at = now;
            item.agent_id = null;
            item.lease_token = null;
            item.heartbeat_at = null;
            item.lease_expires_at = null;
            if (job) job.created_count += 1;
            await this.finalizeProvisionJob(item.job_id);
            return clone(item);
        },
        async failProvisionItem(itemId, { error, nextRunAt, final = false, leaseToken = null }) {
            const item = state.provisionItems.find((entry) => entry.id === itemId);
            if (!item) throw new Error("item missing");
            if (item.lease_token && item.agent_id && leaseToken && String(leaseToken) !== String(item.lease_token)) { const e = new Error("lease invalid"); e.status = 409; throw e; }
            if (item.lease_token && item.agent_id && !leaseToken) { const e = new Error("lease required"); e.status = 409; throw e; }
            item.status = final ? "failed" : "pending";
            item.error = error;
            item.next_run_at = final ? null : nextRunAt;
            item.agent_id = null;
            item.lease_token = null;
            item.heartbeat_at = null;
            item.lease_expires_at = null;
            if (!final) item.claimed_at = null;
            if (final) {
                const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
                if (job) job.failed_count += 1;
            }
            await this.finalizeProvisionJob(item.job_id);
            return clone(item);
        },
        async discardProvisionAccount(itemId, { error, nextRunAt, now }) {
            const item = state.provisionItems.find((entry) => entry.id === itemId);
            if (!item || item.account_id || item.status !== "running") return null;
            item.status = "pending";
            item.attempts = 0;
            item.email = null;
            item.error = error;
            item.next_run_at = nextRunAt;
            item.claimed_at = null;
            item.agent_id = null;
            item.lease_token = null;
            item.heartbeat_at = null;
            item.lease_expires_at = null;
            item.updated_at = now;
            const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
            if (job) {
                job.status = "running";
                job.finished_at = null;
            }
            return clone(item);
        },
        async finalizeProvisionJob(jobId) {
            const job = state.provisionJobs.find((entry) => entry.id === jobId);
            if (!job || job.status === "cancelled" || job.cancelRequested) return clone(job);
            const open = state.provisionItems.some((item) =>
                item.job_id === jobId && ["pending", "running"].includes(item.status));
            if (open) return clone(job);
            job.status = job.failed_count > 0 ? "completed_with_failures" : "completed";
            job.finished_at = new Date().toISOString();
            return clone(job);
        },
        async cancelProvision(now) {
            state.provisionConfig.enabled = false;
            state.provisionConfig.nextRunAt = null;
            let jobs = 0;
            for (const job of state.provisionJobs) {
                if (["pending", "running"].includes(job.status)) {
                    job.status = "cancelled";
                    job.cancelRequested = true;
                    job.finished_at = now;
                    jobs += 1;
                }
            }
            let items = 0;
            for (const item of state.provisionItems) {
                if (["pending", "running"].includes(item.status)) {
                    item.status = "cancelled";
                    items += 1;
                }
            }
            return { jobs, items };
        },
        async cancelEmptyProvisionJobs() {
            let cleared = 0;
            for (const job of state.provisionJobs) {
                const hasItems = state.provisionItems.some((item) => item.job_id === job.id);
                if (["pending", "running"].includes(job.status) && !hasItems) {
                    job.status = "cancelled";
                    job.cancelRequested = true;
                    job.finished_at = new Date().toISOString();
                    cleared += 1;
                }
            }
            return cleared;
        },
        async stopProvision(now, nextRunAt) {
            state.provisionConfig.nextRunAt = nextRunAt;
            let jobs = 0;
            for (const job of state.provisionJobs) {
                if (["pending", "running"].includes(job.status)) {
                    job.status = "cancelled";
                    job.cancelRequested = true;
                    job.finished_at = now;
                    jobs += 1;
                }
            }
            let items = 0;
            for (const item of state.provisionItems) {
                if (["pending", "running"].includes(item.status)) {
                    item.status = "cancelled";
                    items += 1;
                }
            }
            return { jobs, items };
        },
        async clearProvisionHistory() {
            const removedIds = new Set(state.provisionItems
                .filter((item) => !["pending", "running"].includes(item.status))
                .map((item) => item.id));
            state.provisionItems = state.provisionItems.filter((item) => !removedIds.has(item.id));
            for (const itemId of removedIds) state.provisionSecrets.delete(itemId);
            return { items: removedIds.size };
        }
    };
}

function makeProvider({ checksum = null, size = null } = {}) {
    return {
        verifyCredentials: async () => ({ ok: true }),
        createMultipart: async () => "provider-upload-1",
        signPart: async () => "https://tigris.test/signed-part",
        completeMultipart: async () => ({ etag: "etag" }),
        abortMultipart: async () => {},
        deleteObject: async () => {},
        listObjects: async () => ({ bytes: 0, objects: 0 }),
        openDownload: async () => ({
            status: 200,
            body: new ReadableStream({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode("zip-bytes"));
                    controller.close();
                }
            }),
            contentType: "application/zip",
            contentLength: 9,
            contentRange: null,
            etag: "etag",
            contentDisposition: 'attachment; filename="mod.zip"'
        }),
        verifyDownload: async () => ({ ok: true, status: 206, bytesRead: 1 }),
        headObject: async () => ({
            sizeBytes: size ?? 200,
            etag: "etag",
            checksumSha256Base64: checksum
        })
    };
}

const env = {
    DATABASE_AUTH_SECRET: "test-master-secret-at-least-16-chars",
    DATABASE_URL: "d1:DB",
    PUBLIC_BASE_URL: "https://worker.test",
    TIGRIS_BUCKET: "prisma-mods",
    FOUNDER_USERNAME: "founder",
    FOUNDER_PASSWORD_HASH: await hashPassword("secret-pass")
};
const founder = { id: "founder", username: "founder", role: "Founder" };
const token = await signToken(env, founder, 3600);
const authHeaders = { Authorization: `Bearer ${token}` };

console.log("\nworker storage contract");

await record("health responde sin base de datos", async () => {
    const response = await worker.fetch(request("/health"), {});
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
});

await record("AES-GCM cifra y descifra sin exponer el secreto", async () => {
    const encrypted = await encryptSecret(env, "tsec_super_secreto");
    assert.notEqual(encrypted.ciphertext, "tsec_super_secreto");
    assert.equal(await decryptSecret(env, encrypted), "tsec_super_secreto");
    const tampered = { ...encrypted, ciphertext: encrypted.ciphertext.slice(0, -2) + "AA" };
    await assert.rejects(() => decryptSecret(env, tampered));
});

await record("tokens HMAC verifican expiración y firma", async () => {
    const payload = await verifyToken(env, token);
    assert.equal(payload.role, "Founder");
    assert.equal(await verifyToken({ ...env, DATABASE_AUTH_SECRET: "otro-secreto-muy-largo" }, token), null);
});

await record("PBKDF2 rechaza contraseña incorrecta", async () => {
    assert.equal(await verifyPassword("secret-pass", env.FOUNDER_PASSWORD_HASH), true);
    assert.equal(await verifyPassword("mala", env.FOUNDER_PASSWORD_HASH), false);
});

await record("login Founder emite token sin hash", async () => {
    const repo = makeRepo();
    const response = await handleAuth(
        request("/api/auth/login", "POST", {
            username: "founder",
            password: "secret-pass"
        }),
        env,
        repo,
        "/api/auth/login"
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.token);
    assert.equal(body.user.role, "Founder");
    assert.ok(!JSON.stringify(body).includes(env.FOUNDER_PASSWORD_HASH));
});

await record("select-role exige token de Fundador y emite token con autoridad real", async () => {
    assert.equal(FEATURE_ROLE_COMBO_ENABLED, true);
    const repo = makeRepo();

    let forbiddenStatus = null;
    try {
        await handleAuth(
            request("/api/auth/select-role", "POST", { role: "developer" }),
            env,
            repo,
            "/api/auth/select-role"
        );
    } catch (error) {
        forbiddenStatus = error.status;
    }
    assert.equal(forbiddenStatus, 403);

    const loginResponse = await handleAuth(
        request("/api/auth/login", "POST", { username: "founder", password: "secret-pass" }),
        env,
        repo,
        "/api/auth/login"
    );
    assert.equal(loginResponse.status, 200);
    const { token: founderToken } = await loginResponse.json();

    const response = await handleAuth(
        request("/api/auth/select-role", "POST", { role: "developer" }, { Authorization: `Bearer ${founderToken}` }),
        env,
        repo,
        "/api/auth/select-role"
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.user.role, "developer");
    assert.equal((await verifyToken(env, body.token)).role, "developer");
    assert.doesNotThrow(() => requireRole(body.user, ["Founder", "developer"]));

    let invalidStatus = null;
    try {
        await handleAuth(
            request("/api/auth/select-role", "POST", { role: "root" }, { Authorization: `Bearer ${founderToken}` }),
            env,
            repo,
            "/api/auth/select-role"
        );
    } catch (error) {
        invalidStatus = error.status;
    }
    assert.equal(invalidStatus, 400);
});

await record("descarga permanente sirve el objeto por el Worker sin firma en la URL", async () => {
    const repo = makeRepo();
    repo.state.mods.push({
        public_id: "11111111-1111-4111-8111-111111111111",
        status: "available",
        storage_account_id: "acc1",
        object_key: "mods/interno.zip",
        file_name: "mod.zip",
        content_type: "application/zip"
    });
    const provider = makeProvider();
    let calls = 0;
    let seenRange = null;
    provider.openDownload = async (mod, options) => {
        calls += 1;
        assert.equal(mod.object_key, "mods/interno.zip");
        seenRange = options.range;
        return {
            status: 206,
            body: new ReadableStream({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode("zip-bytes"));
                    controller.close();
                }
            }),
            contentType: "application/zip",
            contentLength: 9,
            contentRange: "bytes 0-3/9",
            etag: "etag",
            contentDisposition: 'attachment; filename="mod.zip"'
        };
    };
    const path = "/mods/11111111-1111-4111-8111-111111111111/download";
    const response = await handleDownload(
        request(path, "GET", null, { Range: "bytes=0-3" }),
        env,
        repo,
        provider,
        path
    );
    assert.equal(response.status, 206);
    assert.equal(await response.text(), "zip-bytes");
    assert.equal(response.headers.get("Content-Range"), "bytes 0-3/9");
    assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="mod.zip"');
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(response.headers.get("Accept-Ranges"), "bytes");
    assert.equal(response.headers.get("Location"), null);
    assert.equal(seenRange, "bytes=0-3");
    assert.equal(calls, 1);
    assert.ok(!JSON.stringify(repo.state).includes("X-Amz-Signature"));
});

await record("verify y openDownload firman GetObject sin bucket público ni presign GET", async () => {
    const provider = new TigrisStorageProvider({ TIGRIS_BUCKET: "prisma-mods" }, {
        getAccount: async () => ({ bucket: "prisma-mods-7" }),
        getCredentials: async () => ({ status: "active" })
    });
    const commands = [];
    provider.clientForAccount = async () => ({
        send: async (command) => {
            commands.push(command);
            return {
                $metadata: { httpStatusCode: 206 },
                Body: new ReadableStream({
                    start(controller) {
                        controller.enqueue(new Uint8Array([1]));
                        controller.close();
                    }
                }),
                ContentType: "application/zip",
                ContentLength: 1,
                ContentRange: "bytes 0-0/9",
                ETag: "etag"
            };
        }
    });
    const mod = {
        storage_account_id: "acc1",
        bucket: "prisma-mods-7",
        object_key: "mods/Mod Demo.zip",
        file_name: "Mod Demo.zip",
        content_type: "application/zip"
    };
    assert.deepEqual(await provider.verifyDownload(mod), {
        ok: true,
        status: 206,
        bytesRead: 1
    });
    const opened = await provider.openDownload(mod, { range: "bytes=10-20" });
    assert.equal(opened.status, 206);
    assert.equal(opened.contentType, "application/zip");
    assert.equal(opened.contentRange, "bytes 0-0/9");
    assert.equal(commands.length, 2);
    assert.equal(commands[0].constructor.name, "GetObjectCommand");
    assert.equal(commands[0].input.Bucket, "prisma-mods-7");
    assert.equal(commands[0].input.Key, "mods/Mod Demo.zip");
    assert.equal(commands[0].input.Range, "bytes=0-0");
    assert.equal(commands[1].input.Range, "bytes=10-20");
    assert.equal(typeof provider.presignDownload, "undefined");
    assert.equal(typeof provider.publicDownloadUrl, "undefined");
    assert.equal(typeof provider.publicBaseFor, "undefined");
});

await record("rango de descarga demasiado grande se rechaza", async () => {
    const repo = makeRepo();
    repo.state.mods.push({
        public_id: "33333333-3333-4333-8333-333333333333",
        status: "available",
        storage_account_id: "acc1",
        object_key: "mods/interno.zip",
        file_name: "mod.zip",
        content_type: "application/zip"
    });
    const path = "/mods/33333333-3333-4333-8333-333333333333/download";
    let error = null;
    try {
        await handleDownload(
            request(path, "GET", null, { Range: "bytes=0-999999999" }),
            env,
            repo,
            makeProvider(),
            path
        );
    } catch (caught) {
        error = caught;
    }
    assert.equal(error?.status, 400);
});

await record("download con publicId inválido devuelve 404", async () => {
    const repo = makeRepo();
    let error = null;
    try {
        await handleDownload(
            request("/mods/no-uuid/download"),
            env,
            repo,
            makeProvider(),
            "/mods/no-uuid/download"
        );
    } catch (caught) {
        error = caught;
    }
    assert.equal(error?.status, 404);
});

await record("verify server-side devuelve disponibilidad sin URL firmada", async () => {
    const repo = makeRepo();
    repo.state.mods.push({
        public_id: "22222222-2222-4222-8222-222222222222",
        status: "available",
        storage_account_id: "acc1",
        object_key: "mods/interno.zip",
        file_name: "mod.zip",
        content_type: "application/zip"
    });
    const provider = makeProvider();
    let calls = 0;
    provider.verifyDownload = async () => {
        calls += 1;
        return { ok: true, status: 206, bytesRead: 1 };
    };
    const response = await handleDownload(
        request("/api/mods/22222222-2222-4222-8222-222222222222/verify"),
        env,
        repo,
        provider,
        "/api/mods/22222222-2222-4222-8222-222222222222/verify"
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { available: true, status: 206, bytesRead: 1 });
    assert.equal(calls, 1);
    assert.ok(!JSON.stringify(repo.state).includes("signed-download"));
});

await record("member no pasa requireFounder", async () => {
    assert.throws(() => requireFounder({ id: "u1", role: "member" }));
    requireFounder(founder);
});

await record("admin lista cuentas con fecha real de creación", async () => {
    const repo = makeRepo();
    const response = await handleAdmin(
        request("/api/admin/storage-accounts", "GET"),
        env,
        repo,
        {},
        "/api/admin/storage-accounts",
        { id: "founder1", role: "Founder" }
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.accounts.length, 1);
    assert.equal(body.accounts[0].createdAt, repo.state.accounts[0].created_at);
    assert.equal(body.accounts[0].updatedAt, repo.state.accounts[0].updated_at);
});

await record("admin rechaza role no Founder en el router", async () => {
    const memberToken = await signToken(env, {
        id: "member1",
        username: "member",
        role: "member"
    }, 3600);
    const response = await worker.fetch(
        request("/api/admin/storage-accounts", "GET", null, {
            Authorization: `Bearer ${memberToken}`
        }),
        { ...env, DB: {} }
    );
    assert.equal(response.status, 403);
});

await record("revelar secreto exige confirmación y no audita el valor", async () => {
    const repo = makeRepo();
    const encrypted = await encryptSecret(env, "tsec_revelado");
    repo.state.credentials = {
        id: "cred1",
        account_id: "acc1",
        access_key_id: "tid_ejemplo",
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        status: "active",
        created_at: new Date().toISOString(),
        rotated_at: new Date().toISOString()
    };
    const response = await handleAdmin(
        request("/api/admin/storage-accounts/acc1/credentials/reveal", "POST", {
            confirmPassword: "secret-pass"
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        "/api/admin/storage-accounts/acc1/credentials/reveal",
        founder
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.secretAccessKey, "tsec_revelado");
    assert.ok(!JSON.stringify(repo.state.audit).includes("tsec_revelado"));
});

await record("admin borra un mod del almacenamiento y libera la capacidad", async () => {
    const repo = makeRepo();
    repo.state.mods = [{
        id: "m1",
        public_id: "pub-1",
        storage_account_id: "acc1",
        object_key: "objects/pub-1.zip",
        size_bytes: 1_000_000,
        status: "available"
    }];
    repo.state.accounts[0].committed_bytes = 1_000_000;
    const provider = makeProvider();
    const deleted = [];
    provider.deleteObject = async (accountId, key) => { deleted.push([accountId, key]); };
    const response = await handleAdmin(
        request("/api/admin/mods/pub-1", "DELETE", null, authHeaders),
        env,
        repo,
        provider,
        "/api/admin/mods/pub-1",
        founder
    );
    assert.equal(response.status, 204);
    assert.deepEqual(deleted, [["acc1", "objects/pub-1.zip"]]);
    assert.equal(repo.state.mods[0].status, "deleted");
    assert.equal(repo.state.accounts[0].committed_bytes, 0);
});

await record("initiate rechaza archivo mayor a 5 GB", async () => {
    const repo = makeRepo();
    await assert.rejects(() => handleUploads(
        request("/api/uploads/initiate", "POST", {
            fileName: "grande.zip",
            sizeBytes: MAX_FILE_BYTES + 1,
            contentType: "application/zip",
            sha256: sha("a")
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        "/api/uploads/initiate",
        founder
    ));
    assert.equal(repo.state.reservations.size, 0);
});

await record("inventario mayor que committed reduce capacidad disponible", async () => {
    const repo = makeRepo({ used: 1_000_000_000 });
    repo.state.accounts[0].inventory_bytes = 4_500_000_000;
    const [snapshot] = await repo.capacitySnapshot();
    assert.equal(snapshot.usedBytes, 4_500_000_000);
    assert.equal(snapshot.availableBytes, 500_000_000);
});

await record("initiate rechaza 3.9 GB cuando el bucket tiene 7.5 GB usados", async () => {
    const repo = makeRepo({ used: 7_500_000_000, capacity: 5_000_000_000 });
    await assert.rejects(() => handleUploads(
        request("/api/uploads/initiate", "POST", {
            fileName: "excedido.zip",
            sizeBytes: 3_900_000_000,
            contentType: "application/zip",
            sha256: sha("b")
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        "/api/uploads/initiate",
        founder
    ));
    assert.equal(repo.state.reservations.size, 0);
});

await record("revocar credenciales desactiva la cuenta para nuevas subidas", async () => {
    const repo = makeRepo();
    repo.state.credentials = {
        id: "cred1",
        account_id: "acc1",
        access_key_id: "tid_ejemplo",
        status: "active",
        created_at: new Date().toISOString(),
        rotated_at: new Date().toISOString()
    };
    const pathname = "/api/admin/storage-accounts/acc1/credentials/revoke";
    const response = await handleAdmin(
        request(pathname, "POST", { confirmPassword: "secret-pass" }, authHeaders),
        env,
        repo,
        makeProvider(),
        pathname,
        founder
    );
    assert.equal(response.status, 200);
    assert.equal(repo.state.credentials.status, "revoked");
    const [snapshot] = await repo.capacitySnapshot();
    assert.equal(snapshot.status, "disabled");
});

await record("initiate reserva antes de crear multipart y devuelve link permanente", async () => {
    const repo = makeRepo();
    const provider = makeProvider();
    const order = [];
    repo.reserveCapacity = async () => {
        order.push("reserve");
        return makeRepo().reserveCapacity.call(repo, {
            id: "res1",
            accountId: "acc1",
            bytes: 200,
            uploadId: "upload1",
            expiresAt: new Date().toISOString()
        });
    };
    provider.createMultipart = async () => {
        order.push("multipart");
        return "provider-upload-1";
    };
    const response = await handleUploads(
        request("/api/uploads/initiate", "POST", {
            fileName: "mod.zip",
            sizeBytes: 200,
            contentType: "application/zip",
            sha256: sha("a")
        }, authHeaders),
        env,
        repo,
        provider,
        "/api/uploads/initiate",
        founder
    );
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.downloadUrl, `https://worker.test/mods/${body.publicId}/download`);
    assert.deepEqual(order, ["reserve", "multipart"]);
    assert.equal(body.partSize, PART_SIZE_BYTES);
});

await record("initiate detecta duplicado por SHA-256", async () => {
    const repo = makeRepo();
    repo.state.mods.push({
        public_id: "22222222-2222-4222-8222-222222222222",
        sha256: sha("dup"),
        status: "available",
        file_name: "dup.zip",
        size_bytes: 10
    });
    const response = await handleUploads(
        request("/api/uploads/initiate", "POST", {
            fileName: "otro.zip",
            sizeBytes: 10,
            contentType: "application/zip",
            sha256: sha("dup")
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        "/api/uploads/initiate",
        founder
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).duplicate, true);
    assert.equal(repo.state.reservations.size, 0);
});

await record("sign-parts limita el lote y exige checksum base64", async () => {
    const repo = makeRepo();
    repo.state.sessions.push({
        id: "upload1",
        public_id: "33333333-3333-4333-8333-333333333333",
        creator_id: "founder",
        storage_account_id: "acc1",
        object_key: "mods/x.zip",
        provider_upload_id: "provider-upload-1",
        total_parts: 100,
        size_bytes: 1000,
        sha256: sha("b"),
        status: "active"
    });
    const parts = Array.from({ length: 40 }, (_, index) => ({
        partNumber: index + 1,
        checksumSha256: base64Sha("p"),
        sizeBytes: 10
    }));
    await assert.rejects(() => handleUploads(
        request("/api/uploads/upload1/sign-parts", "POST", { parts }, authHeaders),
        env,
        repo,
        makeProvider(),
        "/api/uploads/upload1/sign-parts",
        founder
    ));
    await assert.rejects(() => handleUploads(
        request("/api/uploads/upload1/sign-parts", "POST", {
            parts: [{ partNumber: 1, checksumSha256: "mala", sizeBytes: 10 }]
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        "/api/uploads/upload1/sign-parts",
        founder
    ));
    const response = await handleUploads(
        request("/api/uploads/upload1/sign-parts", "POST", {
            parts: [{ partNumber: 1, checksumSha256: base64Sha("p"), sizeBytes: 10 }]
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        "/api/uploads/upload1/sign-parts",
        founder
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).parts[0].expiresIn, PRESIGN_SECONDS);
});

await record("complete rechaza verificación remota fallida y libera reserva", async () => {
    const repo = makeRepo();
    repo.state.reservations.set("upload1", {
        id: "res1",
        storage_account_id: "acc1",
        bytes: 200,
        uploadId: "upload1"
    });
    repo.state.sessions.push({
        id: "upload1",
        public_id: "44444444-4444-4444-8444-444444444444",
        creator_id: "founder",
        storage_account_id: "acc1",
        object_key: "mods/x.zip",
        provider_upload_id: "provider-upload-1",
        total_parts: 1,
        size_bytes: 200,
        sha256: sha("c"),
        status: "active"
    });
    repo.state.mods.push({
        public_id: "44444444-4444-4444-8444-444444444444",
        sha256: sha("c"),
        status: "pending",
        object_key: "mods/x.zip"
    });
    await repo.upsertUploadPart("upload1", {
        partNumber: 1,
        etag: "",
        checksumSha256: base64Sha("p"),
        sizeBytes: 200
    });
    const provider = makeProvider();
    provider.verifyDownload = async () => ({ ok: false, status: 403, bytesRead: 0 });
    await assert.rejects(() => handleUploads(
        request("/api/uploads/upload1/complete", "POST", {
            parts: [{
                partNumber: 1,
                etag: "etag",
                checksumSha256: base64Sha("p"),
                sizeBytes: 200
            }],
            sha256: sha("c")
        }, authHeaders),
        env,
        repo,
        provider,
        "/api/uploads/upload1/complete",
        founder
    ));
    assert.equal(repo.state.reservations.size, 0);
    assert.equal(repo.state.mods[0].status, "failed");
});

await record("complete acepta verificación remota correcta", async () => {
    const repo = makeRepo();
    const partChecksum = base64Sha("d");
    const expectedSha = hexFromBase64(partChecksum);
    repo.state.reservations.set("upload1", {
        id: "res1",
        storage_account_id: "acc1",
        bytes: 200,
        uploadId: "upload1"
    });
    repo.state.sessions.push({
        id: "upload1",
        public_id: "55555555-5555-4555-8555-555555555555",
        creator_id: "founder",
        storage_account_id: "acc1",
        object_key: "mods/x.zip",
        provider_upload_id: "provider-upload-1",
        total_parts: 1,
        size_bytes: 200,
        sha256: expectedSha,
        status: "active"
    });
    repo.state.mods.push({
        public_id: "55555555-5555-4555-8555-555555555555",
        sha256: expectedSha,
        status: "pending",
        object_key: "mods/x.zip"
    });
    await repo.upsertUploadPart("upload1", {
        partNumber: 1,
        etag: "",
        checksumSha256: base64Sha("p"),
        sizeBytes: 200
    });
    const provider = makeProvider();
    const response = await handleUploads(
        request("/api/uploads/upload1/complete", "POST", {
            parts: [{
                partNumber: 1,
                etag: "etag",
                checksumSha256: base64Sha("p"),
                sizeBytes: 200
            }],
            sha256: expectedSha
        }, authHeaders),
        env,
        repo,
        provider,
        "/api/uploads/upload1/complete",
        founder
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.integrity, "verified-part-checksums");
    assert.equal(repo.state.reservations.size, 0);
    assert.equal(repo.state.mods[0].status, "available");
});

await record("complete reintenta la verificación transitoria de Tigris", async () => {
    const repo = makeRepo();
    const partChecksum = base64Sha("e");
    const expectedSha = hexFromBase64(partChecksum);
    repo.state.reservations.set("upload1", {
        id: "res1",
        storage_account_id: "acc1",
        bytes: 200,
        uploadId: "upload1"
    });
    repo.state.sessions.push({
        id: "upload1",
        public_id: "77777777-7777-4777-8777-777777777777",
        creator_id: "founder",
        storage_account_id: "acc1",
        object_key: "mods/y.zip",
        provider_upload_id: "provider-upload-1",
        total_parts: 1,
        size_bytes: 200,
        sha256: expectedSha,
        status: "active"
    });
    repo.state.mods.push({
        public_id: "77777777-7777-4777-8777-777777777777",
        sha256: expectedSha,
        status: "pending",
        object_key: "mods/y.zip"
    });
    await repo.upsertUploadPart("upload1", {
        partNumber: 1,
        etag: "",
        checksumSha256: base64Sha("p"),
        sizeBytes: 200
    });
    const provider = makeProvider();
    let calls = 0;
    provider.verifyDownload = async () => {
        calls += 1;
        // Tigris responde 403 justo después de completar el multipart.
        if (calls < 3) return { ok: false, status: 403, bytesRead: 0 };
        return { ok: true, status: 206, bytesRead: 1 };
    };
    const response = await handleUploads(
        request("/api/uploads/upload1/complete", "POST", {
            parts: [{
                partNumber: 1,
                etag: "etag",
                checksumSha256: base64Sha("p"),
                sizeBytes: 200
            }],
            sha256: expectedSha
        }, authHeaders),
        env,
        repo,
        provider,
        "/api/uploads/upload1/complete",
        founder
    );
    assert.equal(response.status, 200);
    assert.equal(calls, 3);
    assert.equal(repo.state.reservations.size, 0);
    assert.equal(repo.state.mods[0].status, "available");
});

await record("abort libera reserva y marca la subida cancelada", async () => {
    const repo = makeRepo();
    repo.state.reservations.set("upload1", {
        id: "res1",
        storage_account_id: "acc1",
        bytes: 200,
        uploadId: "upload1"
    });
    repo.state.sessions.push({
        id: "upload1",
        public_id: "66666666-6666-4666-8666-666666666666",
        creator_id: "founder",
        storage_account_id: "acc1",
        object_key: "mods/x.zip",
        provider_upload_id: "provider-upload-1",
        total_parts: 1,
        size_bytes: 200,
        sha256: sha("e"),
        status: "active"
    });
    repo.state.mods.push({
        public_id: "66666666-6666-4666-8666-666666666666",
        sha256: sha("e"),
        status: "pending"
    });
    const response = await handleUploads(
        request("/api/uploads/upload1/abort", "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        "/api/uploads/upload1/abort",
        founder
    );
    assert.equal(response.status, 200);
    assert.equal(repo.state.reservations.size, 0);
    assert.equal(repo.state.sessions[0].status, "aborted");
});

await record("D1 expone cambios en meta.changes y adapters en changes", async () => {
    assert.equal(changes({ meta: { changes: 1 } }), 1);
    assert.equal(changes({ changes: 1 }), 1);
    assert.equal(changes({ changes: 0, meta: { changes: 2 } }), 2);
    assert.equal(changes({ meta: { changes: 0 } }), 0);
});

await record("provision exige Founder o developer", async () => {
    const roles = ["Founder", "developer"];
    assert.throws(() => requireRole({ role: "member" }, roles));
    assert.doesNotThrow(() => requireRole({ role: "developer" }, roles));
    const developerToken = await signToken(env, {
        id: "dev1",
        username: "dev",
        role: "developer"
    }, 3600);
    const memberToken = await signToken(env, {
        id: "member1",
        username: "member",
        role: "member"
    }, 3600);
    const denied = await worker.fetch(
        request("/api/admin/provision/status", "GET", null, {
            Authorization: `Bearer ${memberToken}`
        }),
        { ...env, DB: {} }
    );
    assert.equal(denied.status, 403);
    const allowed = await worker.fetch(
        request("/api/admin/provision/ruta-inexistente", "GET", null, {
            Authorization: `Bearer ${developerToken}`
        }),
        { ...env, DB: {} }
    );
    assert.equal(allowed.status, 404);
});

await record("provision respeta prefijo, sufijo, pool e idempotencia", async () => {
    const repo = makeRepo();
    repo.state.accounts.push({
        ...repo.state.accounts[0],
        id: "acc2",
        name: "Prisma Tigris 2",
        bucket: "prisma-mods-2",
        bucket_id: "prisma-mods-2"
    });
    await handleProvision(
        request("/api/admin/provision/config", "PATCH", {
            bucketSuffix: "-pool",
            batchSize: 2
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        "/api/admin/provision/config",
        founder
    );
    const path = "/api/admin/provision/run";
    const first = await handleProvision(
        request(path, "POST", { count: 2, idempotencyKey: "test:lote:1" }, authHeaders),
        env,
        repo,
        makeProvider(),
        path,
        founder
    );
    assert.equal(first.status, 200);
    const body = await first.json();
    assert.equal(body.created, true);
    assert.deepEqual(body.items.map((item) => item.bucket), ["prisma-mods-3-pool"]);
    assert.deepEqual(body.items.map((item) => item.poolIndex), [3]);
    assert.equal(body.job.requestedCount, 2);
    const second = await handleProvision(
        request(path, "POST", { count: 2, idempotencyKey: "test:lote:1" }, authHeaders),
        env,
        repo,
        makeProvider(),
        path,
        founder
    );
    const repeated = await second.json();
    assert.equal(repeated.created, false);
    assert.equal(repeated.job.id, body.job.id);
    assert.equal(repo.state.provisionJobs.length, 1);
    assert.equal(repo.state.provisionItems.length, 1);
});

await record("provision completa cuenta nueva sin tocar cuentas existentes", async () => {
    const repo = makeRepo();
    repo.state.accounts.push({
        ...repo.state.accounts[0],
        id: "acc2",
        name: "Prisma Tigris 2",
        bucket: "prisma-mods-2",
        bucket_id: "prisma-mods-2"
    });
    const existing = JSON.stringify(repo.state.accounts);
    const accessKeyId = "tid_test_pool_key";
    const secretAccessKey = `tsec_${"a".repeat(24)}`;
    const password = "password-larga-de-prueba";
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const claimed = await repo.claimProvisionItem(new Date().toISOString());
    assert.equal(claimed.status, "running");
    const completePath = `/api/admin/provision/items/${claimed.id}/complete`;
    const response = await handleProvision(
        request(completePath, "POST", {
            email: "pool.test@ejemplo.com",
            password,
            accessKeyId,
            secretAccessKey
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        completePath,
        founder
    );
    assert.equal(response.status, 200);
    const item = (await response.json()).item;
    assert.equal(item.status, "completed");
    assert.equal(item.bucket, "prisma-mods-3");
    assert.equal(item.email, "pool.test@ejemplo.com");
    assert.equal(repo.state.accounts.length, 3);
    const created = repo.state.accounts[2];
    assert.equal(created.name, "Prisma Pool Bucket 3");
    assert.equal(created.bucket, "prisma-mods-3");
    assert.equal(Number(created.capacity_bytes), 5_000_000_000);
    assert.deepEqual(repo.state.accounts.slice(0, 2), JSON.parse(existing));
    const snapshot = await repo.capacitySnapshot();
    assert.equal(snapshot.length, 3);
    assert.ok(snapshot.some((account) => account.accountId === created.id));

    const statusPath = "/api/admin/provision/status";
    const status = await handleProvision(
        request(statusPath, "GET", null, authHeaders),
        env,
        repo,
        makeProvider(),
        statusPath,
        founder
    );
    const statusBody = JSON.stringify(await status.json());
    assert.ok(!statusBody.includes(password));
    assert.ok(!statusBody.includes(secretAccessKey));

    const revealPath = `/api/admin/provision/items/${claimed.id}/reveal`;
    const revealed = await handleProvision(
        request(revealPath, "POST", { confirmPassword: "secret-pass" }, authHeaders),
        env,
        repo,
        makeProvider(),
        revealPath,
        founder
    );
    assert.equal(revealed.status, 200);
    const secrets = await revealed.json();
    assert.equal(secrets.password, password);
    assert.equal(secrets.secretAccessKey, secretAccessKey);
    assert.ok(!JSON.stringify(repo.state.audit).includes(password));
    assert.ok(!JSON.stringify(repo.state.audit).includes(secretAccessKey));
});

await record("cancel frena la corrida sin borrar cuentas ni buckets creados", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    const run = await handleProvision(
        request(runPath, "POST", { count: 2 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const started = await run.json();
    const before = repo.state.accounts.length;
    const cancelPath = "/api/admin/provision/cancel";
    const cancelled = await handleProvision(
        request(cancelPath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        cancelPath,
        founder
    );
    assert.equal(cancelled.status, 200);
    const body = await cancelled.json();
    assert.equal(body.config.enabled, false);
    assert.equal(body.config.nextRunAt, null);
    assert.equal(body.jobs, 1);
    assert.equal(body.items, 1);
    assert.equal(repo.state.provisionJobs[0].status, "cancelled");
    assert.ok(repo.state.provisionItems.every((item) => item.status === "cancelled"));
    assert.equal(repo.state.accounts.length, before);
    assert.deepEqual(repo.state.accounts.map((account) => account.bucket), ["prisma-mods"]);
    assert.equal(started.items.length, 1);
});

await record("detener corrida conserva la programación del Worker", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 2 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const stopPath = "/api/admin/provision/stop";
    const response = await handleProvision(
        request(stopPath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        stopPath,
        founder
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.jobs, 1);
    assert.equal(body.items, 1);
    assert.equal(body.config.enabled, true);
    assert.ok(Date.parse(body.config.nextRunAt) > Date.now());
    assert.ok(repo.state.provisionItems.every((item) => item.status === "cancelled"));
});

await record("corridas manuales repetidas crean jobs distintos con items", async () => {
    const repo = makeRepo();
    const path = "/api/admin/provision/run";
    const first = await handleProvision(
        request(path, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        path,
        founder
    );
    const firstBody = await first.json();
    assert.equal(firstBody.created, true);
    assert.equal(firstBody.items.length, 1);

    const stopPath = "/api/admin/provision/stop";
    await handleProvision(
        request(stopPath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        stopPath,
        founder
    );

    const second = await handleProvision(
        request(path, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        path,
        founder
    );
    const secondBody = await second.json();
    assert.equal(secondBody.created, true);
    assert.notEqual(secondBody.job.id, firstBody.job.id);
    assert.equal(secondBody.items.length, 1);
    assert.equal(repo.state.provisionJobs.length, 2);
});

await record("job pendiente sin items se sanea y no bloquea el pool", async () => {
    const repo = makeRepo();
    repo.state.provisionJobs.push({
        id: "stale-job",
        idempotencyKey: "stale:key",
        status: "pending",
        requested_count: 20,
        created_count: 0,
        failed_count: 0,
        cancelRequested: false,
        created_at: "2026-11-25T00:00:00.000Z",
        started_at: null,
        finished_at: null,
        next_run_at: null
    });
    const path = "/api/admin/provision/run";
    const response = await handleProvision(
        request(path, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        path,
        founder
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.created, true);
    assert.notEqual(body.job.id, "stale-job");
    assert.equal(body.items.length, 1);
    assert.equal(repo.state.provisionJobs.find((job) => job.id === "stale-job").status, "cancelled");
});

await record("creación secuencial encola la siguiente cuenta tras completar", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    const run = await handleProvision(
        request(runPath, "POST", { count: 3 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const started = await run.json();
    assert.equal(started.items.length, 1);
    assert.equal(repo.state.provisionItems.length, 1);
    const job = () => repo.state.provisionJobs[0];

    for (let step = 1; step <= 3; step += 1) {
        const item = repo.state.provisionItems.find((entry) => entry.status === "pending");
        assert.ok(item, `cuenta ${step} encolada`);
        assert.equal(repo.state.provisionItems.filter((entry) =>
            ["pending", "running"].includes(entry.status)).length, 1);
        const claimed = await repo.claimProvisionItem(new Date().toISOString());
        assert.equal(claimed.id, item.id);
        const itemPath = `/api/admin/provision/items/${claimed.id}/complete`;
        const response = await handleProvision(
            request(itemPath, "POST", {
                email: `pool-seq-${step}@ejemplo.com`,
                password: "password-larga-de-prueba",
                accessKeyId: `tid_seq_key_${step}`,
                secretAccessKey: `tsec_${"b".repeat(24)}`
            }, authHeaders),
            env,
            repo,
            makeProvider(),
            itemPath,
            founder
        );
        assert.equal(response.status, 200);
        assert.equal((await response.json()).item.status, "completed");
        if (step < 3) {
            assert.equal(job().status, "running");
            assert.equal(repo.state.provisionItems.length, step + 1);
        }
    }
    assert.equal(job().status, "completed");
    assert.equal(job().created_count, 3);
    assert.deepEqual(repo.state.provisionItems.map((item) => item.bucket), [
        "prisma-mods-2", "prisma-mods-3", "prisma-mods-4"
    ]);
});

await record("un intento cerrado sin cuenta no quema su bucket", async () => {
    const repo = makeRepo();
    const now = new Date().toISOString();
    repo.state.provisionItems.push(
        {
            id: "closed-failed", job_id: "old-job", pool_index: 2, bucket: "prisma-mods-2",
            email: null, status: "failed", attempts: PROVISION_MAX_ATTEMPTS,
            account_id: null, error: "turnstile",
            next_run_at: null, claimed_at: null, completed_at: null, created_at: now, updated_at: now
        },
        {
            id: "closed-cancelled", job_id: "old-job", pool_index: 3, bucket: "prisma-mods-3",
            email: null, status: "cancelled", attempts: 1, account_id: null, error: null,
            next_run_at: null, claimed_at: null, completed_at: null, created_at: now, updated_at: now
        }
    );
    const runPath = "/api/admin/provision/run";
    const run = await handleProvision(
        request(runPath, "POST", { count: 2 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const started = await run.json();
    assert.equal(started.items[0].bucket, "prisma-mods-2");
    assert.equal(started.items[0].id, "closed-failed");
    assert.equal(started.items[0].jobId, started.job.id);
    assert.equal(repo.state.provisionItems.length, 2);

    const claimed = await repo.claimProvisionItem(new Date().toISOString());
    const completePath = `/api/admin/provision/items/${claimed.id}/complete`;
    await handleProvision(
        request(completePath, "POST", {
            email: "pool-reuse@ejemplo.com",
            password: "password-larga-de-prueba",
            accessKeyId: "tid_reuse_key",
            secretAccessKey: `tsec_${"c".repeat(24)}`
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        completePath,
        founder
    );
    const queued = repo.state.provisionItems.find((item) => item.status === "pending");
    assert.equal(queued.bucket, "prisma-mods-3");
    assert.equal(queued.pool_index, 3);
    assert.equal(queued.id, "closed-cancelled");
    assert.equal(queued.job_id, started.job.id);
    assert.equal(repo.state.provisionItems.length, 2);
});

await record("nombre globalmente ocupado no se reintenta y fuerza índice nuevo", async () => {
    const repo = makeRepo();
    const now = new Date().toISOString();
    repo.state.provisionItems.push({
        id: "occupied-name", job_id: "old-job", pool_index: 13,
        bucket: "prisma-mods-13", email: null, status: "cancelled", attempts: 1,
        account_id: null, error: "bucket: bucket no confirmado en la consola",
        next_run_at: null, claimed_at: null, completed_at: null,
        created_at: now, updated_at: now
    });
    const runPath = "/api/admin/provision/run";
    const run = await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const started = await run.json();
    assert.equal(started.items.length, 1);
    assert.equal(started.items[0].bucket, "prisma-mods-14");
    assert.equal(started.items[0].poolIndex, 14);
    assert.notEqual(started.items[0].id, "occupied-name");
    assert.equal(repo.state.provisionItems.length, 2);
});

await record("el piso de numeración no se pierde al limpiar el historial", async () => {
    const repo = makeRepo();
    const now = new Date().toISOString();
    repo.state.provisionItems.push({
        id: "below-floor", job_id: "old-job", pool_index: 13,
        bucket: "prisma-mods-13", email: null, status: "cancelled", attempts: 1,
        account_id: null, error: null, next_run_at: null, claimed_at: null,
        completed_at: null, created_at: now, updated_at: now
    });
    const configPath = "/api/admin/provision/config";
    const patched = await handleProvision(
        request(configPath, "PATCH", { nextPoolIndex: 14 }, authHeaders),
        env,
        repo,
        makeProvider(),
        configPath,
        founder
    );
    assert.equal((await patched.json()).config.nextPoolIndex, 14);

    const runPath = "/api/admin/provision/run";
    const run = await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const started = await run.json();
    assert.equal(started.items[0].bucket, "prisma-mods-14");
    assert.equal(started.items[0].poolIndex, 14);
    assert.notEqual(started.items[0].id, "below-floor");
    assert.equal(repo.state.provisionItems.length, 2);
});

await record("fallo final encola la siguiente cuenta y espera el reintento de la actual", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 2 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    assert.equal(repo.state.provisionItems.length, 1);
    const nextPath = "/api/admin/provision/next";
    const job = () => repo.state.provisionJobs[0];

    for (let account = 1; account <= 2; account += 1) {
        for (let attempt = 1; attempt <= PROVISION_MAX_ATTEMPTS; attempt += 1) {
            const item = repo.state.provisionItems.find((entry) => entry.status === "pending");
            assert.ok(item, `intento ${attempt} de la cuenta ${account} encolado`);
            item.next_run_at = null;
            const claimed = await repo.claimProvisionItem(new Date().toISOString());
            assert.equal(claimed.id, item.id);
            const failPath = `/api/admin/provision/items/${claimed.id}/fail`;
            const response = await handleProvision(
                request(failPath, "POST", { error: "turnstile temporal" }, authHeaders),
                env,
                repo,
                makeProvider(),
                failPath,
                founder
            );
            const failed = (await response.json()).item;
            assert.equal(failed.status, attempt < PROVISION_MAX_ATTEMPTS ? "pending" : "failed");
            if (account === 1 && attempt === 1) {
                const waiting = await handleProvision(
                    request(nextPath, "GET", null, authHeaders),
                    env,
                    repo,
                    makeProvider(),
                    nextPath,
                    founder
                );
                const waitingBody = await waiting.json();
                assert.equal(waitingBody.item, null);
                assert.equal(waitingBody.job.status, "running");
                assert.equal(repo.state.provisionItems.length, 1);
            }
        }
    }
    assert.equal(repo.state.provisionItems.length, 2);
    assert.equal(job().created_count, 0);
    assert.equal(job().failed_count, 2);
    assert.equal(job().status, "completed_with_failures");
});

await record("fail por pool de proxies agotado detiene la corrida sin reencolar", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 3 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const job = repo.state.provisionJobs[0];
    const claimed = await repo.claimProvisionItem(new Date().toISOString());
    const failPath = `/api/admin/provision/items/${claimed.id}/fail`;
    const response = await handleProvision(
        request(failPath, "POST", {
            error: "proxy: sin salidas sanas para el registro; se aborta el intento"
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        failPath,
        founder
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.stopped, true);
    assert.equal(body.item.status, "failed");
    assert.equal(body.item.error, "proxy: sin salidas sanas para el registro; se aborta el intento");
    assert.ok(["cancelled", "completed_with_failures"].includes(job.status), "el job queda cerrado");
    assert.ok(job.finished_at, "el job no sigue en ejecución");
    assert.ok(repo.state.provisionItems.every((item) =>
        !["pending", "running"].includes(item.status)), "no queda trabajo activo");
    assert.ok(repo.state.provisionConfig.nextRunAt, "la próxima corrida queda programada");
});

await record("reintento manual reviva un bucket cancelado sin agente y reabra el job", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    const cancelPath = "/api/admin/provision/cancel";
    await handleProvision(
        request(runPath, "POST", { count: 2 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const item = repo.state.provisionItems[0];
    await handleProvision(
        request(cancelPath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        cancelPath,
        founder
    );
    assert.equal(item.status, "cancelled");
    assert.equal(repo.state.provisionJobs[0].status, "cancelled");

    const retryPath = `/api/admin/provision/items/${item.id}/retry`;
    const retried = await handleProvision(
        request(retryPath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        retryPath,
        founder
    );
    assert.equal(retried.status, 200);
    const body = await retried.json();
    assert.equal(body.item.status, "pending");
    assert.equal(body.item.attempts, 0);
    assert.equal(body.item.error, null);
    assert.equal(body.item.claimedAt, null);
    assert.ok(body.item.nextRunAt);
    assert.equal(body.job.status, "running");
    assert.equal(body.job.cancelRequested, false);
    assert.equal(repo.state.provisionJobs[0].status, "running");

    const nextPath = "/api/admin/provision/next";
    const next = await handleProvision(
        request(nextPath, "GET", null, authHeaders),
        env,
        repo,
        makeProvider(),
        nextPath,
        founder
    );
    assert.equal((await next.json()).item.id, item.id);

    await assert.rejects(
        () => handleProvision(
            request(retryPath, "POST", {}, authHeaders),
            env,
            repo,
            makeProvider(),
            retryPath,
            founder
        ),
        /active claim/
    );
});

await record("reintento manual acepta lease vencido y limpia el claim", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const item = repo.state.provisionItems[0];
    const claimed = await repo.claimProvisionItem(new Date().toISOString(), { agentId: "lease-agent" });
    assert.equal(claimed.status, "running");
    assert.ok(item.lease_token);
    item.lease_expires_at = new Date(Date.now() - 60_000).toISOString();
    item.cancel_requested = true;

    const retryPath = `/api/admin/provision/items/${item.id}/retry`;
    const retried = await handleProvision(
        request(retryPath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        retryPath,
        founder
    );
    assert.equal(retried.status, 200);
    const body = await retried.json();
    assert.equal(body.item.status, "pending");
    assert.equal(body.item.attempts, 0);
    assert.equal(body.item.agentId, null);
    assert.equal(body.item.heartbeatAt, null);
    assert.equal(body.item.leaseExpiresAt, null);
    assert.equal(item.lease_token, null);
    assert.equal(item.cancel_requested, false);
});

await record("agente muerto devuelve el bucket a la cola con backoff", async () => {
    const oldClaim = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    const runPath = "/api/admin/provision/run";
    const statusPath = "/api/admin/provision/status";
    const nextPath = "/api/admin/provision/next";

    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    await handleProvision(
        request(runPath, "POST", { count: 2 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const dead = repo.state.provisionItems[0];
    await repo.claimProvisionItem(new Date().toISOString());
    dead.claimed_at = oldClaim;
    dead.lease_expires_at = oldClaim;
    dead.attempts = 2;
    const bucketBefore = dead.bucket;

    await handleProvision(
        request(nextPath, "GET", null, authHeaders),
        env,
        repo,
        makeProvider(),
        nextPath,
        founder
    );
    const status = await handleProvision(
        request(statusPath, "GET", null, authHeaders),
        env,
        repo,
        makeProvider(),
        statusPath,
        founder
    );
    const statusBody = await status.json();
    assert.equal(statusBody.totals.failed, 0);
    assert.equal(dead.status, "pending");
    assert.equal(dead.error, PROVISION_AGENT_LOST_ERROR);
    assert.equal(dead.claimed_at, null);
    assert.equal(dead.bucket, bucketBefore);
    assert.ok(Date.parse(dead.next_run_at) > Date.now());
    assert.equal(repo.state.provisionItems.length, 1);
    assert.equal(repo.state.provisionJobs[0].status, "running");
    assert.equal(repo.state.provisionJobs[0].failed_count, 0);

    const next = await handleProvision(
        request(nextPath, "GET", null, authHeaders),
        env,
        repo,
        makeProvider(),
        nextPath,
        founder
    );
    const nextBody = await next.json();
    assert.equal(nextBody.item, null);
});

await record("agentes caídos agotan los intentos y conservan el mismo bucket", async () => {
    const oldClaim = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    const runPath = "/api/admin/provision/run";
    const nextPath = "/api/admin/provision/next";

    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    await handleProvision(
        request(runPath, "POST", { count: 2 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    for (let attempt = 1; attempt <= PROVISION_MAX_ATTEMPTS; attempt += 1) {
        const item = repo.state.provisionItems[0];
        item.next_run_at = null;
        await repo.claimProvisionItem(new Date().toISOString());
        item.claimed_at = oldClaim;
        item.lease_expires_at = oldClaim;
        item.attempts = attempt;
        const triggerPath = attempt === PROVISION_MAX_ATTEMPTS
            ? "/api/admin/provision/revive"
            : nextPath;
        const method = attempt === PROVISION_MAX_ATTEMPTS ? "POST" : "GET";
        const body = attempt === PROVISION_MAX_ATTEMPTS ? {} : null;
        await handleProvision(
            request(triggerPath, method, body, authHeaders),
            env,
            repo,
            makeProvider(),
            triggerPath,
            founder
        );
    }
    const dead = repo.state.provisionItems[0];
    assert.equal(dead.status, "pending");
    assert.equal(dead.error, PROVISION_AGENT_LOST_DISCARD_ERROR);
    assert.equal(dead.attempts, 0);
    assert.equal(dead.email, null);
    assert.equal(dead.claimed_at, null);
    assert.equal(repo.state.provisionJobs[0].status, "running");
    assert.equal(repo.state.provisionJobs[0].failed_count, 0);
    assert.equal(repo.state.provisionItems.length, 1);
    assert.equal(repo.state.provisionItems[0].bucket, dead.bucket);
});

await record("revive del agente libera claims y reencola el bucket tras tres muertes", async () => {
    const runPath = "/api/admin/provision/run";
    const revivePath = "/api/admin/provision/revive";
    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const item = repo.state.provisionItems[0];
    const bucket = item.bucket;
    item.email = "buzon-local-invalido";
    item.attempts = PROVISION_MAX_ATTEMPTS;
    item.status = "running";
    item.claimed_at = new Date(Date.now() - 10000).toISOString();
    repo.state.provisionSecrets.set(item.id, { password_ciphertext: "x" });
    const response = await handleProvision(
        request(revivePath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        revivePath,
        founder
    );
    assert.equal(response.status, 200);
    assert.equal(item.status, "pending");
    assert.equal(item.bucket, bucket);
    assert.equal(item.attempts, 0);
    assert.equal(item.email, null);
    assert.equal(item.error, PROVISION_AGENT_LOST_DISCARD_ERROR);
    assert.equal(repo.state.provisionSecrets.has(item.id), false);
    assert.equal(repo.state.provisionJobs[0].status, "running");
    assert.equal(repo.state.provisionJobs[0].failed_count, 0);
    assert.equal((await response.json()).released.length, 1);
});
await record("reconciliación reanuda el bucket caído y cancela su reemplazo", async () => {
    const runPath = "/api/admin/provision/run";
    const revivePath = "/api/admin/provision/revive";
    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    await handleProvision(
        request(runPath, "POST", { count: 2 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const original = repo.state.provisionItems[0];
    const originalBucket = original.bucket;
    original.status = "failed";
    original.error = PROVISION_AGENT_LOST_ERROR;
    original.attempts = 1;
    original.claimed_at = null;
    original.next_run_at = null;
    repo.state.provisionJobs[0].failed_count = 1;
    repo.state.provisionItems.push({
        ...original,
        id: "replacement-item",
        pool_index: Number(original.pool_index) + 1,
        bucket: `${original.bucket}-next`,
        status: "pending",
        error: null,
        attempts: 0,
        next_run_at: null
    });

    await handleProvision(
        request(revivePath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        revivePath,
        founder
    );
    const replacement = repo.state.provisionItems.find((item) => item.id === "replacement-item");
    assert.equal(original.status, "pending");
    assert.equal(original.error, PROVISION_AGENT_LOST_ERROR);
    assert.equal(original.attempts, 0);
    assert.equal(original.bucket, originalBucket);
    assert.equal(replacement.status, "cancelled");
    assert.equal(replacement.error, PROVISION_REPLACED_ERROR);
    assert.equal(repo.state.provisionJobs[0].status, "running");
    assert.equal(repo.state.provisionJobs[0].failed_count, 0);
    assert.equal(repo.state.provisionItems.filter((item) => item.status === "pending").length, 1);
});

await record("reconciliación recupera el marker legacy de agente muerto", async () => {
    const runPath = "/api/admin/provision/run";
    const revivePath = "/api/admin/provision/revive";
    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const original = repo.state.provisionItems[0];
    const originalBucket = original.bucket;
    original.status = "failed";
    original.error = PROVISION_LEGACY_AGENT_LOST_ERROR;
    original.attempts = 1;
    original.claimed_at = null;
    original.next_run_at = null;
    repo.state.provisionJobs[0].failed_count = 1;

    await handleProvision(
        request(revivePath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        revivePath,
        founder
    );
    assert.equal(original.status, "pending");
    assert.equal(original.error, PROVISION_AGENT_LOST_ERROR);
    assert.equal(original.bucket, originalBucket);
    assert.equal(repo.state.provisionJobs[0].failed_count, 0);
    assert.equal(repo.state.provisionJobs[0].status, "running");
});

await record("fallos aplican backoff y cierran la tarea tras el tope", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const firstClaim = await repo.claimProvisionItem(new Date().toISOString());
    const failPath = `/api/admin/provision/items/${firstClaim.id}/fail`;
    const firstFail = await handleProvision(
        request(failPath, "POST", { error: "turnstile temporal" }, authHeaders),
        env,
        repo,
        makeProvider(),
        failPath,
        founder
    );
    const retried = (await firstFail.json()).item;
    assert.equal(retried.status, "pending");
    assert.equal(retried.attempts, 1);
    assert.ok(Date.parse(retried.nextRunAt) > Date.now());

    let last = retried;
    for (let attempt = 2; attempt <= PROVISION_MAX_ATTEMPTS; attempt += 1) {
        const item = repo.state.provisionItems[0];
        item.next_run_at = null;
        await repo.claimProvisionItem(new Date().toISOString());
        const failed = await handleProvision(
            request(failPath, "POST", { error: "turnstile temporal" }, authHeaders),
            env,
            repo,
            makeProvider(),
            failPath,
            founder
        );
        last = (await failed.json()).item;
    }
    assert.equal(last.status, "failed");
    assert.equal(last.attempts, PROVISION_MAX_ATTEMPTS);
    assert.equal(repo.state.provisionJobs[0].status, "completed_with_failures");
    assert.equal(repo.state.provisionJobs[0].failed_count, 1);
});

await record("verificación agotada descarta la cuenta y conserva el bucket", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const original = repo.state.provisionItems[0];
    const originalBucket = original.bucket;
    const failPath = `/api/admin/provision/items/${original.id}/fail`;
    let discarded = null;
    for (let attempt = 1; attempt <= PROVISION_MAX_ATTEMPTS; attempt += 1) {
        original.next_run_at = null;
        const claimed = await repo.claimProvisionItem(new Date().toISOString());
        assert.equal(claimed.id, original.id);
        const response = await handleProvision(
            request(failPath, "POST", { error: "verify: no llegó el email de verificación" }, authHeaders),
            env,
            repo,
            makeProvider(),
            failPath,
            founder
        );
        discarded = (await response.json()).item;
        assert.equal(discarded.bucket, originalBucket);
        assert.equal(repo.state.provisionItems.length, 1);
        assert.equal(repo.state.provisionJobs[0].failed_count, 0);
        assert.equal(repo.state.provisionJobs[0].status, "running");
    }
    assert.equal(discarded.status, "pending");
    assert.equal(discarded.attempts, 0);
    assert.equal(discarded.email, null);
    assert.equal(discarded.error, PROVISION_VERIFY_DISCARD_ERROR);
    assert.ok(Date.parse(discarded.nextRunAt) > Date.now());
    assert.equal(
        repo.state.audit.some((event) => event.action === "provision.item.discarded"),
        true
    );
});

await record("timeout de verificación reencola en segundos y descarta al tercer intento", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const original = repo.state.provisionItems[0];
    const originalBucket = original.bucket;
    const failPath = `/api/admin/provision/items/${original.id}/fail`;
    let last = null;
    for (let attempt = 1; attempt <= PROVISION_MAX_ATTEMPTS; attempt += 1) {
        original.next_run_at = null;
        const claimed = await repo.claimProvisionItem(new Date().toISOString());
        assert.equal(claimed.id, original.id);
        const response = await handleProvision(
            request(failPath, "POST", {
                error: "verify: verificación no completada en 90s"
            }, authHeaders),
            env,
            repo,
            makeProvider(),
            failPath,
            founder
        );
        last = (await response.json()).item;
        assert.equal(last.bucket, originalBucket);
        assert.ok(Date.parse(last.nextRunAt) - Date.now() <= PROVISION_VERIFY_TIMEOUT_RETRY_MS + 1000);
        if (attempt < PROVISION_MAX_ATTEMPTS) {
            assert.equal(last.error, "verify: verificación no completada en 90s");
            assert.equal(repo.state.provisionItems.length, 1);
        }
    }
    assert.equal(last.status, "pending");
    assert.equal(last.attempts, 0);
    assert.equal(last.email, null);
    assert.equal(last.error, PROVISION_VERIFY_DISCARD_ERROR);
    assert.equal(repo.state.provisionJobs[0].status, "running");
    assert.equal(repo.state.provisionJobs[0].failed_count, 0);
});

await record("limpiar historial borra intentos cerrados y conserva cuentas y tareas activas", async () => {
    const repo = makeRepo();
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 2 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const first = repo.state.provisionItems[0];
    await repo.claimProvisionItem(new Date().toISOString());
    const completedPath = `/api/admin/provision/items/${first.id}/complete`;
    await handleProvision(
        request(completedPath, "POST", {
            email: "pool-history@ejemplo.com",
            password: "password-larga-de-prueba",
            accessKeyId: "tid_hist_key",
            secretAccessKey: `tsec_${"c".repeat(24)}`
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        completedPath,
        founder
    );
    const job = repo.state.provisionJobs[0];
    repo.state.provisionItems.push({
        id: "hist-running",
        job_id: job.id,
        pool_index: 90,
        bucket: "prisma-mods-90",
        status: "running",
        attempts: 1,
        account_id: null,
        error: null,
        next_run_at: null,
        claimed_at: new Date().toISOString(),
        completed_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    });
    repo.state.provisionItems.push({
        id: "hist-cancelled",
        job_id: job.id,
        pool_index: 91,
        bucket: "prisma-mods-91",
        status: "cancelled",
        attempts: 0,
        account_id: null,
        error: null,
        next_run_at: null,
        claimed_at: null,
        completed_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    });

    const activeIds = repo.state.provisionItems
        .filter((item) => ["pending", "running"].includes(item.status))
        .map((item) => item.id);
    const closedCount = repo.state.provisionItems.length - activeIds.length;
    const accountsBefore = repo.state.accounts.map((account) => ({ ...account }));
    const jobsBefore = repo.state.provisionJobs.map((entry) => ({ ...entry }));

    const historyPath = "/api/admin/provision/history";
    const response = await handleProvision(
        request(historyPath, "DELETE", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        historyPath,
        founder
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.items, closedCount);
    assert.deepEqual(repo.state.provisionItems.map((item) => item.id).sort(), activeIds.sort());
    assert.ok(repo.state.provisionItems.every((item) =>
        ["pending", "running"].includes(item.status)));
    assert.deepEqual(repo.state.accounts, accountsBefore);
    assert.deepEqual(repo.state.provisionJobs, jobsBefore);
    assert.equal(repo.state.provisionSecrets.size, 0);
    assert.equal(repo.state.audit.at(-1).action, "provision.history.cleared");
    assert.ok(!JSON.stringify(body).includes("tid_hist_key"));
    assert.ok(!JSON.stringify(body).includes("tsec_"));
});

await record("provision /next devuelve leaseToken y /heartbeat lo renueva", async () => {
    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env, repo, makeProvider(), runPath, founder
    );
    const nextPath = "/api/admin/provision/next?agentId=test-agent-1";
    const next = await handleProvision(
        request(nextPath, "GET", null, authHeaders),
        env, repo, makeProvider(), "/api/admin/provision/next", founder
    );
    assert.equal(next.status, 200);
    const body = await next.json();
    assert.ok(body.item);
    assert.equal(body.item.agentId, "test-agent-1");
    assert.ok(body.item.leaseToken);
    assert.ok(body.item.leaseExpiresAt);

    const hbPath = "/api/admin/provision/heartbeat";
    const hb = await handleProvision(
        request(hbPath, "POST", { itemId: body.item.id, leaseToken: body.item.leaseToken }, authHeaders),
        env, repo, makeProvider(), hbPath, founder
    );
    assert.equal(hb.status, 200);
    const hbBody = await hb.json();
    assert.equal(hbBody.ok, true);
    assert.equal(hbBody.item.leaseToken, body.item.leaseToken);
    assert.ok(Date.parse(hbBody.item.leaseExpiresAt) >= Date.parse(body.item.leaseExpiresAt));
});

await record("provision complete/fail rechazan lease inválido cuando el item tiene agentId", async () => {
    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env, repo, makeProvider(), runPath, founder
    );
    const nextPath = "/api/admin/provision/next?agentId=agent-lease";
    const next = await handleProvision(
        request(nextPath, "GET", null, authHeaders),
        env, repo, makeProvider(), "/api/admin/provision/next", founder
    );
    const item = (await next.json()).item;
    assert.ok(item.leaseToken);

    const failPath = `/api/admin/provision/items/${item.id}/fail`;
    await assert.rejects(
        () => handleProvision(
            request(failPath, "POST", { error: "boom", leaseToken: "lease-wrong-token-12345678" }, authHeaders),
            env, repo, makeProvider(), failPath, founder
        ),
        (err) => err?.status === 409
    );

    await assert.rejects(
        () => handleProvision(
            request(failPath, "POST", { error: "boom" }, authHeaders),
            env, repo, makeProvider(), failPath, founder
        ),
        (err) => err?.status === 409
    );

    const goodFail = await handleProvision(
        request(failPath, "POST", { error: "boom", leaseToken: item.leaseToken }, authHeaders),
        env, repo, makeProvider(), failPath, founder
    );
    assert.equal(goodFail.status, 200);
});

await record("provision lease expirado no bloquea revive", async () => {
    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env, repo, makeProvider(), runPath, founder
    );
    const nextPath = "/api/admin/provision/next?agentId=agent-exp";
    const next = await handleProvision(
        request(nextPath, "GET", null, authHeaders),
        env, repo, makeProvider(), "/api/admin/provision/next", founder
    );
    const claimed = (await next.json()).item;
    const item = repo.state.provisionItems.find((e) => e.id === claimed.id);
    item.claimed_at = new Date(Date.now() - 10000).toISOString();
    item.lease_expires_at = new Date(Date.now() - 1000).toISOString();
    item.heartbeat_at = new Date(Date.now() - 10000).toISOString();

    const revivePath = "/api/admin/provision/revive";
    const revive = await handleProvision(
        request(revivePath, "POST", {}, authHeaders),
        env, repo, makeProvider(), revivePath, founder
    );
    assert.equal(revive.status, 200);
    const body = await revive.json();
    assert.equal(body.released.length, 1);
    assert.equal(item.status, "pending");
    assert.equal(item.agent_id, null);
    assert.equal(item.lease_token, null);
});

function seedDistributed(repo, {
    publicId,
    objectId = "dist-object",
    shardSizes = [100, 50],
    statuses = ["active", "active"],
    objectStatus = "pending",
    sha256 = sha("distributed")
}) {
    const total = shardSizes.reduce((sum, value) => sum + value, 0);
    repo.state.distributedObjects.push({
        id: objectId,
        public_id: publicId,
        creator_id: "founder",
        title: "Distributed mod",
        file_name: "big.zip",
        content_type: "application/zip",
        size_bytes: total,
        sha256,
        shard_count: shardSizes.length,
        status: objectStatus,
        failure_reason: null
    });
    shardSizes.forEach((sizeBytes, index) => {
        const id = `shard-${index + 1}`;
        repo.state.sessions.push({
            id,
            public_id: publicId,
            creator_id: "founder",
            storage_account_id: `acc${index + 1}`,
            object_key: `mods/${publicId}/shard-${index + 1}.zip`,
            provider_upload_id: `provider-${index + 1}`,
            file_name: "big.zip",
            content_type: "application/zip",
            size_bytes: sizeBytes,
            part_size: PART_SIZE_BYTES,
            total_parts: 1,
            sha256,
            status: statuses[index],
            distributed_object_id: objectId,
            shard_index: index + 1
        });
        repo.state.reservations.set(id, {
            id: `reservation-${index + 1}`,
            storage_account_id: `acc${index + 1}`,
            bytes: sizeBytes,
            uploadId: id
        });
    });
    return { total, sha256 };
}

await record("plan distribuye 20 GB entre cuatro buckets de 5 GB", () => {
    const accounts = Array.from({ length: 4 }, (_, index) => ({
        accountId: `acc${index + 1}`,
        status: "active",
        availableBytes: 5_000_000_000
    }));
    const plan = planShards(20_000_000_000, accounts);
    assert.deepEqual(plan.map((shard) => shard.sizeBytes), [
        5_000_000_000,
        5_000_000_000,
        5_000_000_000,
        5_000_000_000
    ]);
    assert.deepEqual(plan.map((shard) => shard.shardIndex), [1, 2, 3, 4]);
});

await record("plan rechaza 20 GB cuando sólo hay dos buckets libres", () => {
    const accounts = Array.from({ length: 2 }, (_, index) => ({
        accountId: `acc${index + 1}`,
        status: "active",
        availableBytes: 5_000_000_000
    }));
    assert.throws(() => planShards(20_000_000_000, accounts), /capacidad distribuida/i);
});

await record("initiate distribuido abre 20 GB y devuelve un solo enlace", async () => {
    const repo = makeRepo({
        extraAccounts: [{ id: "acc2" }, { id: "acc3" }, { id: "acc4" }]
    });
    const path = "/api/uploads/distributed/initiate";
    const response = await handleDistributed(
        request(path, "POST", {
            fileName: "gran-mod.zip",
            contentType: "application/zip",
            sizeBytes: 20_000_000_000,
            sha256: sha("gran-mod")
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        path,
        founder
    );
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.distributed, true);
    assert.equal(body.sha256, sha("gran-mod"));
    assert.equal(body.shardCount, 4);
    assert.equal(body.shards.length, 4);
    assert.equal(body.downloadUrl, `https://worker.test/mods/${body.publicId}/download`);
    assert.deepEqual(body.shards.map((shard) => shard.sizeBytes), [
        5_000_000_000,
        5_000_000_000,
        5_000_000_000,
        5_000_000_000
    ]);
    assert.equal(repo.state.reservations.size, 4);
    assert.equal(repo.state.sessions.length, 4);
    assert.equal(repo.state.distributedObjects.length, 1);
    assert.equal(repo.state.distributedObjects[0].status, "pending");
});

await record("complete de shard marca verified sin publicar y finalize publica una vez", async () => {
    const publicId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const repo = makeRepo();
    const { sha256 } = seedDistributed(repo, {
        publicId,
        shardSizes: [200],
        statuses: ["active"]
    });
    await repo.upsertUploadPart("shard-1", {
        partNumber: 1,
        etag: "",
        checksumSha256: base64Sha("p"),
        sizeBytes: 200
    });
    const completePath = "/api/uploads/shard-1/complete";
    const completed = await handleUploads(
        request(completePath, "POST", {
            sha256,
            parts: [{
                partNumber: 1,
                etag: "etag",
                checksumSha256: base64Sha("p"),
                sizeBytes: 200
            }]
        }, authHeaders),
        env,
        repo,
        makeProvider(),
        completePath,
        founder
    );
    assert.equal(completed.status, 200);
    const completeBody = await completed.json();
    assert.equal(completeBody.distributed, true);
    assert.equal(completeBody.shardIndex, 1);
    assert.equal(completeBody.integrity, "verified-shard");
    assert.equal(repo.state.sessions[0].status, "verified");
    assert.equal(repo.state.distributedObjects[0].status, "pending");
    assert.equal(repo.state.mods.length, 0);
    assert.equal(repo.state.reservations.size, 1);

    const finalizePath = `/api/uploads/distributed/${publicId}/finalize`;
    const finalized = await handleDistributed(
        request(finalizePath, "POST", {}, authHeaders),
        env,
        repo,
        makeProvider(),
        finalizePath,
        founder
    );
    assert.equal(finalized.status, 200);
    const finalizeBody = await finalized.json();
    assert.equal(finalizeBody.distributed, true);
    assert.equal(finalizeBody.publicId, publicId);
    assert.equal(finalizeBody.downloadUrl, `https://worker.test/mods/${publicId}/download`);
    assert.equal(finalizeBody.integrity, "verified-all-shards");
    assert.equal(repo.state.distributedObjects[0].status, "available");
    assert.equal(repo.state.sessions[0].status, "completed");
    assert.equal(repo.state.reservations.size, 0);
    assert.equal((await repo.getModByPublicId(publicId)).distributed, true);
});

await record("download distribuido une shards y traduce rangos cruzados", async () => {
    const publicId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const repo = makeRepo({ extraAccounts: [{ id: "acc2" }] });
    seedDistributed(repo, {
        publicId,
        shardSizes: [100, 50],
        objectStatus: "available",
        statuses: ["completed", "completed"]
    });
    const ranges = [];
    const provider = makeProvider();
    provider.openDownload = async (mod, { range }) => {
        ranges.push(range);
        const body = new TextEncoder().encode(range);
        return {
            status: 206,
            body: new ReadableStream({
                start(controller) {
                    controller.enqueue(body);
                    controller.close();
                }
            })
        };
    };
    const path = `/mods/${publicId}/download`;
    const response = await handleDownload(
        request(path, "GET", null, { Range: "bytes=90-109" }),
        env,
        repo,
        provider,
        path
    );
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("Content-Length"), "20");
    assert.equal(response.headers.get("Content-Range"), `bytes 90-109/150`);
    assert.equal(await response.text(), "bytes=90-99bytes=0-9");
    assert.deepEqual(ranges, ["bytes=90-99", "bytes=0-9"]);
});

await record("verify distribuido comprueba todos los shards", async () => {
    const publicId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const repo = makeRepo({ extraAccounts: [{ id: "acc2" }] });
    seedDistributed(repo, {
        publicId,
        shardSizes: [100, 50],
        objectStatus: "available",
        statuses: ["completed", "completed"]
    });
    const provider = makeProvider();
    let calls = 0;
    provider.verifyDownload = async () => {
        calls += 1;
        return { ok: true, status: 206, bytesRead: 1 };
    };
    const path = `/api/mods/${publicId}/verify`;
    const response = await handleDownload(request(path), env, repo, provider, path);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(calls, 2);
    assert.equal(body.available, true);
    assert.equal(body.bytesRead, 2);
    assert.equal(body.shardCount, 2);
});

await record("cancel distribuido aborta shards y libera todas las reservas", async () => {
    const publicId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const repo = makeRepo({ extraAccounts: [{ id: "acc2" }] });
    seedDistributed(repo, {
        publicId,
        shardSizes: [100, 50],
        statuses: ["active", "active"]
    });
    let aborts = 0;
    const provider = makeProvider();
    provider.abortMultipart = async () => {
        aborts += 1;
    };
    const path = `/api/uploads/distributed/${publicId}/cancel`;
    const response = await handleDistributed(
        request(path, "POST", {}, authHeaders),
        env,
        repo,
        provider,
        path,
        founder
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "aborted");
    assert.equal(aborts, 2);
    assert.equal(repo.state.reservations.size, 0);
    assert.deepEqual(repo.state.sessions.map((session) => session.status), ["aborted", "aborted"]);
    assert.equal(repo.state.distributedObjects[0].status, "failed");
});

await record("lease vencido a 5 min libera el claim sin esperar 30 min", async () => {
    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const item = repo.state.provisionItems[0];
    const claimed = await repo.claimProvisionItem(new Date().toISOString(), { agentId: "lease-agent" });
    assert.equal(claimed.id, item.id);
    // Reciente para la regla legacy de 30 min: sólo puede expirar por lease.
    item.claimed_at = new Date(Date.now() - 10000).toISOString();
    item.lease_expires_at = new Date(Date.now() - 1000).toISOString();

    const nextPath = "/api/admin/provision/next";
    const expired = await handleProvision(
        request(nextPath, "GET", null, authHeaders),
        env,
        repo,
        makeProvider(),
        nextPath,
        founder
    );
    const expiredBody = await expired.json();
    assert.equal(expiredBody.item, null);
    assert.equal(item.status, "pending");
    assert.equal(item.error, PROVISION_AGENT_LOST_ERROR);
    assert.equal(repo.state.audit.some((event) => event.action === "provision.item.agent_lost"), true);

    item.next_run_at = null;
    const reclaimed = await handleProvision(
        request(nextPath, "GET", null, authHeaders),
        env,
        repo,
        makeProvider(),
        nextPath,
        founder
    );
    const body = await reclaimed.json();
    assert.equal(body.item.id, item.id);
    assert.equal(body.item.attempts, 2);
    assert.equal(body.item.leaseToken.length > 0, true);
});

await record("claim legacy sin lease expira a 30 min", async () => {
    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 1 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );
    const item = repo.state.provisionItems[0];
    await repo.claimProvisionItem(new Date().toISOString(), { agentId: "legacy-agent" });
    item.claimed_at = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    item.lease_expires_at = null;

    const nextPath = "/api/admin/provision/next";
    const response = await handleProvision(
        request(nextPath, "GET", null, authHeaders),
        env,
        repo,
        makeProvider(),
        nextPath,
        founder
    );
    const body = await response.json();
    assert.equal(body.item, null);
    assert.equal(item.status, "pending");
    assert.equal(item.error, PROVISION_AGENT_LOST_ERROR);
    assert.ok(Date.parse(item.next_run_at) > Date.now());
    assert.equal(repo.state.audit.some((event) => event.action === "provision.item.agent_lost"), true);
});

await record("/complete persiste nextPoolIndex antes de encolar tres cuentas seguidas", async () => {
    const repo = makeRepo();
    repo.state.provisionConfig.enabled = false;
    const runPath = "/api/admin/provision/run";
    await handleProvision(
        request(runPath, "POST", { count: 3 }, authHeaders),
        env,
        repo,
        makeProvider(),
        runPath,
        founder
    );

    const firstQueued = repo.state.provisionItems.find((entry) => entry.status === "pending");
    const startIndex = Number(firstQueued.pool_index);
    for (let offset = 0; offset < 3; offset += 1) {
        const expected = startIndex + offset;
        const queued = repo.state.provisionItems.find((entry) =>
            entry.status === "pending" && Number(entry.pool_index) === expected);
        assert.ok(queued, `cuenta ${expected} encolada`);
        const claimed = await repo.claimProvisionItem(new Date().toISOString());
        assert.equal(claimed.id, queued.id);
        const completePath = `/api/admin/provision/items/${queued.id}/complete`;
        const response = await handleProvision(
            request(completePath, "POST", {
                email: `pool-${expected}@ejemplo.com`,
                password: "password-larga-de-prueba",
                accessKeyId: `tid_pool_${expected}`,
                secretAccessKey: `tsec_${"c".repeat(24)}`,
                leaseToken: claimed.leaseToken
            }, authHeaders),
            env,
            repo,
            makeProvider(),
            completePath,
            founder
        );
        assert.equal(response.status, 200);
        assert.equal(repo.state.provisionConfig.nextPoolIndex, expected + 1);
        const following = repo.state.provisionItems.find((entry) => entry.status === "pending");
        if (offset < 2) {
            assert.ok(following);
            assert.equal(following.pool_index, expected + 1);
        } else {
            assert.equal(following, undefined);
        }
    }
    assert.equal(repo.state.provisionItems.filter((entry) =>
        entry.status === "completed" && entry.account_id).length, 3);
});

if (failures > 0) {
    console.error(`\n${failures} worker checks failed`);
    process.exit(1);
}

console.log("\nworker checks passed");
