// Detección del rate limit de Auth0 que el agente reporta dentro del error
// del item: "...; rate-limited-until=2026-12-03T23:05:27.581Z".
// La UI del Worker lo muestra como una barra roja arriba del tab.

import { isProxyPoolExhausted } from "./provisionErrors.js";

export const RATE_LIMIT_UNTIL = /rate-limited-until=([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z)/i;
export const RATE_LIMIT_MESSAGE = /too many signups from the same ip/i;
// El agente distingue si la hora salió de un header de Auth0 (dato del
// proveedor) o de su ventana local de reintento (cota, no fecha oficial).
export const RATE_LIMIT_SOURCE = /rate-limit-source=(header|cooldown)/i;
const RATE_LIMIT_LEGACY = /sin salidas sanas/i;
const LEGACY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Toma el error más reciente con señal de rate limit. `kind`:
 * - exact: el agente reportó el deadline.
 * - message: el texto nombra el límite pero no hay fecha.
 * - legacy: "sin salidas sanas" de versiones anteriores del agente.
 * `source`: header | cooldown | unknown (marcador antiguo sin fuente).
 */
export function detectSignupRateLimit(items = [], nowMs = Date.now()) {
    let found = null;
    for (const item of items || []) {
        const message = String(item?.error || "");
        if (!message) continue;
        const marker = message.match(RATE_LIMIT_UNTIL);
        const sourceHit = message.match(RATE_LIMIT_SOURCE);
        const literal = RATE_LIMIT_MESSAGE.test(message);
        // "sin salidas sanas para el registro" es el aborto del pool, no un
        // rate limit: se muestra como corrida detenida, no como espera de Auth0.
        const legacy = RATE_LIMIT_LEGACY.test(message) && !isProxyPoolExhausted(message);
        if (!marker && !literal && !legacy) continue;
        const markerUntil = marker ? Date.parse(marker[1]) : NaN;
        const nextRun = Date.parse(item?.nextRunAt || "");
        const until = Math.max(
            Number.isFinite(markerUntil) ? markerUntil : 0,
            Number.isFinite(nextRun) ? nextRun : 0
        );
        const expired = until > 0 && until <= nowMs;
        // Un deadline vencido del marcador ya no aplica. El legacy sin fecha
        // sigue mostrándose mientras el item sea accionable y no sea viejo.
        if ((marker || literal) && expired) continue;
        if (!marker && !literal &&
            (!["pending", "running"].includes(String(item?.status || "")) ||
                nowMs - (Date.parse(item?.updatedAt || "") || 0) > LEGACY_MAX_AGE_MS)) continue;
        const updated = Date.parse(item?.updatedAt || "") || 0;
        if (found && updated < found.updated) continue;
        found = {
            message,
            kind: marker ? "exact" : literal ? "message" : "legacy",
            source: marker ? String(sourceHit?.[1] || "unknown").toLowerCase() : "unknown",
            until: expired ? 0 : until,
            updated,
            poolIndex: Number(item?.poolIndex) || null,
            bucket: item?.bucket || null
        };
    }
    return found;
}

export function formatRateLimitRemaining(untilMs, nowMs = Date.now()) {
    const until = Number(untilMs);
    if (!Number.isFinite(until) || until <= nowMs) return "";
    const total = Math.ceil((until - nowMs) / 1000);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const parts = [];
    if (hours) parts.push(`${hours} h`);
    if (minutes) parts.push(`${minutes} min`);
    if (!hours && seconds) parts.push(`${seconds} s`);
    return parts.join(" ") || "0 s";
}

export function formatRateLimitDate(untilMs, language) {
    const until = Number(untilMs);
    if (!Number.isFinite(until)) return "";
    return new Date(until).toLocaleString(language || undefined, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    });
}
