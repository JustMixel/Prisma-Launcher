// Formato único de los errores de la API en el cliente.
//
// El backend del reino responde `{ error, code, name, reason }` (catálogo en
// server/utils/errorCatalog.js). El mensaje que ve el usuario queda como
//   [AUTH-001] invalid: El usuario o la contraseña no coinciden.
// Si el servidor es viejo y no manda código, se usa el diccionario amistoso
// local o el nombre técnico tal cual.

export function formatApiError(payload, friendly = {}) {
    const name = typeof payload?.error === "string" ? payload.error : "";
    const code = typeof payload?.code === "string" ? payload.code : "";
    const reason = typeof payload?.reason === "string" ? payload.reason : "";
    const fallback = friendly[name] || "";

    if (!name && !code) {
        return "";
    }
    if (!code) {
        return fallback || name;
    }
    const detail = reason || fallback;
    return detail ? `[${code}] ${name || "error"}: ${detail}` : `[${code}] ${name || "error"}`;
}

// ¿El mensaje ya viene descripto por el backend (con su código)?
export function hasErrorCode(message) {
    return /^\[[A-Z]{3,4}-\d{3}\]/.test(String(message || ""));
}
