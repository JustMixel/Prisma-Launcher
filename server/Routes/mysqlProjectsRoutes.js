import express from 'express';
import { randomBytes } from 'node:crypto';
import { query, withTransaction } from '../db/mysql/pool.js';
import { sessionAuth, requireSession, requireClaimMatchesSession, isPrivilegedRole } from '../utils/sessionAuth.js';
import { toPublicUser } from '../services/authService.js';
import { loadDlcs, loadPublications } from './mysqlMediaDlcsRoutes.js';
import { toIsoDateTime, toIsoOrEmpty, toSqlDateTime } from '../utils/serverDates.js';
import { normalizeVideoUrl } from '../utils/videoLinks.js';

// Repositorio de proyectos PCN sobre MySQL (Etapa 5): mismo contrato HTTP
// que el router mock (GET/POST/PATCH /creator/projects, versiones y
// visibilidad). Media, DLCs, códigos (alta), testers, kanban y reportes
// siguen en el router mock hasta migrarlos por módulo; aquí sólo se
// leen códigos/testers ya persistidos para serializar el proyecto.
const VISIBILITIES = ['draft', 'hidden', 'published'];

function parseJson(value, fallback) {
    if (value == null) return fallback;
    if (typeof value !== 'string') return value;
    try {
        return JSON.parse(value);
    } catch {
        return fallback;
    }
}

function normalizeLanguages(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const result = [];
    for (const entry of list) {
        if (typeof entry !== 'string') continue;
        const value = entry.trim();
        const key = value.toLowerCase();
        if (!value || seen.has(key)) continue;
        seen.add(key);
        result.push(value);
    }
    return result;
}

function normalizeAssets(assets) {
    const source = assets && typeof assets === 'object' ? assets : {};
    const shadowColor = typeof source.shadowColor === 'string' && /^#[0-9a-f]{6}$/i.test(source.shadowColor.trim())
        ? source.shadowColor.trim()
        : '#d9cd00';
    return {
        banner: typeof source.banner === 'string' ? source.banner : null,
        icon: typeof source.icon === 'string' ? source.icon : null,
        projectCardImage: typeof source.projectCardImage === 'string' ? source.projectCardImage : null,
        logo: typeof source.logo === 'string' ? source.logo : null,
        libraryImage: typeof source.libraryImage === 'string' ? source.libraryImage : null,
        hoverImage: typeof source.hoverImage === 'string' ? source.hoverImage : null,
        hoverMusic: typeof source.hoverMusic === 'string' ? source.hoverMusic : null,
        shadowColor,
        trailer: typeof source.trailer === 'string' ? source.trailer : null
    };
}

function normalizeScreenshots(list) {
    if (!Array.isArray(list)) return [];
    return list
        .map((entry) => {
            if (typeof entry === 'string') return { src: entry, name: '', description: '' };
            if (entry && typeof entry.src === 'string') {
                return {
                    src: entry.src,
                    name: typeof entry.name === 'string' ? entry.name : '',
                    description: typeof entry.description === 'string' ? entry.description : ''
                };
            }
            return null;
        })
        .filter(Boolean);
}

function normalizeVideoList(list) {
    if (!Array.isArray(list)) return [];
    return list
        .map((entry) => (typeof entry === 'string' ? entry.trim() : String(entry?.url || '').trim()))
        .filter(Boolean)
        // Sólo proveedores de video conocidos por http(s) (ver videoLinks.js).
        .filter((url) => normalizeVideoUrl(url) !== '');
}

function serializeVersion(row) {
    return {
        id: String(row.id),
        version: row.version || '',
        name: row.name || '',
        changelog: row.changelog || '',
        downloadUrl: row.download_url || null,
        checksum: row.checksum || null,
        fileSize: row.file_size || null,
        releaseAt: toIsoOrEmpty(row.release_at),
        showCountdown: Boolean(row.show_dates),
        createdAt: toIsoDateTime(row.created_at)
    };
}

// Carga tags/testers/códigos/versiones de una lista de proyectos en
// consultas por lote y serializa con la misma forma que mapProject.
async function serializeProjects(rows) {
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id);
    const placeholders = ids.map(() => '?').join(', ');

    const [tagRows, testerRows, codeRows, versionRows, userRows, modRows] = await Promise.all([
        query(`SELECT project_id, tag FROM project_tags WHERE project_id IN (${placeholders}) ORDER BY tag`, ids),
        query(
            `SELECT pt.project_id, u.* FROM project_testers pt
             JOIN users u ON u.id = pt.user_id
             WHERE pt.project_id IN (${placeholders}) ORDER BY pt.created_at`,
            ids
        ),
        query(
            `SELECT project_id, code, max_uses, used_count, expires_at, active, created_at
             FROM redeem_codes WHERE project_id IN (${placeholders}) ORDER BY created_at`,
            ids
        ),
        query(
            `SELECT * FROM project_versions WHERE project_id IN (${placeholders}) AND deleted_at IS NULL ORDER BY id`,
            ids
        ),
        query(
            `SELECT DISTINCT u.* FROM users u
             WHERE u.id IN (${placeholders}) OR u.id IN (SELECT owner_id FROM creator_groups WHERE id IN (${placeholders.replaceAll('?', '?')}))`,
            [...new Set([...rows.map((r) => r.creator_id), ...rows.map((r) => r.group_owner_id).filter(Boolean)])]
        ).catch(() => []),
        query(
            `SELECT id, project_id, legacy_id FROM mods WHERE project_id IN (${placeholders}) AND deleted_at IS NULL`,
            ids
        ).catch(() => [])
    ]);

    const byProject = (list, key) => {
        const map = new Map();
        for (const entry of list) {
            const k = entry[key];
            if (!map.has(k)) map.set(k, []);
            map.get(k).push(entry);
        }
        return map;
    };
    const tagsBy = byProject(tagRows, 'project_id');
    const testersBy = byProject(testerRows, 'project_id');
    const codesBy = byProject(codeRows, 'project_id');
    const versionsBy = byProject(versionRows, 'project_id');
    const userById = new Map(userRows.map((u) => [u.id, u]));
    const modByProject = new Map(modRows.map((m) => [m.project_id, m]));

    return Promise.all(rows.map(async (row) => {
        const creator = userById.get(row.creator_id);
        const creatorName = creator ? (creator.display_name || creator.username) : '';
        const groupName = row.group_id ? (row.group_name || '') : '';
        return {
            id: row.public_id,
            creatorId: creator ? creator.public_id : row.creator_id,
            name: row.name,
            description: row.description || '',
            category: row.category,
            cover: row.cover_url || null,
            tags: (tagsBy.get(row.id) || []).map((t) => t.tag),
            version: row.legacy_version || '0.1.0',
            executablePath: row.executable_path || null,
            link: row.link || null,
            downloadMain: row.download_main_url || null,
            downloadUpdate: row.download_update_url || null,
            releasedate: toIsoDateTime(row.release_date),
            releaseTimezone: row.release_timezone || null,
            countdownBadge: Boolean(row.countdown_badge),
            credits: row.credits || '',
            links: parseJson(row.links, []),
            requirements: row.requirements || '',
            changelog: row.changelog || '',
            languages: parseJson(row.languages, []),
            assets: parseJson(row.assets_json, {}),
            screenshots: normalizeScreenshots(parseJson(row.screenshots, [])),
            videos: normalizeVideoList(parseJson(row.videos, [])),
            visibility: row.visibility,
            catalogModId: modByProject.get(row.id)?.id ?? null,
            catalogModLegacyId: modByProject.get(row.id)?.legacy_id ?? null,
            creatorName,
            publishAs: row.group_id ? row.group_public_id : 'self',
            publisherName: row.group_id ? groupName : creatorName,
            testers: (testersBy.get(row.id) || []).map(toPublicUser),
            codes: (codesBy.get(row.id) || []).map((c) => ({
                code: c.code,
                maxUses: c.max_uses,
                used: c.used_count,
                expiresAt: toIsoDateTime(c.expires_at),
                active: Boolean(c.active),
                createdAt: toIsoDateTime(c.created_at)
            })),
            versions: (versionsBy.get(row.id) || []).map(serializeVersion),
            mediaPublications: await loadPublications(row.id),
            dlcs: await loadDlcs(row.id),
            createdAt: toIsoDateTime(row.created_at),
            updatedAt: toIsoDateTime(row.updated_at)
        };
    }));
}

const PROJECT_SELECT = `
    SELECT p.*, g.public_id AS group_public_id, g.name AS group_name, g.owner_id AS group_owner_id
    FROM projects p
    LEFT JOIN creator_groups g ON g.id = p.group_id
    WHERE p.deleted_at IS NULL`;

export default function createMysqlProjectsRouter(getTenant) {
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

    async function userByUsername(serverId, username) {
        if (!username) return null;
        const rows = await query(
            'SELECT * FROM users WHERE server_id = ? AND username = ? AND deleted_at IS NULL LIMIT 1',
            [serverId, String(username).trim()]
        );
        return rows[0] || null;
    }

    async function activeSanction(userId, action) {
        const rows = await query(
            'SELECT * FROM user_sanctions WHERE user_id = ? AND action = ? LIMIT 1',
            [userId, action]
        );
        const row = rows[0];
        if (!row) return null;
        if (row.until_at && Date.parse(row.until_at) <= Date.now()) return null;
        return row;
    }

    // Proyecto ↔ mod unificado (§224): al publicar, el proyecto crea o
    // actualiza su fila en el catálogo (mods.project_id), visible en la
    // Store sin pasos manuales. Al despublicar, el mod se oculta.
    async function upsertCatalogModForProject(serverId, project) {
        const existing = (await query(
            'SELECT * FROM mods WHERE server_id = ? AND project_id = ? AND deleted_at IS NULL LIMIT 1',
            [serverId, project.id]
        ))[0];
        const latest = (await query(
            'SELECT * FROM project_versions WHERE project_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1',
            [project.id]
        ))[0];
        if (latest && project.download_main_url) {
            await query(
                `UPDATE project_versions
                 SET download_url = IF(download_url IS NULL OR download_url = '', ?, download_url)
                 WHERE id = ?`,
                [project.download_main_url, latest.id]
            );
        }
        if (existing) {
            await query(
                `UPDATE mods SET name = ?, description = ?, current_version_id = ?, moderation_state = 'visible' WHERE id = ?`,
                [project.name, project.description || '', latest ? latest.id : existing.current_version_id, existing.id]
            );
            return existing.id;
        }
        const [{ maxLegacy }] = await query('SELECT COALESCE(MAX(legacy_id), 0) AS maxLegacy FROM mods WHERE server_id = ?', [serverId]);
        const result = await query(
            `INSERT INTO mods (server_id, legacy_id, project_id, name, description, current_version_id)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [serverId, Number(maxLegacy) + 1, project.id, project.name, project.description || '', latest ? latest.id : null]
        );
        return result.insertId;
    }

    async function hideCatalogModForProject(serverId, projectId) {
        await query(
            `UPDATE mods SET moderation_state = 'hidden'
             WHERE server_id = ? AND project_id = ? AND deleted_at IS NULL`,
            [serverId, projectId]
        );
    }

    function canView(row, viewer, testerIds, groupMemberIds) {
        if (row.visibility === 'published') return true;
        if (!viewer) return false;
        const admin = viewer.role === 'administrator' || viewer.role === 'Founder';
        if (viewer.id === row.creator_id || admin) return true;
        if (testerIds.has(viewer.id)) return true;
        if (row.group_id && groupMemberIds.has(viewer.id)) return true;
        return false;
    }

    router.get('/creator/projects', tenant, async (req, res) => {
        const { creator, tester, viewer: viewerName } = req.query;
        const serverId = req.tenant.id;

        let rows;
        if (tester) {
            const testerUser = await userByUsername(serverId, tester);
            if (!testerUser) return res.json([]);
            rows = await query(
                `${PROJECT_SELECT} AND p.server_id = ? AND EXISTS (
                    SELECT 1 FROM project_testers pt WHERE pt.project_id = p.id AND pt.user_id = ?
                ) ORDER BY p.updated_at DESC`,
                [serverId, testerUser.id]
            );
        } else if (creator) {
            const target = await userByUsername(serverId, creator);
            if (!target) return res.json([]);
            rows = await query(
                `${PROJECT_SELECT} AND p.server_id = ? AND p.creator_id = ? ORDER BY p.updated_at DESC`,
                [serverId, target.id]
            );
        } else {
            rows = await query(`${PROJECT_SELECT} AND p.server_id = ? ORDER BY p.updated_at DESC`, [serverId]);
        }

        const viewer = (await userByUsername(serverId, viewerName)) || null;
        if (rows.length) {
            const ids = rows.map((r) => r.id);
            const placeholders = ids.map(() => '?').join(', ');
            const [testerRows, memberRows] = await Promise.all([
                query(`SELECT project_id, user_id FROM project_testers WHERE project_id IN (${placeholders})`, ids),
                query(`SELECT group_id, user_id FROM group_members WHERE group_id IN (${ids.map(() => '?').join(', ')})`,
                    rows.map((r) => r.group_id || 0))
            ]);
            const testerMap = new Map();
            const memberMap = new Map();
            for (const t of testerRows) {
                if (!testerMap.has(t.project_id)) testerMap.set(t.project_id, new Set());
                testerMap.get(t.project_id).add(t.user_id);
            }
            for (const m of memberRows) {
                if (!memberMap.has(m.group_id)) memberMap.set(m.group_id, new Set());
                memberMap.get(m.group_id).add(m.user_id);
            }
            rows = rows.filter((row) => canView(
                row,
                viewer,
                testerMap.get(row.id) || new Set(),
                row.group_id ? (memberMap.get(row.group_id) || new Set()) : new Set()
            ));
        }

        return res.json(await serializeProjects(rows));
    });

    async function resolvePublishGroup(serverId, user, publishAs) {
        if (publishAs === undefined || publishAs === null || publishAs === 'self') {
            return { groupId: null };
        }
        const rows = await query(
            'SELECT * FROM creator_groups WHERE server_id = ? AND public_id = ? AND deleted_at IS NULL LIMIT 1',
            [serverId, String(publishAs)]
        );
        const group = rows[0];
        if (!group) return { error: 'invalid_publish_as' };
        const members = await query(
            'SELECT user_id FROM group_members WHERE group_id = ?',
            [group.id]
        );
        if (!members.some((m) => m.user_id === user.id)) return { error: 'invalid_publish_as' };
        if (group.suspension_until && Date.parse(group.suspension_until) > Date.now()) {
            return { error: 'group_suspended' };
        }
        return { groupId: group.id };
    }

    router.post('/creator/projects', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const body = req.body || {};
        if (typeof body.creator !== 'string' || typeof body.name !== 'string' || !body.name.trim()) {
            return res.status(400).json({ error: 'missing_fields' });
        }
        const user = await userByUsername(req.tenant.id, body.creator.trim());
        if (!user) {
            return res.status(401).json({ error: 'unknown_creator' });
        }
        if (!user.activated_at || user.status !== 'active') {
            return res.status(403).json({ error: 'not_activated' });
        }
        if (await activeSanction(user.id, 'create_project')) {
            return res.status(403).json({ error: 'action_restricted', action: 'create_project' });
        }

        const resolved = await resolvePublishGroup(req.tenant.id, user, body.publishAs);
        if (resolved.error === 'invalid_publish_as') {
            return res.status(400).json({ error: 'invalid_publish_as' });
        }
        if (resolved.error === 'group_suspended') {
            return res.status(403).json({ error: 'group_suspended' });
        }
        if (resolved.groupId && await activeSanction(user.id, 'publish_as_group')) {
            return res.status(403).json({ error: 'action_restricted', action: 'publish_as_group' });
        }

        const publicId = `prj-${Date.now()}`;
        const projectId = await withTransaction(async (conn) => {
            const [result] = await conn.query(
                `INSERT INTO projects
                 (server_id, public_id, creator_id, group_id, name, description, category, cover_url,
                  legacy_version, executable_path, visibility, download_main_url, download_update_url,
                  release_date, release_timezone, countdown_badge, credits, links, requirements, changelog, languages,
                  assets_json, screenshots, videos)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'hidden', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    req.tenant.id, publicId, user.id, resolved.groupId, body.name.trim(),
                    typeof body.description === 'string' ? body.description : '',
                    body.category || 'Otro',
                    body.cover || null,
                    typeof body.version === 'string' && body.version.trim() ? body.version.trim() : '0.1.0',
                    body.executablePath || null,
                    typeof body.downloadMain === 'string' && body.downloadMain.trim() ? body.downloadMain.trim() : null,
                    typeof body.downloadUpdate === 'string' && body.downloadUpdate.trim() ? body.downloadUpdate.trim() : null,
                    typeof body.releasedate === 'string' ? toSqlDateTime(body.releasedate) : null,
                    typeof body.releaseTimezone === 'string' && body.releaseTimezone.trim()
                        ? body.releaseTimezone.trim().slice(0, 64)
                        : null,
                    body.countdownBadge ? 1 : 0,
                    typeof body.credits === 'string' ? body.credits : '',
                    JSON.stringify(Array.isArray(body.links) ? body.links.filter((e) => typeof e === 'string') : []),
                    typeof body.requirements === 'string' ? body.requirements : '',
                    typeof body.changelog === 'string' ? body.changelog : '',
                    JSON.stringify(normalizeLanguages(body.languages)),
                    JSON.stringify(normalizeAssets(body.assets)),
                    JSON.stringify(normalizeScreenshots(body.screenshots)),
                    JSON.stringify(normalizeVideoList(body.videos))
                ]
            );
            const newId = result.insertId;
            const tags = Array.isArray(body.tags) ? body.tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().slice(0, 80)) : [];
            for (const tag of [...new Set(tags)]) {
                await conn.query('INSERT IGNORE INTO project_tags (project_id, tag) VALUES (?, ?)', [newId, tag]);
            }
            return newId;
        });

        const rows = await query(`${PROJECT_SELECT} AND p.id = ?`, [projectId]);
        const [serialized] = await serializeProjects(rows);
        return res.status(201).json({ project: serialized });
    });

    async function findProject(serverId, publicId) {
        const rows = await query(`${PROJECT_SELECT} AND p.server_id = ? AND p.public_id = ? LIMIT 1`, [serverId, publicId]);
        return rows[0] || null;
    }

    async function ownerIsActivated(project) {
        if (!project?.creator_id) return false;
        const rows = await query('SELECT activated_at, status FROM users WHERE id = ? LIMIT 1', [project.creator_id]);
        return !!(rows[0] && rows[0].activated_at && rows[0].status === 'active');
    }

    // (§156/§220) La cuenta pendiente no crea en el PCN; el dueño del
    // proyecto debe estar activado para editarlo o publicar contenido.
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

    router.patch('/creator/projects/:id', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) {
            return res.status(404).json({ error: 'not_found' });
        }
        const body = req.body || {};
        if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
            return res.status(400).json({ error: 'missing_fields' });
        }

        const sets = [];
        const params = [];
        const textFields = {
            name: 'name', description: 'description', category: 'category', cover: 'cover_url',
            version: 'legacy_version', executablePath: 'executable_path', releasedate: 'release_date',
            releaseTimezone: 'release_timezone',
            credits: 'credits', requirements: 'requirements', changelog: 'changelog',
            downloadMain: 'download_main_url', downloadUpdate: 'download_update_url'
        };
        if (body.releaseTimezone !== undefined && body.releaseTimezone !== null
            && (typeof body.releaseTimezone !== 'string' || body.releaseTimezone.length > 64)) {
            return res.status(400).json({ error: 'invalid_release_timezone' });
        }
        for (const [field, column] of Object.entries(textFields)) {
            if (body[field] !== undefined) {
                sets.push(`${column} = ?`);
                params.push(field === 'name'
                    ? body[field].trim()
                    : field === 'releasedate'
                        ? toSqlDateTime(body[field])
                        : body[field]);
            }
        }
        if (body.countdownBadge !== undefined) {
            sets.push('countdown_badge = ?');
            params.push(body.countdownBadge ? 1 : 0);
        }
        if (Array.isArray(body.languages)) {
            sets.push('languages = ?');
            params.push(JSON.stringify(normalizeLanguages(body.languages)));
        }
        if (body.screenshots !== undefined) {
            sets.push('screenshots = ?');
            params.push(JSON.stringify(normalizeScreenshots(body.screenshots)));
        }
        if (body.videos !== undefined) {
            sets.push('videos = ?');
            params.push(JSON.stringify(normalizeVideoList(body.videos)));
        }
        if (body.assets !== undefined) {
            sets.push('assets_json = ?');
            params.push(JSON.stringify(normalizeAssets(body.assets)));
        }
        if (body.links !== undefined) {
            sets.push('links = ?');
            params.push(JSON.stringify(Array.isArray(body.links) ? body.links.filter((e) => typeof e === 'string') : []));
        }

        let publishGroupId = project.group_id;
        if (body.publishAs !== undefined && body.publishAs !== null) {
            if (body.publishAs === 'self') {
                publishGroupId = null;
            } else {
                const creatorRows = await query('SELECT * FROM users WHERE id = ? LIMIT 1', [project.creator_id]);
                const resolved = await resolvePublishGroup(req.tenant.id, creatorRows[0], body.publishAs);
                if (resolved.error === 'invalid_publish_as') {
                    return res.status(400).json({ error: 'invalid_publish_as' });
                }
                if (resolved.error === 'group_suspended') {
                    return res.status(403).json({ error: 'group_suspended' });
                }
                publishGroupId = resolved.groupId;
            }
            sets.push('group_id = ?');
            params.push(publishGroupId);
        }

        await withTransaction(async (conn) => {
            if (sets.length) {
                await conn.query(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`, [...params, project.id]);
            }
            if (Array.isArray(body.tags)) {
                await conn.query('DELETE FROM project_tags WHERE project_id = ?', [project.id]);
                for (const tag of [...new Set(body.tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().slice(0, 80)))]) {
                    await conn.query('INSERT IGNORE INTO project_tags (project_id, tag) VALUES (?, ?)', [project.id, tag]);
                }
            }
        });

        const rows = await query(`${PROJECT_SELECT} AND p.id = ?`, [project.id]);
        const [serialized] = await serializeProjects(rows);
        return res.json({ project: serialized });
    });

    async function listVersions(projectId) {
        const rows = await query(
            'SELECT * FROM project_versions WHERE project_id = ? AND deleted_at IS NULL ORDER BY id',
            [projectId]
        );
        return rows.map(serializeVersion);
    }

    function versionLockError(versions, target) {
        const latest = versions[versions.length - 1];
        const release = Date.parse(target.release_at || '');
        const scheduled = Number.isFinite(release) && release > Date.now();
        return !latest || (String(latest.id) !== String(target.id) && !scheduled);
    }

    router.post('/creator/projects/:id/versions', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const body = req.body || {};
        const version = typeof body.version === 'string' ? body.version.trim() : '';
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!version && !name) {
            return res.status(400).json({ error: 'missing_fields' });
        }

        const existing = await listVersions(project.id);
        const duplicated = existing.some((entry) => (
            (name && String(entry.name || '').toLowerCase() === name.toLowerCase())
            || (version && String(entry.version || '').toLowerCase() === version.toLowerCase())
        ));
        if (duplicated) {
            return res.status(400).json({ error: 'duplicate_version' });
        }

        const releaseAt = typeof body.releaseAt === 'string' && body.releaseAt ? new Date(body.releaseAt) : null;
        try {
            await query(
                `INSERT INTO project_versions
                 (project_id, version, name, changelog, release_at, show_dates, created_by, download_url, checksum, file_size)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    project.id, version, name,
                    typeof body.changelog === 'string' ? body.changelog : '',
                    releaseAt && !Number.isNaN(releaseAt.getTime()) ? releaseAt : null,
                    body.showCountdown !== false ? 1 : 0,
                    project.creator_id,
                    typeof body.downloadUrl === 'string' && body.downloadUrl.trim() ? body.downloadUrl.trim().slice(0, 2048) : null,
                    typeof body.checksum === 'string' && body.checksum.trim() ? body.checksum.trim().slice(0, 128) : null,
                    Number.isFinite(Number(body.fileSize)) && Number(body.fileSize) > 0 ? Math.floor(Number(body.fileSize)) : null
                ]
            );
        } catch (error) {
            // Carrera: otro alta simultánea con el mismo número/nombre ya
            // insertó (UNIQUE proyecto+versión) → mismo contrato 400.
            if (error.code === 'ER_DUP_ENTRY') {
                return res.status(400).json({ error: 'duplicate_version' });
            }
            throw error;
        }
        const versions = await listVersions(project.id);
        return res.status(201).json({ version: versions[versions.length - 1], versions });
    });

    router.patch('/creator/projects/:id/versions/:versionId', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const rows = await query(
            'SELECT * FROM project_versions WHERE project_id = ? AND deleted_at IS NULL ORDER BY id',
            [project.id]
        );
        const target = rows.find((entry) => String(entry.id) === String(req.params.versionId));
        if (!target) return res.status(404).json({ error: 'version_not_found' });
        if (versionLockError(rows, target)) {
            return res.status(409).json({ error: 'version_locked' });
        }

        const body = req.body || {};
        const nextVersion = typeof body.version === 'string' ? body.version.trim() : target.version;
        const nextName = typeof body.name === 'string' ? body.name.trim() : (target.name || '');
        const duplicated = rows.some((entry) => (
            String(entry.id) !== String(target.id)
            && ((nextName && String(entry.name || '').toLowerCase() === nextName.toLowerCase())
                || (nextVersion && String(entry.version || '').toLowerCase() === nextVersion.toLowerCase()))
        ));
        if (duplicated) {
            return res.status(400).json({ error: 'duplicate_version' });
        }

        const releaseAt = typeof body.releaseAt === 'string'
            ? (body.releaseAt ? new Date(body.releaseAt) : null)
            : target.release_at;
        await query(
            `UPDATE project_versions
             SET version = ?, name = ?, changelog = ?, release_at = ?, show_dates = ?,
                 download_url = COALESCE(?, download_url), checksum = COALESCE(?, checksum), file_size = COALESCE(?, file_size)
             WHERE id = ?`,
            [
                nextVersion,
                nextName,
                typeof body.changelog === 'string' ? body.changelog : (target.changelog || ''),
                releaseAt && !Number.isNaN(new Date(releaseAt).getTime()) ? new Date(releaseAt) : null,
                body.showCountdown !== undefined ? (body.showCountdown ? 1 : 0) : (target.show_dates ? 1 : 0),
                typeof body.downloadUrl === 'string' && body.downloadUrl.trim() ? body.downloadUrl.trim().slice(0, 2048) : null,
                typeof body.checksum === 'string' && body.checksum.trim() ? body.checksum.trim().slice(0, 128) : null,
                Number.isFinite(Number(body.fileSize)) && Number(body.fileSize) > 0 ? Math.floor(Number(body.fileSize)) : null,
                target.id
            ]
        );
        const versions = await listVersions(project.id);
        return res.json({ version: versions.find((v) => String(v.id) === String(target.id)), versions });
    });

    router.delete('/creator/projects/:id/versions/:versionId', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const rows = await query(
            'SELECT * FROM project_versions WHERE project_id = ? AND deleted_at IS NULL ORDER BY id',
            [project.id]
        );
        const target = rows.find((entry) => String(entry.id) === String(req.params.versionId));
        if (!target) return res.status(404).json({ error: 'version_not_found' });
        if (versionLockError(rows, target)) {
            return res.status(409).json({ error: 'version_locked' });
        }

        await query('UPDATE project_versions SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [target.id]);
        return res.json({ versions: await listVersions(project.id) });
    });

    router.post('/creator/projects/:id/visibility', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const { visibility } = req.body || {};
        if (!VISIBILITIES.includes(visibility)) {
            return res.status(400).json({ error: 'invalid_visibility' });
        }

        if (visibility === 'published' && project.group_id) {
            const groups = await query(
                'SELECT suspension_until FROM creator_groups WHERE id = ? LIMIT 1',
                [project.group_id]
            );
            const group = groups[0];
            if (group?.suspension_until && Date.parse(group.suspension_until) > Date.now()) {
                return res.status(403).json({ error: 'group_suspended' });
            }
            if (await activeSanction(project.creator_id, 'publish_as_group')) {
                return res.status(403).json({ error: 'action_restricted', action: 'publish_as_group' });
            }
        }

        await query('UPDATE projects SET visibility = ? WHERE id = ?', [visibility, project.id]);
        if (visibility === 'published') {
            await upsertCatalogModForProject(req.tenant.id, project);
        } else {
            await hideCatalogModForProject(req.tenant.id, project.id);
        }
        const rows = await query(`${PROJECT_SELECT} AND p.id = ?`, [project.id]);
        const [serialized] = await serializeProjects(rows);
        return res.json({ project: serialized });
    });

    // --- Grupos e invitaciones (migrado del mock en §223) ---
    const GROUP_NAME_MAX = 50;
    const GROUP_DESCRIPTION_MAX = 500;
    const GROUP_IMAGE_MAX_LENGTH = 9_000_000;
    const GROUP_LOGO_PATTERN = /^data:image\/(?:png|gif);base64,[A-Za-z0-9+/=\r\n]+$/;
    const GROUP_BANNER_PATTERN = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/;
    // Los visuales hospedados llegan como URL, no como data URL.
    const GROUP_IMAGE_URL_PATTERN = /^https?:\/\/[^\s"'<>]{1,2000}$/i;

    function slugifyGroupName(value) {
        const slug = String(value || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 40);
        return slug || 'grupo';
    }

    function isValidGroupImage(value, kind) {
        if (typeof value !== 'string') return false;
        if (GROUP_IMAGE_URL_PATTERN.test(value)) return value.length <= 2048;
        if (value.length > GROUP_IMAGE_MAX_LENGTH) return false;
        return (kind === 'logo' ? GROUP_LOGO_PATTERN : GROUP_BANNER_PATTERN).test(value);
    }

    function normalizeInvitedIds(value) {
        if (value === undefined || value === null) return [];
        if (!Array.isArray(value)) return null;
        const ids = [];
        for (const entry of value) {
            if (typeof entry !== 'number' && typeof entry !== 'string') return null;
            const text = String(entry).trim();
            if (!text) return null;
            if (!ids.includes(text)) ids.push(text);
        }
        return ids;
    }

    function generateGroupCode() {
        const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        const bytes = randomBytes(8);
        let token = '';
        for (let i = 0; i < 8; i += 1) token += alphabet[bytes[i] % alphabet.length];
        return `GRP-${token}`;
    }

    async function findUserFlexible(serverId, value) {
        if (value === null || value === undefined || value === '') return null;
        const numeric = Number(value);
        if (Number.isInteger(numeric) && numeric > 0 && String(value).trim() === String(numeric)) {
            const byId = await query('SELECT * FROM users WHERE server_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1', [serverId, numeric]);
            if (byId.length) return byId[0];
        }
        const rows = await query(
            'SELECT * FROM users WHERE server_id = ? AND (public_id = ? OR username = ?) AND deleted_at IS NULL LIMIT 1',
            [serverId, String(value), String(value)]
        );
        return rows[0] || null;
    }

    async function findGroupRow(serverId, publicId) {
        const rows = await query(
            'SELECT * FROM creator_groups WHERE server_id = ? AND public_id = ? AND deleted_at IS NULL LIMIT 1',
            [serverId, String(publicId)]
        );
        return rows[0] || null;
    }

    async function loadGroupMembers(groupId) {
        return query(
            `SELECT u.* FROM group_members gm JOIN users u ON u.id = gm.user_id
             WHERE gm.group_id = ? ORDER BY gm.joined_at, u.id`,
            [groupId]
        );
    }

    async function serializeGroup(row) {
        const members = await loadGroupMembers(row.id);
        const owner = members.find((m) => m.id === row.owner_id) || null;
        const suspended = row.suspension_until ? Date.parse(row.suspension_until) > Date.now() : !!row.suspension_by;
        return {
            id: row.public_id,
            name: row.name,
            description: row.description || '',
            logo: row.logo_url || null,
            banner: row.banner_url || null,
            handle: row.handle,
            inviteCode: row.invite_code,
            ownerId: owner ? owner.public_id : row.owner_id,
            owner: owner ? toPublicUser(owner) : null,
            members: members.map(toPublicUser),
            memberCount: members.length,
            createdAt: toIsoDateTime(row.created_at),
            suspendedUntil: suspended ? toIsoOrEmpty(row.suspension_until) : null,
            suspendedBy: suspended ? (row.suspension_by || null) : null
        };
    }

    async function serializeRequest(row) {
        const groupRows = row.group_id ? await query('SELECT * FROM creator_groups WHERE id = ? LIMIT 1', [row.group_id]) : [];
        const group = groupRows[0] || null;
        const invitedByRows = row.invited_by_id ? await query('SELECT * FROM users WHERE id = ? LIMIT 1', [row.invited_by_id]) : [];
        const targetRows = row.user_id ? await query('SELECT * FROM users WHERE id = ? LIMIT 1', [row.user_id]) : [];
        const memberCount = group ? (await loadGroupMembers(group.id)).length : 0;
        return {
            id: row.public_id,
            type: 'group_invite',
            status: row.status,
            groupId: group ? group.public_id : null,
            userId: targetRows[0] ? targetRows[0].public_id : row.user_id,
            groupName: group ? group.name : null,
            invitedBy: invitedByRows[0] ? toPublicUser(invitedByRows[0]) : null,
            memberCount,
            createdAt: toIsoDateTime(row.created_at)
        };
    }

    async function registerGroupInvitation(serverId, groupRow, senderRow, rawUserId) {
        const target = await findUserFlexible(serverId, rawUserId);
        if (!target) return { error: 'user_not_found' };
        if (!target.activated_at || target.status !== 'active') return { error: 'not_activated' };
        // Preferencia de privacidad del invitado (§7.2 small_notes): se aplica
        // en el backend, no sólo en la UI.
        if (target.allow_group_invites === 0) return { error: 'invites_blocked' };
        if (target.id === senderRow.id || target.id === groupRow.owner_id) return { error: 'creator_cannot_be_invited' };
        const members = await loadGroupMembers(groupRow.id);
        if (members.some((m) => m.id === target.id)) return { error: 'already_member' };
        const existing = await query(
            'SELECT id FROM group_invitations WHERE group_id = ? AND user_id = ? AND status = ? LIMIT 1',
            [groupRow.id, target.id, 'pending']
        );
        if (existing.length) return { error: 'already_invited' };
        const publicId = `req-${Date.now()}-${randomBytes(4).toString('hex')}`;
        const result = await query(
            'INSERT INTO group_invitations (server_id, public_id, group_id, user_id, invited_by_id) VALUES (?, ?, ?, ?, ?)',
            [serverId, publicId, groupRow.id, target.id, senderRow.id]
        );
        const rows = await query('SELECT * FROM group_invitations WHERE id = ? LIMIT 1', [result.insertId]);
        return { request: rows[0] };
    }

    router.get('/creator/groups', tenant, async (req, res) => {
        const user = req.query.creator ? await userByUsername(req.tenant.id, String(req.query.creator)) : null;
        if (!user) return res.json([]);
        const rows = await query(
            `SELECT g.* FROM creator_groups g
             WHERE g.server_id = ? AND g.deleted_at IS NULL
               AND EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = g.id AND gm.user_id = ?)
             ORDER BY g.created_at, g.id`,
            [req.tenant.id, user.id]
        );
        const serialized = [];
        for (const row of rows) serialized.push(await serializeGroup(row));
        return res.json(serialized);
    });

    router.post('/creator/groups', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const body = req.body || {};
        if (typeof body.creator !== 'string'
            || typeof body.name !== 'string' || !body.name.trim()
            || typeof body.description !== 'string' || !body.description.trim()) {
            return res.status(400).json({ error: 'missing_fields' });
        }
        if (body.logo != null && !isValidGroupImage(body.logo, 'logo')) {
            return res.status(400).json({ error: 'invalid_logo' });
        }
        if (body.banner != null && !isValidGroupImage(body.banner, 'banner')) {
            return res.status(400).json({ error: 'invalid_banner' });
        }
        const invitedUserIds = normalizeInvitedIds(body.invitedUserIds);
        if (invitedUserIds === null) {
            return res.status(400).json({ error: 'invalid_invites' });
        }
        const userRow = req.sessionUser;
        if (!userRow.activated_at || userRow.status !== 'active') {
            return res.status(403).json({ error: 'not_activated' });
        }
        if (await activeSanction(userRow.id, 'create_group')) {
            return res.status(403).json({ error: 'action_restricted', action: 'create_group' });
        }

        const name = body.name.trim().slice(0, GROUP_NAME_MAX);
        const baseHandle = slugifyGroupName(name);
        let handle = baseHandle;
        for (let suffix = 2; ; suffix += 1) {
            const taken = await query('SELECT id FROM creator_groups WHERE server_id = ? AND handle = ? LIMIT 1', [req.tenant.id, handle]);
            if (!taken.length) break;
            handle = `${baseHandle}-${suffix}`;
        }
        let inviteCode = generateGroupCode();
        for (let attempt = 0; attempt < 5; attempt += 1) {
            const taken = await query('SELECT id FROM creator_groups WHERE server_id = ? AND invite_code = ? LIMIT 1', [req.tenant.id, inviteCode]);
            if (!taken.length) break;
            inviteCode = generateGroupCode();
        }
        const publicId = `grp-${Date.now()}-${randomBytes(4).toString('hex')}`;
        const groupId = await withTransaction(async (conn) => {
            const [result] = await conn.query(
                `INSERT INTO creator_groups (server_id, public_id, name, handle, description, logo_url, banner_url, owner_id, invite_code)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [req.tenant.id, publicId, name, handle, body.description.trim().slice(0, GROUP_DESCRIPTION_MAX), body.logo || null, body.banner || null, userRow.id, inviteCode]
            );
            await conn.query('INSERT IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)', [result.insertId, userRow.id]);
            return result.insertId;
        });
        const groupRow = (await query('SELECT * FROM creator_groups WHERE id = ? LIMIT 1', [groupId]))[0];

        const created = [];
        const failed = [];
        for (const rawId of invitedUserIds) {
            const outcome = await registerGroupInvitation(req.tenant.id, groupRow, userRow, rawId);
            if (outcome.request) {
                created.push(await serializeRequest(outcome.request));
            } else {
                failed.push({ userId: rawId, error: outcome.error });
            }
        }
        return res.status(201).json({
            group: await serializeGroup(groupRow),
            invitations: { created, failed }
        });
    });

    router.post('/creator/groups/join', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const { code } = req.body || {};
        if (typeof code !== 'string' || !code.trim()) {
            return res.status(400).json({ error: 'missing_fields' });
        }
        const group = (await query(
            'SELECT * FROM creator_groups WHERE server_id = ? AND invite_code = ? AND deleted_at IS NULL LIMIT 1',
            [req.tenant.id, code.trim().toUpperCase()]
        ))[0];
        if (!group) return res.status(404).json({ error: 'invalid_group_code' });
        const members = await loadGroupMembers(group.id);
        if (members.some((m) => m.id === req.sessionUser.id)) {
            return res.status(400).json({ error: 'already_member' });
        }
        await query('INSERT IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)', [group.id, req.sessionUser.id]);
        return res.json({ group: await serializeGroup(group) });
    });

    router.post('/creator/groups/:id/invite', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const group = await findGroupRow(req.tenant.id, req.params.id);
        if (!group) return res.status(404).json({ error: 'group_not_found' });
        if (req.sessionUser.id !== group.owner_id) {
            return res.status(403).json({ error: 'forbidden' });
        }
        if (await activeSanction(req.sessionUser.id, 'send_invitation')) {
            return res.status(403).json({ error: 'action_restricted', action: 'send_invitation' });
        }
        const senderRow = (await query('SELECT * FROM users WHERE id = ? LIMIT 1', [req.sessionUser.id]))[0];
        const outcome = await registerGroupInvitation(req.tenant.id, group, senderRow, (req.body || {}).userId);
        if (outcome.error) {
            const status = outcome.error === 'user_not_found' ? 404 : outcome.error === 'invites_blocked' ? 403 : 400;
            return res.status(status).json({ error: outcome.error });
        }
        return res.status(201).json({ request: await serializeRequest(outcome.request) });
    });

    router.post('/creator/groups/:id/leave', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const group = await findGroupRow(req.tenant.id, req.params.id);
        if (!group) return res.status(404).json({ error: 'group_not_found' });
        const members = await loadGroupMembers(group.id);
        if (!members.some((m) => m.id === req.sessionUser.id)) {
            return res.status(404).json({ error: 'not_a_member' });
        }
        if (group.owner_id === req.sessionUser.id) {
            return res.status(400).json({ error: 'owner_cannot_leave' });
        }
        await query('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', [group.id, req.sessionUser.id]);
        return res.json({ ok: true });
    });

    router.get('/creator/requests', tenant, async (req, res) => {
        const user = req.query.creator ? await userByUsername(req.tenant.id, String(req.query.creator)) : null;
        if (!user) return res.json([]);
        const rows = await query(
            'SELECT * FROM group_invitations WHERE server_id = ? AND user_id = ? AND status = ? ORDER BY created_at, id',
            [req.tenant.id, user.id, 'pending']
        );
        const serialized = [];
        for (const row of rows) serialized.push(await serializeRequest(row));
        return res.json(serialized);
    });

    router.post('/creator/requests/:id/respond', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const rows = await query(
            'SELECT * FROM group_invitations WHERE server_id = ? AND public_id = ? LIMIT 1',
            [req.tenant.id, String(req.params.id)]
        );
        const request = rows[0];
        if (!request || request.status !== 'pending') {
            return res.status(404).json({ error: 'request_not_found' });
        }
        if (request.user_id !== req.sessionUser.id) {
            return res.status(403).json({ error: 'forbidden' });
        }
        const action = (req.body || {}).action;
        if (action === 'accept') {
            const group = (await query('SELECT * FROM creator_groups WHERE id = ? AND deleted_at IS NULL LIMIT 1', [request.group_id]))[0];
            if (!group) return res.status(404).json({ error: 'group_not_found' });
            await query('INSERT IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)', [group.id, req.sessionUser.id]);
            await query('UPDATE group_invitations SET status = ?, responded_at = UTC_TIMESTAMP(3) WHERE id = ?', ['accepted', request.id]);
            return res.json({ group: await serializeGroup(group) });
        }
        if (action === 'decline') {
            await query('UPDATE group_invitations SET status = ?, responded_at = UTC_TIMESTAMP(3) WHERE id = ?', ['declined', request.id]);
            return res.json({ ok: true });
        }
        return res.status(400).json({ error: 'invalid_action' });
    });

    return router;
}
