const encoder = new TextEncoder();
const decoder = new TextDecoder();

function cryptoApi() {
    if (!globalThis.crypto?.subtle) {
        throw new Error("Web Crypto no está disponible en este runtime.");
    }
    return globalThis.crypto;
}

export function toBase64(bytes) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = "";
    for (const byte of view) binary += String.fromCharCode(byte);
    return btoa(binary);
}

export function fromBase64(value) {
    const binary = atob(String(value || ""));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
}

export function toBase64Url(bytes) {
    return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(value) {
    const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    return fromBase64(padded);
}

function assertMasterSecret(env) {
    const secret = String(env?.DATABASE_AUTH_SECRET || "");
    if (secret.length < 16) {
        throw new Error("DATABASE_AUTH_SECRET debe tener al menos 16 caracteres.");
    }
    return secret;
}

async function derivedBytes(env, label) {
    const webcrypto = cryptoApi();
    const secret = assertMasterSecret(env);
    return new Uint8Array(
        await webcrypto.subtle.digest("SHA-256", encoder.encode(`${label}\n${secret}`))
    );
}

async function aesKey(env, label, usages) {
    const webcrypto = cryptoApi();
    return webcrypto.subtle.importKey(
        "raw",
        await derivedBytes(env, label),
        { name: "AES-GCM" },
        false,
        usages
    );
}

export async function encryptSecret(env, plaintext) {
    const webcrypto = cryptoApi();
    const key = await aesKey(env, "prisma.storage.credentials.v1", ["encrypt"]);
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await webcrypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        encoder.encode(String(plaintext))
    );
    return {
        ciphertext: toBase64(new Uint8Array(ciphertext)),
        iv: toBase64(iv)
    };
}

export async function decryptSecret(env, record) {
    const webcrypto = cryptoApi();
    const key = await aesKey(env, "prisma.storage.credentials.v1", ["decrypt"]);
    const iv = record.iv || record.secret_iv;
    const ciphertext = record.ciphertext || record.secret_ciphertext;
    const plaintext = await webcrypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64(iv) },
        key,
        fromBase64(ciphertext)
    );
    return decoder.decode(plaintext);
}

export async function hashPassword(password, salt = null) {
    const webcrypto = cryptoApi();
    // Cloudflare WebCrypto rejects PBKDF2 iteration counts above 100000.
    const iterations = 100000;
    const saltBytes = salt ? fromBase64(salt) : webcrypto.getRandomValues(new Uint8Array(16));
    const baseKey = await webcrypto.subtle.importKey(
        "raw",
        encoder.encode(String(password)),
        "PBKDF2",
        false,
        ["deriveBits"]
    );
    const derived = await webcrypto.subtle.deriveBits(
        { name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" },
        baseKey,
        256
    );
    return `pbkdf2$${iterations}$${toBase64(saltBytes)}$${toBase64(new Uint8Array(derived))}`;
}

export async function verifyPassword(password, stored) {
    const parts = String(stored || "").split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 1000) return false;
    const webcrypto = cryptoApi();
    const saltBytes = fromBase64(parts[2]);
    const expected = fromBase64(parts[3]);
    const baseKey = await webcrypto.subtle.importKey(
        "raw",
        encoder.encode(String(password)),
        "PBKDF2",
        false,
        ["deriveBits"]
    );
    const derived = new Uint8Array(await webcrypto.subtle.deriveBits(
        { name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" },
        baseKey,
        expected.length * 8
    ));
    if (derived.length !== expected.length) return false;
    let diff = 0;
    for (let index = 0; index < derived.length; index += 1) {
        diff |= derived[index] ^ expected[index];
    }
    return diff === 0;
}

async function hmacKey(env) {
    const webcrypto = cryptoApi();
    return webcrypto.subtle.importKey(
        "raw",
        await derivedBytes(env, "prisma.auth.token.v1"),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"]
    );
}

export async function signToken(env, user, ttlSeconds) {
    const webcrypto = cryptoApi();
    const now = Math.floor(Date.now() / 1000);
    const payload = {
        sub: String(user.id),
        username: String(user.username),
        role: String(user.role),
        iat: now,
        exp: now + ttlSeconds
    };
    const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
    const signature = new Uint8Array(await webcrypto.subtle.sign(
        "HMAC",
        await hmacKey(env),
        encoder.encode(body)
    ));
    return `${body}.${toBase64Url(signature)}`;
}

export async function verifyToken(env, token) {
    const webcrypto = cryptoApi();
    const pieces = String(token || "").split(".");
    if (pieces.length !== 2) return null;
    const valid = await webcrypto.subtle.verify(
        "HMAC",
        await hmacKey(env),
        fromBase64Url(pieces[1]),
        encoder.encode(pieces[0])
    );
    if (!valid) return null;
    let payload;
    try {
        payload = JSON.parse(decoder.decode(fromBase64Url(pieces[0])));
    } catch {
        return null;
    }
    if (!payload.sub || !payload.role) return null;
    if (Number(payload.exp) <= Math.floor(Date.now() / 1000)) return null;
    return payload;
}
