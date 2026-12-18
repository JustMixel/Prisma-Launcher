import express from 'express';
import { query } from '../db/mysql/pool.js';
import { sessionAuth, requireSession, requireClaimMatchesSession, isPrivilegedRole } from '../utils/sessionAuth.js';
import { validateReviewInput } from '../utils/reviewValidation.js';
import { toIsoDateTime, toIsoOrEmpty } from '../utils/serverDates.js';
import { loadPublications } from './mysqlMediaDlcsRoutes.js';

// Catálogo y reseñas sobre MySQL (Etapa 5): mismos contratos que
// launcherRoutes (`/catalog`, `/mods`, detalle, versiones y reseñas de
// mod/DLC). La fila del catálogo se serializa con las claves legacy
// (`m_*`) que consume el frontend; los ids públicos son los legacy_id
// por servidor, nunca el AUTO_INCREMENT interno.

function parseJson(value, fallback) {
    if (value == null) return fallback;
    if (typeof value !== 'string') return value;
    try {
        return JSON.parse(value);
    } catch {
        return fallback;
    }
}

const MOD_SELECT = `
    SELECT m.*, p.name AS producer_name_db, p.avatar_url AS producer_avatar_db,
           p.legacy_id AS producer_legacy, p.pcn_user_id AS producer_pcn_user_id,
           d.name AS devgroup_name_db, d.logo_url AS devgroup_logo_db, d.legacy_id AS devgroup_legacy
    FROM mods m
    LEFT JOIN producers p ON p.id = m.producer_id
    LEFT JOIN devgroups d ON d.id = m.devgroup_id
    WHERE m.server_id = ? AND m.deleted_at IS NULL AND m.moderation_state <> 'deleted'`;

async function loadAssetsForMods(modIds) {
    if (!modIds.length) return new Map();
    const rows = await query(
        `SELECT * FROM mod_assets WHERE mod_id IN (${modIds.map(() => '?').join(', ')}) ORDER BY sort_order, id`,
        modIds
    );
    const map = new Map();
    for (const row of rows) {
        if (!map.has(row.mod_id)) map.set(row.mod_id, []);
        map.get(row.mod_id).push(row);
    }
    return map;
}

async function loadCurrentVersions(modIds, currentIds) {
    const wanted = [...new Set(currentIds.filter(Boolean))];
    if (!wanted.length) return new Map();
    const rows = await query(
        `SELECT * FROM project_versions WHERE id IN (${wanted.map(() => '?').join(', ')})`,
        wanted
    );
    return new Map(rows.map((row) => [row.id, row]));
}

function assetUrl(assets, type) {
    const found = (assets || []).find((a) => a.type === type);
    return found ? found.url : null;
}

function serializeRawMod(row, assets, currentVersion) {
    const assetIds = {};
    for (const asset of assets || []) {
        assetIds[asset.type] = asset.legacy_id ?? asset.id;
    }
    return {
        m_id: row.legacy_id ?? row.id,
        m_name: row.name,
        m_desc: row.description || '',
        m_producerid: row.producer_legacy ?? row.producer_id,
        m_devgroupid: row.devgroup_legacy ?? row.devgroup_id,
        m_currentversionid: currentVersion ? (currentVersion.legacy_id ?? currentVersion.id) : row.current_version_id,
        m_assetids: assetIds,
        m_releasedate: toIsoDateTime(row.release_date),
        m_countdownbadge: Boolean(row.countdown_badge),
        m_status: row.moderation_state === 'hidden' ? 'hidden' : 'published',
        m_downloads: row.downloads_count || 0,
        m_ratingAverage: row.legacy_rating_avg != null ? Number(row.legacy_rating_avg) : 0,
        m_ratingCount: row.legacy_rating_count || 0,
        m_accentcolor: row.accent_color || null,
        m_shadowcolor: row.shadow_color || '#d9cd00',
        m_tags: row.tags || [],
        m_update: parseJson(row.update_json, null)
    };
}

function serializeLegacyMod(row, assets, currentVersion) {
    return {
        ID: row.legacy_id ?? row.id,
        ...serializeRawMod(row, assets, currentVersion),
        m_cover: assetUrl(assets, 'cover'),
        m_hoverimage: assetUrl(assets, 'hover_background'),
        m_hovermusic: assetUrl(assets, 'hover_music'),
        m_shadowcolor: row.shadow_color || '#d9cd00',
        m_countdownbadge: Boolean(row.countdown_badge),
        m_devgroupname: row.devgroup_name_db || null,
        m_devgrouplogo: row.devgroup_logo_db || null,
        m_producername: row.producer_name_db || null,
        m_producerlogo: row.producer_avatar_db || null,
        m_creatorusername: row.producer_pcn_username || null,
        m_adminhidden: row.moderation_state === 'hidden',
        m_version: currentVersion ? currentVersion.version : null,
        m_update: parseJson(row.update_json, null),
        m_link: currentVersion ? (currentVersion.download_url || null) : null
    };
}

function serializeVersionRaw(row, modLegacyId, currentVersionId) {
    return {
        id: row.legacy_id ?? row.id,
        mod_id: modLegacyId,
        version: row.version || '',
        summary: row.summary || '',
        changelog: row.changelog || '',
        released_at: toIsoDateTime(row.release_at),
        download_url: row.download_url || null,
        checksum: row.checksum || null,
        file_size: row.file_size || 0,
        dependencies: parseJson(row.dependencies, []),
        is_current: currentVersionId != null && String(row.id) === String(currentVersionId),
        launch_config: parseJson(row.launch_config, null)
    };
}

async function loadModContext(serverId) {
    const rows = await query(`${MOD_SELECT} ORDER BY m.legacy_id, m.id`, [serverId]);
    const assetsByMod = await loadAssetsForMods(rows.map((r) => r.id));
    const currentById = await loadCurrentVersions(rows.map((r) => r.id), rows.map((r) => r.current_version_id));
    // Tags por mod.
    let tagsByMod = new Map();
    if (rows.length) {
        const tagRows = await query(
            `SELECT mod_id, tag FROM mod_tags WHERE mod_id IN (${rows.map(() => '?').join(', ')}) ORDER BY tag`,
            rows.map((r) => r.id)
        );
        for (const t of tagRows) {
            if (!tagsByMod.has(t.mod_id)) tagsByMod.set(t.mod_id, []);
            tagsByMod.get(t.mod_id).push(t.tag);
        }
    }
    for (const row of rows) {
        row.tags = tagsByMod.get(row.id) || [];
    }
    return { rows, assetsByMod, currentById };
}

async function findModRow(serverId, legacyId) {
    const numeric = Number(legacyId);
    let rows = [];
    if (Number.isInteger(numeric) && numeric > 0) {
        rows = await query(`${MOD_SELECT} AND (m.legacy_id = ? OR m.id = ?) LIMIT 1`, [serverId, numeric, numeric]);
    }
    if (!rows.length) {
        rows = await query(`${MOD_SELECT} AND m.id = ? LIMIT 1`, [serverId, Number(legacyId) || 0]);
    }
    return rows[0] || null;
}

async function reviewsSummary(productType, productDbId) {
    const [[agg]] = await Promise.all([
        query(
            'SELECT COUNT(*) AS n, COALESCE(SUM(rating),0) AS total FROM reviews WHERE product_type = ? AND product_id = ? AND deleted_at IS NULL',
            [productType, productDbId]
        )
    ]);
    const count = Number(agg.n) || 0;
    return { average: count ? Math.round((Number(agg.total) / count) * 10) / 10 : 0, count };
}

function legacySummary(row) {
    const count = Number(row.legacy_rating_count) || 0;
    const legacyAverage = Number(row.legacy_rating_avg) || 0;
    return { average: count > 0 ? Math.round((legacyAverage / 2) * 10) / 10 : 0, count };
}

function serializeReview(row, productType, productLegacyId) {
    const createdMs = row.created_at ? Date.parse(row.created_at) : Date.now();
    return {
        id: `review-${productLegacyId}-${row.author_label || row.author_id || 's'}${Number.isFinite(createdMs) ? `-${createdMs.toString(36)}` : ''}`,
        modId: productType === 'mod' ? productLegacyId : 0,
        productKey: `${productType}:${productLegacyId}`,
        userId: row.author_public_id || (row.author_id != null ? String(row.author_id) : row.author_label),
        author: row.author_label || '',
        avatar: row.avatar_url || '',
        rating: row.rating,
        text: row.body || '',
        playtimeSeconds: row.playtime_seconds || 0,
        createdAt: toIsoDateTime(row.created_at),
        updatedAt: toIsoDateTime(row.updated_at)
    };
}

async function listReviews(productType, productDbId, productLegacyId) {
    const rows = await query(
        `SELECT r.*, u.public_id AS author_public_id
         FROM reviews r LEFT JOIN users u ON u.id = r.author_id
         WHERE r.product_type = ? AND r.product_id = ? AND r.deleted_at IS NULL
         ORDER BY r.created_at DESC, r.id DESC`,
        [productType, productDbId]
    );
    return rows.map((row) => serializeReview(row, productType, productLegacyId));
}

async function dlcsForMod(serverId, modDbId, modLegacyId) {
    const rows = await query(
        'SELECT * FROM dlcs WHERE mod_id = ? AND deleted_at IS NULL ORDER BY release_at IS NULL, release_at DESC, id DESC',
        [modDbId]
    );
    if (!rows.length) return [];
    const items = await query(
        `SELECT * FROM dlc_items WHERE dlc_id IN (${rows.map(() => '?').join(', ')}) ORDER BY sort_order, id`,
        rows.map((d) => d.id)
    );
    const itemsByDlc = new Map();
    for (const item of items) {
        if (!itemsByDlc.has(item.dlc_id)) itemsByDlc.set(item.dlc_id, []);
        itemsByDlc.get(item.dlc_id).push({
            id: item.item_key || String(item.id),
            kind: item.kind,
            url: item.url,
            thumb: item.thumb_url || item.url,
            title: item.title || '',
            caption: item.caption || '',
            provider: item.provider || ''
        });
    }
    const now = Date.now();
    const withStatus = rows.map((row) => {
        const release = row.release_at ? Date.parse(row.release_at) : NaN;
        return {
            row,
            status: Number.isFinite(release) && release > now ? 'scheduled' : 'published'
        };
    });
    const published = withStatus.filter((d) => d.status === 'published');
    const scheduled = withStatus
        .filter((d) => d.status === 'scheduled')
        .sort((a, b) => Date.parse(a.row.release_at) - Date.parse(b.row.release_at));
    const ordered = [...published, ...scheduled];
    const out = [];
    for (const { row } of ordered) {
        const summary = await reviewsSummary('dlc', row.id);
        out.push({
            id: String(row.id),
            modId: String(modLegacyId),
            title: row.title || '',
            description: row.description || '',
            cover: row.cover_url || null,
            items: itemsByDlc.get(row.id) || [],
            placement: row.placement,
            origin: row.origin,
            downloadFileName: row.download_file_name || '',
            downloadPath: row.download_url || '',
            releaseAt: row.show_dates ? toIsoOrEmpty(row.release_at) : '',
            showDates: Boolean(row.show_dates),
            createdAt: toIsoDateTime(row.created_at),
            updatedAt: toIsoDateTime(row.updated_at),
            rating: summary
        });
    }
    return out;
}

export default function createMysqlCatalogRouter(getTenant) {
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

    router.get('/catalog', tenant, async (req, res) => {
        const { rows, assetsByMod, currentById } = await loadModContext(req.tenant.id);
        const visible = rows.filter((r) => r.moderation_state === 'visible');
        const items = visible.map((row) => serializeRawMod(row, assetsByMod.get(row.id), currentById.get(row.current_version_id)));
        const producers = {};
        const devgroups = {};
        const versions = {};
        const assets = {};
        for (const row of visible) {
            if (row.producer_id != null) {
                producers[row.producer_legacy ?? row.producer_id] = {
                    id: row.producer_legacy ?? row.producer_id,
                    name: row.producer_name_db,
                    avatar_url: row.producer_avatar_db || null,
                    profile_url: null,
                    pcn_username: row.producer_pcn_username || null
                };
            }
            if (row.devgroup_id != null) {
                devgroups[row.devgroup_legacy ?? row.devgroup_id] = {
                    id: row.devgroup_legacy ?? row.devgroup_id,
                    name: row.devgroup_name_db,
                    logo_url: row.devgroup_logo_db || null,
                    profile_url: null
                };
            }
            const current = currentById.get(row.current_version_id);
            if (current) versions[current.legacy_id ?? current.id] = serializeVersionRaw(current, row.legacy_id ?? row.id, row.current_version_id);
            for (const asset of assetsByMod.get(row.id) || []) {
                assets[asset.legacy_id ?? asset.id] = {
                    id: asset.legacy_id ?? asset.id,
                    owner_type: 'mod',
                    owner_id: row.legacy_id ?? row.id,
                    type: asset.type,
                    url: asset.url,
                    width: asset.width,
                    height: asset.height,
                    mime_type: asset.mime_type,
                    checksum: asset.checksum,
                    cache_key: asset.cache_key
                };
            }
        }
        return res.json({
            items,
            includes: { producers, devgroups, versions, assets },
            meta: { nextCursor: null, etag: 'W/"mods-page-1"', updatedAt: '2026-11-18T18:30:00.000Z' }
        });
    });

    router.get('/mods', tenant, async (req, res) => {
        const { rows, assetsByMod, currentById } = await loadModContext(req.tenant.id);
        const visible = rows.filter((r) => r.moderation_state === 'visible');
        return res.json(visible.map((row) => serializeLegacyMod(row, assetsByMod.get(row.id), currentById.get(row.current_version_id))));
    });

    router.get('/mods/:id/versions', tenant, async (req, res) => {
        const mod = await findModRow(req.tenant.id, req.params.id);
        if (!mod) return res.status(404).json({ error: 'mod_not_found' });
        const rows = await query(
            'SELECT * FROM project_versions WHERE project_id = ? AND deleted_at IS NULL ORDER BY id',
            [mod.project_id]
        );
        return res.json({ items: rows.map((row) => serializeVersionRaw(row, mod.legacy_id ?? mod.id, mod.current_version_id)) });
    });

    router.get('/mods/:id', tenant, async (req, res) => {
        const mod = await findModRow(req.tenant.id, req.params.id);
        if (!mod) return res.status(404).json({ error: 'mod_not_found' });

        const { assetsByMod, currentById } = await loadModContext(req.tenant.id);
        const assets = assetsByMod.get(mod.id) || [];
        const current = currentById.get(mod.current_version_id);
        const item = serializeLegacyMod(mod, assets, current);

        const versionRows = mod.project_id
            ? await query('SELECT * FROM project_versions WHERE project_id = ? AND deleted_at IS NULL ORDER BY id', [mod.project_id])
            : [];
        const versions = versionRows.map((row) => serializeVersionRaw(row, mod.legacy_id ?? mod.id, mod.current_version_id));

        // Media liberada de publicaciones del proyecto + items de DLCs
        // con placement mod/both (referencias, sin duplicar).
        const publications = mod.project_id ? await loadPublications(mod.project_id) : [];
        const now = Date.now();
        const releasedPubs = publications.filter((p) => !p.releaseAt || Date.parse(p.releaseAt) <= now);
        const pending = publications.filter((p) => p.releaseAt && Date.parse(p.releaseAt) > now && p.showDates);
        const screenshots = [];
        const videos = [];
        const seenShots = new Set();
        const seenVideos = new Set();
        for (const pub of releasedPubs) {
            for (const entry of pub.items) {
                const e = entry.entry;
                if (entry.kind === 'video') {
                    if (!seenVideos.has(e.url)) { seenVideos.add(e.url); videos.push(e); }
                } else if (!seenShots.has(e.url)) {
                    seenShots.add(e.url);
                    screenshots.push(e);
                }
            }
        }
        const dlcs = await dlcsForMod(req.tenant.id, mod.id, mod.legacy_id ?? mod.id);
        for (const dlc of dlcs) {
            if (dlc.placement === 'own') continue;
            for (const it of dlc.items) {
                if (it.kind === 'video') {
                    if (!seenVideos.has(it.url)) {
                        seenVideos.add(it.url);
                        videos.push({ id: `dlc-${dlc.id}-${it.id}`, mod_id: mod.legacy_id ?? mod.id, title: it.title || dlc.title, provider: it.provider || 'youtube', url: it.url, thumbnail: it.thumb || '' });
                    }
                } else if (!seenShots.has(it.url)) {
                    seenShots.add(it.url);
                    screenshots.push({ id: `dlc-${dlc.id}-${it.id}`, mod_id: mod.legacy_id ?? mod.id, url: it.url, width: 1280, height: 720, caption: it.caption || it.title || dlc.title });
                }
            }
        }

        const summaryDb = await reviewsSummary('mod', mod.id);
        const detail = {
            item,
            includes: { producers: {}, devgroups: {}, versions: {}, assets: {} },
            versions,
            media: {
                screenshots,
                videos,
                schedule: pending.length
                    ? { pending: pending.length, releaseAt: new Date(Math.min(...pending.map((p) => Date.parse(p.releaseAt)))).toISOString(), showDates: true }
                    : { pending: 0, releaseAt: null, showDates: false }
            },
            reviews: summaryDb.count > 0 ? summaryDb : legacySummary(mod),
            dlcs
        };
        // includes mínimos del contrato (mismos ids legacy que el item).
        if (mod.producer_id != null) {
            detail.includes.producers[mod.producer_legacy ?? mod.producer_id] = {
                id: mod.producer_legacy ?? mod.producer_id,
                name: mod.producer_name_db,
                avatar_url: mod.producer_avatar_db || null,
                profile_url: null,
                pcn_username: mod.producer_pcn_username || null
            };
        }
        if (mod.devgroup_id != null) {
            detail.includes.devgroups[mod.devgroup_legacy ?? mod.devgroup_id] = {
                id: mod.devgroup_legacy ?? mod.devgroup_id,
                name: mod.devgroup_name_db,
                logo_url: mod.devgroup_logo_db || null,
                profile_url: null
            };
        }
        for (const row of versionRows) {
            detail.includes.versions[row.legacy_id ?? row.id] = serializeVersionRaw(row, mod.legacy_id ?? mod.id, mod.current_version_id);
        }
        for (const asset of assets) {
            detail.includes.assets[asset.legacy_id ?? asset.id] = {
                id: asset.legacy_id ?? asset.id,
                owner_type: 'mod',
                owner_id: mod.legacy_id ?? mod.id,
                type: asset.type,
                url: asset.url,
                width: asset.width,
                height: asset.height,
                mime_type: asset.mime_type,
                checksum: asset.checksum,
                cache_key: asset.cache_key
            };
        }
        return res.json(detail);
    });

    async function handleReviews(req, res, productType) {
        const isDlc = productType === 'dlc';
        const REVIEW_COOLDOWN_MS = 24 * 60 * 60 * 1000;
        let productDbId = null;
        let productLegacyId = null;
        let modReleaseAt = Number.NaN;
        if (isDlc) {
            const rows = await query(
                'SELECT id FROM dlcs WHERE server_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
                [req.tenant.id, Number(req.params.id) || 0]
            ).catch(() => []);
            if (!rows.length) {
                const byString = await query(
                    `SELECT d.id FROM dlcs d JOIN mods m ON m.id = d.mod_id
                     WHERE m.server_id = ? AND d.id = ? AND d.deleted_at IS NULL LIMIT 1`,
                    [req.tenant.id, Number(req.params.id) || 0]
                ).catch(() => []);
                if (!byString.length) return res.status(404).json({ error: 'dlc_not_found' });
                productDbId = byString[0].id;
            } else {
                productDbId = rows[0].id;
            }
            productLegacyId = productDbId;
        } else {
            const mod = await findModRow(req.tenant.id, req.params.id);
            if (!mod) return res.status(404).json({ error: 'mod_not_found' });
            productDbId = mod.id;
            productLegacyId = mod.legacy_id ?? mod.id;
            modReleaseAt = Date.parse(toIsoDateTime(mod.release_date) || "");
        }

        if (req.method === 'GET') {
            return res.json({
                summary: await reviewsSummary(productType, productDbId),
                items: await listReviews(productType, productDbId, productLegacyId)
            });
        }

        // Anti review-bombing (§): sin reseñas antes del lanzamiento ni en
        // las primeras 24 h. La UI muestra el mismo mensaje.
        if (productType === 'mod' && Number.isFinite(modReleaseAt)) {
            if (modReleaseAt > Date.now()) {
                return res.status(403).json({ error: 'not_released' });
            }
            if (modReleaseAt + REVIEW_COOLDOWN_MS > Date.now()) {
                return res.status(403).json({
                    error: 'review_cooldown',
                    availableAt: new Date(modReleaseAt + REVIEW_COOLDOWN_MS).toISOString()
                });
            }
        }

        const validation = validateReviewInput(req.body || {});
        if (!validation.ok) {
            return res.status(400).json({ error: validation.error, field: validation.field || null });
        }
        const { userId, author, avatar, rating, text, playtimeSeconds } = validation.value;

        let authorRow = null;
        const numeric = Number(userId);
        if (Number.isInteger(numeric) && numeric > 0) {
            const byId = await query(
                'SELECT * FROM users WHERE server_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
                [req.tenant.id, numeric]
            );
            authorRow = byId[0] || null;
        }
        if (!authorRow) {
            const byText = await query(
                'SELECT * FROM users WHERE server_id = ? AND (public_id = ? OR username = ?) AND deleted_at IS NULL LIMIT 1',
                [req.tenant.id, userId, userId]
            );
            authorRow = byText[0] || null;
        }

        const existing = await query(
            'SELECT * FROM reviews WHERE product_type = ? AND product_id = ? AND author_id = ? LIMIT 1',
            [productType, productDbId, authorRow?.id ?? 0]
        );
        const byLabel = !authorRow && !existing.length
            ? await query(
                'SELECT * FROM reviews WHERE product_type = ? AND product_id = ? AND author_id IS NULL AND author_label = ? LIMIT 1',
                [productType, productDbId, author]
            )
            : [];
        const target = existing[0] || byLabel[0] || null;

        let reviewId;
        if (target) {
            await query(
                `UPDATE reviews SET rating = ?, body = ?, author_label = ?, avatar_url = ?, playtime_seconds = ?
                 WHERE id = ?`,
                [rating, text, author, avatar || null, playtimeSeconds, target.id]
            );
            reviewId = target.id;
        } else {
            const result = await query(
                `INSERT INTO reviews
                 (server_id, product_type, product_id, author_id, author_label, avatar_url, rating, body, playtime_seconds)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [req.tenant.id, productType, productDbId, authorRow?.id ?? null, author, avatar || null, rating, text, playtimeSeconds]
            );
            reviewId = result.insertId;
        }

        const rows = await query(
            `SELECT r.*, u.public_id AS author_public_id FROM reviews r
             LEFT JOIN users u ON u.id = r.author_id WHERE r.id = ? LIMIT 1`,
            [reviewId]
        );
        return res.status(target ? 200 : 201).json({
            review: serializeReview(rows[0], productType, productLegacyId),
            summary: await reviewsSummary(productType, productDbId)
        });
    }

    router.get('/mods/:id/reviews', tenant, (req, res) => handleReviews(req, res, 'mod'));
    router.post('/mods/:id/reviews', tenant, authenticate, requireSession, requireClaimMatchesSession, (req, res) => handleReviews(req, res, 'mod'));

    router.get('/dlcs/:id', tenant, async (req, res) => {
        const rows = await query(
            `SELECT d.*, m.legacy_id AS mod_legacy_id FROM dlcs d
             JOIN mods m ON m.id = d.mod_id
             WHERE m.server_id = ? AND d.id = ? AND d.deleted_at IS NULL LIMIT 1`,
            [req.tenant.id, Number(req.params.id) || 0]
        );
        const dlc = rows[0];
        if (!dlc) return res.status(404).json({ error: 'dlc_not_found' });

        const items = await query(
            'SELECT * FROM dlc_items WHERE dlc_id = ? ORDER BY sort_order, id',
            [dlc.id]
        );
        const ownItems = dlc.placement === 'mod'
            ? []
            : items.map((item) => ({
                id: item.item_key || String(item.id),
                kind: item.kind,
                url: item.url,
                thumb: item.thumb_url || item.url,
                title: item.title || '',
                caption: item.caption || '',
                provider: item.provider || ''
            }));
        return res.json({
            item: {
                id: String(dlc.id),
                modId: String(dlc.mod_legacy_id ?? dlc.mod_id),
                title: dlc.title || '',
                description: dlc.description || '',
                cover: dlc.cover_url || null,
                items: ownItems,
                placement: dlc.placement,
                origin: dlc.origin,
                downloadFileName: dlc.download_file_name || '',
                downloadPath: dlc.download_url || '',
                releaseAt: dlc.show_dates ? toIsoOrEmpty(dlc.release_at) : '',
                showDates: Boolean(dlc.show_dates),
                createdAt: toIsoDateTime(dlc.created_at),
                updatedAt: toIsoDateTime(dlc.updated_at)
            },
            rating: await reviewsSummary('dlc', dlc.id)
        });
    });

    router.get('/dlcs/:id/reviews', tenant, (req, res) => handleReviews(req, res, 'dlc'));
    router.post('/dlcs/:id/reviews', tenant, authenticate, requireSession, requireClaimMatchesSession, (req, res) => handleReviews(req, res, 'dlc'));

    return router;
}
