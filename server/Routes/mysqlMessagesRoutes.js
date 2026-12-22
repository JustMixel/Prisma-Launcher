// Prisma Newswire: canal estilo Discord del reino. La administración
// (Founder/administrator) publica mensajes, links y encuestas; el resto de
// usuarios sólo lee, reacciona y vota. Sin respuestas ni hilos.
import express from 'express';
import { query } from '../db/mysql/pool.js';
import { isPrivilegedRole,requireSession, sessionAuth } from '../utils/sessionAuth.js';
import { rateLimit } from '../utils/rateLimit.js';
import { randomUUID } from 'node:crypto';

const TITLE_MAX = 160;
const BODY_MAX = 8000;
const LINK_MAX = 2048;
const POLL_QUESTION_MAX = 200;
const POLL_OPTION_MAX = 80;
const POLL_MIN_OPTIONS = 2;
const POLL_MAX_OPTIONS = 6;
const EMOJI_MAX = 16;
const KINDS = ['message', 'announcement', 'news', 'link', 'poll'];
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

function safeLink(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const text = value.trim();
    if (text.length > LINK_MAX) return null;
    try {
        const url = new URL(text);
        return url.protocol === 'http:' || url.protocol === 'https:' ? text : null;
    } catch {
        return null;
    }
}

function normalizePoll(value) {
    if (!value || typeof value !== 'object') return null;
    const question = typeof value.question === 'string' ? value.question.trim() : '';
    const options = Array.isArray(value.options)
        ? value.options.map((option) => String(option || '').trim()).filter(Boolean)
        : [];
    if (!question || question.length > POLL_QUESTION_MAX) return null;
    if (options.length < POLL_MIN_OPTIONS || options.length > POLL_MAX_OPTIONS) return null;
    if (options.some((option) => option.length > POLL_OPTION_MAX)) return null;
    return { question, options };
}

function parsePoll(row) {
    if (!row.poll_json) return null;
    try {
        const poll = typeof row.poll_json === 'string' ? JSON.parse(row.poll_json) : row.poll_json;
        return normalizePoll(poll);
    } catch {
        return null;
    }
}

// Adjunta reacciones y votos de encuesta a las filas del canal.
async function withSocial(rows, viewerId) {
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id);
    const holes = ids.map(() => '?').join(', ');
    const reactions = await query(
        `SELECT message_id, emoji, COUNT(*) AS total, MAX(user_id = ?) AS mine
           FROM realm_message_reactions WHERE message_id IN (${holes})
          GROUP BY message_id, emoji ORDER BY emoji`,
        [viewerId, ...ids]
    );
    const votes = await query(
        `SELECT message_id, option_index, COUNT(*) AS total, MAX(user_id = ?) AS mine
           FROM realm_message_poll_votes WHERE message_id IN (${holes})
          GROUP BY message_id, option_index`,
        [viewerId, ...ids]
    );
    const byMessage = new Map(rows.map((row) => [row.id, { reactions: [], votes: new Map() }]));
    for (const entry of reactions) {
        byMessage.get(entry.message_id)?.reactions.push({
            emoji: entry.emoji,
            count: Number(entry.total || 0),
            mine: Boolean(Number(entry.mine || 0))
        });
    }
    for (const entry of votes) {
        const bucket = byMessage.get(entry.message_id);
        if (bucket) bucket.votes.set(Number(entry.option_index), {
            count: Number(entry.total || 0),
            mine: Boolean(Number(entry.mine || 0))
        });
    }
    return rows.map((row) => ({
        publicId: row.public_id,
        kind: row.kind,
        title: row.title,
        body: row.body,
        linkUrl: row.link_url || null,
        poll: (() => {
            const poll = parsePoll(row);
            if (!poll) return null;
            const bucket = byMessage.get(row.id)?.votes || new Map();
            return {
                question: poll.question,
                options: poll.options.map((label, index) => ({
                    label,
                    votes: bucket.get(index)?.count || 0,
                    mine: Boolean(bucket.get(index)?.mine)
                }))
            };
        })(),
        audience: row.audience,
        audienceRole: row.audience_role || null,
        audienceUser: row.audience_username || null,
        author: row.author_username || null,
        authorName: row.author_display_name || row.author_username || null,
        read: row.is_read === undefined ? true : Boolean(Number(row.is_read || 0)),
        readCount: row.read_count === undefined ? undefined : Number(row.read_count),
        reactions: byMessage.get(row.id)?.reactions || [],
        createdAt: row.created_at,
        expiresAt: row.expires_at || null
    }));
}

export default function createMysqlMessagesRouter(getTenant) {
    const router = express.Router();
    const authenticate = sessionAuth(getTenant);
    const sendLimit = rateLimit({ limit: 30, windowMs: 60_000, keyPrefix: 'newswire-send' });
    const reactLimit = rateLimit({ limit: 120, windowMs: 60_000, keyPrefix: 'newswire-react' });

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

    // Canal: lo ve cualquier sesión, con reacciones y encuestas.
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
              ORDER BY m.created_at DESC, m.id DESC
              LIMIT ${LIST_LIMIT}`,
            [user.id, req.tenant.id, user.role, user.id]
        );
        const items = await withSocial(rows, user.id);
        return res.json({ items, unread: items.filter((item) => !item.read).length });
    });

    // Publicar: sólo administración del reino.
    router.post('/messages', tenant, authenticate, requireSession, requireAdmin, sendLimit, async (req, res) => {
        const body = req.body || {};
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const text = typeof body.body === 'string' ? body.body.trim() : '';
        if (title.length > TITLE_MAX) return res.status(400).json({ error: 'invalid_title' });
        if (text.length > BODY_MAX) return res.status(400).json({ error: 'invalid_body' });
        const linkUrl = body.linkUrl === undefined || body.linkUrl === null || body.linkUrl === ''
            ? null
            : safeLink(body.linkUrl);
        if (body.linkUrl && !linkUrl) return res.status(400).json({ error: 'invalid_link' });
        const poll = body.poll === undefined || body.poll === null ? null : normalizePoll(body.poll);
        if (body.poll && !poll) return res.status(400).json({ error: 'invalid_poll' });
        if (!text && !linkUrl && !poll) return res.status(400).json({ error: 'invalid_body' });

        const kind = poll ? 'poll' : linkUrl ? 'link' : KINDS.includes(body.kind) ? body.kind : 'news';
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
                (server_id, public_id, author_id, kind, title, body, audience, audience_role,
                 audience_user_id, expires_at, link_url, poll_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                req.tenant.id, publicId, req.sessionUser.id, kind, title, text, audience,
                audienceRole, audienceUserId, expiresAt, linkUrl,
                poll ? JSON.stringify(poll) : null
            ]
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
        const [message] = await withSocial(rows, req.sessionUser.id);
        return res.status(201).json({ message });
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

    // Reacciones: cualquier usuario con sesión; el mismo emoji alterna.
    router.post('/messages/:publicId/reactions', tenant, authenticate, requireSession, reactLimit, async (req, res) => {
        const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji.trim() : '';
        if (!emoji || emoji.length > EMOJI_MAX) return res.status(400).json({ error: 'invalid_emoji' });
        const target = await findVisible(req.tenant.id, req.params.publicId, req.sessionUser);
        if (!target) return res.status(404).json({ error: 'message_not_found' });
        const existing = await query(
            'SELECT 1 FROM realm_message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ? LIMIT 1',
            [target.id, req.sessionUser.id, emoji]
        );
        if (existing.length) {
            await query(
                'DELETE FROM realm_message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?',
                [target.id, req.sessionUser.id, emoji]
            );
        } else {
            await query(
                'INSERT IGNORE INTO realm_message_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)',
                [target.id, req.sessionUser.id, emoji]
            );
        }
        const summary = await query(
            `SELECT emoji, COUNT(*) AS total, MAX(user_id = ?) AS mine
               FROM realm_message_reactions WHERE message_id = ?
              GROUP BY emoji ORDER BY emoji`,
            [req.sessionUser.id, target.id]
        );
        return res.json({
            reactions: summary.map((entry) => ({
                emoji: entry.emoji,
                count: Number(entry.total || 0),
                mine: Boolean(Number(entry.mine || 0))
            }))
        });
    });

    // Voto de encuesta: uno por usuario, se puede cambiar.
    router.post('/messages/:publicId/poll-vote', tenant, authenticate, requireSession, reactLimit, async (req, res) => {
        const target = await findVisible(req.tenant.id, req.params.publicId, req.sessionUser);
        if (!target) return res.status(404).json({ error: 'message_not_found' });
        const poll = parsePoll(target);
        const index = Number(req.body?.optionIndex);
        if (!poll || !Number.isInteger(index) || index < 0 || index >= poll.options.length) {
            return res.status(400).json({ error: 'invalid_option' });
        }
        await query(
            `INSERT INTO realm_message_poll_votes (message_id, user_id, option_index)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE option_index = VALUES(option_index), created_at = UTC_TIMESTAMP(3)`,
            [target.id, req.sessionUser.id, index]
        );
        const votes = await query(
            `SELECT option_index, COUNT(*) AS total
               FROM realm_message_poll_votes WHERE message_id = ? GROUP BY option_index`,
            [target.id]
        );
        const counts = new Map(votes.map((entry) => [Number(entry.option_index), Number(entry.total || 0)]));
        return res.json({
            poll: {
                question: poll.question,
                options: poll.options.map((label, optionIndex) => ({
                    label,
                    votes: counts.get(optionIndex) || 0,
                    mine: optionIndex === index
                }))
            }
        });
    });

    // Historial de publicaciones con lecturas (sólo administración).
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
        return res.json({ items: await withSocial(rows, req.sessionUser.id) });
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
