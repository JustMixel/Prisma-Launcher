import { useEffect, useRef } from "react";
import { subscribeStorageChanges } from "./storageEvents.js";

/**
 * Refresca una vista del dashboard ante cambios locales y ante cambios del
 * Worker. El sondeo se detiene con la pestaña oculta y nunca solapa cargas.
 */
export function useStorageWatch(load, {
    intervalMs = 2000,
    enabled = true,
    immediate = true
} = {}) {
    const loadRef = useRef(load);
    loadRef.current = load;
    const runningRef = useRef(false);

    useEffect(() => {
        if (!enabled) return undefined;
        const hasDocument = typeof document !== "undefined";
        const hasWindow = typeof window !== "undefined";
        let disposed = false;
        const pollMs = Math.max(500, Number(intervalMs) || 2000);
        // Si el Worker responde 429 (rate limit) o 401 (sesión vencida), se
        // frena el sondeo en vez de insistir: el 401 ya descartó el token y la
        // UI muestra el login.
        let backoffUntil = 0;

        async function run() {
            if (disposed || runningRef.current) return;
            if (Date.now() < backoffUntil) return;
            if (hasDocument && document.visibilityState === "hidden") return;
            runningRef.current = true;
            try {
                await loadRef.current();
            } catch (error) {
                const status = Number(error?.status);
                if (status === 429 || status === 401) {
                    backoffUntil = Date.now() + Math.min(30000, pollMs * 5);
                }
            }
            finally {
                runningRef.current = false;
            }
        }

        const unsubscribe = subscribeStorageChanges(() => { void run(); });
        const timer = setInterval(() => { void run(); }, pollMs);
        const onVisible = () => {
            if (!hasDocument || document.visibilityState === "visible") void run();
        };

        if (hasDocument) document.addEventListener("visibilitychange", onVisible);
        if (hasWindow) window.addEventListener("focus", onVisible);
        if (immediate) void run();

        return () => {
            disposed = true;
            clearInterval(timer);
            unsubscribe();
            if (hasDocument) document.removeEventListener("visibilitychange", onVisible);
            if (hasWindow) window.removeEventListener("focus", onVisible);
        };
    }, [enabled, intervalMs, immediate]);
}
