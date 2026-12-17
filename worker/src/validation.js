import {
    MAX_ACCOUNT_CAPACITY_BYTES,
    MAX_FILE_BYTES,
    PROVISION_MAX_BATCH_SIZE,
    PROVISION_MAX_BUCKET_AFFIX_LENGTH,
    PROVISION_MAX_BUCKET_LENGTH,
    PROVISION_MAX_INTERVAL_HOURS,
    PROVISION_MAX_MAX_PER_DAY,
    PROVISION_MAX_NEXT_POOL_INDEX,
    PROVISION_MIN_BATCH_SIZE,
    PROVISION_MIN_BUCKET_LENGTH,
    PROVISION_MIN_INTERVAL_HOURS,
    PROVISION_MIN_MAX_PER_DAY,
    PROVISION_MIN_NEXT_POOL_INDEX
} from "../config.js";
import { badRequest } from "./errors.js";

const MAX_JSON_BYTES = 64 * 1024;

export async function readJson(request) {
    const length = Number(request.headers.get("content-length") || 0);
    if (Number.isFinite(length) && length > MAX_JSON_BYTES) {
        throw badRequest("El cuerpo JSON es demasiado grande.");
    }
    const text = await request.text();
    if (!text) return {};
    if (text.length > MAX_JSON_BYTES) {
        throw badRequest("El cuerpo JSON es demasiado grande.");
    }
    try {
        return JSON.parse(text);
    } catch {
        throw badRequest("El cuerpo JSON no es válido.");
    }
}

export function requireObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw badRequest("Se esperaba un objeto JSON.");
    }
    return value;
}

export function requireString(value, field, { min = 1, max = 255 } = {}) {
    const text = String(value ?? "").trim();
    if (text.length < min || text.length > max) {
        throw badRequest(`El campo ${field} no es válido.`);
    }
    return text;
}

export function requireInteger(value, field, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
        throw badRequest(`El campo ${field} debe ser un entero entre ${min} y ${max}.`);
    }
    return number;
}

export function requireSha256(value, field = "sha256") {
    const text = String(value ?? "").trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(text)) {
        throw badRequest(`El campo ${field} debe ser SHA-256 en hexadecimal.`);
    }
    return text;
}

export function requireSha256Base64(value, field = "checksum") {
    const text = String(value ?? "").trim();
    if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) {
        throw badRequest(`El campo ${field} debe ser SHA-256 en base64.`);
    }
    return text;
}

export function parseIntegerList(value, field, { min = 1, max = 1000 } = {}) {
    if (!Array.isArray(value)) throw badRequest(`El campo ${field} debe ser una lista.`);
    const numbers = value.map((item) => requireInteger(item, field, { min, max }));
    if (new Set(numbers).size !== numbers.length) {
        throw badRequest(`El campo ${field} contiene valores repetidos.`);
    }
    return numbers;
}

export function parsePartRequests(value, field = "parts") {
    if (!Array.isArray(value)) throw badRequest(`El campo ${field} debe ser una lista.`);
    const parts = value.map((item) => {
        const input = requireObject(item);
        return {
            partNumber: requireInteger(input.partNumber, "partNumber", { min: 1, max: 1000 }),
            checksumSha256: requireSha256Base64(input.checksumSha256, "checksumSha256"),
            sizeBytes: requireInteger(input.sizeBytes, "sizeBytes", { min: 1, max: MAX_FILE_BYTES })
        };
    });
    if (new Set(parts.map((part) => part.partNumber)).size !== parts.length) {
        throw badRequest(`El campo ${field} contiene números de parte repetidos.`);
    }
    return parts;
}

export function validateAccountInput(body, { partial = false } = {}) {
    const input = requireObject(body);
    const output = {};
    const stringFields = {
        name: { min: 2, max: 120 },
        provider: { min: 2, max: 60 },
        email: { min: 3, max: 200 },
        bucket: { min: 3, max: 63 },
        notes: { min: 0, max: 2000 }
    };
    for (const [field, limits] of Object.entries(stringFields)) {
        if (!(field in input)) {
            if (!partial && field !== "notes") throw badRequest(`Falta el campo ${field}.`);
            continue;
        }
        if (field === "notes") {
            output[field] = String(input[field] ?? "").slice(0, limits.max);
        } else {
            output[field] = requireString(input[field], field, limits);
        }
    }
    if ("capacityBytes" in input) {
        output.capacityBytes = requireInteger(input.capacityBytes, "capacityBytes", {
            min: 1,
            max: MAX_ACCOUNT_CAPACITY_BYTES
        });
    } else if (!partial) {
        throw badRequest("Falta el campo capacityBytes.");
    }
    if ("status" in input) {
        const status = requireString(input.status, "status", { min: 2, max: 30 }).toLowerCase();
        if (!["active", "disabled"].includes(status)) {
            throw badRequest("El campo status debe ser active o disabled.");
        }
        output.status = status;
    }
    if (!partial) {
        if (!output.provider) throw badRequest("Falta el campo provider.");
        if (output.provider.toLowerCase() !== "tigris") {
            throw badRequest("El proveedor soportado actualmente es Tigris.");
        }
        if (!output.email.includes("@")) throw badRequest("El campo email no es válido.");
        if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(output.bucket)) {
            throw badRequest("El campo bucket no es válido.");
        }
        output.accessKeyId = requireString(input.accessKeyId, "accessKeyId", { min: 8, max: 200 });
        output.secretAccessKey = requireString(input.secretAccessKey, "secretAccessKey", { min: 8, max: 400 });
        if (!output.accessKeyId.startsWith("tid_") || !output.secretAccessKey.startsWith("tsec_")) {
            throw badRequest("Las credenciales de Tigris deben empezar con tid_ y tsec_.");
        }
    }
    return output;
}

const PROVISION_PREFIX_RE = /^[a-z0-9][a-z0-9-]*$/;
const PROVISION_SUFFIX_RE = /^[a-z0-9-]*$/;

export function validateProvisionBucketShape(prefix, suffix) {
    const bucket = `${prefix}100${suffix}`;
    if (bucket.length < PROVISION_MIN_BUCKET_LENGTH ||
        bucket.length > PROVISION_MAX_BUCKET_LENGTH ||
        !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
        throw badRequest("La combinación de prefijo y sufijo no produce buckets válidos.");
    }
    return bucket;
}

export function validateProvisionConfigInput(body) {
    const input = requireObject(body);
    const output = {};
    if ("enabled" in input) {
        if (typeof input.enabled !== "boolean") {
            throw badRequest("El campo enabled debe ser booleano.");
        }
        output.enabled = input.enabled;
    }
    if ("intervalHours" in input) {
        output.intervalHours = requireInteger(input.intervalHours, "intervalHours", {
            min: PROVISION_MIN_INTERVAL_HOURS,
            max: PROVISION_MAX_INTERVAL_HOURS
        });
    }
    if ("batchSize" in input) {
        output.batchSize = requireInteger(input.batchSize, "batchSize", {
            min: PROVISION_MIN_BATCH_SIZE,
            max: PROVISION_MAX_BATCH_SIZE
        });
    }
    if ("maxPerDay" in input) {
        output.maxPerDay = requireInteger(input.maxPerDay, "maxPerDay", {
            min: PROVISION_MIN_MAX_PER_DAY,
            max: PROVISION_MAX_MAX_PER_DAY
        });
    }
    if ("nextPoolIndex" in input) {
        output.nextPoolIndex = requireInteger(input.nextPoolIndex, "nextPoolIndex", {
            min: PROVISION_MIN_NEXT_POOL_INDEX,
            max: PROVISION_MAX_NEXT_POOL_INDEX
        });
    }
    if ("bucketPrefix" in input) {
        const prefix = requireString(input.bucketPrefix, "bucketPrefix", {
            min: 1,
            max: PROVISION_MAX_BUCKET_AFFIX_LENGTH
        });
        if (!PROVISION_PREFIX_RE.test(prefix)) {
            throw badRequest("El campo bucketPrefix sólo admite minúsculas, números y guiones.");
        }
        output.bucketPrefix = prefix;
    }
    if ("bucketSuffix" in input) {
        const suffix = requireString(input.bucketSuffix, "bucketSuffix", {
            min: 0,
            max: PROVISION_MAX_BUCKET_AFFIX_LENGTH
        });
        if (!PROVISION_SUFFIX_RE.test(suffix)) {
            throw badRequest("El campo bucketSuffix sólo admite minúsculas, números y guiones.");
        }
        output.bucketSuffix = suffix;
    }
    if (output.bucketPrefix !== undefined || output.bucketSuffix !== undefined) {
        const inputConfig = input.bucketPrefix !== undefined || input.bucketSuffix !== undefined;
        if (inputConfig) {
            const prefix = output.bucketPrefix ?? "";
            const suffix = output.bucketSuffix ?? "";
            if (!prefix && !suffix) throw badRequest("La configuración de buckets no puede quedar vacía.");
            if (prefix) validateProvisionBucketShape(prefix, suffix);
        }
    }
    return output;
}

export function validateProvisionRunInput(body) {
    const input = requireObject(body);
    const output = {};
    if ("count" in input) {
        output.count = requireInteger(input.count, "count", {
            min: PROVISION_MIN_BATCH_SIZE,
            max: PROVISION_MAX_BATCH_SIZE
        });
    }
    if ("idempotencyKey" in input) {
        const key = requireString(input.idempotencyKey, "idempotencyKey", { min: 1, max: 120 });
        if (!/^[A-Za-z0-9._:-]+$/.test(key)) {
            throw badRequest("El campo idempotencyKey contiene caracteres no válidos.");
        }
        output.idempotencyKey = key;
    }
    return output;
}

export function validateProvisionCompleteInput(body) {
    const input = requireObject(body);
    const email = requireString(input.email, "email", { min: 3, max: 200 }).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw badRequest("El campo email no es válido.");
    }
    const password = String(input.password ?? "");
    if (password.length < 12 || password.length > 200) {
        throw badRequest("El campo password no cumple la longitud requerida.");
    }
    const accessKeyId = requireString(input.accessKeyId, "accessKeyId", { min: 8, max: 200 });
    const secretAccessKey = requireString(input.secretAccessKey, "secretAccessKey", { min: 8, max: 400 });
    if (!accessKeyId.startsWith("tid_") || !secretAccessKey.startsWith("tsec_")) {
        throw badRequest("Las credenciales de Tigris deben empezar con tid_ y tsec_.");
    }
    const output = { email, password, accessKeyId, secretAccessKey };
    if ("accountId" in input && input.accountId !== null && input.accountId !== "") {
        output.accountId = requireString(input.accountId, "accountId", { min: 2, max: 80 });
    }
    if ("leaseToken" in input && input.leaseToken !== null && input.leaseToken !== "") {
        output.leaseToken = requireString(input.leaseToken, "leaseToken", { min: 8, max: 200 });
    }
    return output;
}

export function validateProvisionFailInput(body) {
    const input = requireObject(body);
    const output = { error: requireString(input.error, "error", { min: 1, max: 200 }) };
    if ("leaseToken" in input && input.leaseToken !== null && input.leaseToken !== "") {
        output.leaseToken = requireString(input.leaseToken, "leaseToken", { min: 8, max: 200 });
    }
    return output;
}

export function validateProvisionHeartbeatInput(body) {
    const input = requireObject(body);
    return {
        itemId: requireString(input.itemId, "itemId", { min: 1, max: 120 }),
        leaseToken: requireString(input.leaseToken, "leaseToken", { min: 8, max: 200 })
    };
}
