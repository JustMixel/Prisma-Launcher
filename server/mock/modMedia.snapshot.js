import { media } from "./catalog.mock-source.js";

// Publicaciones multimedia por mod. El estado no se guarda: una publicación
// programada pasa a pública sola cuando llega su fecha, así la pestaña Media
// no necesita ningún proceso que la "libere".

const publications = new Map(); // modId (string) -> publicación[]
const applied = new Set(); // `${modId}:${publicationId}` ya volcadas al catálogo

function parseDate(value)
{
    const time = new Date(value ?? "").getTime();
    return Number.isFinite(time) ? time : null;
}

function cleanText(value, limit)
{
    return String(value ?? "").trim().slice(0, limit);
}

function normalizeItem(item, modId, index)
{
    const kind = item?.kind === "video" ? "video" : "image";
    const url = cleanText(item?.url, 16000000);
    if (!url) {
        return null;
    }

    const order = Number.isFinite(Number(item?.order)) ? Number(item.order) : index;
    const base = { id: cleanText(item?.id, 40) || `${modId}-${kind}-${order}`, order };

    if (kind === "video") {
        return {
            ...base,
            kind,
            entry: {
                id: `${modId}${order}${base.id}`.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || `v-${order}`,
                mod_id: Number(modId),
                title: cleanText(item?.title, 120) || "Video",
                provider: cleanText(item?.provider, 24) || "youtube",
                url,
                thumbnail: cleanText(item?.thumb, 16000000) || ""
            }
        };
    }

    return {
        ...base,
        kind,
        entry: {
            id: `${modId}${order}${base.id}`.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || `i-${order}`,
            mod_id: Number(modId),
            url,
            width: Number(item?.width) || 1280,
            height: Number(item?.height) || 720,
            caption: cleanText(item?.caption || item?.title, 200)
        }
    };
}

export function normalizePublication(modId, input = {}, fallbackId = `pub-${Date.now()}`)
{
    const items = Array.isArray(input.items)
        ? input.items
            .map((item, index) => normalizeItem(item, modId, index))
            .filter(Boolean)
            .sort((left, right) => left.order - right.order)
        : [];

    const releaseAt = parseDate(input.releaseAt);

    return {
        id: cleanText(input.id, 48).replace(/[^a-zA-Z0-9_-]/g, "") || fallbackId,
        modId: String(modId),
        title: cleanText(input.title, 120),
        items,
        releaseAt: releaseAt === null ? "" : new Date(releaseAt).toISOString(),
        showDates: input.showDates !== false,
        createdAt: parseDate(input.createdAt) !== null
            ? String(input.createdAt)
            : new Date().toISOString()
    };
}

export function statusOf(publication, now = Date.now())
{
    const release = parseDate(publication?.releaseAt);
    if (release === null) {
        return publication?.items?.length ? "published" : "draft";
    }
    return release <= now ? "published" : "scheduled";
}

export function listPublications(modId, now = Date.now())
{
    return (publications.get(String(modId)) || []).map((publication) => ({
        ...publication,
        status: statusOf(publication, now),
        items: publication.items.map((item) => ({ ...item }))
    }));
}

export function addPublication(modId, input)
{
    const key = String(modId);
    const publication = normalizePublication(key, input);
    const list = publications.get(key) || [];
    list.push(publication);
    publications.set(key, list);
    applyToCatalog(key);
    return publication;
}

export function removePublication(modId, publicationId)
{
    const key = String(modId);
    const list = publications.get(key) || [];
    const next = list.filter((publication) => String(publication.id) !== String(publicationId));
    if (next.length === list.length) {
        return false;
    }
    publications.set(key, next);
    applied.delete(`${key}:${publicationId}`);
    rebuildCatalog(key);
    return true;
}

// Aviso público para la pestaña Media: sólo publicaciones programadas con
// fechas visibles. Si el autor las ocultó, no se expone ninguna.
export function scheduleFor(modId, now = Date.now())
{
    const pending = listPublications(modId, now)
        .filter((publication) => publication.status === "scheduled" && publication.showDates);

    if (pending.length === 0) {
        return { pending: 0, releaseAt: null, showDates: false };
    }

    const times = pending
        .map((publication) => parseDate(publication.releaseAt))
        .filter((time) => time !== null);

    return {
        pending: pending.length,
        releaseAt: new Date(Math.min(...times)).toISOString(),
        showDates: true
    };
}

// Vuelca al catálogo las publicaciones ya liberadas. Los items se insertan en
// el orden elegido; los ya aplicados no se duplican.
export function applyToCatalog(modId, now = Date.now())
{
    const key = String(modId);
    const bucket = media[Number(modId)];
    if (!bucket) {
        return;
    }

    listPublications(key, now)
        .filter((publication) => publication.status === "published")
        .forEach((publication) => {
            const marker = `${key}:${publication.id}`;
            if (applied.has(marker)) {
                return;
            }
            applied.add(marker);

            publication.items.forEach((item) => {
                const target = item.kind === "video" ? bucket.videos : bucket.screenshots;
                if (target.some((entry) => entry.url === item.entry.url)) {
                    return;
                }
                target.push(item.entry);
            });
        });
}

// Borra del catálogo lo aportado por este mod y vuelve a aplicar lo que sigue
// publicado. Se apoya en que los ids generados empiezan con el id del mod.
function rebuildCatalog(modId)
{
    const key = String(modId);
    const bucket = media[Number(modId)];
    if (!bucket) {
        return;
    }

    bucket.screenshots = bucket.screenshots.filter((entry) => !String(entry.id).startsWith(key));
    bucket.videos = bucket.videos.filter((entry) => !String(entry.id).startsWith(key));

    [...applied].forEach((marker) => {
        if (marker.startsWith(`${key}:`)) {
            applied.delete(marker);
        }
    });

    applyToCatalog(key);
}

export function resetPublications()
{
    publications.clear();
    applied.clear();
}
