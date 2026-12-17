import { getAvailableUpdate } from "./update.js";
import { parseConnectionString } from "./serverConnection.js";

// Procedencia de mods entre reinos (small_notes, sección Library).
//
// Cada mod descargado guarda en su manifiesto `origin`: el reino desde
// el que se descargó (base URL + id visible + nombre), el id original
// del mod en ese servidor y la versión instalada. Así Library puede
// seguir detectando actualizaciones aunque el usuario esté conectado a
// otro reino, sin confundir mods con el mismo id de servidores distintos.
//
// Estados de actualización:
// - "up-to-date"          el origen no tiene nada más nuevo (o no hay update)
// - "update-current"      hay update en el reino conectado ahora
// - "update-other-server" hay update, pero hay que volver al origen
// - "origin-offline"      el origen está registrado pero no responde:
//                         sin badge (no es "actualizado", es desconocido)
// - "origin-removed"      el origen ya no está en las conexiones guardadas:
//                         sin badge, conservando la procedencia
// - "unknown"             el origen todavía no fue consultado

export const UPDATE_STATE_UP_TO_DATE = "up-to-date";
export const UPDATE_STATE_CURRENT = "update-current";
export const UPDATE_STATE_OTHER_SERVER = "update-other-server";
export const UPDATE_STATE_ORIGIN_OFFLINE = "origin-offline";
export const UPDATE_STATE_ORIGIN_REMOVED = "origin-removed";
export const UPDATE_STATE_UNKNOWN = "unknown";

function cleanText(value, maxLength) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text ? text.slice(0, maxLength) : "";
}

export function sanitizeOrigin(raw) {
    if (!raw || typeof raw !== "object") {
        return null;
    }
    const baseUrl = parseConnectionString(raw.baseUrl);
    const modId = cleanText(raw.modId, 80);
    if (!baseUrl || !modId) {
        return null;
    }
    return {
        serverId: cleanText(raw.serverId, 80) || baseUrl,
        baseUrl,
        serverName: cleanText(raw.serverName, 80) || baseUrl,
        modId,
        installedVersion: cleanText(raw.installedVersion, 40)
    };
}

export function originOf(item) {
    return sanitizeOrigin(item?.origin);
}

// Procedencia que se estampa al descargar un mod desde la Store del
// reino activo (también al actualizarlo desde ese mismo reino).
export function buildModOrigin(mod, server, installedVersion) {
    const baseUrl = parseConnectionString(server?.baseUrl);
    const modId = cleanText(mod?.ID ?? mod?.id, 80);
    if (!baseUrl || !modId) {
        return null;
    }
    return sanitizeOrigin({
        serverId: server?.id,
        baseUrl,
        serverName: server?.name,
        modId,
        installedVersion: installedVersion ?? mod?.m_version ?? mod?.version ?? ""
    });
}

export function originKey(origin) {
    const clean = sanitizeOrigin(origin);
    return clean ? `${clean.baseUrl}#${clean.modId}` : "";
}

// Resuelve el estado de actualización de un item de Library.
// - currentUpdate: m_update del catálogo del reino conectado para el id
//   original del mod (lo busca el caller contra su servidor).
// - originUpdates: Map originKey -> m_update traído del reino de origen.
// - originStatuses: Map baseUrl -> "online" | "offline".
// - registeredBaseUrls: bases de las conexiones guardadas (incluye la oficial).
export function resolveUpdateState({ item, currentBaseUrl, registeredBaseUrls = [], currentUpdate = null, originUpdates = new Map(), originStatuses = new Map() }) {
    const origin = originOf(item);
    const installedVersion = item?.version || origin?.installedVersion || "";
    const current = parseConnectionString(currentBaseUrl);

    if (!origin || (current && origin.baseUrl === current)) {
        const available = getAvailableUpdate(currentUpdate, installedVersion);
        return available
            ? { state: UPDATE_STATE_CURRENT, update: available, origin }
            : { state: UPDATE_STATE_UP_TO_DATE, update: null, origin };
    }

    if (!registeredBaseUrls.map((base) => parseConnectionString(base)).includes(origin.baseUrl)) {
        return { state: UPDATE_STATE_ORIGIN_REMOVED, update: null, origin };
    }

    const status = originStatuses.get(origin.baseUrl);
    if (!status) {
        return { state: UPDATE_STATE_UNKNOWN, update: null, origin };
    }
    if (status !== "online") {
        return { state: UPDATE_STATE_ORIGIN_OFFLINE, update: null, origin };
    }

    const available = getAvailableUpdate(originUpdates.get(originKey(origin)), installedVersion);
    return available
        ? { state: UPDATE_STATE_OTHER_SERVER, update: available, origin }
        : { state: UPDATE_STATE_UP_TO_DATE, update: null, origin };
}

// Consulta el catálogo de cada reino de origen distinto al conectado y
// devuelve { updates, statuses }. Un reino que no responde queda
// "offline" (nunca se inventa una versión nueva desde otro servidor).
export async function fetchOriginUpdates(items, { currentBaseUrl, fetchImpl = fetch } = {}) {
    const current = parseConnectionString(currentBaseUrl);
    const wanted = new Map();
    for (const item of items || []) {
        const origin = originOf(item);
        if (!origin || origin.baseUrl === current) {
            continue;
        }
        if (!wanted.has(origin.baseUrl)) {
            wanted.set(origin.baseUrl, new Set());
        }
        wanted.get(origin.baseUrl).add(origin.modId);
    }

    const updates = new Map();
    const statuses = new Map();
    await Promise.all([...wanted.entries()].map(async ([baseUrl, modIds]) => {
        try {
            const response = await fetchImpl(`${baseUrl}/api/mods`);
            if (!response.ok) {
                throw new Error(`http_${response.status}`);
            }
            const data = await response.json();
            statuses.set(baseUrl, "online");
            if (Array.isArray(data)) {
                for (const mod of data) {
                    const modId = cleanText(mod?.ID ?? mod?.id, 80);
                    if (mod?.m_update && modIds.has(modId)) {
                        updates.set(`${baseUrl}#${modId}`, mod.m_update);
                    }
                }
            }
        } catch {
            statuses.set(baseUrl, "offline");
        }
    }));
    return { updates, statuses };
}
