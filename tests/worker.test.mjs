import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { handleAdmin } from "../worker/src/admin.js";
import { requireFounder, requireRole } from "../worker/src/auth.js";
import { decryptSecret, encryptSecret, hashPassword, signToken, verifyPassword, verifyToken } from "../worker/src/crypto.js";
import { handleAuth } from "../worker/src/auth.js";
import { handleDownload } from "../worker/src/downloads.js";
import { handleProvision } from "../worker/src/provision.js";
import { changes } from "../worker/src/repository.js";
import { handleUploads } from "../worker/src/uploads.js";
import { FEATURE_ROLE_COMBO_ENABLED, MAX_FILE_BYTES, PART_SIZE_BYTES, PRESIGN_SECONDS } from "../worker/config.js";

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

function makeRepo({ used = 0, capacity = 5_000_000_000 } = {}) {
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
        accounts: [account],
        credentials: null,
        mods: [],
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
            return state.mods.find((mod) => mod.sha256 === value && mod.status === "available") || null;
        },
        async getModByPublicId(publicId) {
            return state.mods.find((mod) => mod.public_id === publicId && mod.status === "available") || null;
        },
        async insertMod(mod) {
            state.mods.push(mod);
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
        async reserveCapacity(reservation) {
            state.reservations.set(reservation.uploadId, reservation);
            account.reserved_bytes += reservation.bytes;
        },
        async releaseReservation(uploadId) {
            const reservation = state.reservations.get(uploadId);
            if (!reservation) return;
            account.reserved_bytes = Math.max(0, account.reserved_bytes - reservation.bytes);
            state.reservations.delete(uploadId);
        },
        async commitReservation(uploadId) {
            const reservation = state.reservations.get(uploadId);
            if (!reservation) throw new Error("reservation missing");
            account.reserved_bytes = Math.max(0, account.reserved_bytes - reservation.bytes);
            account.committed_bytes += reservation.bytes;
            state.reservations.delete(uploadId);
        },
        async insertUploadSession(session) {
            state.sessions.push(session);
        },
        async getUploadSession(uploadId) {
            const session = state.sessions.find((entry) => entry.id === uploadId);
            if (!session) return null;
            return {
                ...session,
                account_status: account.status,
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
                    created_at: now,
                    updated_at: now
                });
            }
        },
        async claimProvisionItem(now) {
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
            const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
            if (job && job.status === "pending") {
                job.status = "running";
                job.started_at = now;
            }
            return clone(item);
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
            if (job) job.created_count += 1;
            await this.finalizeProvisionJob(item.job_id);
            return clone(item);
        },
        async failProvisionItem(itemId, { error, nextRunAt, final = false }) {
            const item = state.provisionItems.find((entry) => entry.id === itemId);
            if (!item) throw new Error("item missing");
            item.status = final ? "failed" : "pending";
            item.error = error;
            item.next_run_at = final ? null : nextRunAt;
            if (final) {
                const job = state.provisionJobs.find((entry) => entry.id === item.job_id);
                if (job) job.failed_count += 1;
            }
            await this.finalizeProvisionJob(item.job_id);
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
        presignDownload: async () => "https://tigris.test/signed-download",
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

await record("selección de rol emite token con autoridad real", async () => {
    assert.equal(FEATURE_ROLE_COMBO_ENABLED, true);
    const repo = makeRepo();
    const response = await handleAuth(
        request("/api/auth/select-role", "POST", { role: "developer" }),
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
            request("/api/auth/select-role", "POST", { role: "root" }),
            env,
            repo,
            "/api/auth/select-role"
        );
    } catch (error) {
        invalidStatus = error.status;
    }
    assert.equal(invalidStatus, 400);
});

await record("download permanente devuelve 302 y firma bajo demanda", async () => {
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
    provider.presignDownload = async () => {
        calls += 1;
        return "https://tigris.test/fresh-signed";
    };
    const response = await handleDownload(
        request("/mods/11111111-1111-4111-8111-111111111111/download"),
        env,
        repo,
        provider,
        "/mods/11111111-1111-4111-8111-111111111111/download"
    );
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("Location"), "https://tigris.test/fresh-signed");
    assert.equal(calls, 1);
    await record("la URL firmada no se guarda", () => {
        assert.ok(!JSON.stringify(repo.state).includes("fresh-signed"));
    });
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
    assert.deepEqual(body.items.map((item) => item.bucket), [
        "prisma-mods-3-pool",
        "prisma-mods-4-pool"
    ]);
    assert.deepEqual(body.items.map((item) => item.poolIndex), [3, 4]);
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
    assert.equal(repo.state.provisionItems.length, 2);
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
    assert.equal(body.items, 2);
    assert.equal(repo.state.provisionJobs[0].status, "cancelled");
    assert.ok(repo.state.provisionItems.every((item) => item.status === "cancelled"));
    assert.equal(repo.state.accounts.length, before);
    assert.deepEqual(repo.state.accounts.map((account) => account.bucket), ["prisma-mods"]);
    assert.equal(started.items.length, 2);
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
    assert.equal(body.items, 2);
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
    for (let attempt = 2; attempt <= 5; attempt += 1) {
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
    assert.equal(last.attempts, 5);
    assert.equal(repo.state.provisionJobs[0].status, "completed_with_failures");
    assert.equal(repo.state.provisionJobs[0].failed_count, 1);
});

if (failures > 0) {
    console.error(`\n${failures} worker checks failed`);
    process.exit(1);
}

console.log("\nworker checks passed");
