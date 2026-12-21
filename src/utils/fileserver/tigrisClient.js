// Cliente del backend centralizado. El launcher nunca ve credenciales de
// Tigris, object keys internos ni URLs firmadas guardadas: sólo habla con el
// Worker y recibe enlaces permanentes o URLs de una hora para subir partes.

import { notifyStorageChange } from "./storageEvents.js";

const metaEnv = (typeof import.meta.env === "object" && import.meta.env) || {};
const TOKEN_KEY = "prisma-storage-token";
// Token de Fundador de la sesión de storage. select-role sólo emite tokens si
// el llamador sigue siendo Fundador: guardarlo aparte evita que un cambio de
// rol visible "baje" la sesión y ya no pueda volver a subir sin re-login.
const FOUNDER_TOKEN_KEY = "prisma-storage-founder-token";
let workerUrlOverride = "";
export const MAX_PRESIGN_SECONDS = 3600;
export const SIGN_BATCH_SIZE = 4;

/** Sobrescribe la base del Worker en pruebas o embebidos; no guarda dominios. */
export function setStorageWorkerUrl(value) {
    workerUrlOverride = String(value || "").trim().replace(/\/+$/, "");
}

export function storageWorkerUrl() {
    const configured = workerUrlOverride || String(metaEnv.VITE_STORAGE_WORKER_URL || "");
    return configured.trim().replace(/\/+$/, "");
}

export function isStorageConfigured() {
    return storageWorkerUrl().length > 0;
}

export function setStorageToken(token) {
    localStorage.setItem(TOKEN_KEY, String(token || ""));
}

export function getStorageToken() {
    return localStorage.getItem(TOKEN_KEY) || "";
}

export function clearStorageToken() {
    localStorage.removeItem(TOKEN_KEY);
}

export function setFounderToken(token) {
    localStorage.setItem(FOUNDER_TOKEN_KEY, String(token || ""));
}

export function getFounderToken() {
    return localStorage.getItem(FOUNDER_TOKEN_KEY) || "";
}

export function clearFounderToken() {
    localStorage.removeItem(FOUNDER_TOKEN_KEY);
}

export function permanentDownloadUrl(publicId) {
    const base = storageWorkerUrl();
    if (!base) throw new Error("Falta configurar VITE_STORAGE_WORKER_URL.");
    return `${base}/mods/${publicId}/download`;
}

function endpoint(path) {
    const base = storageWorkerUrl();
    if (!base) throw new Error("Falta configurar VITE_STORAGE_WORKER_URL.");
    return `${base}${path}`;
}

function fail(message, status) {
    const error = new Error(message);
    error.status = status;
    error.step = "backend";
    throw error;
}

export async function storageRequest(path, {
    method = "GET",
    body = null,
    auth = true,
    authToken = null,
    signal = null
} = {}) {
    const headers = {};
    const token = authToken || getStorageToken();
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    if (body !== null) headers["Content-Type"] = "application/json";

    let response;
    try {
        response = await fetch(endpoint(path), {
            method,
            headers,
            body: body === null ? undefined : JSON.stringify(body),
            signal: signal || undefined
        });
    } catch (error) {
        if (error?.name === "AbortError") throw error;
        fail("No se pudo conectar con el backend de almacenamiento.", 0);
    }

    const text = await response.text();
    let data = {};
    if (text) {
        try {
            data = JSON.parse(text);
        } catch {
            data = {};
        }
    }
    if (!response.ok) {
        // Un 401 con token significa que la sesión venció: se descarta para que
        // la UI vuelva al login en vez de seguir sondeando con un token muerto.
        if (response.status === 401 && auth && token) {
            clearStorageToken();
            if (typeof window !== "undefined") {
                window.dispatchEvent(new CustomEvent("prisma-storage-session-expired"));
            }
        }
        // La ruta y el estado viajan en el mensaje: el banner de la UI dice
        // exactamente qué llamada falló, no sólo el texto del servidor.
        fail(`${path} (HTTP ${response.status}): ${String(data.message || `El backend respondió HTTP ${response.status}.`)}`, response.status);
    }
    if (method !== "GET" && method !== "HEAD") notifyStorageChange(path);
    return data;
}

// Borrado definitivo de un paquete publicado (el Worker exige Fundador y
// libera la capacidad de la cuenta). El launcher lo pide sólo si ningún otro
// mod referencia el mismo enlace.
export async function deleteStoredMod(publicId) {
    return storageRequest(`/api/admin/mods/${encodeURIComponent(publicId)}`, { method: "DELETE" });
}

export async function storageLogin({ username, password }) {
    // El login del Worker hace PBKDF2 y el plan gratuito a veces excede el
    // límite de CPU (503 intermitente): se reintenta antes de rendirse.
    let data = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            data = await storageRequest("/api/auth/login", {
                method: "POST",
                auth: false,
                body: { username, password }
            });
            break;
        } catch (error) {
            if (Number(error?.status) !== 503 || attempt === 3) throw error;
            await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
        }
    }
    if (!data?.token) fail("El backend no devolvió una sesión válida.", 502);
    setStorageToken(data.token);
    // La sesión de Fundador es la llave que permite cambiar de rol después.
    if (String(data.user?.role || "").toLowerCase() === "founder") setFounderToken(data.token);
    return data.user;
}

export async function selectStorageRole(role) {
    // El Worker exige el token de Fundador vigente. Se usa el guardado aparte:
    // el token activo puede ser el de un rol inferior elegido antes.
    const founderToken = getFounderToken();
    const presented = founderToken || getStorageToken();
    const data = await storageRequest("/api/auth/select-role", {
        method: "POST",
        body: { role },
        authToken: presented || null
    }).catch((error) => {
        if (Number(error?.status) === 403 || Number(error?.status) === 401) {
            // Sin token de Fundador vigente no hay forma de subir de rol desde
            // la UI: se descarta la sesión para poder iniciar sesión otra vez.
            clearFounderToken();
            clearStorageToken();
            const next = new Error("La sesión de storage ya no puede emitir roles; inicia sesión de Fundador en el panel de almacenamiento.");
            next.status = error?.status;
            throw next;
        }
        throw error;
    });
    if (!data.token) fail("El backend no devolvió una sesión válida para el rol.", 502);
    // Un token que todavía puede emitir roles es de Fundador: se conserva.
    if (!founderToken && presented) setFounderToken(presented);
    setStorageToken(data.token);
    return data.user;
}

export async function storageSession() {
    const data = await storageRequest("/api/auth/me");
    return data.user;
}

export async function storageHealth() {
    return storageRequest("/health", { auth: false });
}

export async function storageCapacity() {
    return retryUnavailable(() => storageRequest("/api/storage/capacity"));
}

// El plan gratuito del Worker puede exceder su límite de CPU y responder 503
// de forma intermitente: la misma llamada suele funcionar al reintentar.
async function retryUnavailable(run, { attempts = 4, baseDelayMs = 1500 } = {}) {
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            return await run();
        } catch (error) {
            lastError = error;
            if (Number(error?.status) !== 503 || attempt === attempts) throw error;
            await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
        }
    }
    throw lastError;
}

export async function initiateUpload(payload, { signal = null } = {}) {
    return retryUnavailable(() => storageRequest("/api/uploads/initiate", {
        method: "POST",
        body: payload,
        signal
    }));
}

export async function initiateDistributedUpload(payload, { signal = null } = {}) {
    return retryUnavailable(() => storageRequest("/api/uploads/distributed/initiate", {
        method: "POST",
        body: payload,
        signal
    }));
}

export async function finalizeDistributedUpload(publicId, { signal = null } = {}) {
    return retryUnavailable(() => storageRequest(`/api/uploads/distributed/${encodeURIComponent(publicId)}/finalize`, {
        method: "POST",
        body: {},
        signal
    }));
}

export async function cancelDistributedUpload(publicId) {
    return storageRequest(`/api/uploads/distributed/${encodeURIComponent(publicId)}/cancel`, {
        method: "POST",
        body: {}
    });
}

export async function signUploadParts(uploadId, parts, { signal = null } = {}) {
    return retryUnavailable(() => storageRequest(`/api/uploads/${encodeURIComponent(uploadId)}/sign-parts`, {
        method: "POST",
        body: { parts },
        signal
    }));
}

export async function completeUpload(uploadId, payload, { signal = null } = {}) {
    try {
        return await retryUnavailable(() => storageRequest(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
            method: "POST",
            body: payload,
            signal
        }));
    } catch (error) {
        // Un reintento puede encontrar la subida ya cerrada (409): el estado
        // remoto manda y si completó, se devuelve el resultado del status.
        if (Number(error?.status) === 409) {
            const status = await uploadStatus(uploadId).catch(() => null);
            if (status?.status === "completed") {
                return {
                    publicId: status.publicId,
                    downloadUrl: status.downloadUrl,
                    sizeBytes: status.sizeBytes,
                    integrity: "verified-by-status"
                };
            }
        }
        throw error;
    }
}

export async function abortUpload(uploadId) {
    return storageRequest(`/api/uploads/${encodeURIComponent(uploadId)}/abort`, {
        method: "POST",
        body: {}
    });
}

export async function uploadStatus(uploadId) {
    return storageRequest(`/api/uploads/${encodeURIComponent(uploadId)}/status`);
}

/** Verificación server-side: el Worker hace el Range a Tigris y devuelve JSON. */
export async function verifyModDownload(publicId, { signal = null } = {}) {
    return storageRequest(`/api/mods/${encodeURIComponent(publicId)}/verify`, { signal });
}

export async function storageAccounts() {
    return storageRequest("/api/admin/storage-accounts");
}

export async function createStorageAccount(payload) {
    return storageRequest("/api/admin/storage-accounts", { method: "POST", body: payload });
}

export async function updateStorageAccount(accountId, patch) {
    return storageRequest(`/api/admin/storage-accounts/${encodeURIComponent(accountId)}`, {
        method: "PATCH",
        body: patch
    });
}

export async function deleteStorageAccount(accountId) {
    return storageRequest(`/api/admin/storage-accounts/${encodeURIComponent(accountId)}`, {
        method: "DELETE"
    });
}

export async function revealStorageCredentials(accountId, confirmPassword) {
    return storageRequest(`/api/admin/storage-accounts/${encodeURIComponent(accountId)}/credentials/reveal`, {
        method: "POST",
        body: { confirmPassword }
    });
}

export async function rotateStorageCredentials(accountId, payload) {
    return storageRequest(`/api/admin/storage-accounts/${encodeURIComponent(accountId)}/credentials/rotate`, {
        method: "POST",
        body: payload
    });
}

export async function revokeStorageCredentials(accountId, confirmPassword) {
    return storageRequest(`/api/admin/storage-accounts/${encodeURIComponent(accountId)}/credentials/revoke`, {
        method: "POST",
        body: { confirmPassword }
    });
}

export async function refreshStorageInventory(accountId) {
    return storageRequest(`/api/admin/storage-accounts/${encodeURIComponent(accountId)}/inventory/refresh`, {
        method: "POST",
        body: {}
    });
}

export async function storageAudit() {
    return storageRequest("/api/admin/audit");
}

// Control plane del pool automático. Las credenciales reveladas se devuelven
// al llamante en memoria; ningún wrapper las escribe en almacenamiento local.

export async function provisionConfig() {
    return storageRequest("/api/admin/provision/config");
}

export async function patchProvisionConfig(patch) {
    return storageRequest("/api/admin/provision/config", {
        method: "PATCH",
        body: patch
    });
}

export async function runProvision(input = {}) {
    return storageRequest("/api/admin/provision/run", {
        method: "POST",
        body: input
    });
}

export async function provisionStatus() {
    return storageRequest("/api/admin/provision/status");
}

/** Libera claims huérfanos tras confirmar que el agente local murió. */
export async function reviveProvisionAgent() {
    return storageRequest("/api/admin/provision/revive", {
        method: "POST",
        body: {}
    });
}

export async function nextProvisionItem() {
    return storageRequest("/api/admin/provision/next");
}

export async function cancelProvision() {
    return storageRequest("/api/admin/provision/cancel", {
        method: "POST",
        body: {}
    });
}

/** Detiene la corrida activa sin desactivar la programación del Worker. */
export async function stopProvision() {
    return storageRequest("/api/admin/provision/stop", {
        method: "POST",
        body: {}
    });
}

/** Borra el historial cerrado sin tocar cuentas, buckets ni tareas activas. */
export async function clearProvisionHistory() {
    return storageRequest("/api/admin/provision/history", {
        method: "DELETE",
        body: {}
    });
}

export async function completeProvisionItem(itemId, payload) {
    return storageRequest(`/api/admin/provision/items/${encodeURIComponent(itemId)}/complete`, {
        method: "POST",
        body: payload
    });
}

export async function failProvisionItem(itemId, error) {
    return storageRequest(`/api/admin/provision/items/${encodeURIComponent(itemId)}/fail`, {
        method: "POST",
        body: { error }
    });
}

/** Reencola manualmente un bucket cerrado, cancelado o huérfano sin agente. */
export async function retryProvisionItem(itemId) {
    return storageRequest(`/api/admin/provision/items/${encodeURIComponent(itemId)}/retry`, {
        method: "POST",
        body: {}
    });
}

export async function revealProvisionSecrets(itemId, confirmPassword) {
    return storageRequest(`/api/admin/provision/items/${encodeURIComponent(itemId)}/reveal`, {
        method: "POST",
        body: { confirmPassword }
    });
}
