import {
    MAX_FILE_BYTES,
    MAX_PARTS,
    PART_SIZE_BYTES,
    PRESIGN_SECONDS,
    SIGN_BATCH_MAX,
    UPLOAD_TTL_SECONDS
} from "../config.js";
import { conflict, notFound } from "./errors.js";
import { json, noContent, rateLimit, readJson } from "./http.js";
import { objectKeyFor, uuid } from "./ids.js";
import {
    parsePartRequests,
    requireInteger,
    requireObject,
    requireSha256,
    requireString
} from "./validation.js";

function permanentUrl(env, request, publicId) {
    const configured = String(env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
    const base = configured || new URL(request.url).origin;
    return `${base}/mods/${publicId}/download`;
}

// Tigris puede responder 403/5xx justo después de completar el multipart (ya
// documentado en la verificación live). Se reintenta la lectura antes de
// declarar la subida fallida y borrar un objeto que sí quedó escrito.
const VERIFY_ATTEMPTS = 4;
const VERIFY_RETRY_MS = 500;

async function verifyCompletedObject(provider, target) {
    let verification = null;
    for (let attempt = 1; attempt <= VERIFY_ATTEMPTS; attempt += 1) {
        verification = await provider.verifyDownload(target);
        if (verification.ok && verification.bytesRead === 1) return verification;
        if (attempt < VERIFY_ATTEMPTS) {
            await new Promise((resolve) => setTimeout(resolve, VERIFY_RETRY_MS * attempt));
        }
    }
    return verification;
}

async function failDistributed(repository, provider, session, reason) {
    const shards = await repository.listDistributedShards(session.distributed_object_id);
    for (const shard of shards) {
        if (!["active", "verifying"].includes(shard.status)) continue;
        try {
            await provider.abortMultipart(shard.storage_account_id, {
                key: shard.object_key,
                providerUploadId: shard.provider_upload_id
            });
        } catch {}
    }
    try {
        await repository.releaseDistributedReservations(shards.map((shard) => shard.id));
    } catch {}
    for (const shard of shards) {
        await repository.setUploadStatus(shard.id, "failed", { failureReason: reason });
    }
    await repository.setDistributedObjectStatus(session.public_id, "failed", { failureReason: reason });
}

function parseCompletedParts(value) {
    if (!Array.isArray(value)) throw notFound("Falta la lista de partes completadas.");
    const parts = value.map((item) => {
        const input = requireObject(item);
        return {
            partNumber: requireInteger(input.partNumber, "partNumber", { min: 1, max: MAX_PARTS }),
            etag: requireString(input.etag, "etag", { min: 2, max: 255 }),
            checksumSha256: requireString(input.checksumSha256, "checksumSha256", { min: 43, max: 44 }),
            sizeBytes: requireInteger(input.sizeBytes, "sizeBytes", { min: 1, max: MAX_FILE_BYTES })
        };
    });
    if (new Set(parts.map((part) => part.partNumber)).size !== parts.length) {
        throw conflict("Hay números de parte repetidos.");
    }
    return parts;
}

async function sessionFor(repository, uploadId, user) {
    const session = await repository.getUploadSession(uploadId);
    if (!session) throw notFound("La subida no existe.");
    if (String(session.creator_id) !== String(user.id)) {
        throw notFound("La subida no existe.");
    }
    if (session.account_status !== "active" || session.credential_status !== "active") {
        throw conflict("La cuenta asociada a la subida no está operativa.");
    }
    return session;
}

export async function handleUploads(request, env, repository, provider, pathname, user) {
    if (!pathname.startsWith("/api/uploads")) return null;
    rateLimit(request, "upload");

    if (pathname === "/api/uploads/initiate" && request.method === "POST") {
        const body = await readJson(request);
        const fileName = requireString(body.fileName, "fileName", { min: 1, max: 255 });
        const contentType = requireString(
            body.contentType || "application/octet-stream",
            "contentType",
            { min: 3, max: 120 }
        );
        const sizeBytes = requireInteger(body.sizeBytes, "sizeBytes", { min: 1, max: MAX_FILE_BYTES });
        const sha256 = requireSha256(body.sha256);
        const title = body.title ? requireString(body.title, "title", { min: 1, max: 200 }) : fileName;
        const totalParts = Math.ceil(sizeBytes / PART_SIZE_BYTES);
        if (totalParts > MAX_PARTS) throw conflict("El archivo requiere demasiadas partes.");

        const duplicate = await repository.getModBySha256(sha256);
        if (duplicate) {
            return json(request, env, {
                duplicate: true,
                publicId: duplicate.public_id,
                downloadUrl: permanentUrl(env, request, duplicate.public_id),
                fileName: duplicate.file_name,
                sizeBytes: Number(duplicate.size_bytes)
            });
        }

        const accounts = (await repository.capacitySnapshot())
            .filter((account) =>
                account.status === "active" &&
                account.availableBytes >= sizeBytes
            )
            .sort((left, right) => right.availableBytes - left.availableBytes);
        if (accounts.length === 0) {
            throw conflict("No hay capacidad disponible para este archivo.");
        }
        const account = accounts[0];
        if (sizeBytes > Number(account.capacityBytes)) {
            throw conflict("El archivo supera la capacidad autorizada de la cuenta de destino.");
        }
        const publicId = uuid();
        const uploadId = uuid();
        const objectKey = objectKeyFor(publicId, fileName);
        const now = new Date().toISOString();
        const expiresAt = new Date(Date.now() + UPLOAD_TTL_SECONDS * 1000).toISOString();

        await repository.reserveCapacity({
            id: uuid(),
            accountId: account.accountId,
            bytes: sizeBytes,
            uploadId,
            expiresAt
        });

        let providerUploadId;
        try {
            providerUploadId = await provider.createMultipart(account.accountId, {
                key: objectKey,
                fileName,
                contentType,
                sha256
            });
            await repository.insertMod({
                id: uuid(),
                publicId,
                creatorId: String(user.id),
                title,
                accountId: account.accountId,
                provider: account.provider,
                bucket: account.bucket,
                objectKey,
                fileName,
                contentType,
                sizeBytes,
                sha256,
                status: "pending",
                createdAt: now,
                updatedAt: now
            });
            await repository.insertUploadSession({
                id: uploadId,
                publicId,
                creatorId: String(user.id),
                accountId: account.accountId,
                objectKey,
                providerUploadId,
                fileName,
                contentType,
                sizeBytes,
                partSize: PART_SIZE_BYTES,
                totalParts,
                sha256,
                status: "active",
                createdAt: now,
                expiresAt
            });
        } catch (error) {
            if (providerUploadId) {
                try {
                    await provider.abortMultipart(account.accountId, { key: objectKey, providerUploadId });
                } catch {}
            }
            await repository.releaseReservation(uploadId);
            throw error;
        }

        return json(request, env, {
            duplicate: false,
            uploadId,
            publicId,
            downloadUrl: permanentUrl(env, request, publicId),
            partSize: PART_SIZE_BYTES,
            totalParts,
            expiresIn: PRESIGN_SECONDS,
            requiredChecksum: "sha256-base64-per-part"
        }, 201);
    }

    const match = /^\/api\/uploads\/([^/]+)\/(sign-parts|complete|abort|status)$/.exec(pathname);
    if (!match) return null;
    const [, uploadId, action] = match;
    const session = await sessionFor(repository, uploadId, user);

    if (action === "sign-parts" && request.method === "POST") {
        if (!["active", "verifying"].includes(session.status)) {
            throw conflict("La subida ya no acepta nuevas partes.");
        }
        const body = await readJson(request);
        const parts = parsePartRequests(body.parts);
        if (parts.length === 0) throw notFound("No se solicitaron partes.");
        if (parts.length > SIGN_BATCH_MAX) {
            throw conflict(`Un lote no puede superar ${SIGN_BATCH_MAX} partes.`);
        }
        for (const part of parts) {
            if (part.partNumber > Number(session.total_parts)) {
                throw conflict("El número de parte supera el total de la subida.");
            }
        }
        const signed = [];
        for (const part of parts) {
            const url = await provider.signPart(session.storage_account_id, {
                key: session.object_key,
                providerUploadId: session.provider_upload_id,
                partNumber: part.partNumber,
                checksumSha256: part.checksumSha256
            });
            await repository.upsertUploadPart(uploadId, {
                partNumber: part.partNumber,
                etag: "",
                checksumSha256: part.checksumSha256,
                sizeBytes: part.sizeBytes
            });
            signed.push({ partNumber: part.partNumber, url, expiresIn: PRESIGN_SECONDS });
        }
        return json(request, env, { parts: signed });
    }

    if (action === "complete" && request.method === "POST") {
        if (session.status !== "active" && session.status !== "verifying") {
            throw conflict("La subida ya fue cerrada.");
        }
        const body = await readJson(request);
        const sha256 = requireSha256(body.sha256 || session.sha256);
        if (sha256 !== session.sha256) throw conflict("El SHA-256 no coincide con la subida iniciada.");
        const parts = parseCompletedParts(body.parts);
        if (parts.length !== Number(session.total_parts)) {
            throw conflict("No se completaron todas las partes.");
        }
        const expectedNumbers = new Set(
            Array.from({ length: Number(session.total_parts) }, (_, index) => index + 1)
        );
        if (new Set(parts.map((part) => part.partNumber)).size !== expectedNumbers.size) {
            throw conflict("La numeración de partes no es consecutiva.");
        }
        const stored = new Map(
            (await repository.listUploadParts(uploadId)).map((part) => [Number(part.part_number), part])
        );
        for (const part of parts) {
            const signedPart = stored.get(part.partNumber);
            if (!signedPart || String(signedPart.checksum_sha256 || "") !== part.checksumSha256) {
                throw conflict("Una parte no fue firmada por el backend para esta subida.");
            }
        }
        if (session.distributed_object_id) {
            await repository.setUploadStatus(uploadId, "verifying");
            try {
                await provider.completeMultipart(session.storage_account_id, {
                    key: session.object_key,
                    providerUploadId: session.provider_upload_id,
                    parts
                });
                const verification = await verifyCompletedObject(provider, {
                    storage_account_id: session.storage_account_id,
                    object_key: session.object_key,
                    file_name: session.file_name,
                    content_type: session.content_type
                });
                if (!verification.ok || verification.bytesRead !== 1) {
                    throw conflict("Tigris no sirvió el fragmento completado.");
                }
                const storedBytes = Array.from(stored.values()).reduce(
                    (total, part) => total + Number(part.size_bytes || 0),
                    0
                );
                if (storedBytes !== Number(session.size_bytes)) {
                    throw conflict("El tamaño remoto del fragmento no coincide con la reserva.");
                }
            } catch (error) {
                try {
                    await provider.deleteObject(session.storage_account_id, session.object_key);
                } catch {}
                await failDistributed(repository, provider, session, "shard-verification");
                throw error;
            }
            await repository.setUploadStatus(uploadId, "verified", {
                completedAt: new Date().toISOString()
            });
            return json(request, env, {
                duplicate: false,
                distributed: true,
                publicId: session.public_id,
                shardIndex: Number(session.shard_index),
                sizeBytes: Number(session.size_bytes),
                sha256: session.sha256,
                integrity: "verified-shard"
            });
        }

        await repository.setUploadStatus(uploadId, "verifying");
        await provider.completeMultipart(session.storage_account_id, {
            key: session.object_key,
            providerUploadId: session.provider_upload_id,
            parts
        });

        let verification;
        try {
            verification = await verifyCompletedObject(provider, {
                storage_account_id: session.storage_account_id,
                object_key: session.object_key,
                file_name: session.file_name,
                content_type: session.content_type
            });
        } catch (error) {
            try {
                await provider.deleteObject(session.storage_account_id, session.object_key);
            } catch {}
            await repository.releaseReservation(uploadId);
            await repository.setUploadStatus(uploadId, "failed", { failureReason: "verification" });
            await repository.setModFailed(session.public_id, "verification");
            throw error;
        }
        if (!verification.ok || verification.bytesRead !== 1) {
            await provider.deleteObject(session.storage_account_id, session.object_key);
            await repository.releaseReservation(uploadId);
            await repository.setUploadStatus(uploadId, "failed", { failureReason: "verification" });
            await repository.setModFailed(session.public_id, "verification");
            throw conflict("Tigris no sirvió el objeto completado.");
        }

        const storedBytes = Array.from(stored.values()).reduce(
            (total, part) => total + Number(part.size_bytes || 0),
            0
        );
        if (storedBytes !== Number(session.size_bytes)) {
            await provider.deleteObject(session.storage_account_id, session.object_key);
            await repository.releaseReservation(uploadId);
            await repository.setUploadStatus(uploadId, "failed", { failureReason: "size" });
            await repository.setModFailed(session.public_id, "size");
            throw conflict("El tamaño remoto no coincide con el archivo declarado.");
        }

        const integrity = "verified-part-checksums";

        await repository.commitReservation(uploadId);
        await repository.setModAvailable(session.public_id, session.object_key);
        await repository.setUploadStatus(uploadId, "completed", { completedAt: new Date().toISOString() });
        try {
            const inventory = await provider.listObjects(session.storage_account_id);
            await repository.updateInventory(session.storage_account_id, inventory.bytes, inventory.objects);
        } catch {}

        return json(request, env, {
            duplicate: false,
            publicId: session.public_id,
            downloadUrl: permanentUrl(env, request, session.public_id),
            sizeBytes: Number(session.size_bytes),
            sha256: session.sha256,
            integrity
        });
    }

    if (action === "abort" && request.method === "POST") {
        if (session.distributed_object_id) {
            if (["completed", "aborted"].includes(session.status)) {
                return json(request, env, { ok: true, status: session.status });
            }
            const object = await repository.getDistributedObject(session.public_id, null);
            if (object && object.status === "available") {
                throw conflict("El objeto distribuido ya está publicado.");
            }
            await failDistributed(repository, provider, session, "cancelled");
            return json(request, env, {
                ok: true,
                status: "aborted",
                distributed: true,
                publicId: session.public_id
            });
        }
        if (["completed", "aborted"].includes(session.status)) {
            return json(request, env, { ok: true, status: session.status });
        }
        try {
            await provider.abortMultipart(session.storage_account_id, {
                key: session.object_key,
                providerUploadId: session.provider_upload_id
            });
        } catch {}
        await repository.releaseReservation(uploadId);
        await repository.setUploadStatus(uploadId, "aborted", { failureReason: "cancelled" });
        await repository.setModFailed(session.public_id, "cancelled");
        return json(request, env, { ok: true, status: "aborted" });
    }

    if (action === "status" && request.method === "GET") {
        const parts = await repository.listUploadParts(uploadId);
        const uploadedBytes = parts.reduce((sum, part) => sum + Number(part.size_bytes || 0), 0);
        return json(request, env, {
            uploadId,
            publicId: session.public_id,
            distributed: Boolean(session.distributed_object_id),
            shardIndex: session.shard_index === null || session.shard_index === undefined
                ? null
                : Number(session.shard_index),
            status: session.status,
            totalParts: Number(session.total_parts),
            signedParts: parts.length,
            uploadedBytes,
            sizeBytes: Number(session.size_bytes),
            downloadUrl: permanentUrl(env, request, session.public_id)
        });
    }

    return null;
}
