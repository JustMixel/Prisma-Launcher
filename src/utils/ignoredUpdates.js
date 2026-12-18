import { CREATOR_API, fetchJson, jsonOptions } from "./creatorApi.js";

// «Ignorar actualización» (§4.2 de small_notes): la preferencia vive en el
// backend por usuario, mod y versión ignorada. La clave del mod incluye su
// reino de origen (baseUrl#modId) para no mezclar mods homónimos de reinos
// distintos. Si el mod es del reino conectado, se usa la base actual.

export function ignoredUpdateKey(modKey, version) {
    return `${modKey}@${version}`;
}

export function updateIdentity(update) {
    return String(update?.version || update?.name || "").trim();
}

export async function fetchIgnoredUpdates() {
    const rows = await fetchJson(`${CREATOR_API}/library/ignored-updates`);
    return new Set((Array.isArray(rows) ? rows : [])
        .map((row) => ignoredUpdateKey(row.modKey, row.version)));
}

export async function ignoreUpdate(modKey, version) {
    await fetchJson(`${CREATOR_API}/library/ignored-updates`, jsonOptions("POST", { modKey, version }));
}

export async function unignoreUpdate(modKey, version) {
    await fetchJson(`${CREATOR_API}/library/ignored-updates`, jsonOptions("DELETE", { modKey, version }));
}
