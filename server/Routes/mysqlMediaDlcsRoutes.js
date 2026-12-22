import express from 'express';
import { query, withTransaction } from '../db/mysql/pool.js';
import { sessionAuth, requireSession, requireClaimMatchesSession, isPrivilegedRole } from '../utils/sessionAuth.js';
import { toIsoDateTime, toIsoOrEmpty } from '../utils/serverDates.js';

// Media y DLCs del PCN sobre MySQL (Etapa 5): mismo contrato HTTP que el
// mock (`POST/DELETE /creator/projects/:id/media`, `POST/PATCH/DELETE
// /creator/projects/:id/dlcs`). Las publicaciones cuelgan del proyecto y
// apuntan al mod destino del catálogo (resuelto por legacy_id).

function cleanText(value, max) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    return text.slice(0, max);
}

function parseDate(value) {
    const time = Date.parse(value || '');
    return Number.isFinite(time) ? new Date(time) : null;
}

function serializeMediaItem(row, publication) {
    const order = row.sort_order;
    const entryId = row.entry_id || `${publication.modId}${order}${row.id}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    if (row.kind === 'video') {
        return {
            id: row.item_key || String(row.id),
            order,
            kind: 'video',
            entry: {
                id: entryId,
                mod_id: Number(publication.modId),
                title: row.title || 'Video',
                provider: row.provider || 'youtube',
                url: row.url,
                thumbnail: row.thumb_url || ''
            }
        };
    }
    return {
        id: row.item_key || String(row.id),
        order,
        kind: 'image',
        entry: {
            id: entryId,
            mod_id: Number(publication.modId),
            url: row.url,
            width: row.width || 1280,
            height: row.height || 720,
            caption: row.caption || row.title || ''
        }
    };
}

async function loadPublications(projectId) {
    const pubs = await query(
        `SELECT mp.*, m.legacy_id AS mod_legacy_id
         FROM media_publications mp
         JOIN mods m ON m.id = mp.mod_id
         WHERE mp.project_id = ? AND mp.deleted_at IS NULL
         ORDER BY mp.id`,
        [projectId]
    );
    if (!pubs.length) return [];
    const pubIds = pubs.map((p) => p.id);
    const items = await query(
        `SELECT * FROM media_items WHERE publication_id IN (${pubIds.map(() => '?').join(', ')}) ORDER BY sort_order, id`,
        pubIds
    );
    const itemsByPub = new Map();
    for (const item of items) {
        if (!itemsByPub.has(item.publication_id)) itemsByPub.set(item.publication_id, []);
        itemsByPub.get(item.publication_id).push(item);
    }
    return pubs.map((pub) => {
        const publication = {
            id: String(pub.id),
            modId: String(pub.mod_legacy_id ?? pub.mod_id),
            title: pub.title || '',
            items: [],
            releaseAt: toIsoOrEmpty(pub.release_at),
            showDates: Boolean(pub.show_dates),
            createdAt: toIsoDateTime(pub.created_at)
        };
        publication.items = (itemsByPub.get(pub.id) || []).map((row) => serializeMediaItem(row, publication));
        return publication;
    });
}

function serializeDlcItem(row) {
    return {
        id: row.item_key || String(row.id),
        kind: row.kind,
        url: row.url,
        thumb: row.thumb_url || row.url,
        title: row.title || '',
        caption: row.caption || '',
        provider: row.provider || ''
    };
}

async function loadDlcs(projectId) {
    const dlcs = await query(
        `SELECT d.*, m.legacy_id AS mod_legacy_id
         FROM dlcs d
         JOIN mods m ON m.id = d.mod_id
         WHERE d.project_id = ? AND d.deleted_at IS NULL
         ORDER BY d.id`,
        [projectId]
    );
    if (!dlcs.length) return [];
    const items = await query(
        `SELECT * FROM dlc_items WHERE dlc_id IN (${dlcs.map(() => '?').join(', ')}) ORDER BY sort_order, id`,
        dlcs.map((d) => d.id)
    );
    const itemsByDlc = new Map();
    for (const item of items) {
        if (!itemsByDlc.has(item.dlc_id)) itemsByDlc.set(item.dlc_id, []);
        itemsByDlc.get(item.dlc_id).push(item);
    }
    return dlcs.map((row) => ({
        id: String(row.id),
        modId: String(row.mod_legacy_id ?? row.mod_id),
        title: row.title || '',
        description: row.description || '',
        cover: row.cover_url || null,
        items: (itemsByDlc.get(row.id) || []).map(serializeDlcItem),
        placement: row.placement,
        origin: row.origin,
        downloadFileName: row.download_file_name || '',
        downloadPath: row.download_url || '',
        releaseAt: toIsoOrEmpty(row.release_at),
        showDates: Boolean(row.show_dates),
        createdAt: toIsoDateTime(row.created_at),
        updatedAt: toIsoDateTime(row.updated_at)
    }));
}

async function findProject(serverId, publicId) {
    const rows = await query(
        'SELECT * FROM projects WHERE server_id = ? AND public_id = ? AND deleted_at IS NULL LIMIT 1',
        [serverId, publicId]
    );
    return rows[0] || null;
}

async function ownerIsActivated(project) {
    if (!project?.creator_id) return false;
    const rows = await query('SELECT activated_at, status FROM users WHERE id = ? LIMIT 1', [project.creator_id]);
    return !!(rows[0] && rows[0].activated_at && rows[0].status === 'active');
}

// (§156/§220) La cuenta pendiente no crea multimedia ni DLCs en el PCN.
async function requireActivatedProjectOwner(req, res, next) {
    try {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });
        if (!(await ownerIsActivated(project))) {
            return res.status(403).json({ error: 'not_activated' });
        }
        if (!req.sessionUser) {
            return res.status(401).json({ error: 'unauthorized' });
        }
        if (req.sessionUser.id !== project.creator_id && !isPrivilegedRole(req.sessionUser.role)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        return next();
    } catch (error) {
        return next(error);
    }
}

async function findModByLegacy(serverId, legacyId) {
    const rows = await query(
        'SELECT * FROM mods WHERE server_id = ? AND legacy_id = ? AND deleted_at IS NULL LIMIT 1',
        [serverId, Number(legacyId) || 0]
    );
    if (rows.length) return rows[0];
    const byId = await query(
        'SELECT * FROM mods WHERE server_id = ? AND id = ? LIMIT 1',
        [serverId, Number(legacyId) || 0]
    );
    return byId[0] || null;
}

function normalizeMediaItemInput(item, index) {
    const kind = item?.kind === 'video' ? 'video' : 'image';
    const url = cleanText(item?.url, 16000000);
    if (!url) return null;
    return {
        kind,
        url,
        thumb: cleanText(item?.thumb || item?.thumbnail, 16000000),
        title: cleanText(item?.title, 120),
        caption: cleanText(item?.caption, 200),
        provider: cleanText(item?.provider, 24),
        width: Number(item?.width) || 1280,
        height: Number(item?.height) || 720,
        order: Number.isFinite(Number(item?.order)) ? Number(item.order) : index
    };
}

function normalizeDlcItemInput(item, index) {
    const kind = item?.kind === 'video' ? 'video' : 'image';
    const url = cleanText(item?.url, 16000000);
    if (!url) return null;
    return {
        kind,
        url,
        thumb: cleanText(item?.thumb, 16000000) || url,
        title: cleanText(item?.title, 120),
        caption: cleanText(item?.caption, 200),
        provider: kind === 'video' ? (cleanText(item?.provider, 24) || 'youtube') : ''
    };
}

export default function createMysqlMediaDlcsRouter(getTenant) {
    const router = express.Router();
const authenticate = sessionAuth(getTenant);

    async function tenant(req, res, next) {
        try {
            req.tenant = await getTenant();
            next();
        } catch (error) {
            res.status(503).json({ error: 'tenant_unavailable', message: error.message });
        }
    }

    router.post('/creator/projects/:id/media', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const body = req.body || {};
        const modId = String(body.modId || '').trim();
        const items = (Array.isArray(body.items) ? body.items : [])
            .map(normalizeMediaItemInput)
            .filter(Boolean);
        if (!modId) return res.status(400).json({ error: 'missing_mod' });
        if (!items.length) return res.status(400).json({ error: 'missing_media' });

        const mod = await findModByLegacy(req.tenant.id, modId);
        if (!mod) return res.status(404).json({ error: 'mod_not_found' });

        const releaseAt = parseDate(body.releaseAt);
        const publicationId = await withTransaction(async (conn) => {
            const [result] = await conn.query(
                `INSERT INTO media_publications (mod_id, project_id, title, release_at, show_dates, created_by)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [mod.id, project.id, cleanText(body.title, 120), releaseAt, body.showDates !== false ? 1 : 0, project.creator_id]
            );
            const pubId = result.insertId;
            for (const item of items) {
                await conn.query(
                    `INSERT INTO media_items
                     (publication_id, kind, url, thumb_url, title, caption, provider, width, height, sort_order)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [pubId, item.kind, item.url, item.thumb || null, item.title || null,
                        item.caption || null, item.provider || null, item.width, item.height, item.order]
                );
            }
            return pubId;
        });

        const publications = await loadPublications(project.id);
        const publication = publications.find((p) => String(p.id) === String(publicationId));
        return res.status(201).json({ publication, mediaPublications: publications });
    });

    router.delete('/creator/projects/:id/media/:mediaId', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const pubs = await loadPublications(project.id);
        if (!pubs.some((p) => String(p.id) === String(req.params.mediaId))) {
            return res.status(404).json({ error: 'media_not_found' });
        }
        await query(
            'UPDATE media_publications SET deleted_at = UTC_TIMESTAMP(3) WHERE project_id = ? AND id = ?',
            [project.id, Number(req.params.mediaId) || 0]
        );
        return res.json({ mediaPublications: await loadPublications(project.id) });
    });

    router.post('/creator/projects/:id/dlcs', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const body = req.body || {};
        const modId = String(body.modId || '').trim();
        if (!modId) return res.status(400).json({ error: 'missing_mod' });
        if (!String(body.title || '').trim()) {
            return res.status(400).json({ error: 'missing_fields' });
        }

        const mod = await findModByLegacy(req.tenant.id, modId);
        if (!mod) return res.status(404).json({ error: 'mod_not_found' });

        const items = (Array.isArray(body.items) ? body.items : [])
            .map(normalizeDlcItemInput)
            .filter(Boolean)
            .slice(0, 24);
        const releaseAt = parseDate(body.releaseAt);
        const dlcId = await withTransaction(async (conn) => {
            const [result] = await conn.query(
                `INSERT INTO dlcs
                 (mod_id, project_id, title, description, cover_url, placement, origin,
                  download_file_name, download_url, release_at, show_dates, created_by)
                 VALUES (?, ?, ?, ?, ?, ?, 'update', ?, ?, ?, ?, ?)`,
                [
                    mod.id, project.id, cleanText(body.title, 120),
                    String(body.description ?? '').slice(0, 2000),
                    body.cover ? cleanText(body.cover, 16000000) : null,
                    ['own', 'mod', 'both'].includes(body.placement) ? body.placement : 'own',
                    cleanText(body.downloadFile?.name || body.downloadFileName, 200) || null,
                    // Sólo se guarda una URL del fileserver; una ruta local del
                    // equipo del usuario no es descargable para nadie más.
                    cleanText(body.downloadFile?.url || body.downloadUrl || body.downloadFile?.path || body.downloadPath, 1024) || null,
                    releaseAt,
                    body.showDates !== false ? 1 : 0,
                    project.creator_id
                ]
            );
            const newId = result.insertId;
            for (const [index, item] of items.entries()) {
                await conn.query(
                    `INSERT INTO dlc_items (dlc_id, kind, url, thumb_url, title, caption, provider, sort_order)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                    [newId, item.kind, item.url, item.thumb, item.title || null, item.caption || null, item.provider || null, index]
                );
            }
            return newId;
        });

        const dlcs = await loadDlcs(project.id);
        const dlc = dlcs.find((d) => String(d.id) === String(dlcId));
        return res.status(201).json({ dlc, dlcs });
    });

    router.patch('/creator/projects/:id/dlcs/:dlcId', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const rows = await query(
            'SELECT * FROM dlcs WHERE project_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
            [project.id, Number(req.params.dlcId) || 0]
        );
        const dlc = rows[0];
        if (!dlc) return res.status(404).json({ error: 'dlc_not_found' });

        const body = req.body || {};
        const sets = [];
        const params = [];
        const fields = {
            title: 'title', description: 'description', cover: 'cover_url',
            placement: 'placement', releaseAt: 'release_at', showDates: 'show_dates',
            downloadFileName: 'download_file_name', downloadPath: 'download_url'
        };
        for (const [field, column] of Object.entries(fields)) {
            if (body[field] === undefined) continue;
            sets.push(`${column} = ?`);
            if (field === 'releaseAt') {
                params.push(parseDate(body.releaseAt));
            } else if (field === 'showDates') {
                params.push(body.showDates ? 1 : 0);
            } else {
                params.push(body[field]);
            }
        }

        await withTransaction(async (conn) => {
            if (sets.length) {
                await conn.query(`UPDATE dlcs SET ${sets.join(', ')} WHERE id = ?`, [...params, dlc.id]);
            }
            if (Array.isArray(body.items)) {
                await conn.query('DELETE FROM dlc_items WHERE dlc_id = ?', [dlc.id]);
                const items = body.items.map(normalizeDlcItemInput).filter(Boolean).slice(0, 24);
                for (const [index, item] of items.entries()) {
                    await conn.query(
                        `INSERT INTO dlc_items (dlc_id, kind, url, thumb_url, title, caption, provider, sort_order)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                        [dlc.id, item.kind, item.url, item.thumb, item.title || null, item.caption || null, item.provider || null, index]
                    );
                }
            }
        });

        const dlcs = await loadDlcs(project.id);
        return res.json({ dlc: dlcs.find((d) => String(d.id) === String(dlc.id)), dlcs });
    });

    router.delete('/creator/projects/:id/dlcs/:dlcId', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const rows = await query(
            'SELECT id FROM dlcs WHERE project_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
            [project.id, Number(req.params.dlcId) || 0]
        );
        if (!rows.length) return res.status(404).json({ error: 'dlc_not_found' });

        await query('UPDATE dlcs SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [rows[0].id]);
        return res.json({ dlcs: await loadDlcs(project.id) });
    });

    return router;
}

export { loadPublications, loadDlcs };
