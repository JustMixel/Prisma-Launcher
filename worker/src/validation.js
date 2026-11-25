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
            sizeBytes: requireInteger(input.sizeBytes, "sizeBytes", { min: 1, max: 9_500_000_000 })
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
            max: 100_000_000_000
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
