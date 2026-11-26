import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CreateMultipartUploadCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    S3Client,
    UploadPartCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
    DEFAULT_TIGRIS_ENDPOINT,
    DEFAULT_TIGRIS_REGION,
    PRESIGN_SECONDS
} from "../config.js";
import { decryptSecret } from "./crypto.js";
import { providerFailure } from "./errors.js";

const MAX_LIST_PAGES = 1000;

function disposition(fileName) {
    const ascii = String(fileName || "mod")
        .replace(/[^A-Za-z0-9._-]+/g, "_")
        .slice(0, 120) || "mod";
    return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName || "mod")}`;
}

function wrapError(message, error) {
    const name = String(error?.name || error?.Code || "Error").slice(0, 80);
    const status = Number(error?.$metadata?.httpStatusCode || 0);
    throw providerFailure(status > 0 ? `${message} (${name}, ${status})` : `${message} (${name})`);
}

export class TigrisStorageProvider {
    constructor(env, repository) {
        this.env = env;
        this.repository = repository;
    }

    get endpoint() {
        return String(this.env.TIGRIS_ENDPOINT || DEFAULT_TIGRIS_ENDPOINT);
    }

    get region() {
        return String(this.env.TIGRIS_REGION || DEFAULT_TIGRIS_REGION);
    }

    bucketFor(account) {
        return String(account?.bucket || this.env.TIGRIS_BUCKET || "prisma-mods");
    }

    makeClient(accessKeyId, secretAccessKey) {
        return new S3Client({
            region: this.region,
            endpoint: this.endpoint,
            forcePathStyle: false,
            credentials: { accessKeyId, secretAccessKey }
        });
    }

    async clientForAccount(accountId) {
        const credential = await this.repository.getCredentials(accountId);
        if (!credential || credential.status !== "active") {
            throw providerFailure("La cuenta no tiene credenciales activas.");
        }
        try {
            const secretAccessKey = await decryptSecret(this.env, credential);
            return this.makeClient(credential.access_key_id, secretAccessKey);
        } catch (error) {
            if (error?.status === 502) throw error;
            throw providerFailure("No se pudieron descifrar las credenciales de la cuenta.");
        }
    }

    async verifyCredentials(accessKeyId, secretAccessKey, bucket) {
        const client = this.makeClient(accessKeyId, secretAccessKey);
        try {
            await client.send(new ListObjectsV2Command({
                Bucket: String(bucket || this.env.TIGRIS_BUCKET || "prisma-mods"),
                MaxKeys: 1
            }));
            return { ok: true };
        } catch (error) {
            wrapError("Tigris rechazó las credenciales", error);
        }
    }

    async createMultipart(accountId, { key, fileName, contentType, sha256 }) {
        const client = await this.clientForAccount(accountId);
        const account = await this.repository.getAccount(accountId);
        try {
            const response = await client.send(new CreateMultipartUploadCommand({
                Bucket: this.bucketFor(account),
                Key: key,
                ContentType: contentType,
                ContentDisposition: disposition(fileName),
                ChecksumAlgorithm: "SHA256",
                ChecksumType: "COMPOSITE",
                Metadata: { "prisma-sha256": sha256 }
            }));
            if (!response.UploadId) throw new Error("Tigris no devolvió UploadId.");
            return String(response.UploadId);
        } catch (error) {
            wrapError("No se pudo iniciar la subida multipart", error);
        }
    }

    async signPart(accountId, { key, providerUploadId, partNumber, checksumSha256 }) {
        const client = await this.clientForAccount(accountId);
        const account = await this.repository.getAccount(accountId);
        const command = new UploadPartCommand({
            Bucket: this.bucketFor(account),
            Key: key,
            UploadId: providerUploadId,
            PartNumber: partNumber,
            ChecksumAlgorithm: "SHA256",
            ChecksumSHA256: checksumSha256
        });
        try {
            return await getSignedUrl(client, command, {
                expiresIn: PRESIGN_SECONDS,
                signableHeaders: new Set(["x-amz-checksum-sha256"])
            });
        } catch (error) {
            wrapError("No se pudo firmar la parte", error);
        }
    }

    async completeMultipart(accountId, { key, providerUploadId, parts }) {
        const client = await this.clientForAccount(accountId);
        const account = await this.repository.getAccount(accountId);
        const ordered = [...parts].sort((left, right) => left.partNumber - right.partNumber);
        try {
            const response = await client.send(new CompleteMultipartUploadCommand({
                Bucket: this.bucketFor(account),
                Key: key,
                UploadId: providerUploadId,
                MultipartUpload: {
                    Parts: ordered.map((part) => ({
                        PartNumber: part.partNumber,
                        ETag: part.etag,
                        ChecksumSHA256: part.checksumSha256
                    }))
                }
            }));
            return {
                etag: response.ETag || null,
                location: response.Location || null
            };
        } catch (error) {
            wrapError("No se pudo completar la subida multipart", error);
        }
    }

    async abortMultipart(accountId, { key, providerUploadId }) {
        const client = await this.clientForAccount(accountId);
        const account = await this.repository.getAccount(accountId);
        try {
            await client.send(new AbortMultipartUploadCommand({
                Bucket: this.bucketFor(account),
                Key: key,
                UploadId: providerUploadId
            }));
        } catch (error) {
            wrapError("No se pudo cancelar la subida multipart", error);
        }
    }

    async headObject(accountId, key) {
        const client = await this.clientForAccount(accountId);
        const account = await this.repository.getAccount(accountId);
        try {
            const response = await client.send(new HeadObjectCommand({
                Bucket: this.bucketFor(account),
                Key: key
            }));
            return {
                sizeBytes: Number(response.ContentLength || 0),
                etag: response.ETag || null,
                checksumSha256Base64: response.ChecksumSHA256 || null
            };
        } catch (error) {
            wrapError("No se pudo verificar el objeto", error);
        }
    }

    async presignDownload(mod) {
        const client = await this.clientForAccount(mod.storage_account_id);
        const account = await this.repository.getAccount(mod.storage_account_id);
        const command = new GetObjectCommand({
            Bucket: this.bucketFor(account),
            Key: mod.object_key,
            ResponseContentDisposition: disposition(mod.file_name),
            ResponseContentType: mod.content_type || "application/octet-stream"
        });
        try {
            return await getSignedUrl(client, command, { expiresIn: PRESIGN_SECONDS });
        } catch (error) {
            wrapError("No se pudo generar la URL de descarga", error);
        }
    }

    async verifyDownload(mod) {
        let signedUrl;
        try {
            signedUrl = await this.presignDownload(mod);
        } catch (error) {
            wrapError("No se pudo firmar la verificación", error);
        }
        try {
            const response = await fetch(signedUrl, { headers: { Range: "bytes=0-0" } });
            const status = Number(response.status || 0);
            let bytesRead = 0;
            if (status === 206) {
                const buffer = await response.arrayBuffer();
                bytesRead = Math.min(buffer.byteLength, 1);
            }
            if (response.body && typeof response.body.cancel === "function") {
                await response.body.cancel().catch(() => {});
            }
            return {
                ok: status === 200 || status === 206,
                status,
                bytesRead
            };
        } catch (error) {
            wrapError("No se pudo verificar la descarga", error);
        }
    }

    async listObjects(accountId) {
        const client = await this.clientForAccount(accountId);
        const account = await this.repository.getAccount(accountId);
        const bucket = this.bucketFor(account);
        let token;
        let bytes = 0;
        let objects = 0;
        let pages = 0;
        const seen = new Set();
        do {
            pages += 1;
            if (pages > MAX_LIST_PAGES) throw providerFailure("El inventario superó el máximo de páginas.");
            if (token && seen.has(token)) throw providerFailure("Tigris devolvió un token de paginación repetido.");
            if (token) seen.add(token);
            let response;
            try {
                response = await client.send(new ListObjectsV2Command({
                    Bucket: bucket,
                    MaxKeys: 1000,
                    ContinuationToken: token
                }));
            } catch (error) {
                wrapError("No se pudo listar el inventario", error);
            }
            for (const object of response.Contents || []) {
                bytes += Number(object.Size || 0);
                objects += 1;
            }
            token = response.IsTruncated ? response.NextContinuationToken : undefined;
        } while (token);
        return { bytes, objects };
    }

    async deleteObject(accountId, key) {
        const client = await this.clientForAccount(accountId);
        const account = await this.repository.getAccount(accountId);
        try {
            await client.send(new DeleteObjectCommand({
                Bucket: this.bucketFor(account),
                Key: key
            }));
        } catch (error) {
            wrapError("No se pudo eliminar el objeto", error);
        }
    }
}
