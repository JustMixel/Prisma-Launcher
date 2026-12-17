// DLCs del catálogo. Contenido descargable independiente de las versiones:
// publicar un DLC nunca toca la versión del mod principal.
//
// El mock vive en memoria y siembra dos DLCs de Syndicate al arrancar. Los
// creados desde PCN se registran acá con el mod destino elegido por el creador,
// igual que las publicaciones multimedia.

const PLACEMENTS = ['own', 'mod', 'both'];
const MAX_ITEMS = 40;

function cleanText(value, limit) {
    return String(value ?? '').trim().slice(0, limit);
}

function cleanId(value, fallback) {
    const text = String(value ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    return text || fallback;
}

function parseDate(value) {
    const time = new Date(value ?? '').getTime();
    return Number.isFinite(time) ? time : null;
}

function normalizeItem(item, index) {
    const kind = item?.kind === 'video' ? 'video' : 'image';
    const url = cleanText(item?.url, 16000000);
    if (!url) {
        return null;
    }
    return {
        id: cleanId(item?.id, `item-${index}`),
        kind,
        url,
        thumb: cleanText(item?.thumb, 16000000) || url,
        title: cleanText(item?.title, 120),
        caption: cleanText(item?.caption, 200),
        provider: kind === 'video' ? cleanText(item?.provider, 24) || 'youtube' : ''
    };
}

export function normalizeDlc(modId, input = {}, fallbackId = `dlc-${Date.now()}`) {
    const items = Array.isArray(input.items)
        ? input.items.map(normalizeItem).filter(Boolean).slice(0, MAX_ITEMS)
        : [];

    return {
        id: cleanId(input.id, fallbackId),
        modId: String(modId),
        title: cleanText(input.title, 120),
        description: String(input.description ?? '').slice(0, 2000),
        cover: cleanText(input.cover, 16000000),
        items,
        placement: PLACEMENTS.includes(input.placement) ? input.placement : 'own',
        origin: input.origin === 'update' ? 'update' : 'initial',
        downloadFileName: cleanText(input.downloadFile?.name || input.downloadFileName, 200),
        downloadPath: cleanText(input.downloadFile?.path || input.downloadPath, 1024),
        releaseAt: parseDate(input.releaseAt) !== null ? String(input.releaseAt) : '',
        showDates: input.showDates !== false,
        createdAt: parseDate(input.createdAt) !== null ? String(input.createdAt) : new Date().toISOString(),
        updatedAt: parseDate(input.updatedAt) !== null ? String(input.updatedAt) : new Date().toISOString()
    };
}

export function dlcStatus(dlc, now = Date.now()) {
    const release = parseDate(dlc?.releaseAt);
    if (release === null) {
        return 'published';
    }
    return release <= now ? 'published' : 'scheduled';
}

// Items que corresponden a cada superficie según la placement elegida.
export function dlcItemsFor(dlc, surface) {
    if (surface === 'own') {
        return dlc.placement === 'mod' ? [] : dlc.items;
    }
    if (surface === 'mod') {
        return dlc.placement === 'own' ? [] : dlc.items;
    }
    return [];
}

const byMod = new Map();
let nextId = 13; // las semillas ocupan dlc-11 y dlc-12

function seed() {
    addPublication({
        id: 'dlc-11',
        modId: '1',
        title: 'Operación Korva',
        description: 'Campaña adicional en el sector Korva: tres misiones de asalto, un mapa nuevo y el regreso de la flota rebelde.',
        cover: 'http://localhost:3000/static/placeholders/shot-korva-cover.svg',
        placement: 'own',
        releaseAt: '2026-12-20T18:00:00.000Z',
        showDates: true,
        items: [
            { id: 'k1', kind: 'image', url: 'http://localhost:3000/static/placeholders/shot-korva-01.svg', caption: 'Asalto al puerto' },
            { id: 'k2', kind: 'image', url: 'http://localhost:3000/static/placeholders/shot-korva-02.svg', caption: 'Flota rebelde' },
            { id: 'k3', kind: 'video', url: 'https://www.youtube.com/watch?v=lyghtQ84Q-8', title: 'Tráiler de Korva' }
        ]
    }, { silent: true });

    addPublication({
        id: 'dlc-12',
        modId: '1',
        title: 'Archivo: mapas clásicos',
        description: 'Colección de los mapas clásicos remasterizados, con rutas de IA alternativas.',
        cover: 'http://localhost:3000/static/placeholders/shot-clasicos-cover.svg',
        placement: 'both',
        releaseAt: '2026-12-27T18:00:00.000Z',
        showDates: true,
        items: [
            { id: 'c1', kind: 'image', url: 'http://localhost:3000/static/placeholders/shot-clasico-01.svg', caption: 'Mapa original remasterizado' }
        ]
    }, { silent: true });
}

function addPublication(input, { silent = false } = {}) {
    const modId = String(input?.modId || '');
    if (!modId) {
        return null;
    }
    const dlc = normalizeDlc(modId, input, input?.id ? String(input.id) : `dlc-${nextId++}`);
    const list = byMod.get(modId) || [];
    list.push(dlc);
    byMod.set(modId, list);
    if (!silent) {
        // nada que notificar en el mock
    }
    return dlc;
}

export function addDlc(modId, input) {
    return addPublication({ ...input, modId: String(modId) });
}

export function updateDlc(dlcId, input) {
    for (const [modId, list] of byMod.entries()) {
        const index = list.findIndex((entry) => entry.id === dlcId);
        if (index !== -1) {
            const next = normalizeDlc(modId, { ...list[index], ...input, id: dlcId }, dlcId);
            next.updatedAt = new Date().toISOString();
            list[index] = next;
            return next;
        }
    }
    return null;
}

export function removeDlc(dlcId) {
    for (const [modId, list] of byMod.entries()) {
        const next = list.filter((entry) => entry.id !== dlcId);
        if (next.length !== list.length) {
            byMod.set(modId, next);
            return true;
        }
    }
    return false;
}

export function findDlc(dlcId) {
    for (const list of byMod.values()) {
        const found = list.find((entry) => entry.id === dlcId);
        if (found) {
            return { ...found };
        }
    }
    return null;
}

// Publicados (más recientes primero) y después programados (más próximos
// primero) para que su badge de release time se vea en la Store; la fecha
// se expone únicamente si es visible.
export function storeDlcsFor(modId, now = Date.now()) {
    const all = allDlcsFor(modId, now);
    const published = all
        .filter((dlc) => dlc.status === 'published')
        .sort((a, b) => (parseDate(b.releaseAt) ?? 0) - (parseDate(a.releaseAt) ?? 0));
    const scheduled = all
        .filter((dlc) => dlc.status === 'scheduled')
        .sort((a, b) => (parseDate(a.releaseAt) ?? 0) - (parseDate(b.releaseAt) ?? 0));
    return [...published, ...scheduled].map((dlc) => ({
        ...dlc,
        releaseAt: dlc.showDates ? dlc.releaseAt : ''
    }));
}

export function allDlcsFor(modId, now = Date.now()) {
    return (byMod.get(String(modId)) || []).map((dlc) => ({
        ...dlc,
        status: dlcStatus(dlc, now)
    }));
}

// Items de DLCs liberados que el creador mandó a la pestaña Media del mod.
// Son referencias a los mismos assets: no se duplica ningún archivo.
export function modMediaItemsFromDlcs(modId, now = Date.now()) {
    const screenshots = [];
    const videos = [];

    storeDlcsFor(modId, now).forEach((dlc) => {
        dlcItemsFor(dlc, 'mod').forEach((item) => {
            if (item.kind === 'video') {
                videos.push({
                    id: `dlc-${dlc.id}-${item.id}`,
                    mod_id: Number(modId),
                    title: item.title || dlc.title,
                    provider: item.provider || 'youtube',
                    url: item.url,
                    thumbnail: item.thumb || ''
                });
            } else {
                screenshots.push({
                    id: `dlc-${dlc.id}-${item.id}`,
                    mod_id: Number(modId),
                    url: item.url,
                    width: 1280,
                    height: 720,
                    caption: item.caption || item.title || dlc.title
                });
            }
        });
    });

    return { screenshots, videos };
}

export function resetDlcs() {
    byMod.clear();
    nextId = 13;
    seed();
}

seed();
