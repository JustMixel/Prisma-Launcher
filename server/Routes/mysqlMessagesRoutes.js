// Prisma Newswire: canal estilo Discord del reino. La administración
// (Founder/administrator) publica mensajes, links y encuestas; el resto de
// usuarios sólo lee, reacciona y vota. Sin respuestas ni hilos.
import express from 'express';
import { query } from '../db/mysql/pool.js';
import { isPrivilegedRole, isRealmOwner, requireSession, sessionAuth } from '../utils/sessionAuth.js';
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
// Permisos por defecto del canal: habla la administración, reacciona cualquiera.
// El Founder no se lista: siempre puede publicar y reaccionar.
const DEFAULT_POST_ROLES = ['administrator'];
const DEFAULT_REACT_ROLES = [...ROLES];

function normalizeRole(value) {
    const role = String(value || '').toLowerCase();
    return ROLES.includes(role) ? role : null;
}

function roleOf(user) {
    return String(user?.role || '').toLowerCase();
}

// Configuración del Newswire del reino (newswire_settings). Sin fila, los
// defaults: canal habilitado, publica la administración, reacciona cualquiera.
async function loadNewswireSettings(serverId) {
    const rows = await query(
        'SELECT post_roles, react_roles, enabled FROM newswire_settings WHERE server_id = ? LIMIT 1',
        [serverId]
    );
    const row = rows[0];
    const parseRoles = (value, fallback) => {
        if (value === undefined || value === null) return fallback;
        try {
            const list = typeof value === 'string' ? JSON.parse(value) : value;
            if (!Array.isArray(list)) return fallback;
            return [...new Set(list.map(normalizeRole).filter(Boolean))];
        } catch {
            return fallback;
        }
    };
    return {
        enabled: row ? Boolean(row.enabled) : true,
        postRoles: parseRoles(row?.post_roles, DEFAULT_POST_ROLES),
        reactRoles: parseRoles(row?.react_roles, DEFAULT_REACT_ROLES)
    };
}

// El dueño del reino siempre puede; el resto, según lo configurado o su
// permiso individual (newswire_members). Con el canal deshabilitado sólo
// publican el dueño y los miembros con permiso explícito.
function isFounder(user) {
    return roleOf(user) === 'founder' || isRealmOwner(user);
}

function canPost(settings, user, members = new Map()) {
    if (isFounder(user)) return true;
    // Una fila personal manda sobre el rol: puede conceder o denegar.
    const override = members.get(Number(user?.id));
    if (override) return override.canPost;
    if (!settings.enabled) return false;
    return settings.postRoles.includes(roleOf(user));
}

function canReact(settings, user, members = new Map()) {
    if (isFounder(user)) return true;
    const override = members.get(Number(user?.id));
    if (override) return override.canReact;
    return settings.reactRoles.includes(roleOf(user));
}

function canVote(settings, user, members = new Map()) {
    if (isFounder(user)) return true;
    const override = members.get(Number(user?.id));
    if (override) return override.canVote;
    return settings.reactRoles.includes(roleOf(user));
}

// Permisos individuales: personas agregadas por el dueño del reino.
async function loadNewswireMembers(serverId) {
    const rows = await query(
        'SELECT user_id, can_post, can_react, can_vote FROM newswire_members WHERE server_id = ?',
        [serverId]
    );
    return new Map(rows.map((row) => [Number(row.user_id), {
        canPost: Boolean(row.can_post),
        canReact: Boolean(row.can_react),
        canVote: Boolean(row.can_vote)
    }]));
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
        imageUrl: row.image_url || null,
        editedAt: row.edited_at || null,
        authorId: row.author_id,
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
        authorRole: row.author_role || null,
        authorAvatar: row.author_avatar || null,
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
            `SELECT m.*, u.username AS author_username, u.display_name AS author_display_name, u.role AS author_role,
                    u.avatar_url AS author_avatar,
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

    // Permisos del canal para quien consulta; la configuración completa sólo
    // se muestra al dueño del reino.
    router.get('/messages/settings', tenant, authenticate, requireSession, async (req, res) => {
        const user = req.sessionUser;
        const settings = await loadNewswireSettings(req.tenant.id);
        const members = await loadNewswireMembers(req.tenant.id);
        const owner = isRealmOwner(user);
        let memberList;
        if (owner) {
            // Todas las personas con acceso: por rol o por fila personal.
            // El Founder queda fuera: es inmune y siempre puede.
            const roleSet = new Set([...settings.postRoles, ...settings.reactRoles]);
            const rows = await query(
                `SELECT id, public_id, username, display_name, avatar_url, role FROM users
                  WHERE server_id = ? AND deleted_at IS NULL`,
                [req.tenant.id]
            );
            memberList = rows
                .filter((row) => String(row.role || '').toLowerCase() !== 'founder')
                .filter((row) => members.has(Number(row.id)) || roleSet.has(String(row.role || '').toLowerCase()))
                .map((row) => {
                    const override = members.get(Number(row.id));
                    const role = String(row.role || '').toLowerCase();
                    return {
                        id: row.id,
                        publicId: row.public_id,
                        username: row.username,
                        displayName: row.display_name,
                        avatar: row.avatar_url || null,
                        role: row.role,
                        canPost: override ? override.canPost : settings.postRoles.includes(role),
                        canReact: override ? override.canReact : settings.reactRoles.includes(role),
                        canVote: override ? override.canVote : settings.reactRoles.includes(role),
                        overridden: Boolean(override)
                    };
                });
        }
        return res.json({
            isOwner: owner,
            settings: owner ? settings : undefined,
            members: memberList,
            permissions: {
                canPost: canPost(settings, user, members),
                canReact: canReact(settings, user, members),
                canVote: canVote(settings, user, members)
            }
        });
    });

    // Permisos individuales del Newswire: sólo el dueño del reino los gestiona.
    router.put('/messages/members', tenant, authenticate, requireSession, async (req, res) => {
        const user = req.sessionUser;
        if (!isRealmOwner(user)) return res.status(403).json({ error: 'forbidden' });
        const userId = Number(req.body?.userId);
        if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: 'missing_fields' });
        const target = (await query(
            'SELECT id FROM users WHERE server_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
            [req.tenant.id, userId]
        ))[0];
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        const canPostValue = req.body?.canPost === undefined ? 1 : (req.body.canPost ? 1 : 0);
        const canReactValue = req.body?.canReact === undefined ? 1 : (req.body.canReact ? 1 : 0);
        const canVoteValue = req.body?.canVote === undefined ? 1 : (req.body.canVote ? 1 : 0);
        await query(
            `INSERT INTO newswire_members (server_id, user_id, can_post, can_react, can_vote, added_by)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE can_post = VALUES(can_post), can_react = VALUES(can_react), can_vote = VALUES(can_vote)`,
            [req.tenant.id, userId, canPostValue, canReactValue, canVoteValue, user.id]
        );
        return res.json({ ok: true });
    });

    router.delete('/messages/members/:userId', tenant, authenticate, requireSession, async (req, res) => {
        if (!isRealmOwner(req.sessionUser)) return res.status(403).json({ error: 'forbidden' });
        await query(
            'DELETE FROM newswire_members WHERE server_id = ? AND user_id = ?',
            [req.tenant.id, Number(req.params.userId) || 0]
        );
        return res.json({ ok: true });
    });

    // Administración del Newswire: tarea de supremo nivel, sólo el dueño.
    router.put('/messages/settings', tenant, authenticate, requireSession, async (req, res) => {
        const user = req.sessionUser;
        if (!isRealmOwner(user)) return res.status(403).json({ error: 'forbidden' });
        const body = req.body || {};
        const current = await loadNewswireSettings(req.tenant.id);
        const cleanRoles = (value, fallback) => {
            if (value === undefined) return fallback;
            if (!Array.isArray(value)) return null;
            if (value.some((role) => !normalizeRole(role))) return null;
            return [...new Set(value.map(normalizeRole))];
        };
        const postRoles = cleanRoles(body.postRoles, current.postRoles);
        const reactRoles = cleanRoles(body.reactRoles, current.reactRoles);
        if (!postRoles || !reactRoles) return res.status(400).json({ error: 'invalid_role' });
        const enabled = body.enabled === undefined ? current.enabled : Boolean(body.enabled);
        await query(
            `INSERT INTO newswire_settings (server_id, post_roles, react_roles, enabled, updated_by)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE post_roles = VALUES(post_roles), react_roles = VALUES(react_roles),
                 enabled = VALUES(enabled), updated_by = VALUES(updated_by), updated_at = UTC_TIMESTAMP(3)`,
            [req.tenant.id, JSON.stringify(postRoles), JSON.stringify(reactRoles), enabled ? 1 : 0, user.id]
        );
        return res.json({ settings: { postRoles, reactRoles, enabled } });
    });

    // Publicar: según la configuración del reino (por defecto la administración).
    router.post('/messages', tenant, authenticate, requireSession, sendLimit, async (req, res) => {
        if (!canPost(await loadNewswireSettings(req.tenant.id), req.sessionUser, await loadNewswireMembers(req.tenant.id))) {
            return res.status(403).json({ error: 'forbidden' });
        }
        const body = req.body || {};
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const text = typeof body.body === 'string' ? body.body.trim() : '';
        if (title.length > TITLE_MAX) return res.status(400).json({ error: 'invalid_title' });
        if (text.length > BODY_MAX) return res.status(400).json({ error: 'invalid_body' });
        const linkUrl = body.linkUrl === undefined || body.linkUrl === null || body.linkUrl === ''
            ? null
            : safeLink(body.linkUrl);
        if (body.linkUrl && !linkUrl) return res.status(400).json({ error: 'invalid_link' });
        const imageUrl = body.imageUrl === undefined || body.imageUrl === null || body.imageUrl === ''
            ? null
            : safeLink(body.imageUrl);
        if (body.imageUrl && !imageUrl) return res.status(400).json({ error: 'invalid_image' });
        const poll = body.poll === undefined || body.poll === null ? null : normalizePoll(body.poll);
        if (body.poll && !poll) return res.status(400).json({ error: 'invalid_poll' });
        if (!text && !linkUrl && !poll && !imageUrl) return res.status(400).json({ error: 'invalid_body' });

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
                 audience_user_id, expires_at, link_url, image_url, poll_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                req.tenant.id, publicId, req.sessionUser.id, kind, title, text, audience,
                audienceRole, audienceUserId, expiresAt, linkUrl, imageUrl,
                poll ? JSON.stringify(poll) : null
            ]
        );
        const rows = await query(
            `SELECT m.*, u.username AS author_username, u.display_name AS author_display_name, u.role AS author_role,
                    u.avatar_url AS author_avatar,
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
        if (!canReact(await loadNewswireSettings(req.tenant.id), req.sessionUser, await loadNewswireMembers(req.tenant.id))) {
            return res.status(403).json({ error: 'forbidden' });
        }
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
        if (!canVote(await loadNewswireSettings(req.tenant.id), req.sessionUser, await loadNewswireMembers(req.tenant.id))) {
            return res.status(403).json({ error: 'forbidden' });
        }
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
            `SELECT m.*, u.username AS author_username, u.display_name AS author_display_name, u.role AS author_role,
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

    // Editar: el autor o la administración. Sólo cambian los campos enviados;
    // si cambia la encuesta se reinician sus votos para no dejar índices viejos.
    router.patch('/messages/:publicId', tenant, authenticate, requireSession, async (req, res) => {
        const user = req.sessionUser;
        const target = await findVisible(req.tenant.id, req.params.publicId, user);
        if (!target) return res.status(404).json({ error: 'message_not_found' });
        const isAuthor = Number(target.author_id) === Number(user.id);
        if (!isAuthor && !isPrivilegedRole(user.role)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        const body = req.body || {};
        const updates = [];
        const params = [];
        if (body.title !== undefined) {
            const title = String(body.title || '').trim();
            if (title.length > TITLE_MAX) return res.status(400).json({ error: 'invalid_title' });
            updates.push('title = ?');
            params.push(title);
        }
        if (body.body !== undefined) {
            const text = String(body.body || '').trim();
            if (text.length > BODY_MAX) return res.status(400).json({ error: 'invalid_body' });
            updates.push('body = ?');
            params.push(text);
        }
        if (body.linkUrl !== undefined) {
            const link = body.linkUrl ? safeLink(body.linkUrl) : null;
            if (body.linkUrl && !link) return res.status(400).json({ error: 'invalid_link' });
            updates.push('link_url = ?');
            params.push(link);
        }
        if (body.imageUrl !== undefined) {
            const image = body.imageUrl ? safeLink(body.imageUrl) : null;
            if (body.imageUrl && !image) return res.status(400).json({ error: 'invalid_image' });
            updates.push('image_url = ?');
            params.push(image);
        }
        if (body.poll !== undefined) {
            const poll = body.poll ? normalizePoll(body.poll) : null;
            if (body.poll && !poll) return res.status(400).json({ error: 'invalid_poll' });
            updates.push('poll_json = ?');
            params.push(poll ? JSON.stringify(poll) : null);
            await query('DELETE FROM realm_message_poll_votes WHERE message_id = ?', [target.id]);
        }
        if (!updates.length) return res.status(400).json({ error: 'missing_fields' });
        updates.push('edited_at = UTC_TIMESTAMP(3)');
        await query(`UPDATE realm_messages SET ${updates.join(', ')} WHERE id = ?`, [...params, target.id]);
        const rows = await query(
            `SELECT m.*, u.username AS author_username, u.display_name AS author_display_name, u.role AS author_role,
                    u.avatar_url AS author_avatar,
                    tu.username AS audience_username
               FROM realm_messages m
               JOIN users u ON u.id = m.author_id
               LEFT JOIN users tu ON tu.id = m.audience_user_id
              WHERE m.id = ? LIMIT 1`,
            [target.id]
        );
        const [message] = await withSocial(rows, user.id);
        return res.json({ message });
    });

    // Eliminar: el autor o la administración; queda como borrado lógico.
    router.delete('/messages/:publicId', tenant, authenticate, requireSession, async (req, res) => {
        const user = req.sessionUser;
        const target = await findVisible(req.tenant.id, req.params.publicId, user);
        if (!target) return res.status(404).json({ error: 'message_not_found' });
        const isAuthor = Number(target.author_id) === Number(user.id);
        if (!isAuthor && !isPrivilegedRole(user.role)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        await query('UPDATE realm_messages SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [target.id]);
        return res.json({ ok: true });
    });

    // Buscador de GIFs: proxy a Giphy con la clave del entorno (nunca en el
    // cliente). Sin clave el buscador queda declarado como no configurado.
    router.get('/gifs/search', tenant, authenticate, requireSession, async (req, res) => {
        const key = String(process.env.GIPHY_API_KEY || '').trim();
        if (!key) return res.json({ configured: false, items: [] });
        const text = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
        const endpoint = text ? 'search' : 'trending';
        const url = `https://api.giphy.com/v1/gifs/${endpoint}?api_key=${encodeURIComponent(key)}&limit=24&rating=pg-13&lang=es${text ? `&q=${encodeURIComponent(text)}` : ''}`;
        try {
            // La red de este entorno parpadea: reintenta antes de declarar caído al proveedor.
            let response = null;
            for (let attempt = 1; attempt <= 3; attempt += 1) {
                try {
                    response = await fetch(url);
                    if (response.ok) break;
                } catch {
                    response = null;
                }
                await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
            }
            if (!response || !response.ok) return res.status(502).json({ error: 'gif_provider_error' });
            const data = await response.json();
            const items = (Array.isArray(data.data) ? data.data : [])
                .map((entry) => {
                    const images = entry.images || {};
                    const gif = images.downsized_medium || images.original || {};
                    const preview = images.fixed_height_small || images.fixed_height || gif;
                    return {
                        id: String(entry.id || ''),
                        url: String(gif.url || ''),
                        preview: String(preview.url || ''),
                        title: String(entry.title || '')
                    };
                })
                .filter((item) => item.url);
            return res.json({ configured: true, items });
        } catch {
            return res.status(502).json({ error: 'gif_provider_error' });
        }
    });

    // Categorías del proveedor para explorar sin escribir (mood incluido:
    // las categorías de Giphy agrupan reacciones, humor, emoción, etc.).
    router.get('/gifs/categories', tenant, authenticate, requireSession, async (req, res) => {
        const key = String(process.env.GIPHY_API_KEY || '').trim();
        if (!key) return res.json({ configured: false, items: [] });
        try {
            const response = await fetch(`https://api.giphy.com/v1/gifs/categories?api_key=${encodeURIComponent(key)}`);
            if (!response.ok) return res.status(502).json({ error: 'gif_provider_error' });
            const data = await response.json();
            const items = (Array.isArray(data.data) ? data.data : [])
                .map((entry) => ({
                    name: String(entry.name || ''),
                    preview: String(entry.gif?.images?.fixed_height_small?.url || entry.gif?.images?.fixed_height?.url || '')
                }))
                .filter((entry) => entry.name);
            return res.json({ configured: true, items });
        } catch {
            return res.status(502).json({ error: 'gif_provider_error' });
        }
    });

    // Favoritos de GIFs del usuario (persisten para usarlos después).
    router.get('/gifs/favorites', tenant, authenticate, requireSession, async (req, res) => {
        const rows = await query(
            'SELECT gif_url, title, created_at FROM gif_favorites WHERE server_id = ? AND user_id = ? ORDER BY created_at DESC',
            [req.tenant.id, req.sessionUser.id]
        );
        return res.json({ items: rows.map((row) => ({ url: row.gif_url, title: row.title || '', createdAt: row.created_at })) });
    });

    router.post('/gifs/favorites', tenant, authenticate, requireSession, async (req, res) => {
        const url = safeLink(req.body?.url);
        if (!url) return res.status(400).json({ error: 'invalid_link' });
        const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, TITLE_MAX) : '';
        await query(
            'INSERT IGNORE INTO gif_favorites (server_id, user_id, gif_url, title) VALUES (?, ?, ?, ?)',
            [req.tenant.id, req.sessionUser.id, url, title]
        );
        return res.status(201).json({ ok: true });
    });

    router.delete('/gifs/favorites', tenant, authenticate, requireSession, async (req, res) => {
        const url = safeLink(req.query?.url);
        if (!url) return res.status(400).json({ error: 'invalid_link' });
        await query(
            'DELETE FROM gif_favorites WHERE server_id = ? AND user_id = ? AND gif_url = ?',
            [req.tenant.id, req.sessionUser.id, url]
        );
        return res.json({ ok: true });
    });

    return router;
}
