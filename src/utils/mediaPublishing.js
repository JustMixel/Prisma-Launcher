// Publicaciones multimedia independientes de las actualizaciones de versión.
// Un modelo declarativo: ids saneados, items acotados, orden relativo resuelto
// contra la secuencia actual y estado derivado de la fecha, nunca persistido.

export const MEDIA_KINDS = ["image", "video"];

export const MEDIA_POSITION_MODES = ["start", "end", "before", "after"];

export const MEDIA_DEFAULT_NOTICE = "Nuevas imágenes y videos estarán disponibles en {time}";

const MAX_ITEMS = 40;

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

export function createMediaItem(input = {}, fallbackId = `item-${Date.now()}`)
{
    const kind = MEDIA_KINDS.includes(input.kind) ? input.kind : "image";
    const url = cleanText(input.url, 16000000);
    const thumb = cleanText(input.thumb, 16000000);

    return {
        id: cleanId(input.id, fallbackId),
        kind,
        url,
        thumb: thumb || url,
        title: cleanText(input.title, 120),
        caption: cleanText(input.caption, 200)
    };
}

export function createPosition(input = {})
{
    const mode = MEDIA_POSITION_MODES.includes(input.mode) ? input.mode : "end";
    const anchorId = mode === "before" || mode === "after" ? cleanText(input.anchorId, 120) : "";
    return { mode, anchorId };
}

export function createPublication(input = {}, fallbackId = `pub-${Date.now()}`)
{
    const items = Array.isArray(input.items)
        ? input.items
            .map((item, index) => createMediaItem(item, `item-${index}`))
            .filter((item) => item.url)
            .slice(0, MAX_ITEMS)
        : [];

    return {
        id: cleanId(input.id, fallbackId),
        modId: cleanText(input.modId, 40),
        title: cleanText(input.title, 120),
        items,
        position: createPosition(input.position),
        releaseAt: parseDate(input.releaseAt) !== null ? String(input.releaseAt) : "",
        showDates: input.showDates !== false,
        createdAt: parseDate(input.createdAt) !== null ? String(input.createdAt) : ""
    };
}

// Estado derivado: nunca se guarda, así una publicación programada se vuelve
// visible sola cuando llega la fecha.
export function resolvePublicationStatus(publication, now = Date.now())
{
    const release = parseDate(publication?.releaseAt);
    if (release === null) {
        return publication?.items?.length ? "published" : "draft";
    }
    return release <= now ? "published" : "scheduled";
}

export function isPublicationPublic(publication)
{
    return resolvePublicationStatus(publication) !== "draft";
}

export function pendingPublications(publications, now = Date.now())
{
    return (Array.isArray(publications) ? publications : [])
        .map((entry) => createPublication(entry, entry?.id))
        .filter((publication) => resolvePublicationStatus(publication, now) === "scheduled");
}

export function nextReleaseAt(publications, now = Date.now())
{
    const pending = pendingPublications(publications, now)
        .map((publication) => parseDate(publication.releaseAt))
        .filter((time) => time !== null);
    if (pending.length === 0) {
        return null;
    }
    return new Date(Math.min(...pending)).toISOString();
}

// Texto humano del tiempo restante. Se corta en la unidad más alta con valor
// para no escribir "0 días 0 horas 4 minutos".
export function formatTimeLeft(target, now = Date.now())
{
    const release = parseDate(target);
    if (release === null) {
        return "";
    }
    const remaining = release - now;
    if (remaining <= 0) {
        return "";
    }

    const minutes = Math.floor(remaining / 60000);
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    const mins = minutes % 60;

    if (days > 0) {
        return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
    }
    if (hours > 0) {
        return mins > 0 ? `${hours} h ${mins} min` : `${hours} h`;
    }
    if (mins > 0) {
        return `${mins} min`;
    }
    return "menos de un minuto";
}

// Aviso para la pestaña Media. Sólo aparece si hay programadas y el autor
// eligió mostrar las fechas; si las ocultó, no se filtra la fecha.
export function buildMediaNotice(publications, now = Date.now(), template = MEDIA_DEFAULT_NOTICE)
{
    const pending = pendingPublications(publications, now)
        .filter((publication) => publication.showDates);
    if (pending.length === 0) {
        return null;
    }

    const target = nextReleaseAt(pending, now);
    const time = formatTimeLeft(target, now);
    if (!time) {
        return null;
    }

    return {
        releaseAt: target,
        time,
        message: String(template || MEDIA_DEFAULT_NOTICE).replace("{time}", time)
    };
}

// Inserta un item en la secuencia respetando la posición relativa elegida.
// Devuelve una lista nueva: la secuencia de entrada nunca se muta.
export function insertMediaItem(sequence, item, position = {})
{
    const list = Array.isArray(sequence) ? [...sequence] : [];
    const normalized = createPosition(position);
    const key = (entry) => String(entry?.id ?? entry?.url ?? "");

    if (list.length === 0 || normalized.mode === "end") {
        list.push(item);
        return list;
    }
    if (normalized.mode === "start") {
        list.unshift(item);
        return list;
    }

    const index = list.findIndex((entry) => key(entry) === normalized.anchorId);
    if (index === -1) {
        list.push(item);
        return list;
    }
    list.splice(normalized.mode === "before" ? index : index + 1, 0, item);
    return list;
}

export function parsePublicationList(raw)
{
    let parsed = [];
    try {
        parsed = JSON.parse(raw || "[]");
    } catch {
        parsed = [];
    }
    if (!Array.isArray(parsed)) {
        return [];
    }

    const seen = new Set();
    const publications = [];
    parsed.forEach((entry, index) => {
        const publication = createPublication(entry, `pub-${index}`);
        if (seen.has(publication.id)) {
            return;
        }
        seen.add(publication.id);
        publications.push(publication);
    });
    return publications;
}

export function serializePublications(publications)
{
    return JSON.stringify(
        (Array.isArray(publications) ? publications : [])
            .map((publication) => createPublication(publication, publication?.id))
    );
}
