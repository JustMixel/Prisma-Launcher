import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CreateMultipartUploadCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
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

// El SDK devuelve un ReadableStream en Workers y un Readable con asyncIterator
// en Node. Leer un prefijo no debe consumir ni retener el objeto completo.
async function readPrefixBytes(body, limit = 1) {
    let read = 0;
    try {
        if (body && typeof body.getReader === "function") {
            const reader = body.getReader();
            try {
                while (read < limit) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    read += Math.min(new Uint8Array(value || []).byteLength, limit - read);
                }
            } finally {
                await reader.cancel().catch(() => {});
            }
            return read;
        }
        if (body && typeof body[Symbol.asyncIterator] === "function") {
            const iterator = body[Symbol.asyncIterator]();
            try {
                while (read < limit) {
                    const { value, done } = await iterator.next();
                    if (done) break;
                    read += Math.min(new Uint8Array(value || []).byteLength, limit - read);
                }
            } finally {
                if (typeof iterator.return === "function") await iterator.return().catch(() => {});
            }
            return read;
        }
    } catch {}
    return 0;
}

function asWebStream(body) {
    if (!body) return new ReadableStream({ start(controller) { controller.close(); } });
    if (typeof body.getReader === "function") return body;
    if (typeof body[Symbol.asyncIterator] === "function") {
        const iterator = body[Symbol.asyncIterator]();
        return new ReadableStream({
            async pull(controller) {
                const { value, done } = await iterator.next();
                if (done) {
                    controller.close();
                    return;
                }
                controller.enqueue(new Uint8Array(value));
            },
            async cancel() {
                if (typeof iterator.return === "function") await iterator.return().catch(() => {});
            }
        });
    }
    throw providerFailure("Tigris no devolvió un cuerpo de descarga utilizable.");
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

    // Sonda del namespace global con una firma válida. 404 significa que el
    // nombre está libre; 403 o 200 que ya existe (propio o de otra cuenta).
    // Cualquier otro estado es desconocido y no debe bloquear una alta.
    async headBucket(accountId, bucket) {
        const client = await this.clientForAccount(accountId);
        try {
            await client.send(new HeadBucketCommand({ Bucket: bucket }));
            return { status: "exists", httpStatus: 200 };
        } catch (error) {
            const status = Number(error?.$metadata?.httpStatusCode || 0);
            const name = String(error?.name || error?.Code || "");
            if (status === 404) return { status: "free", httpStatus: 404 };
            // 403 por credencial inválida no prueba que el nombre exista:
            // se devuelve desconocido para que el endpoint pruebe otro donante.
            if (status === 403 && /InvalidAccessKeyId|SignatureDoesNotMatch|InvalidToken|ExpiredToken/i.test(name)) {
                return { status: "unknown", httpStatus: status };
            }
            if (status === 403) return { status: "exists", httpStatus: 403 };
            return { status: "unknown", httpStatus: status };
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
            const status = Number(error?.$metadata?.httpStatusCode || 0);
            // 410/404 al crear el multipart = el bucket ya no existe del lado
            // del proveedor (la cuenta en la base puede seguir "active").
            if (status === 410 || status === 404) {
                wrapError("El bucket de almacenamiento no existe o fue eliminado: revísalo en la consola de Tigris", error);
            }
            wrapError("No se pudo iniciar la subida multipart", error);
        }
    }

    // Objeto chico de una sola escritura (avatares, banners, covers): sin
    // multipart ni reserva de partes.
    async putObject(accountId, { key, body, contentType }) {
        const client = await this.clientForAccount(accountId);
        const account = await this.repository.getAccount(accountId);
        try {
            await client.send(new PutObjectCommand({
                Bucket: this.bucketFor(account),
                Key: key,
                Body: body,
                ContentType: contentType
            }));
        } catch (error) {
            wrapError("No se pudo guardar el objeto", error);
        }
    }

    async signPart(accountId, { key, providerUploadId, partNumber, checksumSha256 }) {        const client = await this.clientForAccount(accountId);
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

    async objectTarget(mod) {
        const accountId = String(mod?.storage_account_id || "");
        const account = accountId ? await this.repository.getAccount(accountId) : null;
        const bucket = String(mod?.bucket || this.bucketFor(account));
        const key = String(mod?.object_key || "").replace(/^\/+/, "");
        if (!bucket || !key) throw providerFailure("El objeto no tiene bucket o clave.");
        return { client: await this.clientForAccount(accountId), bucket, key };
    }

    // Lectura firmada dentro del Worker: los buckets son privados y la clave
    // nunca sale del backend. Un error de Tigris se convierte en disponibilidad
    // falsa para que /verify y /complete conserven su contrato.
    async verifyDownload(mod) {
        try {
            const { client, bucket, key } = await this.objectTarget(mod);
            const response = await client.send(new GetObjectCommand({
                Bucket: bucket,
                Key: key,
                Range: "bytes=0-0"
            }));
            const status = Number(response?.$metadata?.httpStatusCode || 206);
            return {
                ok: status === 200 || status === 206,
                status,
                bytesRead: await readPrefixBytes(response?.Body, 1)
            };
        } catch (error) {
            const status = Number(error?.$metadata?.httpStatusCode || error?.status || 0);
            return { ok: false, status, bytesRead: 0 };
        }
    }

    async openDownload(mod, { range = null } = {}) {
        const { client, bucket, key } = await this.objectTarget(mod);
        try {
            const response = await client.send(new GetObjectCommand({
                Bucket: bucket,
                Key: key,
                ...(range ? { Range: range } : {})
            }));
            return {
                status: Number(response?.$metadata?.httpStatusCode || (range ? 206 : 200)),
                body: asWebStream(response?.Body),
                contentType: String(response?.ContentType || mod?.content_type || "application/octet-stream"),
                contentLength: Number(response?.ContentLength || 0),
                contentRange: response?.ContentRange || null,
                etag: response?.ETag || null,
                contentDisposition: String(response?.ContentDisposition || disposition(mod?.file_name))
            };
        } catch (error) {
            wrapError("No se pudo abrir la descarga", error);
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
