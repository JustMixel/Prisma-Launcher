// Mensajería unidireccional del reino: la administración (Founder o
// administrator) envía mensajes y anuncios; cada usuario los recibe y los
// marca como leídos. Sin respuestas: no hay hilo ni réplica.
import express from 'express';
import { query } from '../db/mysql/pool.js';
import { isPrivilegedRole,requireSession, sessionAuth } from '../utils/sessionAuth.js';
import { rateLimit } from '../utils/rateLimit.js';
import { randomUUID } from 'node:crypto';

const TITLE_MAX = 160;
const BODY_MAX = 8000;
const KINDS = ['message', 'announcement'];
const AUDIENCES = ['all', 'role', 'user'];
const ROLES = ['member', 'activated', 'tester', 'developer', 'administrator', 'founder'];
const LIST_LIMIT = 200;

function normalizeRole(value) {
    const role = String(value || '').toLowerCase();
    return ROLES.includes(role) ? role : null;
}

function toSqlDateTime(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().slice(0, 23).replace('T', ' ');
}

function serialize(row) {
    return {
        publicId: row.public_id,
        kind: row.kind,
        title: row.title,
        body: row.body,
        audience: row.audience,
        audienceRole: row.audience_role || null,
        audienceUser: row.audience_username || null,
        author: row.author_username || null,
        authorName: row.author_display_name || row.author_username || null,
        read: Boolean(Number(row.is_read || 0)),
        readCount: row.read_count === undefined ? undefined : Number(row.read_count),
        createdAt: row.created_at,
        expiresAt: row.expires_at || null
    };
}

export default function createMysqlMessagesRouter(getTenant) {
    const router = express.Router();
    const authenticate = sessionAuth(getTenant);
    const sendLimit = rateLimit({ limit: 30, windowMs: 60_000, keyPrefix: 'realm-messages' });

    async function tenant(req, res, next) {
        try {
            req.tenant = await getTenant();
            next();
        } catch (error) {
            res.status(503).json({ error: 'tenant_unavailable', message: error.message });
        }
    }

    function requireAdmin(req, res, next) {
        if (!req.sessionUser || !isPrivilegedRole(req.sessionUser.role)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        return next();
    }

    // Visibilidad de un mensaje para el usuario de la sesión.
    function visibleClause() {
        return `m.deleted_at IS NULL
            AND (m.expires_at IS NULL OR m.expires_at > UTC_TIMESTAMP(3))
            AND (m.audience = 'all'
                 OR (m.audience = 'role' AND LOWER(m.audience_role) = LOWER(?))
                 OR (m.audience = 'user' AND m.audience_user_id = ?))`;
    }

    async function findVisible(serverId, publicId, user) {
        const rows = await query(
            `SELECT m.* FROM realm_messages m
              WHERE m.server_id = ? AND m.public_id = ? AND ${visibleClause()} LIMIT 1`,
            [serverId, publicId, user.role, user.id]
        );
        return rows[0] || null;
    }

    // Bandeja del usuario: anuncios primero, después por fecha descendente.
    router.get('/messages', tenant, authenticate, requireSession, async (req, res) => {
        const user = req.sessionUser;
        const rows = await query(
            `SELECT m.*, u.username AS author_username, u.display_name AS author_display_name,
                    tu.username AS audience_username,
                    (r.user_id IS NOT NULL) AS is_read
               FROM realm_messages m
               JOIN users u ON u.id = m.author_id
               LEFT JOIN users tu ON tu.id = m.audience_user_id
               LEFT JOIN realm_message_reads r ON r.message_id = m.id AND r.user_id = ?
              WHERE m.server_id = ? AND ${visibleClause()}
              ORDER BY (m.kind = 'announcement') DESC, m.created_at DESC, m.id DESC
              LIMIT ${LIST_LIMIT}`,
            [user.id, req.tenant.id, user.role, user.id]
        );
        const items = rows.map(serialize);
        return res.json({ items, unread: items.filter((item) => !item.read).length });
    });

    // Envío: sólo administración del reino.
    router.post('/messages', tenant, authenticate, requireSession, requireAdmin, sendLimit, async (req, res) => {
        const body = req.body || {};
        const kind = KINDS.includes(body.kind) ? body.kind : 'message';
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const text = typeof body.body === 'string' ? body.body.trim() : '';
        if (!title || title.length > TITLE_MAX) {
            return res.status(400).json({ error: 'invalid_title' });
        }
        if (!text || text.length > BODY_MAX) {
            return res.status(400).json({ error: 'invalid_body' });
        }
        const audience = AUDIENCES.includes(body.audience) ? body.audience : 'all';
        let audienceRole = null;
        let audienceUserId = null;
        if (audience === 'role') {
            audienceRole = normalizeRole(body.audienceRole);
            if (!audienceRole) return res.status(400).json({ error: 'invalid_audience' });
        }
        if (audience === 'user') {
            const target = typeof body.audienceUser === 'string' ? body.audienceUser.trim().replace(/^@/, '') : '';
            if (!target) return res.status(400).json({ error: 'invalid_audience' });
            const rows = await query(
                'SELECT id FROM users WHERE server_id = ? AND deleted_at IS NULL AND (username = ? OR public_id = ?) LIMIT 1',
                [req.tenant.id, target, target]
            );
            if (!rows[0]) return res.status(404).json({ error: 'user_not_found' });
            audienceUserId = rows[0].id;
        }
        let expiresAt = null;
        if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') {
            expiresAt = toSqlDateTime(body.expiresAt);
            if (!expiresAt) return res.status(400).json({ error: 'invalid_expires_at' });
        }
        const publicId = randomUUID();
        await query(
            `INSERT INTO realm_messages
                (server_id, public_id, author_id, kind, title, body, audience, audience_role, audience_user_id, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [req.tenant.id, publicId, req.sessionUser.id, kind, title, text, audience, audienceRole, audienceUserId, expiresAt]
        );
        const rows = await query(
            `SELECT m.*, u.username AS author_username, u.display_name AS author_display_name,
                    tu.username AS audience_username
               FROM realm_messages m
               JOIN users u ON u.id = m.author_id
               LEFT JOIN users tu ON tu.id = m.audience_user_id
              WHERE m.public_id = ? LIMIT 1`,
            [publicId]
        );
        return res.status(201).json({ message: serialize(rows[0]) });
    });

    // Marca leído sólo si el mensaje es visible para quien lo pide.
    router.post('/messages/:publicId/read', tenant, authenticate, requireSession, async (req, res) => {
        const target = await findVisible(req.tenant.id, req.params.publicId, req.sessionUser);
        if (!target) return res.status(404).json({ error: 'message_not_found' });
        await query(
            'INSERT IGNORE INTO realm_message_reads (message_id, user_id) VALUES (?, ?)',
            [target.id, req.sessionUser.id]
        );
        return res.json({ ok: true });
    });

    // Historial de envíos con cuántos usuarios lo leyeron (sólo administración).
    router.get('/messages/sent', tenant, authenticate, requireSession, requireAdmin, async (req, res) => {
        const rows = await query(
            `SELECT m.*, u.username AS author_username, u.display_name AS author_display_name,
                    tu.username AS audience_username,
                    (SELECT COUNT(*) FROM realm_message_reads r WHERE r.message_id = m.id) AS read_count
               FROM realm_messages m
               JOIN users u ON u.id = m.author_id
               LEFT JOIN users tu ON tu.id = m.audience_user_id
              WHERE m.server_id = ? AND m.deleted_at IS NULL
              ORDER BY m.created_at DESC, m.id DESC
              LIMIT ${LIST_LIMIT}`,
            [req.tenant.id]
        );
        return res.json({ items: rows.map(serialize) });
    });

    router.delete('/messages/:publicId', tenant, authenticate, requireSession, requireAdmin, async (req, res) => {
        const result = await query(
            'UPDATE realm_messages SET deleted_at = UTC_TIMESTAMP(3) WHERE server_id = ? AND public_id = ? AND deleted_at IS NULL',
            [req.tenant.id, req.params.publicId]
        );
        if (!result?.affectedRows) return res.status(404).json({ error: 'message_not_found' });
        return res.json({ ok: true });
    });

    return router;
}
