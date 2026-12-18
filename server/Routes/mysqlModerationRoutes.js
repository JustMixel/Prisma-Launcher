import express from 'express';
import { getPool, query } from '../db/mysql/pool.js';
import { sessionAuth, requireSession, requireClaimMatchesSession, isPrivilegedRole } from '../utils/sessionAuth.js';
import { validFounderAssertionFromRequest } from '../utils/globalFounder.js';
import { toIsoDateTime } from '../utils/serverDates.js';
import { toPublicUser } from '../services/authService.js';

// Moderación administrativa sobre MySQL (Etapa 5): sanciones de cuenta,
// restricciones granulares por acción, visibilidad/eliminación de mods
// de la Store, suspensión de grupos (PCN y catálogo), registro de
// moderación por actor y ascensos de rol — mismo contrato que el mock.
// El actor se resuelve por username (`creator`) como hoy; la sesión
// firmada reemplaza ese campo cuando el frontend pase el token (§3).

const PROFILE_STATUSES = new Set(['active', 'inactive', 'suspended']);
const SANCTION_ACTIONS = ['create_post', 'comment', 'reply', 'send_invitation', 'create_group', 'publish_as_group', 'create_project'];

const ACTION_TO_DB = {
    ban: 'ban_user',
    unban: 'unban_user',
    hide: 'hide_mod',
    unhide: 'unhide_mod',
    delete: 'delete_mod',
    suspend: 'suspend_group',
    unsuspend: 'unsuspend_group'
};
const ACTION_FROM_DB = Object.fromEntries(Object.entries(ACTION_TO_DB).map(([mock, db]) => [db, mock]));

function isAdminRole(role) {
    const r = String(role || '').toLowerCase();
    return r === 'administrator' || r === 'founder';
}

export default function createMysqlModerationRouter(getTenant) {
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

    async function resolveUser(serverId, value) {
        if (value == null || value === '') return null;
        const numeric = Number(value);
        if (Number.isInteger(numeric) && numeric > 0) {
            const byId = await query(
                'SELECT * FROM users WHERE server_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
                [serverId, numeric]
            );
            if (byId.length) return byId[0];
        }
        const text = String(value).trim();
        const rows = await query(
            'SELECT * FROM users WHERE server_id = ? AND (public_id = ? OR username = ?) AND deleted_at IS NULL LIMIT 1',
            [serverId, text, text]
        );
        return rows[0] || null;
    }

    async function resolveActor(req, res, { creatorFields = ['body'] } = {}) {
        // Con sesión valida el actor ES la sesión: el cuerpo no
        // puede suplantar a otro administrador (§221).
        if (req.sessionUser) {
            if (!isAdminRole(req.sessionUser.role)) {
                res.status(403).json({ error: 'forbidden' });
                return null;
            }
            return req.sessionUser;
        }
        const raw = creatorFields
            .map((where) => (where === 'body' ? (req.body || {}).creator : (req.query || {}).creator))
            .find(Boolean);
        const viewer = await userByUsername(req.tenant.id, raw);
        if (!viewer) {
            res.status(401).json({ error: 'unknown_creator' });
            return null;
        }
        if (!isAdminRole(viewer.role)) {
            res.status(403).json({ error: 'forbidden' });
            return null;
        }
        return viewer;
    }

    // Cuenta fundadora protegida (§236): sin una aserción firmada válida
    // del emisor oficial, ni otro fundador local puede tocar su estado,
    // sanciones o rol por API. Con aserción, el UPDATE va en una conexión
    // con la variable que los triggers de la migración 018 aceptan.
    function founderChangeBlocked(req, target) {
        return Boolean(target?.is_protected_founder) && !validFounderAssertionFromRequest(req);
    }

    // Ningún rol inferior toca a un Founder (§238): sobre una cuenta con
    // rol Founder sólo puede actuar otro Founder (o la aserción firmada
    // del emisor, que ya cubre a la protegida). El administrador modera
    // el resto de la red, no a los fundadores.
    function lowerRoleCannotTouchFounder(actor, target, req) {
        return String(target?.role || '').toLowerCase() === 'founder'
            && String(actor?.role || '').toLowerCase() !== 'founder'
            && !validFounderAssertionFromRequest(req || {});
    }

    async function updateUserRow(sql, params, allowProtected) {
        if (!allowProtected) {
            await query(sql, params);
            return;
        }
        const conn = await getPool().getConnection();
        try {
            await conn.query('SET @prisma_allow_protected_founder_change = 1');
            await conn.query(sql, params);
        } finally {
            conn.release();
        }
    }

    async function recordModeration({ serverId, action, targetType, targetId, targetKey, targetName, by, meta = {} }) {
        await query(
            `INSERT INTO moderation_log
             (server_id, actor_id, actor_username, action, target_type, target_id, details)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                serverId, by.id, by.username, ACTION_TO_DB[action] || action, targetType, targetId,
                JSON.stringify({ targetKey: String(targetKey ?? targetId), targetName: String(targetName ?? targetId), ...meta })
            ]
        );
    }

    function serializeEntry(row, extra = {}) {
        const details = (() => {
            try {
                return row.details ? JSON.parse(row.details) : {};
            } catch {
                return {};
            }
        })();
        return {
            id: String(row.id),
            kind: row.target_type,
            action: ACTION_FROM_DB[row.action] || row.action,
            targetId: details.targetKey ?? row.target_id,
            targetName: details.targetName ?? row.target_id,
            byId: row.actor_id,
            byUsername: row.actor_username,
            at: toIsoDateTime(row.created_at),
            ...extra
        };
    }

    async function deriveEntries(serverId, actorIdOrNull, kind) {
        const params = [serverId, kind];
        let sql = "SELECT * FROM moderation_log WHERE server_id = ? AND target_type = ?";
        if (actorIdOrNull != null) {
            sql += ' AND actor_id = ?';
            params.push(actorIdOrNull);
        }
        sql += ' ORDER BY id DESC';
        const rows = await query(sql, params);

        const latestByTarget = new Map();
        for (const row of rows) {
            if (!latestByTarget.has(row.target_id)) latestByTarget.set(row.target_id, row);
        }

        const entries = [];
        for (const row of latestByTarget.values()) {
            const action = ACTION_FROM_DB[row.action] || row.action;
            if (kind === 'user') {
                if (action !== 'ban') continue;
                const users = await query(
                    'SELECT username, status FROM users WHERE id = ? LIMIT 1',
                    [row.target_id]
                );
                const user = users[0];
                if (!user || String(user.status || '').toLowerCase() !== 'suspended') continue;
                entries.push(serializeEntry(row, { state: 'banned', detail: `@${user.username}` }));
            } else if (kind === 'mod') {
                if (action === 'hide') {
                    const mods = await query(
                        "SELECT moderation_state FROM mods WHERE id = ? LIMIT 1",
                        [row.target_id]
                    );
                    if (!mods.length || mods[0].moderation_state !== 'hidden') continue;
                    entries.push(serializeEntry(row, { state: 'hidden', detail: 'Oculto de la Store' }));
                } else if (action === 'delete') {
                    entries.push(serializeEntry(row, { state: 'deleted', detail: 'Eliminado de la Store' }));
                }
            } else if (kind === 'group') {
                if (action !== 'suspend') continue;
                const details = (() => { try { return row.details ? JSON.parse(row.details) : {}; } catch { return {}; } })();
                const key = String(details.targetKey ?? row.target_id);
                const state = await groupSuspensionState(serverId, key);
                if (!state.suspended) continue;
                entries.push(serializeEntry(row, {
                    state: state.until ? 'suspended' : 'suspended-permanent',
                    until: state.until,
                    detail: state.until ? `Suspendido hasta ${state.until}` : 'Suspensión permanente'
                }));
            }
        }
        return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    }

    async function resolveGroup(serverId, groupKey) {
        const key = String(groupKey);
        if (key.startsWith('catalog-')) {
            const legacyId = Number(key.slice('catalog-'.length)) || 0;
            const rows = await query(
                'SELECT * FROM devgroups WHERE server_id = ? AND legacy_id = ? LIMIT 1',
                [serverId, legacyId]
            );
            return rows.length ? { kind: 'catalog', row: rows[0], key } : { kind: 'catalog', row: null, key };
        }
        const rows = await query(
            'SELECT * FROM creator_groups WHERE server_id = ? AND public_id = ? AND deleted_at IS NULL LIMIT 1',
            [serverId, key]
        );
        return { kind: 'group', row: rows[0] || null, key };
    }

    async function groupSuspensionState(serverId, groupKey) {
        const { kind, row } = await resolveGroup(serverId, groupKey);
        if (!row) return { suspended: false, until: null };
        const untilRaw = row.suspension_until;
        const byId = row.suspension_by;
        const hasSuspension = kind === 'catalog'
            ? (untilRaw != null || byId != null)
            : (untilRaw != null || byId != null);
        if (!hasSuspension) return { suspended: false, until: null };
        const until = untilRaw ? toIsoDateTime(untilRaw) : null;
        const suspended = !until || Date.parse(until) > Date.now();
        return { suspended, until };
    }

    async function findMod(serverId, paramId) {
        const numeric = Number(paramId);
        let rows = [];
        if (Number.isInteger(numeric) && numeric > 0) {
            rows = await query(
                'SELECT * FROM mods WHERE server_id = ? AND (legacy_id = ? OR id = ?) LIMIT 1',
                [serverId, numeric, numeric]
            );
        }
        return rows[0] || null;
    }

    // --- Estado de cuenta ---
    router.patch('/users/:userId/status', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const viewer = await resolveActor(req, res);
        if (!viewer) return;

        const target = await resolveUser(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        if (viewer.id === target.id) {
            return res.status(400).json({ error: 'cannot_sanction_self' });
        }
        if (founderChangeBlocked(req, target)) {
            return res.status(403).json({ error: 'protected_founder' });
        }
        if (lowerRoleCannotTouchFounder(viewer, target, req)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        const nextStatus = String((req.body || {}).status || '').toLowerCase();
        if (!PROFILE_STATUSES.has(nextStatus)) {
            return res.status(400).json({ error: 'invalid_status' });
        }

        await updateUserRow(
            `UPDATE users SET status = ?,
             activated_at = CASE WHEN ? = 'active' THEN COALESCE(activated_at, UTC_TIMESTAMP(3)) ELSE NULL END
             WHERE id = ?`,
            [nextStatus, nextStatus, target.id],
            Boolean(target.is_protected_founder)
        );
        await recordModeration({
            serverId: req.tenant.id,
            action: nextStatus === 'suspended' ? 'ban' : 'unban',
            targetType: 'user',
            targetId: target.id,
            targetKey: target.id,
            targetName: target.display_name || target.username,
            by: viewer
        });

        const updated = await resolveUser(req.tenant.id, target.id);
        const all = await query(
            'SELECT * FROM users WHERE server_id = ? AND deleted_at IS NULL ORDER BY username',
            [req.tenant.id]
        );
        return res.json({ profile: toPublicUser(updated), users: all.map(toPublicUser) });
    });

    // --- Sanciones granulares ---
    router.patch('/users/:userId/sanctions', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const viewer = await resolveActor(req, res);
        if (!viewer) return;

        const target = await resolveUser(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        if (founderChangeBlocked(req, target)) {
            return res.status(403).json({ error: 'protected_founder' });
        }
        if (lowerRoleCannotTouchFounder(viewer, target, req)) {
            return res.status(403).json({ error: 'forbidden' });
        }

        const { sanctions } = req.body || {};
        if (!sanctions || typeof sanctions !== 'object' || Array.isArray(sanctions)) {
            return res.status(400).json({ error: 'invalid_sanctions' });
        }

        for (const action of SANCTION_ACTIONS) {
            if (!(action in sanctions)) continue;
            const value = sanctions[action];
            if (value === null) {
                await query('DELETE FROM user_sanctions WHERE user_id = ? AND action = ?', [target.id, action]);
                continue;
            }
            const until = value && typeof value === 'object' ? (value.until ?? null) : null;
            if (until !== null && !Number.isFinite(Date.parse(until))) {
                return res.status(400).json({ error: 'invalid_sanction_duration' });
            }
            await query(
                `INSERT INTO user_sanctions (user_id, action, until_at, granted_by_id, granted_by_username, granted_at)
                 VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3))
                 ON DUPLICATE KEY UPDATE
                   until_at = VALUES(until_at), granted_by_id = VALUES(granted_by_id),
                   granted_by_username = VALUES(granted_by_username), granted_at = VALUES(granted_at)`,
                [target.id, action, until ? new Date(until) : null, viewer.id, viewer.username]
            );
        }

        const rows = await query('SELECT * FROM user_sanctions WHERE user_id = ?', [target.id]);
        const out = {};
        for (const row of rows) {
            out[row.action] = {
                until: toIsoDateTime(row.until_at),
                by: row.granted_by_id,
                byUsername: row.granted_by_username,
                at: toIsoDateTime(row.granted_at)
            };
        }
        return res.json({ sanctions: out });
    });

    // --- Mods de la Store ---
    // Reporte de borrado: junta toda la data viva del mod antes de marcarlo
    // eliminado, para no perderla cuando ya no se pueda consultar por las vías
    // normales.
    async function buildModDeletionReport(serverId, mod) {
        const project = mod.project_id
            ? (await query('SELECT * FROM projects WHERE id = ? LIMIT 1', [mod.project_id]))[0] || null
            : null;
        const versions = mod.project_id
            ? await query('SELECT * FROM project_versions WHERE project_id = ? ORDER BY id', [mod.project_id])
            : [];
        const assets = await query('SELECT * FROM mod_assets WHERE mod_id = ?', [mod.id]);
        const dlcs = mod.project_id
            ? await query('SELECT * FROM dlcs WHERE project_id = ?', [mod.project_id]).catch(() => [])
            : [];
        const media = mod.project_id
            ? await query('SELECT * FROM media_publications WHERE project_id = ?', [mod.project_id]).catch(() => [])
            : [];
        const reviews = await query(
            'SELECT COUNT(*) AS n, COALESCE(SUM(rating), 0) AS total FROM reviews WHERE product_type = ? AND product_id = ? AND deleted_at IS NULL',
            ['mod', mod.id]
        ).catch(() => [{ n: 0, total: 0 }]);
        const server = (await query('SELECT slug, name FROM servers WHERE id = ? LIMIT 1', [serverId]))[0] || null;
        return {
            capturedAt: new Date().toISOString(),
            server,
            mod,
            project,
            versions,
            assets,
            dlcs,
            media,
            reviews: {
                count: Number(reviews[0]?.n || 0),
                total: Number(reviews[0]?.total || 0)
            }
        };
    }

    router.delete('/creator/store-mods/:id', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const viewer = await resolveActor(req, res, { creatorFields: ['query', 'body'] });
        if (!viewer) return;

        const mod = await findMod(req.tenant.id, req.params.id);
        if (!mod || mod.moderation_state === 'deleted') {
            return res.status(404).json({ error: 'mod_not_found' });
        }

        // Primero el reporte (data a la fecha), después el borrado lógico.
        const report = await buildModDeletionReport(req.tenant.id, mod);
        // Paquete en el fileserver: se puede borrar del bucket sólo si ningún
        // otro mod vivo referencia el mismo enlace (las subidas se deduplican
        // por SHA-256 y comparten el mismo objeto).
        const projectDownload = mod.project_id
            ? (await query('SELECT download_main_url FROM projects WHERE id = ? LIMIT 1', [mod.project_id]))[0]?.download_main_url || ''
            : '';
        const storagePublicId = String(projectDownload).match(/\/mods\/([^/]+)\/download/)?.[1] || null;
        let storageShared = false;
        if (storagePublicId) {
            const sharedRows = await query(
                `SELECT COUNT(*) AS n FROM projects p
                 JOIN mods m ON m.project_id = p.id
                 WHERE m.server_id = ? AND m.id <> ? AND m.moderation_state <> 'deleted'
                   AND p.download_main_url = ?`,
                [req.tenant.id, mod.id, projectDownload]
            );
            storageShared = Number(sharedRows[0]?.n || 0) > 0;
        }
        report.storage = {
            downloadUrl: projectDownload || null,
            publicId: storagePublicId,
            shared: storageShared
        };
        const reportResult = await query(
            `INSERT INTO mod_deletion_reports
             (server_id, mod_id, mod_public_id, mod_name, payload, deleted_by_id, deleted_by_username)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [req.tenant.id, mod.id, String(mod.legacy_id ?? mod.id), mod.name || null,
                JSON.stringify(report), viewer.id, viewer.username]
        );

        await query(
            "UPDATE mods SET moderation_state = 'deleted', deleted_at = UTC_TIMESTAMP(3) WHERE id = ?",
            [mod.id]
        );
        await recordModeration({
            serverId: req.tenant.id,
            action: 'delete',
            targetType: 'mod',
            targetId: mod.id,
            targetKey: mod.legacy_id ?? mod.id,
            targetName: mod.name || String(mod.legacy_id ?? mod.id),
            by: viewer,
            meta: { reportId: reportResult.insertId }
        });
        return res.json({
            removed: mod.legacy_id ?? mod.id,
            reportId: reportResult.insertId,
            storage: storagePublicId ? { publicId: storagePublicId, shared: storageShared } : null
        });
    });

    // Lectura del reporte de borrado (sólo administración/fundador).
    router.get('/creator/store-mods/:id/report', tenant, authenticate, requireSession, async (req, res) => {
        if (!isAdminRole(req.sessionUser.role)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        const rows = await query(
            `SELECT * FROM mod_deletion_reports
             WHERE server_id = ? AND mod_public_id = ? ORDER BY id DESC LIMIT 1`,
            [req.tenant.id, String(req.params.id)]
        );
        if (!rows.length) {
            return res.status(404).json({ error: 'report_not_found' });
        }
        const row = rows[0];
        return res.json({
            id: row.id,
            createdAt: toIsoDateTime(row.created_at),
            deletedBy: row.deleted_by_username,
            report: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
        });
    });

    router.patch('/creator/store-mods/:id/visibility', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const viewer = await resolveActor(req, res, { creatorFields: ['body', 'query'] });
        if (!viewer) return;

        const mod = await findMod(req.tenant.id, req.params.id);
        if (!mod || mod.moderation_state === 'deleted') {
            return res.status(404).json({ error: 'mod_not_found' });
        }

        const hidden = Boolean((req.body || {}).hidden);
        await query(
            "UPDATE mods SET moderation_state = ? WHERE id = ?",
            [hidden ? 'hidden' : 'visible', mod.id]
        );
        await recordModeration({
            serverId: req.tenant.id,
            action: hidden ? 'hide' : 'unhide',
            targetType: 'mod',
            targetId: mod.id,
            targetKey: mod.legacy_id ?? mod.id,
            targetName: mod.name || String(mod.legacy_id ?? mod.id),
            by: viewer
        });
        return res.json({ mod: { id: mod.legacy_id ?? mod.id, adminHidden: hidden } });
    });

    router.get('/creator/moderated-mods', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const viewer = await userByUsername(req.tenant.id, req.query.creator);
        if (!viewer || !isAdminRole(viewer.role)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        const queryText = String(req.query.q || '').trim().toLowerCase();
        let entries = await deriveEntries(req.tenant.id, null, 'mod');
        if (queryText) {
            entries = entries.filter((e) => String(e.targetName).toLowerCase().includes(queryText));
        }
        return res.json({ entries, counts: { mod: entries.length } });
    });

    // --- Suspensión de grupos ---
    router.get('/creator/groups/:id/suspension', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const viewer = await userByUsername(req.tenant.id, req.query.creator);
        if (!viewer || !isAdminRole(viewer.role)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        const state = await groupSuspensionState(req.tenant.id, String(req.params.id));
        return res.json({ suspended: state.suspended, until: state.until });
    });

    router.patch('/creator/groups/:id/suspension', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const viewer = await resolveActor(req, res);
        if (!viewer) return;

        const { suspended, until } = req.body || {};
        const groupKey = String(req.params.id);
        const { kind, row } = await resolveGroup(req.tenant.id, groupKey);
        let targetName;
        if (kind === 'catalog') {
            targetName = (req.body || {}).name || `Grupo ${groupKey.slice('catalog-'.length)}`;
        } else {
            if (!row) return res.status(404).json({ error: 'group_not_found' });
            targetName = row.name;
        }
        if (kind === 'catalog' && !row) {
            return res.status(404).json({ error: 'group_not_found' });
        }

        if (until !== null && until !== undefined && !Number.isFinite(Date.parse(until))) {
            return res.status(400).json({ error: 'invalid_sanction_duration' });
        }

        const table = kind === 'catalog' ? 'devgroups' : 'creator_groups';
        if (suspended) {
            await query(
                `UPDATE ${table} SET suspension_until = ?, suspension_by = ? WHERE id = ?`,
                [until ? new Date(until) : null, viewer.id, row.id]
            );
            await recordModeration({
                serverId: req.tenant.id,
                action: 'suspend',
                targetType: 'group',
                targetId: row.id,
                targetKey: groupKey,
                targetName,
                by: viewer,
                meta: { until: until ? new Date(until).toISOString() : null }
            });
        } else {
            await query(
                `UPDATE ${table} SET suspension_until = NULL, suspension_by = NULL WHERE id = ?`,
                [row.id]
            );
            await recordModeration({
                serverId: req.tenant.id,
                action: 'unsuspend',
                targetType: 'group',
                targetId: row.id,
                targetKey: groupKey,
                targetName,
                by: viewer
            });
        }

        const state = await groupSuspensionState(req.tenant.id, groupKey);
        return res.json({ groupId: groupKey, suspended: state.suspended, until: state.until });
    });

    // --- Listas por administrador y roles ---
    router.get('/users/:userId/moderation', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const viewer = await userByUsername(req.tenant.id, req.query.creator || req.query.viewer);
        if (!viewer || !isAdminRole(viewer.role)) {
            return res.status(403).json({ error: 'forbidden' });
        }

        const profileUser = await resolveUser(req.tenant.id, req.params.userId);
        if (!profileUser) {
            return res.status(404).json({ error: 'user_not_found' });
        }

        const kind = String(req.query.kind || 'all');
        const queryText = String(req.query.q || '').trim().toLowerCase();
        const matches = (entry) => !queryText || String(entry.targetName).toLowerCase().includes(queryText);

        const counts = {};
        for (const candidate of ['user', 'mod', 'group']) {
            counts[candidate] = (await deriveEntries(req.tenant.id, profileUser.id, candidate)).filter(matches).length;
        }
        const entries = ['user', 'mod', 'group'].includes(kind)
            ? (await deriveEntries(req.tenant.id, profileUser.id, kind)).filter(matches)
            : [];
        return res.json({ counts, entries });
    });

    router.patch('/users/:userId/role', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const { creator, role } = req.body || {};
        // El actor sale de la sesión (§221/§237), nunca del body: declarar
        // el username de un Founder en `creator` no puede convertir a un
        // administrador en Founder a ojos de esta ruta.
        const viewer = req.sessionUser || await userByUsername(req.tenant.id, creator);
        if (!viewer) {
            return res.status(401).json({ error: 'unknown_creator' });
        }
        if (String(viewer.role || '').toLowerCase() !== 'founder') {
            return res.status(403).json({ error: 'forbidden' });
        }

        const target = await resolveUser(req.tenant.id, req.params.userId);
        if (!target) {
            return res.status(404).json({ error: 'user_not_found' });
        }
        if (viewer.id === target.id) {
            return res.status(400).json({ error: 'cannot_change_own_role' });
        }
        if (founderChangeBlocked(req, target)) {
            return res.status(403).json({ error: 'protected_founder' });
        }
        const nextRole = String(role || '').toLowerCase();
        if (nextRole !== 'administrator' && nextRole !== 'member') {
            return res.status(400).json({ error: 'invalid_role' });
        }

        await updateUserRow('UPDATE users SET role = ? WHERE id = ?', [nextRole, target.id], Boolean(target.is_protected_founder));
        const updated = await resolveUser(req.tenant.id, target.id);
        const all = await query(
            'SELECT * FROM users WHERE server_id = ? AND deleted_at IS NULL ORDER BY username',
            [req.tenant.id]
        );
        return res.json({ profile: toPublicUser(updated), users: all.map(toPublicUser) });
    });

    return router;
}
