// Señal única para que todas las vistas del dashboard reaccionen al mismo
// cambio. Las mutaciones locales avisan al instante; las del agente externo
// llegan por el sondeo periódico del Worker.

export const STORAGE_CHANGE_EVENT = "prisma-storage-change";

export function notifyStorageChange(reason = "update") {
    if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
    const detail = { reason: String(reason) };
    if (typeof CustomEvent === "function") {
        window.dispatchEvent(new CustomEvent(STORAGE_CHANGE_EVENT, { detail }));
        return;
    }
    window.dispatchEvent(Object.assign(new Event(STORAGE_CHANGE_EVENT), { detail }));
}

export function subscribeStorageChanges(listener) {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
        return () => {};
    }
    window.addEventListener(STORAGE_CHANGE_EVENT, listener);
    return () => window.removeEventListener(STORAGE_CHANGE_EVENT, listener);
}
