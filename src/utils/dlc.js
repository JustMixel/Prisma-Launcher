// Modelo puro de DLCs (contenido descargable independiente de las versiones).
// Un DLC no incrementa la versión del mod principal ni comparte identidad con
// él: tiene su propia portada, multimedia, fecha y sistema de reseñas.

export const DLC_PLACEMENTS = ["own", "mod", "both"];

export const DLC_PLACEMENT_LABELS = {
    own: "Sólo en la vista del DLC",
    mod: "Sólo en la pestaña Media del mod",
    both: "En ambas vistas"
};

export const DLC_SORTS = ["recent", "highest", "lowest"];

const MAX_ITEMS = 40;

function cleanText(value, limit) {
    return String(value ?? "").trim().slice(0, limit);
}

function cleanId(value, fallback) {
    const text = String(value ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    return text || fallback;
}

function parseDate(value) {
    const time = new Date(value ?? "").getTime();
    return Number.isFinite(time) ? time : null;
}

export function normalizeDlcItem(input = {}, fallbackId = `item-${Date.now()}`) {
    const kind = input.kind === "video" ? "video" : "image";
    const url = cleanText(input.url, 16000000);
    return {
        id: cleanId(input.id, fallbackId),
        kind,
        url,
        thumb: cleanText(input.thumb, 16000000) || url,
        title: cleanText(input.title, 120),
        caption: cleanText(input.caption, 200),
        provider: kind === "video" ? cleanText(input.provider, 24) || "youtube" : ""
    };
}

export function normalizeDlc(input = {}, fallbackId = `dlc-${Date.now()}`) {
    const placement = DLC_PLACEMENTS.includes(input.placement) ? input.placement : "own";
    const items = Array.isArray(input.items)
        ? input.items
            .map((item, index) => normalizeDlcItem(item, `item-${index}`))
            .filter((item) => item.url)
            .slice(0, MAX_ITEMS)
        : [];

    return {
        id: cleanId(input.id, fallbackId),
        modId: cleanText(input.modId, 40),
        title: cleanText(input.title, 120),
        description: String(input.description ?? "").slice(0, 2000),
        cover: cleanText(input.cover, 16000000),
        items,
        placement,
        origin: input.origin === "update" ? "update" : "initial",
        downloadPath: cleanText(input.downloadPath || input.download_url || "", 2048),
        downloadFileName: cleanText(input.downloadFileName || "", 255),
        downloadChecksum: cleanText(input.downloadChecksum || input.checksum || "", 128),
        downloadFileSize: Number(input.downloadFileSize || input.fileSize || 0) || null,
        releaseAt: parseDate(input.releaseAt) !== null ? String(input.releaseAt) : "",
        showDates: input.showDates !== false,
        ratingAverage: Number(input.ratingAverage ?? input.rating?.average) || 0,
        ratingCount: Number(input.ratingCount ?? input.rating?.count) || 0,
        createdAt: parseDate(input.createdAt) !== null ? String(input.createdAt) : "",
        updatedAt: parseDate(input.updatedAt) !== null ? String(input.updatedAt) : ""
    };
}

// Estado derivado de la fecha, igual que las publicaciones multimedia.
export function resolveDlcStatus(dlc, now = Date.now()) {
    const release = parseDate(dlc?.releaseAt);
    if (release === null) {
        return dlc?.id ? "published" : "draft";
    }
    return release <= now ? "published" : "scheduled";
}

// Lo que ve la Store: publicados primero (más recientes) y después los
// programados por salir (más próximos primero), para que el badge de
// release time pueda mostrarse en su card.
export function storeVisibleDlcs(dlcs, now = Date.now()) {
    const list = (Array.isArray(dlcs) ? dlcs : [])
        .map((entry) => normalizeDlc(entry, entry?.id))
        .filter((dlc) => resolveDlcStatus(dlc, now) !== "draft");
    const published = list
        .filter((dlc) => resolveDlcStatus(dlc, now) === "published")
        .sort((left, right) => (parseDate(right.releaseAt) ?? 0) - (parseDate(left.releaseAt) ?? 0));
    const scheduled = list
        .filter((dlc) => resolveDlcStatus(dlc, now) === "scheduled")
        .sort((left, right) => (parseDate(left.releaseAt) ?? 0) - (parseDate(right.releaseAt) ?? 0));
    return [...published, ...scheduled];
}

// Items del DLC según la superficie: "own" = vista individual, "mod" =
// pestaña Media del mod principal. "both" aparece en las dos sin duplicar
// archivos: son las mismas referencias.
export function dlcItemsForSurface(dlc, surface) {
    const normalized = normalizeDlc(dlc, dlc?.id);
    if (surface === "own") {
        return normalized.placement === "mod" ? [] : normalized.items;
    }
    if (surface === "mod") {
        return normalized.placement === "own" ? [] : normalized.items;
    }
    return [];
}

// Origen del DLC: "initial" si se publicó junto al mod (Nuevo Mod) o
// "update" si se incorporó después vía Actualizar Mod. Sólo los segundos
// llevan indicadores de contenido nuevo en la Store.
export function isUpdateOriginDlc(dlc) {
    return dlc?.origin === "update";
}

function asIdSet(ids) {
    if (ids instanceof Set) {
        return ids;
    }
    return new Set((Array.isArray(ids) ? ids : []).map((id) => String(id)));
}

// Resaltado individual: DLC de actualización todavía no abierto.
export function isNewUnseenDlc(dlc, seenIds) {
    return isUpdateOriginDlc(dlc) && !asIdSet(seenIds).has(String(dlc?.id || ""));
}

// Indicador de la pestaña: hay DLCs de actualización que aún no estaban
// cuando el usuario visitó la pestaña por última vez.
export function hasUnseenTabUpdates(dlcs, tabSeenIds) {
    const seen = asIdSet(tabSeenIds);
    return (Array.isArray(dlcs) ? dlcs : []).some((dlc) => isUpdateOriginDlc(dlc) && !seen.has(String(dlc.id)));
}

function cleanIdList(value) {
    return (Array.isArray(value) ? value : [])
        .map((id) => String(id).trim().slice(0, 64))
        .filter(Boolean)
        .filter((id, index, all) => all.indexOf(id) === index);
}

// Estado persistido de vistos: `seen` (ids de DLC abiertos) y `tabSeen`
// (modId -> ids de DLC que ya existían la última vez que se visitó la pestaña).
export function parseDlcSeen(raw) {
    let parsed = {};
    try {
        parsed = JSON.parse(raw || "{}");
    } catch {
        parsed = {};
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { seen: [], tabSeen: {} };
    }
    const tabSeen = {};
    if (parsed.tabSeen && typeof parsed.tabSeen === "object" && !Array.isArray(parsed.tabSeen)) {
        Object.entries(parsed.tabSeen).forEach(([modId, ids]) => {
            const clean = cleanIdList(ids);
            if (clean.length > 0) {
                tabSeen[String(modId)] = clean;
            }
        });
    }
    return { seen: cleanIdList(parsed.seen), tabSeen };
}

export function serializeDlcSeen(state) {
    return JSON.stringify(parseDlcSeen(JSON.stringify(state || {})));
}

export function dlcWithRating(dlc, summary) {
    const normalized = normalizeDlc(dlc, dlc?.id);
    return {
        ...normalized,
        ratingAverage: Number(summary?.average) || 0,
        ratingCount: Number(summary?.count) || 0
    };
}

// Orden de reseñas del DLC: recientes, más altas o más bajas.
export function sortDlcReviews(reviews, sort = "recent") {
    const list = Array.isArray(reviews) ? [...reviews] : [];
    if (sort === "highest") {
        return list.sort((left, right) => (Number(right.rating) || 0) - (Number(left.rating) || 0));
    }
    if (sort === "lowest") {
        return list.sort((left, right) => (Number(left.rating) || 0) - (Number(right.rating) || 0));
    }
    return list.sort((left, right) =>
        String(right.createdAt || "").localeCompare(String(left.createdAt || "")));
}
