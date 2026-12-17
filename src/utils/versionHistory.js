// Historial de versiones creadas en Actualizar Mod. Modelo puro: ordena de la
// más nueva a la más vieja, detecta duplicados por nombre y por número, marca
// cuáles son editables (la más reciente y las programadas, que todavía no
// salieron) y deriva el estado de publicación.

export const VERSION_STATUSES = ["draft", "scheduled", "published"];

function cleanText(value, limit)
{
    return String(value ?? "").trim().slice(0, limit);
}

function cleanId(value, fallback)
{
    const text = String(value ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    return text || fallback;
}

function parseDate(value)
{
    const time = new Date(value ?? "").getTime();
    return Number.isFinite(time) ? time : null;
}

// Compara números de versión segmento por segmento: 1.10.0 > 1.9.9.
export function compareVersionNumbers(left, right)
{
    const parse = (value) => String(value ?? "")
        .split(/[^0-9]+/)
        .filter(Boolean)
        .map((segment) => Number(segment) || 0);

    const a = parse(left);
    const b = parse(right);
    const length = Math.max(a.length, b.length);

    for (let index = 0; index < length; index += 1) {
        const diff = (a[index] ?? 0) - (b[index] ?? 0);
        if (diff !== 0) {
            return diff > 0 ? 1 : -1;
        }
    }
    return 0;
}

export function normalizeVersionEntry(input = {}, fallbackId = `ver-${Date.now()}`)
{
    return {
        id: cleanId(input.id, fallbackId),
        version: cleanText(input.version, 24),
        name: cleanText(input.name, 80),
        changelog: String(input.changelog ?? ""),
        releaseAt: parseDate(input.releaseAt) !== null ? String(input.releaseAt) : "",
        showCountdown: input.showCountdown !== false,
        createdAt: parseDate(input.createdAt) !== null ? String(input.createdAt) : ""
    };
}

export function resolveVersionStatus(version, now = Date.now())
{
    const release = parseDate(version?.releaseAt);
    if (release === null) {
        return version?.version || version?.name ? "draft" : "draft";
    }
    return release <= now ? "published" : "scheduled";
}

// Más nuevas primero: por fecha de creación y, si empatan, por número de
// versión. La primera entrada es la más reciente.
export function sortVersions(versions)
{
    return (Array.isArray(versions) ? versions : [])
        .map((entry, index) => normalizeVersionEntry(entry, `ver-${index}`))
        .sort((left, right) => {
            const leftCreated = parseDate(left.createdAt) ?? 0;
            const rightCreated = parseDate(right.createdAt) ?? 0;
            if (leftCreated !== rightCreated) {
                return rightCreated - leftCreated;
            }
            return -compareVersionNumbers(left.version, right.version);
        });
}

export function latestVersionId(versions)
{
    const [latest] = sortVersions(versions);
    return latest ? latest.id : null;
}

// Editable sólo si es la más reciente al momento o si está programada (su
// fecha de salida todavía no llegó: el creador tiene tiempo de corregirla).
// El resto queda como ítem de historial, sin acciones.
export function isEditableVersion(versions, versionId, now = Date.now())
{
    const latest = latestVersionId(versions);
    if (latest !== null && String(latest) === String(versionId)) {
        return true;
    }
    const target = (Array.isArray(versions) ? versions : [])
        .map((entry) => normalizeVersionEntry(entry, entry?.id))
        .find((entry) => String(entry.id) === String(versionId));
    return Boolean(target) && resolveVersionStatus(target, now) === "scheduled";
}

// Duplicado por nombre o por número. `ignoreId` permite validar una edición
// sin que la propia entrada cuente como duplicada.
export function isDuplicateVersion(versions, candidate, ignoreId = null)
{
    const name = cleanText(candidate?.name, 80).toLowerCase();
    const number = cleanText(candidate?.version, 24).toLowerCase();

    return (Array.isArray(versions) ? versions : []).some((entry) => {
        if (ignoreId !== null && String(entry?.id) === String(ignoreId)) {
            return false;
        }
        const entryName = cleanText(entry?.name, 80).toLowerCase();
        const entryNumber = cleanText(entry?.version, 24).toLowerCase();
        return (name !== "" && entryName === name) || (number !== "" && entryNumber === number);
    });
}

export function countPendingVersions(versions, now = Date.now())
{
    return (Array.isArray(versions) ? versions : [])
        .filter((entry) => resolveVersionStatus(normalizeVersionEntry(entry), now) === "scheduled")
        .length;
}

// Alimenta el resaltado del icono Actualizar Mod en la lista de PCN.
export function hasPendingUpdate(versions, now = Date.now())
{
    return countPendingVersions(versions, now) > 0;
}

export function versionLabel(version)
{
    const number = cleanText(version?.version, 24);
    const name = cleanText(version?.name, 80);
    if (name && number) {
        return `${name} (${number})`;
    }
    return name || number || "Sin versión";
}
