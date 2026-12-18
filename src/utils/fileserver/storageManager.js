// Orquestador del File Server del launcher.
//
// Las credenciales de Tigris viven cifradas en el Worker. El launcher sólo
// calcula SHA-256 por streaming, pide URLs de una hora y sube cada parte
// directo a Tigris. Nunca ve access keys, object keys internos ni URLs
// firmadas guardadas.

import { LOCAL_CHUNK_BYTES, Sha256, bytesToBase64, getLocalFileSize, hashLocalFile, readLocalChunk, readLocalPart } from "./s3.js";
import {
    MAX_PRESIGN_SECONDS,
    SIGN_BATCH_SIZE,
    abortUpload,
    cancelProvision,
    clearProvisionHistory,
    clearStorageToken,
    completeProvisionItem,
    completeUpload,
    createStorageAccount,
    deleteStorageAccount,
    cancelDistributedUpload,
    failProvisionItem,
    finalizeDistributedUpload,
    getStorageToken,
    initiateDistributedUpload,
    initiateUpload,
    isStorageConfigured,
    nextProvisionItem,
    patchProvisionConfig,
    permanentDownloadUrl,
    provisionConfig,
    provisionStatus,
    reviveProvisionAgent,
    refreshStorageInventory,
    revealProvisionSecrets,
    retryProvisionItem,
    revealStorageCredentials,
    revokeStorageCredentials,
    rotateStorageCredentials,
    runProvision,
    selectStorageRole,
    setStorageToken,
    setStorageWorkerUrl,
    signUploadParts,
    stopProvision,
    storageAccounts,
    storageAudit,
    storageCapacity,
    storageLogin,
    storageRequest,
    storageSession,
    storageWorkerUrl,
    updateStorageAccount,
    verifyModDownload
} from "./tigrisClient.js";

export {
    MAX_PRESIGN_SECONDS,
    SIGN_BATCH_SIZE,
    cancelDistributedUpload,
    cancelProvision,
    clearProvisionHistory,
    clearStorageToken,
    completeProvisionItem,
    createStorageAccount,
    finalizeDistributedUpload,
    deleteStorageAccount,
    failProvisionItem,
    getStorageToken,
    initiateDistributedUpload,
    isStorageConfigured,
    nextProvisionItem,
    patchProvisionConfig,
    permanentDownloadUrl,
    provisionConfig,
    provisionStatus,
    reviveProvisionAgent,
    refreshStorageInventory,
    revealProvisionSecrets,
    retryProvisionItem,
    revealStorageCredentials,
    revokeStorageCredentials,
    rotateStorageCredentials,
    runProvision,
    selectStorageRole,
    setStorageToken,
    setStorageWorkerUrl,
    storageAccounts,
    storageAudit,
    storageSession,
    storageWorkerUrl,
    stopProvision,
    updateStorageAccount
};

export const MAX_SINGLE_FILE_BYTES = 5_000_000_000;
export const MAX_ACCOUNT_BYTES = 5_000_000_000;
export const MAX_FILE_BYTES = 100_000_000_000;
export const MAX_TOTAL_BYTES = 100_000_000_000;
export const PART_SIZE_BYTES = 64 * 1024 * 1024;
const MAX_UPLOAD_ATTEMPTS = 3;

function fail(message, step = "backend") {
    const error = new Error(message);
    error.step = step;
    throw error;
}

function formatGB(bytes) {
    return (Number(bytes) / 1_000_000_000).toFixed(2);
}

/**
 * Límites decimales del contrato. El backend vuelve a validarlos antes de
 * reservar capacidad; esta capa sólo evita leer un archivo que nunca entraría.
 */
export function checkUploadSize(fileBytes, usedBytes = 0, limitBytes = MAX_TOTAL_BYTES) {
    if (!Number.isFinite(fileBytes) || fileBytes <= 0) {
        return { ok: false, reason: "empty" };
    }
    if (fileBytes > MAX_FILE_BYTES) {
        return { ok: false, reason: "file", fileBytes, limit: MAX_FILE_BYTES };
    }
    const requested = Number(limitBytes);
    const totalLimit = Number.isFinite(requested) && requested >= 0
        ? requested
        : MAX_TOTAL_BYTES;
    if (Number(usedBytes) + fileBytes > totalLimit) {
        return {
            ok: false,
            reason: "total",
            fileBytes,
            usedBytes: Number(usedBytes),
            limit: totalLimit
        };
    }
    return { ok: true, fileBytes, usedBytes: Number(usedBytes), limit: totalLimit };
}

function failSize(check) {
    if (check.reason === "file") {
        fail(
            `El archivo pesa ${formatGB(check.fileBytes)} GB y supera el límite de ${formatGB(check.limit)} GB.`,
            "tamaño"
        );
    }
    fail(
        `El almacenamiento alcanzaría ${formatGB(check.usedBytes + check.fileBytes)} GB y superaría el tope de ${formatGB(check.limit)} GB.`,
        "espacio"
    );
}

/** Normaliza el snapshot del Worker al formato que consume la UI. */
export async function checkStorageUsage() {
    const snapshot = await storageCapacity();
    const totals = snapshot.totals || {};
    const accounts = Array.isArray(snapshot.accounts) ? snapshot.accounts : [];
    const capacityBytes = accounts.length > 0
        ? accounts
            .filter((account) => account.status === "active")
            .reduce((sum, account) => sum + Number(account.capacityBytes || 0), 0)
        : Number(totals.capacityBytes || 0);
    return {
        bytes: Number(totals.usedBytes || 0),
        reservedBytes: Number(totals.reservedBytes || 0),
        objects: Number(totals.inventoryObjects || 0),
        limit: capacityBytes,
        capacityBytes,
        accounts,
        accountCount: Number(snapshot.accountCount || accounts.length)
    };
}

export async function loginStorage(credentials) {
    if (!isStorageConfigured()) {
        fail("Falta configurar VITE_STORAGE_WORKER_URL.", "configuración");
    }
    return storageLogin(credentials);
}

export async function storageHealthCheck() {
    return storageRequest("/health", { auth: false });
}

/** SHA-256 de cada parte, sin retener más que un bloque local en memoria. */
async function scanPartChecksums(localPath, partSize, total, {
    signal,
    onProgress,
    startOffset = 0
} = {}) {
    const size = Number(partSize);
    if (!Number.isSafeInteger(size) || size < 5 * 1024 * 1024) {
        fail("El Worker devolvió un tamaño de parte inválido.", "backend");
    }
    const end = Number(startOffset) + Number(total);
    const parts = [];
    let hash = new Sha256();
    let partBytes = 0;
    let offset = Number(startOffset);
    let partNumber = 1;

    while (offset < end) {
        if (signal?.aborted) fail("Subida cancelada.", "cancel");
        const length = Math.min(LOCAL_CHUNK_BYTES, end - offset);
        const bytes = await readLocalChunk(localPath, offset, length);
        if (bytes.byteLength !== length) {
            fail("El archivo local cambió de tamaño durante el cálculo de partes.", "lectura");
        }
        hash.update(bytes);
        partBytes += bytes.byteLength;
        offset += bytes.byteLength;

        if (partBytes === size || offset === end) {
            parts.push({
                partNumber,
                checksumSha256: bytesToBase64(hash.digestBytes()),
                sizeBytes: partBytes
            });
            partNumber += 1;
            hash = new Sha256();
            partBytes = 0;
        }
        onProgress(offset - Number(startOffset), total);
    }
    return { parts, totalParts: Math.ceil(total / size) };
}

function sleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function putPart(url, bytes, checksumSha256, signal) {
    let lastStatus = 0;
    for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt += 1) {
        if (signal?.aborted) fail("Subida cancelada.", "cancel");
        let response;
        try {
            response = await fetch(url, {
                method: "PUT",
                headers: { "x-amz-checksum-sha256": checksumSha256 },
                body: bytes,
                signal: signal || undefined
            });
        } catch (error) {
            if (error?.name === "AbortError") throw error;
            if (attempt === MAX_UPLOAD_ATTEMPTS) {
                fail("No se pudo enviar una parte a Tigris.", "red");
            }
            await sleep(250 * attempt);
            continue;
        }

        if (response.ok) {
            const etag = response.headers.get("ETag");
            if (!etag) fail("Tigris no devolvió el ETag de la parte.", "backend");
            return etag.replace(/^"|"$/g, "");
        }

        lastStatus = response.status;
        const retryable = response.status === 429 || response.status >= 500;
        if (!retryable || attempt === MAX_UPLOAD_ATTEMPTS) {
            fail(`Tigris rechazó una parte con HTTP ${response.status}.`, "tigris");
        }
        await sleep(250 * attempt);
    }
    fail(`Tigris rechazó una parte con HTTP ${lastStatus}.`, "tigris");
}

async function uploadShardParts(localPath, shard, shardOffset, sha256Hex, {
    onProgress,
    onStep,
    signal,
    progress,
    size,
    waitIfPaused
}) {
    const partSize = Number(shard.partSize || PART_SIZE_BYTES);
    const shardSize = Number(shard.sizeBytes);
    const totalParts = Number(shard.totalParts || Math.ceil(shardSize / partSize));
    const { parts } = await scanPartChecksums(localPath, partSize, shardSize, {
        signal,
        onProgress: () => {},
        startOffset: shardOffset
    });
    if (parts.length !== totalParts) {
        fail(`El fragmento ${shard.shardIndex} no coincide con la reserva.`, "lectura");
    }

    const completedParts = [];
    for (let start = 0; start < parts.length; start += SIGN_BATCH_SIZE) {
        if (signal?.aborted) fail("Subida cancelada.", "cancel");
        await waitIfPaused?.();
        const batch = parts.slice(start, start + SIGN_BATCH_SIZE);
        onStep(`Fragmento ${shard.shardIndex}: firmando partes ${batch[0].partNumber}-${batch[batch.length - 1].partNumber} de ${totalParts}...`);
        const signed = await signUploadParts(shard.uploadId, batch.map((part) => ({
            partNumber: part.partNumber,
            checksumSha256: part.checksumSha256,
            sizeBytes: part.sizeBytes
        })), { signal });

        const signedByNumber = new Map(
            (signed.parts || []).map((part) => [Number(part.partNumber), part.url])
        );

        for (const part of batch) {
            await waitIfPaused?.();
            const url = signedByNumber.get(part.partNumber);
            if (!url) fail(`El backend no firmó la parte ${part.partNumber} del fragmento ${shard.shardIndex}.`, "backend");
            const absoluteOffset = shardOffset + (part.partNumber - 1) * partSize;
            const { bytes, checksumBase64 } = await readLocalPart(localPath, absoluteOffset, part.sizeBytes);
            if (checksumBase64 !== part.checksumSha256) {
                fail(`El archivo cambió mientras se subía el fragmento ${shard.shardIndex}, parte ${part.partNumber}.`, "lectura");
            }
            onStep(`Fragmento ${shard.shardIndex}: subiendo parte ${part.partNumber} de ${totalParts}...`);
            const etag = await putPart(url, bytes, checksumBase64, signal);
            completedParts.push({
                partNumber: part.partNumber,
                etag,
                checksumSha256: checksumBase64,
                sizeBytes: part.sizeBytes
            });
            progress.bytes += part.sizeBytes;
            onProgress(Math.round((progress.bytes / size) * 100), progress.bytes, size);
        }
    }

    onStep(`Fragmento ${shard.shardIndex}: verificando integridad en Tigris...`);
    await completeUpload(shard.uploadId, {
        sha256: sha256Hex,
        parts: completedParts
    }, { signal });
    return completedParts;
}

/**
 * Sube un paquete con multipart firmado por el Worker.
 *
 * @param {string} localPath ruta local del .zip/.rar/.7z
 * @param {object} options
 * @param {string} [options.title]
 * @param {string} [options.contentType]
 * @param {(percent:number, sent:number, total:number)=>void} [options.onProgress]
 * @param {(message:string)=>void} [options.onStep]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<object>} publicId, downloadUrl, sha256, tamaño e integridad
 */
export async function uploadPackage(localPath, {
    title = null,
    contentType = "application/zip",
    onProgress = () => {},
    onStep = () => {},
    signal = null,
    waitIfPaused = null,
    resume = null,
    onCheckpoint = null
} = {}) {
    if (!isStorageConfigured()) {
        fail("Falta configurar VITE_STORAGE_WORKER_URL.", "configuración");
    }
    if (!getStorageToken()) {
        fail("Iniciá sesión antes de subir un paquete.", "sesión");
    }

    const controller = new AbortController();
    const relayAbort = () => controller.abort();
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener("abort", relayAbort, { once: true });
    }

    const fileName = String(localPath).split(/[\\/]/).pop() || "mod.zip";
    let uploadId = null;
    let distributedPublicId = null;
    let completed = false;

    try {
        onStep("Midiendo el archivo y consultando la capacidad disponible...");
        const size = await getLocalFileSize(localPath);
        if (!Number.isFinite(size) || size <= 0) fail("El archivo está vacío.", "lectura");

        const usage = await checkStorageUsage();
        const usedBytes = Number(usage.bytes || 0) + Number(usage.reservedBytes || 0);
        const check = checkUploadSize(size, usedBytes, usage.limit);
        if (!check.ok) failSize(check);

        // Reanudación tras cerrar el launcher (§): se retoma el multipart ya
        // iniciado con las partes completadas persistidas, sin rehashear.
        const resumed = resume && resume.uploadId ? resume : null;
        let sha256Hex = "";
        if (resumed) {
            onStep("Reanudando la subida interrumpida...");
            if (!resumed.partSize || !resumed.sha256 || Number(resumed.size) !== size) {
                fail("La subida guardada no coincide con el archivo: no se puede reanudar.", "lectura");
            }
            sha256Hex = String(resumed.sha256);
        } else {
            onStep("Calculando SHA-256...");
            const hashed = await hashLocalFile(localPath);
            if (Number(hashed.size) !== size) {
                fail("El archivo local cambió de tamaño durante el cálculo del hash.", "lectura");
            }
            sha256Hex = hashed.sha256Hex;
        }

        if (!resumed && size > MAX_SINGLE_FILE_BYTES) {
            onStep("Repartiendo el archivo entre los buckets con espacio disponible...");
            const initiatedDistributed = await initiateDistributedUpload({
                fileName,
                title: title || fileName,
                contentType,
                sizeBytes: size,
                sha256: sha256Hex
            }, { signal: controller.signal });

            if (initiatedDistributed.duplicate) {
                onStep("El archivo ya estaba almacenado. Reutilizando el enlace permanente.");
                onProgress(100, size, size);
                return {
                    duplicate: true,
                    distributed: true,
                    publicId: initiatedDistributed.publicId,
                    downloadUrl: initiatedDistributed.downloadUrl,
                    fileName: initiatedDistributed.fileName || fileName,
                    sizeBytes: Number(initiatedDistributed.sizeBytes || size),
                    sha256: sha256Hex,
                    integrity: "duplicate"
                };
            }

            distributedPublicId = initiatedDistributed.publicId;
            const shards = Array.isArray(initiatedDistributed.shards) ? initiatedDistributed.shards : [];
            if (!distributedPublicId || shards.length === 0) {
                fail("El backend no devolvió fragmentos para la subida distribuida.", "backend");
            }
            if (shards.length !== Number(initiatedDistributed.shardCount || shards.length)) {
                fail("El backend y el plan de fragmentos no coinciden.", "backend");
            }

            const progress = { bytes: 0 };
            let shardOffset = 0;
            for (const shard of shards) {
                await uploadShardParts(localPath, shard, shardOffset, sha256Hex, {
                    onProgress,
                    onStep,
                    signal: controller.signal,
                    progress,
                    size,
                    waitIfPaused
                });
                shardOffset += Number(shard.sizeBytes);
            }
            if (shardOffset !== size) {
                fail("Los fragmentos no cubren el tamaño del archivo local.", "backend");
            }

            onStep("Cerrando el objeto distribuido y publicando el enlace único...");
            const finalized = await finalizeDistributedUpload(distributedPublicId, {
                signal: controller.signal
            });
            completed = true;
            const downloadUrl = finalized.downloadUrl || permanentDownloadUrl(distributedPublicId);
            onProgress(100, size, size);
            onStep("Listo. El enlace permanente se copió en «Descarga principal».");
            return {
                duplicate: false,
                distributed: true,
                publicId: finalized.publicId || distributedPublicId,
                downloadUrl,
                fileName,
                sizeBytes: Number(finalized.sizeBytes || size),
                sha256: finalized.sha256 || sha256Hex,
                shardCount: Number(finalized.shardCount || shards.length),
                integrity: finalized.integrity || "verified-all-shards"
            };
        }

        let initiated = null;
        let partSize;
        let totalParts;
        let completedParts = [];
        let uploadedBytes = 0;
        if (resumed) {
            uploadId = resumed.uploadId;
            partSize = Number(resumed.partSize);
            totalParts = Number(resumed.totalParts || Math.ceil(size / partSize));
            completedParts = Array.isArray(resumed.completedParts) ? [...resumed.completedParts] : [];
            uploadedBytes = completedParts.reduce((sum, part) => sum + Number(part.sizeBytes || 0), 0);
            onProgress(Math.round((uploadedBytes / size) * 100), uploadedBytes, size);
        } else {
            onStep("Solicitando la reserva de capacidad al backend...");
            initiated = await initiateUpload({
                fileName,
                title: title || fileName,
                contentType,
                sizeBytes: size,
                sha256: sha256Hex
            }, { signal: controller.signal });

            if (initiated.duplicate) {
                onStep("El archivo ya estaba almacenado. Reutilizando el enlace permanente.");
                onProgress(100, size, size);
                return {
                    duplicate: true,
                    publicId: initiated.publicId,
                    downloadUrl: initiated.downloadUrl,
                    fileName: initiated.fileName || fileName,
                    sizeBytes: Number(initiated.sizeBytes || size),
                    sha256: sha256Hex,
                    integrity: "duplicate"
                };
            }

            uploadId = initiated.uploadId;
            partSize = Number(initiated.partSize || PART_SIZE_BYTES);
            totalParts = Number(initiated.totalParts || Math.ceil(size / partSize));

            if (totalParts !== Math.ceil(size / partSize)) {
                fail("El backend y el archivo no coinciden en la cantidad de partes.", "backend");
            }
        }

        onStep("Calculando el SHA-256 de cada parte...");
        const { parts } = await scanPartChecksums(localPath, partSize, size, {
            signal: controller.signal,
            onProgress: () => {}
        });
        if (parts.length !== totalParts) {
            fail("El cálculo de partes no coincide con la reserva.", "lectura");
        }

        const completedNumbers = new Set(completedParts.map((part) => Number(part.partNumber)));

        for (let start = 0; start < parts.length; start += SIGN_BATCH_SIZE) {
            if (controller.signal.aborted) fail("Subida cancelada.", "cancel");
            await waitIfPaused?.();
            const batch = parts
                .slice(start, start + SIGN_BATCH_SIZE)
                .filter((part) => !completedNumbers.has(part.partNumber));
            if (batch.length === 0) {
                continue;
            }
            onStep(`Firmando partes ${batch[0].partNumber}-${batch[batch.length - 1].partNumber} de ${totalParts}...`);
            const signed = await signUploadParts(uploadId, batch.map((part) => ({
                partNumber: part.partNumber,
                checksumSha256: part.checksumSha256,
                sizeBytes: part.sizeBytes
            })), { signal: controller.signal });

            const signedByNumber = new Map(
                (signed.parts || []).map((part) => [Number(part.partNumber), part.url])
            );

            for (const part of batch) {
                await waitIfPaused?.();
                const url = signedByNumber.get(part.partNumber);
                if (!url) fail(`El backend no firmó la parte ${part.partNumber}.`, "backend");
                const { bytes, checksumBase64 } = await readLocalPart(
                    localPath,
                    (part.partNumber - 1) * partSize,
                    part.sizeBytes
                );
                if (checksumBase64 !== part.checksumSha256) {
                    fail(`El archivo cambió mientras se subía la parte ${part.partNumber}.`, "lectura");
                }
                onStep(`Subiendo parte ${part.partNumber} de ${totalParts}...`);
                const etag = await putPart(url, bytes, checksumBase64, controller.signal);
                completedParts.push({
                    partNumber: part.partNumber,
                    etag,
                    checksumSha256: checksumBase64,
                    sizeBytes: part.sizeBytes
                });
                completedNumbers.add(part.partNumber);
                uploadedBytes += part.sizeBytes;
                onProgress(
                    Math.round((uploadedBytes / size) * 100),
                    uploadedBytes,
                    size
                );
                // Punto de control para sobrevivir a un cierre del launcher.
                onCheckpoint?.({
                    uploadId,
                    partSize,
                    totalParts,
                    sha256: sha256Hex,
                    size,
                    completedParts: [...completedParts]
                });
            }
        }

        onStep("Cerrando la subida y verificando integridad en Tigris...");
        const result = await completeUpload(uploadId, {
            sha256: sha256Hex,
            parts: completedParts
        }, { signal: controller.signal });
        completed = true;
        onProgress(100, size, size);
        onStep("Listo. El enlace permanente se copió en «Descarga principal».");
        return {
            duplicate: false,
            distributed: false,
            publicId: result.publicId || initiated?.publicId,
            downloadUrl: result.downloadUrl || initiated?.downloadUrl,
            sizeBytes: Number(result.sizeBytes || size),
            sha256: result.sha256 || sha256Hex,
            integrity: result.integrity || "part-checksums"
        };
    } catch (error) {
        // Con puntos de control la subida queda reanudable: sólo se aborta si
        // se canceló explícitamente o si no hay estado persistido.
        const keepForResume = typeof onCheckpoint === "function" && !controller.signal.aborted;
        if (uploadId && !completed && !keepForResume) {
            try {
                await abortUpload(uploadId);
            } catch {}
        }
        if (distributedPublicId && !completed) {
            try {
                await cancelDistributedUpload(distributedPublicId);
            } catch {}
        }
        if (controller.signal.aborted) {
            const cancelled = new Error("Subida cancelada.");
            cancelled.step = "cancel";
            throw cancelled;
        }
        throw error;
    } finally {
        if (signal) signal.removeEventListener("abort", relayAbort);
    }
}

/** Comprobación real del enlace permanente, sin CORS ni firma en el launcher. */
export async function verifyDownloadUrl(publicId, { signal = null } = {}) {
    const result = await verifyModDownload(publicId, { signal });
    return Boolean(result.available);
}
