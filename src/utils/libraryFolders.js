// Utilidad de carpetas de la biblioteca del launcher. Las carpetas son
// escritorio: se guardan en localStorage bajo LIBRARY_FOLDERS_KEY y cada
// mod puede pertenecer a una carpeta mediante su id.

export const LIBRARY_FOLDERS_KEY = "prisma-library-folders";
export const MAX_FOLDER_NAME = 60;
export const MAX_FOLDERS = 50;
const FOLDER_ID_PREFIX = "fld-";
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

// Paleta del diseño predeterminado: el usuario puede recolorear una carpeta
// sin portada propia usando estos tonos.
export const FOLDER_COLOR_PRESETS = [
    "#d9cd00",
    "#e07878",
    "#a8d08a",
    "#7aa7d8",
    "#c78ad0",
    "#e0a458",
    "#8a8a8a"
];

export function isValidFolderColor(value)
{
    return typeof value === "string" && HEX_COLOR.test(value);
}

export function normalizeFolderName(value)
{
    if (typeof value !== "string") {
        return "";
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_FOLDER_NAME) {
        return "";
    }
    return trimmed;
}

export function isValidFolderName(value)
{
    return normalizeFolderName(value) !== "";
}

function hslToHex(hue, saturation, lightness)
{
    const s = saturation / 100;
    const l = lightness / 100;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0;
    let g = 0;
    let b = 0;
    if (hue < 60) {
        r = c; g = x;
    } else if (hue < 120) {
        r = x; g = c;
    } else if (hue < 180) {
        g = c; b = x;
    } else if (hue < 240) {
        g = x; b = c;
    } else if (hue < 300) {
        r = x; b = c;
    } else {
        r = c; b = x;
    }
    function channel(value)
    {
        const hex = Math.round((value + m) * 255).toString(16);
        return hex.length === 1 ? `0${hex}` : hex;
    }
    return `#${channel(r)}${channel(g)}${channel(b)}`;
}

export function folderColorFor(name)
{
    const text = String(name || "");
    let hash = 5381;
    for (let i = 0; i < text.length; i++) {
        hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
    }
    const hue = Math.abs(hash) % 360;
    return hslToHex(hue, 65, 45);
}

export function makeFolderId(existing)
{
    const ids = (existing || []).map((folder) => String((folder && folder.id) || ""));
    let max = 0;
    ids.forEach((id) => {
        const match = /^fld-(\d+)$/.exec(id);
        if (match) {
            max = Math.max(max, parseInt(match[1], 10));
        }
    });
    return `${FOLDER_ID_PREFIX}${max + 1}`;
}

export function createFolder(name, existing, parentId = null)
{
    const trimmed = normalizeFolderName(name);
    if (!trimmed) {
        return null;
    }
    const id = makeFolderId(existing || []);
    const parent = typeof parentId === "string" && parentId.length > 0 ? parentId : null;
    return { id, name: trimmed, color: folderColorFor(trimmed), icon: null, parentId: parent };
}

export function normalizeFolder(raw)
{
    if (!raw || typeof raw !== "object") {
        return null;
    }
    const name = normalizeFolderName(raw.name);
    if (!name) {
        return null;
    }
    const id = String(raw.id || "").trim();
    if (!id) {
        return null;
    }
    // El color personalizado se conserva solo si es un hex válido; si no,
    // se mantiene la apariencia predeterminada derivada del nombre.
    const color = isValidFolderColor(raw.color) ? raw.color.toLowerCase() : folderColorFor(name);
    const icon = typeof raw.icon === "string" && raw.icon.length > 0 ? raw.icon : null;
    const rawParent = typeof raw.parentId === "string" ? raw.parentId.trim() : "";
    const parentId = rawParent.length > 0 && rawParent !== id ? rawParent : null;
    return { id, name, color, icon, parentId };
}

// Un parentId solo es válido si la carpeta padre existe y la cadena no forma
// un ciclo. Lo que no se puede resolver vuelve a la raíz del escritorio.
function repairFolderParents(folders)
{
    const byId = new Map(folders.map((folder) => [String(folder.id), folder]));
    return folders.map((folder) => {
        let parentId = folder.parentId ? String(folder.parentId) : null;
        if (parentId && !byId.has(parentId)) {
            parentId = null;
        }
        if (parentId) {
            const seen = new Set([String(folder.id)]);
            let cursor = parentId;
            while (cursor) {
                if (seen.has(cursor)) {
                    parentId = null;
                    break;
                }
                seen.add(cursor);
                const node = byId.get(cursor);
                cursor = node && node.parentId ? String(node.parentId) : null;
            }
        }
        return parentId === (folder.parentId || null) ? folder : { ...folder, parentId };
    });
}

export function normalizeFolders(rawList)
{
    if (!Array.isArray(rawList)) {
        return [];
    }
    const seen = new Set();
    const result = [];
    for (const entry of rawList) {
        const folder = normalizeFolder(entry);
        if (!folder || seen.has(folder.id)) {
            continue;
        }
        seen.add(folder.id);
        result.push(folder);
    }
    return repairFolderParents(result.slice(0, MAX_FOLDERS));
}

export function normalizeModFolders(raw)
{
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return {};
    }
    const result = {};
    Object.entries(raw).forEach(([modId, folderId]) => {
        if (typeof folderId === "string" && folderId.length > 0) {
            result[String(modId)] = folderId;
        }
    });
    return result;
}

function normalizeKeyList(raw)
{
    if (!Array.isArray(raw)) {
        return [];
    }
    const seen = new Set();
    const result = [];
    for (const value of raw) {
        if (typeof value !== "string" || value.length === 0 || seen.has(value)) {
            continue;
        }
        seen.add(value);
        result.push(value);
    }
    return result;
}

export function normalizeFolderOrders(raw)
{
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return {};
    }
    const result = {};
    Object.entries(raw).forEach(([folderId, list]) => {
        if (typeof folderId === "string" && folderId.length > 0) {
            result[String(folderId)] = normalizeKeyList(list);
        }
    });
    return result;
}

export function parseStoredLibraryFolders(raw)
{
    let data = null;
    if (typeof raw === "string") {
        try {
            data = JSON.parse(raw);
        } catch {
            data = null;
        }
    } else if (raw && typeof raw === "object") {
        data = raw;
    }
    if (!data || typeof data !== "object") {
        return { folders: [], modFolders: {}, order: [], folderOrders: {} };
    }
    return {
        folders: normalizeFolders(data.folders),
        modFolders: normalizeModFolders(data.modFolders),
        order: normalizeKeyList(data.order),
        folderOrders: normalizeFolderOrders(data.folderOrders)
    };
}

export function serializeLibraryFolders(state)
{
    const source = state || {};
    return JSON.stringify({
        folders: source.folders || [],
        modFolders: source.modFolders || {},
        order: normalizeKeyList(source.order),
        folderOrders: normalizeFolderOrders(source.folderOrders)
    });
}

export function folderById(folders, id)
{
    const target = String(id);
    return (folders || []).find((folder) => String(folder.id) === target) || null;
}

export function setModFolder(modFolders, modId, folderId)
{
    const next = { ...(modFolders || {}) };
    if (!folderId || String(folderId).length === 0) {
        delete next[String(modId)];
    } else {
        next[String(modId)] = String(folderId);
    }
    return next;
}

export function removeModFolder(modFolders, modId)
{
    const next = { ...(modFolders || {}) };
    delete next[String(modId)];
    return next;
}

export function removeFolderFromState(folders, modFolders, folderId)
{
    const target = String(folderId);
    const nextFolders = (folders || []).filter((folder) => String(folder.id) !== target);
    const nextModFolders = {};
    Object.entries(modFolders || {}).forEach(([modId, folderIdValue]) => {
        if (String(folderIdValue) !== target) {
            nextModFolders[String(modId)] = folderIdValue;
        }
    });
    return { folders: nextFolders, modFolders: nextModFolders };
}

// Devuelve la carpeta y todas sus descendientes (nietas incluidas).
export function collectFolderSubtree(folders, folderId)
{
    const ids = new Set([String(folderId)]);
    let changed = true;
    while (changed) {
        changed = false;
        (folders || []).forEach((folder) => {
            const parent = folder.parentId ? String(folder.parentId) : null;
            const id = String(folder.id);
            if (parent && ids.has(parent) && !ids.has(id)) {
                ids.add(id);
                changed = true;
            }
        });
    }
    return ids;
}

// Hijas directas de una carpeta; parentId null es la raíz del escritorio.
export function folderChildren(folders, parentId)
{
    const parent = parentId ? String(parentId) : null;
    return (folders || []).filter((folder) => (
        (folder.parentId ? String(folder.parentId) : null) === parent
    ));
}

// Mueve una carpeta bajo otro padre. Rechaza ciclos (mover a sí misma o a
// una descendiente) devolviendo la lista intacta.
export function moveFolderToParent(folders, folderId, parentId)
{
    const target = String(folderId);
    const parent = parentId ? String(parentId) : null;
    if (parent === target) {
        return folders || [];
    }
    if (parent && collectFolderSubtree(folders, target).has(parent)) {
        return folders || [];
    }
    return (folders || []).map((folder) => (
        String(folder.id) === target ? normalizeFolder({ ...folder, parentId: parent }) : folder
    )).filter(Boolean);
}

// Mods que viven dentro de una carpeta o de cualquiera de sus subcarpetas.
export function modsInFolderSubtree(folders, modFolders, folderId)
{
    const doomed = collectFolderSubtree(folders, folderId);
    return Object.keys(modFolders || {}).filter((modId) => (
        doomed.has(String(modFolders[modId]))
    ));
}

// Elimina una carpeta con todo su subárbol. Los mods que contenía salen del
// escritorio junto con la carpeta (mismo efecto que «Eliminar mod») y se
// limpian sus claves de orden.
export function deleteFolderFromState(state, folderId)
{
    const source = state || {};
    const doomed = collectFolderSubtree(source.folders, folderId);
    const removedMods = new Set(modsInFolderSubtree(source.folders, source.modFolders, folderId));

    const folders = (source.folders || []).filter((item) => !doomed.has(String(item.id)));

    const cleanList = (list) => (list || []).filter((entry) => {
        if (typeof entry !== "string") {
            return false;
        }
        if (entry.startsWith("folder:")) {
            return !doomed.has(entry.slice("folder:".length));
        }
        if (entry.startsWith("mod:")) {
            return !removedMods.has(entry.slice("mod:".length));
        }
        return true;
    });

    const folderOrders = {};
    Object.entries(source.folderOrders || {}).forEach(([key, list]) => {
        if (!doomed.has(String(key))) {
            folderOrders[String(key)] = cleanList(list);
        }
    });

    const order = cleanList(source.order);

    const modFolders = {};
    Object.entries(source.modFolders || {}).forEach(([modId, folderIdValue]) => {
        if (!removedMods.has(String(modId))) {
            modFolders[String(modId)] = folderIdValue;
        }
    });

    return { ...source, folders, modFolders, order, folderOrders, removedMods: Array.from(removedMods) };
}

function replaceFolder(folders, folderId, patch)
{
    const target = String(folderId);
    return (folders || [])
        .map((folder) => (String(folder.id) === target ? normalizeFolder({ ...folder, ...patch }) : folder))
        .filter(Boolean);
}

export function setFolderColor(folders, folderId, color)
{
    return replaceFolder(folders, folderId, { color });
}

export function setFolderIcon(folders, folderId, icon)
{
    return replaceFolder(folders, folderId, { icon });
}

// Vuelve a la apariencia predeterminada: color derivado del nombre y sin
// portada propia.
export function resetFolderAppearance(folders, folderId)
{
    return replaceFolder(folders, folderId, { color: undefined, icon: null });
}
