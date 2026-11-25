function cryptoApi() {
    if (!globalThis.crypto?.randomUUID) {
        throw new Error("crypto.randomUUID no está disponible en este runtime.");
    }
    return globalThis.crypto;
}

export function uuid() {
    return cryptoApi().randomUUID();
}

export function safeFileName(value) {
    const cleaned = String(value || "mod")
        .replace(/\\/g, "/")
        .split("/")
        .pop()
        .replace(/[^A-Za-z0-9._-]+/g, "_")
        .replace(/^\.+/, "")
        .slice(0, 160);
    return cleaned || "mod";
}

export function objectKeyFor(publicId, fileName) {
    const name = safeFileName(fileName);
    return `mods/${publicId}/${name}`;
}
