import {
    MAX_DISTRIBUTED_FILE_BYTES,
    MAX_DISTRIBUTED_SHARDS,
    MAX_PARTS,
    MAX_SHARD_BYTES,
    PART_SIZE_BYTES,
    PRESIGN_SECONDS,
    UPLOAD_TTL_SECONDS
} from "../config.js";
import { conflict, notFound } from "./errors.js";
import { json, rateLimit, readJson } from "./http.js";
import { objectKeyFor, uuid } from "./ids.js";
import { requireInteger, requireObject, requireSha256, requireString } from "./validation.js";

function permanentUrl(env, request, publicId) {
    const configured = String(env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
    const base = configured || new URL(request.url).origin;
    return `${base}/mods/${publicId}/download`;
}

/**
 * Reparto greedy sobre cuentas con capacidad libre. Cada cuenta recibe como
 * mucho MAX_SHARD_BYTES y nunca más de MAX_PARTS*PART_SIZE_BYTES. El resto
 * sigue a la siguiente cuenta; si no alcanza, la subida se rechaza entera.
 */
export function planShards(sizeBytes, accounts, {
    maxShardBytes = MAX_SHARD_BYTES,
    maxShards = MAX_DISTRIBUTED_SHARDS,
    partSize = PART_SIZE_BYTES,
    maxParts = MAX_PARTS
} = {}) {
    const ceiling = Math.min(maxShardBytes, partSize * maxParts);
    const ordered = [...accounts]
        .filter((account) => account.status === "active" && account.availableBytes > 0)
        .sort((left, right) => right.availableBytes - left.availableBytes);
    const plan = [];
    let remaining = sizeBytes;
    for (const account of ordered) {
        if (remaining <= 0) break;
        const capacity = Math.min(remaining, Math.max(0, account.availableBytes), ceiling);
        if (capacity <= 0) continue;
        plan.push({
            shardIndex: plan.length + 1,
            accountId: account.accountId,
            sizeBytes: capacity
        });
        remaining -= capacity;
    }
    if (remaining > 0) {
        throw conflict("No hay capacidad distribuida suficiente para este archivo.");
    }
    if (plan.length > maxShards) {
        throw conflict("El archivo requiere demasiados fragmentos.");
    }
    return plan;
}

async function objectFor(repository, publicId, user) {
    const object = await repository.getDistributedObject(publicId, null);
    if (!object) throw notFound("La subida distribuida no existe.");
    if (String(object.creator_id) !== String(user.id)) {
        throw notFound("La subida distribuida no existe.");
    }
    return object;
}

export async function handleDistributed(request, env, repository, provider, pathname, user) {
    if (!pathname.startsWith("/api/uploads/distributed")) return null;
    rateLimit(request, "upload");

    if (pathname === "/api/uploads/distributed/initiate" && request.method === "POST") {
        const body = await readJson(request);
        requireObject(body);
        const fileName = requireString(body.fileName, "fileName", { min: 1, max: 255 });
        const contentType = requireString(
            body.contentType || "application/octet-stream",
            "contentType",
            { min: 3, max: 120 }
        );
        const sizeBytes = requireInteger(body.sizeBytes, "sizeBytes", {
            min: 1,
            max: MAX_DISTRIBUTED_FILE_BYTES
        });
        const sha256 = requireSha256(body.sha256);
        const title = body.title ? requireString(body.title, "title", { min: 1, max: 200 }) : fileName;

        const duplicate = await repository.getModBySha256(sha256);
        if (duplicate) {
            return json(request, env, {
                duplicate: true,
                distributed: true,
                publicId: duplicate.public_id,
                downloadUrl: permanentUrl(env, request, duplicate.public_id),
                fileName: duplicate.file_name,
                sizeBytes: Number(duplicate.size_bytes)
            });
        }
        const accounts = await repository.capacitySnapshot();
        const plan = planShards(sizeBytes, accounts);
        const publicId = uuid();
        const objectId = uuid();
        const now = new Date().toISOString();
        const expiresAt = new Date(Date.now() + UPLOAD_TTL_SECONDS * 1000).toISOString();

        const reservations = plan.map((shard) => ({
            id: uuid(),
            accountId: shard.accountId,
            bytes: shard.sizeBytes,
            uploadId: uuid(),
            expiresAt
        }));
        const objectKeys = plan.map((shard) =>
            objectKeyFor(publicId, `shard-${shard.shardIndex}-${fileName}`)
        );
        const shards = [];
        const lock = { reserved: reservations.map((reservation) => reservation.uploadId) };
        try {
            await repository.reserveDistributedCapacity(reservations);
            for (let index = 0; index < plan.length; index += 1) {
                const shard = plan[index];
                const uploadId = reservations[index].uploadId;
                const objectKey = objectKeys[index];
                const providerUploadId = await provider.createMultipart(shard.accountId, {
                    key: objectKey,
                    fileName,
                    contentType,
                    sha256
                });
                const totalParts = Math.ceil(shard.sizeBytes / PART_SIZE_BYTES);
                shards.push({
                    uploadId,
                    shardIndex: shard.shardIndex,
                    accountId: shard.accountId,
                    objectKey,
                    providerUploadId,
                    sizeBytes: shard.sizeBytes,
                    totalParts
                });
            }
            await repository.insertDistributedObject({
                id: objectId,
                publicId,
                creatorId: String(user.id),
                title,
                fileName,
                contentType,
                sizeBytes,
                sha256,
                shardCount: plan.length,
                status: "pending",
                createdAt: now
            });
            for (const shard of shards) {
                await repository.insertUploadSession({
                    id: shard.uploadId,
                    publicId,
                    creatorId: String(user.id),
                    accountId: shard.accountId,
                    objectKey: shard.objectKey,
                    providerUploadId: shard.providerUploadId,
                    fileName,
                    contentType,
                    sizeBytes: shard.sizeBytes,
                    partSize: PART_SIZE_BYTES,
                    totalParts: shard.totalParts,
                    sha256,
                    status: "active",
                    distributedObjectId: objectId,
                    shardIndex: shard.shardIndex,
                    createdAt: now,
                    expiresAt
                });
            }
        } catch (error) {
            try {
                await repository.releaseDistributedReservations(lock.reserved);
            } catch {}
            for (const shard of shards) {
                try {
                    await provider.abortMultipart(shard.accountId, {
                        key: shard.objectKey,
                        providerUploadId: shard.providerUploadId
                    });
                } catch {}
            }
            throw error;
        }

        return json(request, env, {
            duplicate: false,
            distributed: true,
            uploadId: shards[0].uploadId,
            publicId,
            downloadUrl: permanentUrl(env, request, publicId),
            sizeBytes,
            sha256,
            shardCount: plan.length,
            partSize: PART_SIZE_BYTES,
            expiresIn: PRESIGN_SECONDS,
            requiredChecksum: "sha256-base64-per-part",
            shards: shards.map((shard) => ({
                uploadId: shard.uploadId,
                shardIndex: shard.shardIndex,
                accountId: shard.accountId,
                sizeBytes: shard.sizeBytes,
                partSize: PART_SIZE_BYTES,
                totalParts: shard.totalParts,
                signPath: `/api/uploads/${shard.uploadId}/sign-parts`,
                completePath: `/api/uploads/${shard.uploadId}/complete`,
                abortPath: `/api/uploads/${shard.uploadId}/abort`,
                statusPath: `/api/uploads/${shard.uploadId}/status`
            }))
        }, 201);
    }

    const match = /^\/api\/uploads\/distributed\/([^/]+)\/(finalize|cancel)$/.exec(pathname);
    if (!match) return null;
    const [, publicId, action] = match;
    const object = await objectFor(repository, publicId, user);
    const shards = await repository.listDistributedShards(object.id);
    const uploadIds = shards.map((shard) => shard.id);

    if (action === "finalize" && request.method === "POST") {
        if (object.status === "available") {
            return json(request, env, {
                duplicate: false,
                distributed: true,
                publicId,
                downloadUrl: permanentUrl(env, request, publicId),
                sizeBytes: Number(object.size_bytes),
                sha256: object.sha256,
                integrity: "verified-all-shards"
            });
        }
        if (object.status !== "pending") throw conflict("La subida distribuida ya no puede cerrarse.");
        if (shards.length !== Number(object.shard_count) || shards.some((shard) => shard.status !== "verified")) {
            throw conflict("No se verificaron todos los fragmentos.");
        }
        await repository.commitDistributedReservations(uploadIds);
        for (const uploadId of uploadIds) {
            await repository.setUploadStatus(uploadId, "completed", { completedAt: nowIso() });
        }
        await repository.setDistributedObjectStatus(publicId, "available");
        return json(request, env, {
            duplicate: false,
            distributed: true,
            publicId,
            downloadUrl: permanentUrl(env, request, publicId),
            sizeBytes: Number(object.size_bytes),
            sha256: object.sha256,
            shardCount: shards.length,
            integrity: "verified-all-shards"
        });
    }

    if (action === "cancel" && request.method === "POST") {
        if (object.status === "available") throw conflict("El objeto distribuido ya está publicado.");
        for (const shard of shards) {
            if (!["active", "verifying"].includes(shard.status)) continue;
            try {
                await provider.abortMultipart(shard.storage_account_id, {
                    key: shard.object_key,
                    providerUploadId: shard.provider_upload_id
                });
            } catch {}
        }
        await repository.releaseDistributedReservations(uploadIds);
        for (const uploadId of uploadIds) {
            await repository.setUploadStatus(uploadId, "aborted", { failureReason: "cancelled" });
        }
        await repository.setDistributedObjectStatus(publicId, "failed", { failureReason: "cancelled" });
        return json(request, env, { ok: true, status: "aborted", publicId });
    }

    return null;
}

function nowIso() {
    return new Date().toISOString();
}
