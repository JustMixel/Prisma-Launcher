import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { handleAdmin } from "../worker/src/admin.js";
import { requireFounder } from "../worker/src/auth.js";
import { decryptSecret, encryptSecret, hashPassword, signToken, verifyPassword, verifyToken } from "../worker/src/crypto.js";
import { handleAuth } from "../worker/src/auth.js";
import { handleDownload } from "../worker/src/downloads.js";
import { handleUploads } from "../worker/src/uploads.js";
import { MAX_FILE_BYTES, PART_SIZE_BYTES, PRESIGN_SECONDS } from "../worker/config.js";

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

function makeRepo({ used = 0, capacity = 10_000_000_000 } = {}) {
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
        audit: []
    };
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
            return state.accounts.map((entry) => ({
                accountId: entry.id,
                name: entry.name,
                provider: entry.provider,
                status: entry.status,
                capacityBytes: Number(entry.capacity_bytes),
                usedBytes: Number(entry.committed_bytes),
                reservedBytes: Number(entry.reserved_bytes),
                availableBytes: Math.max(
                    0,
                    Number(entry.capacity_bytes) - Number(entry.committed_bytes) - Number(entry.reserved_bytes)
                )
            }));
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

await record("initiate rechaza archivo mayor a 9.5 GB", async () => {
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

if (failures > 0) {
    console.error(`\n${failures} worker checks failed`);
    process.exit(1);
}

console.log("\nworker checks passed");
