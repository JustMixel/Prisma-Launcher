import express from 'express';
import { marked } from 'marked';
import { getPool, query } from '../db/mysql/pool.js';
import { validFounderAssertionFromRequest } from '../utils/globalFounder.js';
import { PROFILE_PRIVACY_COLUMNS, profilePrivacyOf } from '../utils/profilePrivacy.js';
import { sessionAuth, requireSession, requireClaimMatchesSession, isPrivilegedRole } from '../utils/sessionAuth.js';
import { hashPassword, toPublicUser, verifyPassword } from '../services/authService.js';
import { socialErrorStatus } from '../services/socialService.js';
import { hostImageDataUrl, storageKindOfUrl } from '../services/imageHost.js';
import { inspectImageDataUrl } from '../services/imageSafety.js';
import { toIsoDateTime } from '../utils/serverDates.js';
import { cleanSocialText, safeSocialUrl, sanitizeCommentHtml, sanitizeSocialHtml } from '../utils/socialSanitize.js';

// Social sobre MySQL (Etapa 5, último módulo): mismo contrato que
// createSocialService del mock (posts, comentarios, reacciones,
// reportes, bloqueos, moderación de posts, notificaciones, insignias,
// actividad, seguidores comunes, recomendaciones, destacados y
// permalink). La lógica de ranking para-ti/discutido se porta igual.

const POST_VISIBILITIES = new Set(['public', 'followers', 'private']);
const POST_FORMATS = new Set(['markdown', 'html']);
const REACTION_KINDS = new Set(['like']);
const ATTACHMENT_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const FEED_SCOPES = new Set(['all', 'following', 'mine', 'user']);
const FEED_SORTS = new Set(['recent', 'popular', 'for-you', 'discussed']);
const POST_CONTENT_MAX = 20000;
const POST_HTML_MAX = 60000;
const COMMENT_MAX = 1000;
const REPORT_MAX = 500;
const TAG_MAX = 32;
const MAX_TAGS = 10;
const MAX_ATTACHMENTS = 8;
const MAX_PAGE_SIZE = 20;
const POST_RATE = { limit: 5, windowMs: 60000 };
const COMMENT_RATE = { limit: 10, windowMs: 60000 };
const REACTION_RATE = { limit: 30, windowMs: 60000 };
const REPORT_RATE = { limit: 10, windowMs: 60000 };

const BADGE_RULES = [
    { key: 'first_post', name: 'Primera publicación', category: 'creación', description: 'Publicaste tu primera novedad en la red.', metric: 'posts', threshold: 1 },
    { key: 'five_posts', name: 'Cinco novedades', category: 'creación', description: 'Publicaste cinco novedades en tu mural.', metric: 'posts', threshold: 5 },
    { key: 'first_comment', name: 'Primera conversación', category: 'comunidad', description: 'Participaste por primera vez en una conversación.', metric: 'comments', threshold: 1 },
    { key: 'ten_comments', name: 'Voz de la comunidad', category: 'comunidad', description: 'Dejaste diez comentarios en publicaciones.', metric: 'comments', threshold: 10 },
    { key: 'first_reaction', name: 'Primer respaldo', category: 'comunidad', description: 'Reaccionaste a una publicación ajena.', metric: 'reactions', threshold: 1 },
    { key: 'popular_post', name: 'Publicación destacada', category: 'reconocimiento', description: 'Una de tus publicaciones alcanzó cinco reacciones.', metric: 'likes', threshold: 5 },
    { key: 'connector', name: 'Conector', category: 'comunidad', description: 'Cinco creadores te siguen.', metric: 'followers', threshold: 5 }
];

let sequence = 0;
function createId(prefix) {
    sequence += 1;
    return `${prefix}-${Date.now()}-${sequence}`;
}

function fail(error) {
    return { error, status: socialErrorStatus(error) };
}

function sendError(res, result) {
    return res.status(result.status).json({ error: result.error });
}

function renderContent(source, format) {
    try {
        const html = format === 'markdown' ? marked.parse(source, { gfm: true, breaks: true }) : source;
        const sanitized = sanitizeSocialHtml(html);
        return sanitized.length <= POST_HTML_MAX ? sanitized : null;
    } catch {
        return null;
    }
}

function normalizeContent(input, current = null) {
    const hasContent = ['source', 'body', 'format'].some((key) => Object.prototype.hasOwnProperty.call(input || {}, key));
    if (!hasContent && current) {
        return { format: current.format, source: current.source, html: current.html };
    }
    const format = input?.format || current?.format || 'markdown';
    if (!POST_FORMATS.has(format)) return { error: 'invalid_format' };
    const source = cleanSocialText(input?.source ?? input?.body, POST_CONTENT_MAX);
    if (!source) return { error: 'invalid_post' };
    const html = renderContent(source, format);
    if (!html) return { error: 'invalid_post' };
    return { format, source, html };
}

function normalizeVisibility(value, current = 'public') {
    if (value === undefined) return current;
    return POST_VISIBILITIES.has(value) ? value : null;
}

function normalizeAttachments(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) return null;
    const attachments = [];
    for (const entry of value) {
        if (!entry || entry.kind !== 'image' || !ATTACHMENT_MIMES.has(entry.mime)) return null;
        const url = safeSocialUrl(entry.url, 'image');
        if (!url) return null;
        const width = Number(entry.width);
        const height = Number(entry.height);
        if (!Number.isInteger(width) || width < 1 || width > 8192
            || !Number.isInteger(height) || height < 1 || height > 8192) return null;
        attachments.push({
            kind: 'image', url, mime: entry.mime,
            alt: cleanSocialText(entry.alt, 200) || '', width, height
        });
    }
    return attachments;
}

function normalizeTags(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_TAGS) return null;
    const tags = [];
    for (const entry of value) {
        if (typeof entry !== 'string') return null;
        const tag = cleanSocialText(entry.replace(/^#+/, ''), TAG_MAX);
        if (!tag || !/^[\p{L}\p{N}_-]+$/u.test(tag)) return null;
        const key = tag.toLocaleLowerCase('es');
        if (!tags.some((c) => c.key === key)) tags.push({ key, label: tag });
    }
    return tags;
}

function parseJson(value, fallback) {
    if (value == null) return fallback;
    if (typeof value !== 'string') return value;
    try {
        return JSON.parse(value);
    } catch {
        return fallback;
    }
}

function parsePage(query) {
    const page = Math.max(1, Number.parseInt(query?.page, 10) || 1);
    const requested = Number.parseInt(query?.pageSize, 10) || 10;
    return { page, pageSize: Math.min(MAX_PAGE_SIZE, Math.max(1, requested)) };
}

function paginate(items, query) {
    const { page, pageSize } = parsePage(query);
    const start = (page - 1) * pageSize;
    return {
        items: items.slice(start, start + pageSize),
        page,
        pageSize,
        total: items.length,
        hasMore: start + pageSize < items.length
    };
}

export default function createMysqlSocialRouter(getTenant) {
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

    async function findUserByUsername(serverId, username) {
        if (!username) return null;
        const rows = await query(
            'SELECT * FROM users WHERE server_id = ? AND username = ? AND deleted_at IS NULL LIMIT 1',
            [serverId, String(username).trim()]
        );
        return rows[0] || null;
    }

    async function findUserById(serverId, id) {
        const numeric = Number(id);
        if (Number.isInteger(numeric) && numeric > 0) {
            const rows = await query(
                'SELECT * FROM users WHERE server_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
                [serverId, numeric]
            );
            if (rows.length) return rows[0];
        }
        const text = String(id ?? '').trim();
        if (!text) return null;
        const rows = await query(
            'SELECT * FROM users WHERE server_id = ? AND (public_id = ? OR username = ?) AND deleted_at IS NULL LIMIT 1',
            [serverId, text, text]
        );
        return rows[0] || null;
    }

    function isActiveNetworkUser(user) {
        if (!user) return false;
        if (!user.activated_at) return false;
        return user.status === 'active';
    }

    // (§156/§220) La cuenta pendiente (registrada, sin verificar) sí
    // puede comentar, reseñar y seguir; lo que no puede es crear en
    // el PCN (eso lo cortan las guardas de proyectos/media/DLCs).
    function isRegisteredUser(user) {
        return !!user && user.status === 'active';
    }

    // §239: el rol almacenado "developer" es un creador/subidor del PCN,
    // sin permisos sobre cuentas ni contenido ajenos. Sólo el Founder
    // local gestiona perfiles/posts/comentarios de otros por esta vía
    // (la moderación administrativa va por las rutas de moderación).
    function isProfileManager(viewer) {
        if (!viewer) return false;
        const role = String(viewer.role || '').toLowerCase();
        return role === 'founder';
    }

    function viewerFrom(req) {
        const candidate = req.query?.viewer || req.query?.creator || (req.body || {}).creator;
        return candidate ? { username: String(candidate) } : null;
    }

    async function resolveViewer(req) {
        const candidate = req.query?.viewer || req.query?.creator || (req.body || {}).creator;
        if (!candidate) return { viewer: null };
        const user = await findUserByUsername(req.tenant.id, candidate);
        return { viewer: user };
    }

    async function requireCreator(req, value) {
        if (typeof value !== 'string' || !value.trim()) {
            return { error: 'missing_fields' };
        }
        const viewer = await findUserByUsername(req.tenant.id, value.trim());
        if (!viewer) return { error: 'unknown_creator' };
        if (!isRegisteredUser(viewer)) return { error: 'not_activated' };
        return { viewer };
    }

    async function rateAllowed(key, config) {
        await query('DELETE FROM rate_events WHERE at < UTC_TIMESTAMP(3) - INTERVAL ? SECOND', [Math.ceil(config.windowMs / 1000)]);
        const [[countRow]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM rate_events WHERE event_key = ?', [key])
        ]);
        if (countRow.n >= config.limit) return false;
        await query('INSERT INTO rate_events (event_key, at) VALUES (?, UTC_TIMESTAMP(3))', [key]);
        return true;
    }

    async function isBlockedBetween(serverId, firstId, secondId) {
        const rows = await query(
            `SELECT 1 AS ok FROM user_blocks
             WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1`,
            [firstId, secondId, secondId, firstId]
        );
        return rows.length > 0;
    }

    async function isFollowing(serverId, followerId, followeeId) {
        const rows = await query(
            'SELECT 1 AS ok FROM user_follows WHERE follower_id = ? AND followee_id = ? LIMIT 1',
            [followerId, followeeId]
        );
        return rows.length > 0;
    }

    function canManagePost(post, viewer) {
        if (!post || !viewer) return false;
        return post.author_id === viewer.id || isProfileManager(viewer);
    }

    async function canViewPost(post, viewer) {
        if (!post || post.deleted_at) return false;
        if (canManagePost(post, viewer)) return true;
        const moderation = parseJson(post.moderation, {});
        if (moderation?.hidden) return false;
        if (viewer && await isBlockedBetween(post.server_id, post.author_id, viewer.id)) return false;
        if (post.visibility === 'public') return true;
        if (post.visibility === 'followers' && viewer) {
            return isFollowing(post.server_id, viewer.id, post.author_id);
        }
        return false;
    }

    async function notifyUser(serverId, userId, type, actorId, targetId, message, href = '') {
        if (!userId) return null;
        if (type !== 'badge' && Number(userId) === Number(actorId)) return null;
        const key = `${type}:${actorId}:${targetId}:${href}`;
        await query(
            `INSERT IGNORE INTO notifications (server_id, user_id, \`key\`, type, actor_id, target_id, message, href)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [serverId, userId, key, type, actorId, String(targetId), message, href]
        );
        return key;
    }

    async function recordActivity(serverId, userId, type, targetId, label, href = '') {
        await query(
            'INSERT INTO activity (server_id, user_id, type, target_id, label, href) VALUES (?, ?, ?, ?, ?, ?)',
            [serverId, userId, type, String(targetId), label, href]
        );
        const [[countRow]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM activity WHERE user_id = ?', [userId])
        ]);
        if (countRow.n > 200) {
            const excess = countRow.n - 200;
            const oldest = await query(
                'SELECT id FROM activity WHERE user_id = ? ORDER BY created_at ASC, id ASC LIMIT ?',
                [userId, excess]
            );
            if (oldest.length) {
                await query(
                    `DELETE FROM activity WHERE id IN (${oldest.map(() => '?').join(', ')})`,
                    oldest.map((o) => o.id)
                );
            }
        }
    }

    async function badgeMetrics(serverId, userId) {
        const [[postsRow], [commentsRow], [reactionsRow], [likesRow], [followersRow]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM posts WHERE author_id = ? AND deleted_at IS NULL', [userId]),
            query('SELECT COUNT(*) AS n FROM post_comments WHERE author_id = ? AND deleted_at IS NULL', [userId]),
            query('SELECT COUNT(*) AS n FROM post_reactions WHERE user_id = ?', [userId]),
            query(
                `SELECT COUNT(*) AS n FROM post_reactions pr
                 JOIN posts p ON p.id = pr.post_id
                 WHERE p.author_id = ? AND p.deleted_at IS NULL`,
                [userId]
            ),
            query('SELECT COUNT(*) AS n FROM user_follows WHERE followee_id = ?', [userId])
        ]);
        return {
            posts: postsRow.n, comments: commentsRow.n, reactions: reactionsRow.n,
            likes: likesRow.n, followers: followersRow.n
        };
    }

    async function evaluateBadges(serverId, userId) {
        const metrics = await badgeMetrics(serverId, userId);
        const awarded = [];
        for (const rule of BADGE_RULES) {
            if ((metrics[rule.metric] || 0) < rule.threshold) continue;
            await query(
                `INSERT IGNORE INTO badges (server_id, \`key\`, name, category, description, metric, threshold)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [serverId, rule.key, rule.name, rule.category, rule.description, rule.metric, rule.threshold]
            );
            const [[badgeRow]] = await Promise.all([
                query('SELECT * FROM badges WHERE server_id = ? AND `key` = ? LIMIT 1', [serverId, rule.key])
            ]);
            const before = await query(
                'SELECT 1 AS ok FROM user_badges WHERE badge_id = ? AND user_id = ? LIMIT 1',
                [badgeRow.id, userId]
            );
            if (before.length) continue;
            await query('INSERT IGNORE INTO user_badges (badge_id, user_id) VALUES (?, ?)', [badgeRow.id, userId]);
            awarded.push({ ...badgeRow, awardedAt: new Date().toISOString() });
            await notifyUser(serverId, userId, 'badge', userId, rule.key, `Obtuviste la insignia ${rule.name}.`, `/pcn/user/${userId}`);
        }
        return awarded;
    }

    async function reactionCountsFor(postIds) {
        const map = new Map();
        if (!postIds.length) return map;
        const rows = await query(
            `SELECT post_id, kind, COUNT(*) AS n FROM post_reactions
             WHERE post_id IN (${postIds.map(() => '?').join(', ')}) GROUP BY post_id, kind`,
            postIds
        );
        for (const row of rows) {
            if (!map.has(row.post_id)) map.set(row.post_id, { like: 0 });
            if (map.get(row.post_id)[row.kind] !== undefined) map.get(row.post_id)[row.kind] = Number(row.n);
        }
        return map;
    }

    async function commentCountsFor(postIds) {
        const map = new Map();
        if (!postIds.length) return map;
        const rows = await query(
            `SELECT post_id, COUNT(*) AS n FROM post_comments
             WHERE post_id IN (${postIds.map(() => '?').join(', ')}) AND deleted_at IS NULL GROUP BY post_id`,
            postIds
        );
        for (const row of rows) map.set(row.post_id, Number(row.n));
        return map;
    }

    function authorLabel(user) {
        return user ? (user.display_name || user.alias || user.username) : 'Usuario eliminado';
    }

    async function mapPost(row, viewer, rank = null) {
        const author = row.author_id != null
            ? await findUserById(row.server_id, row.author_id)
            : null;
        const counts = await reactionCountsFor([row.id]);
        const commentCounts = await commentCountsFor([row.id]);
        let viewerReaction = null;
        if (viewer) {
            const rows = await query(
                'SELECT kind FROM post_reactions WHERE post_id = ? AND user_id = ? LIMIT 1',
                [row.id, viewer.id]
            );
            viewerReaction = rows[0]?.kind || null;
        }
        return {
            id: String(row.id),
            author: author ? toPublicUser(author) : null,
            authorName: authorLabel(author),
            format: row.format,
            source: row.source || '',
            html: row.html || '',
            visibility: row.visibility,
            attachments: parseJson(row.attachments, []).map((e) => ({ ...e })),
            tags: parseJson(row.tags, []).map((e) => e.label),
            reactionCounts: counts.get(row.id) || { like: 0 },
            viewerReaction,
            commentCount: commentCounts.get(row.id) || 0,
            rank: rank ? { score: rank.score, reasons: [...rank.reasons] } : null,
            createdAt: toIsoDateTime(row.created_at),
            updatedAt: toIsoDateTime(row.updated_at),
            editedAt: toIsoDateTime(row.edited_at),
            deleted: Boolean(row.deleted_at),
            hidden: Boolean(parseJson(row.moderation, {})?.hidden),
            permalink: `/pcn/post/${row.id}`
        };
    }

    async function mapPosts(rows, viewer, ranks = null) {
        const out = [];
        for (const row of rows) {
            out.push(await mapPost(row, viewer, ranks ? ranks.get(row.id) : null));
        }
        return out;
    }

    const COMMENT_SELECT = `
        SELECT c.*, u.display_name AS author_display, u.username AS author_username,
               u.avatar_url AS author_avatar, u.role AS author_role,
               u.public_id AS author_public_id, u.alias AS author_alias,
               u.activated_at AS author_activated_at
        FROM post_comments c LEFT JOIN users u ON u.id = c.author_id`;

    function mapCommentRow(row, viewer) {
        const pseudo = {
            ...row,
            display_name: row.author_display,
            username: row.author_username,
            avatar_url: row.author_avatar,
            role: row.author_role,
            activated_at: row.author_activated_at ?? null,
            email_verified_at: null
        };
        return {
            id: String(row.id),
            postId: String(row.post_id),
            parentId: row.parent_id != null ? String(row.parent_id) : null,
            author: row.author_id != null ? toPublicUser(pseudo) : null,
            authorName: row.author_display || row.author_username || 'Usuario eliminado',
            body: row.body,
            html: sanitizeCommentHtml(row.body),
            createdAt: toIsoDateTime(row.created_at),
            updatedAt: toIsoDateTime(row.updated_at),
            editedAt: toIsoDateTime(row.edited_at),
            canEdit: Boolean(viewer && viewer.id === row.author_id)
        };
    }

    async function findVisiblePostRow(serverId, postId, viewer) {
        const rows = await query(
            'SELECT * FROM posts WHERE server_id = ? AND (id = ? OR public_id = ?) LIMIT 1',
            [serverId, Number(postId) || 0, String(postId)]
        );
        const post = rows[0];
        if (!post) return null;
        return (await canViewPost(post, viewer)) ? post : null;
    }

    async function visiblePosts(serverId, viewer) {
        const rows = await query(
            'SELECT * FROM posts WHERE server_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC',
            [serverId]
        );
        const out = [];
        for (const row of rows) {
            if (await canViewPost(row, viewer)) out.push(row);
        }
        return out;
    }

    function hoursSince(ts) {
        const time = Date.parse(ts || '');
        if (!Number.isFinite(time)) return 24 * 30;
        return Math.max(0, (Date.now() - time) / 3600000);
    }

    async function rankedPosts(rows, viewer, mode) {
        // Perfil de interés del viewer (autores/tags/likes/comentarios).
        const profile = { authors: new Set(), tags: new Map(), liked: new Set(), commented: new Set(), _following: new Set() };
        if (viewer) {
            const following = await query('SELECT followee_id FROM user_follows WHERE follower_id = ?', [viewer.id]).catch(() => []);
            profile._following = new Set(following.map((f) => f.followee_id));
            const ids = rows.map((r) => r.id);
            const byId = new Map(rows.map((r) => [r.id, r]));
            const [likedRows, commentedRows] = await Promise.all([
                query(
                    `SELECT post_id FROM post_reactions WHERE user_id = ? AND post_id IN (${ids.map(() => '?').join(', ')})`,
                    [viewer.id, ...ids]
                ).catch(() => []),
                query(
                    `SELECT DISTINCT post_id FROM post_comments WHERE author_id = ? AND deleted_at IS NULL AND post_id IN (${ids.map(() => '?').join(', ')})`,
                    [viewer.id, ...ids]
                ).catch(() => [])
            ]);
            const collect = (post) => {
                if (!post) return;
                profile.authors.add(post.author_id);
                for (const tag of parseJson(post.tags, [])) {
                    profile.tags.set(tag.key, (profile.tags.get(tag.key) || 0) + 1);
                }
            };
            for (const r of likedRows) { profile.liked.add(r.post_id); collect(byId.get(r.post_id)); }
            for (const r of commentedRows) { profile.commented.add(r.post_id); collect(byId.get(r.post_id)); }
        }

        const counts = await reactionCountsFor(rows.map((r) => r.id));
        const commentCounts = await commentCountsFor(rows.map((r) => r.id));
        const latestRows = rows.length
            ? await query(
                `SELECT post_id, MAX(created_at) AS last_at FROM post_comments
                 WHERE post_id IN (${rows.map(() => '?').join(', ')}) AND deleted_at IS NULL GROUP BY post_id`,
                rows.map((r) => r.id)
            ).catch(() => [])
            : [];
        const latestBy = new Map(latestRows.map((r) => [r.post_id, r.last_at]));

        const pushReason = (reasons, label) => { if (label && !reasons.includes(label)) reasons.push(label); };
        const ranked = rows.map((post) => {
            const likes = counts.get(post.id)?.like || 0;
            const comments = commentCounts.get(post.id) || 0;
            const ageHours = hoursSince(post.created_at);
            const reasons = [];
            let score = 0;
            if (mode === 'discussed') {
                score = comments * 10 + Math.min(likes, 10) * 0.5 + Math.max(0, 6 - ageHours / 12);
                if (comments > 0) pushReason(reasons, 'Conversación activa');
                const lastAt = latestBy.get(post.id);
                const lastHours = lastAt ? (Date.now() - Date.parse(lastAt)) / 3600000 : 24 * 30;
                if (lastHours <= 48) {
                    score += Math.max(0, 8 - lastHours / 6);
                    pushReason(reasons, 'Comentarios recientes');
                }
                if (likes >= 3) pushReason(reasons, 'Popular');
            } else {
                score += Math.max(0, 8 - ageHours / 12);
                if (ageHours <= 24) pushReason(reasons, 'Reciente');
                score += Math.min(likes, 5) * 0.8;
                score += Math.min(comments, 5) * 1.2;
                if (likes >= 3) pushReason(reasons, 'Popular');
                if (comments >= 2) pushReason(reasons, 'Conversación activa');
                if (viewer) {
                    // isFollowing se resuelve en el mapa de follows cargado abajo.
                    if (profile._following?.has(post.author_id)) {
                        score += 10;
                        pushReason(reasons, 'Autor que seguís');
                    }
                    if (profile.authors.has(post.author_id)) {
                        score += 5;
                        pushReason(reasons, 'Autor de tus interacciones');
                    }
                    let tagScore = 0;
                    for (const tag of parseJson(post.tags, [])) {
                        if (profile.tags.has(tag.key)) {
                            tagScore += 2;
                            if (tagScore <= 4) pushReason(reasons, `Te interesa #${tag.label}`);
                        }
                    }
                    score += Math.min(tagScore, 6);
                    if (profile.liked.has(post.id)) {
                        score += 6;
                        pushReason(reasons, 'Te gustó');
                    }
                    if (profile.commented.has(post.id)) {
                        score += 4;
                        pushReason(reasons, 'Comentaste aquí');
                    }
                }
            }
            if (!reasons.length) pushReason(reasons, ageHours <= 72 ? 'Actividad reciente' : 'Disponible en la comunidad');
            return { post, rank: { score: Math.round(score * 10) / 10, reasons: reasons.slice(0, 3) } };
        });
        return ranked.sort((a, b) => b.rank.score - a.rank.score
            || Date.parse(b.post.created_at) - Date.parse(a.post.created_at)
            || String(a.post.id).localeCompare(String(b.post.id)));
    }

    // --- Feed ---
    router.get('/social/posts', tenant, async (req, res) => {
        const { viewer } = await resolveViewer(req);
        const scope = FEED_SCOPES.has(req.query.scope) ? req.query.scope : 'all';
        const sort = FEED_SORTS.has(req.query.sort) ? req.query.sort : 'recent';
        const term = cleanSocialText(req.query.q, 100)?.toLocaleLowerCase('es') || null;
        const tag = cleanSocialText(req.query.tag, TAG_MAX)?.replace(/^#+/, '').toLocaleLowerCase('es') || null;

        let items = await visiblePosts(req.tenant.id, viewer);

        if (scope === 'following') {
            if (!viewer) return res.json({ ...paginate([], req.query), scope, sort });
            const following = await query('SELECT followee_id FROM user_follows WHERE follower_id = ?', [viewer.id]);
            const followSet = new Set(following.map((f) => f.followee_id));
            items = items.filter((p) => followSet.has(p.author_id));
        } else if (scope === 'mine') {
            if (!viewer) return res.json({ ...paginate([], req.query), scope, sort });
            items = items.filter((p) => p.author_id === viewer.id);
        } else if (scope === 'user') {
            const target = await findUserById(req.tenant.id, req.query.userId);
            items = target ? items.filter((p) => p.author_id === target.id) : [];
        }

        if (tag) {
            items = items.filter((p) => parseJson(p.tags, []).some((e) => e.key === tag));
        }
        if (term) {
            const needles = [];
            for (const p of items) {
                const author = await findUserById(req.tenant.id, p.author_id);
                const haystack = [
                    p.source, p.html,
                    parseJson(p.tags, []).map((e) => e.label).join(' '),
                    author?.display_name, author?.alias, author?.username
                ].filter(Boolean).join(' ').toLocaleLowerCase('es');
                if (haystack.includes(term)) needles.push(p);
            }
            items = needles;
        }

        if (sort === 'popular') {
            const counts = await reactionCountsFor(items.map((p) => p.id));
            const commentCounts = await commentCountsFor(items.map((p) => p.id));
            items = [...items].sort((a, b) => {
                const sa = (counts.get(a.id)?.like || 0) + (commentCounts.get(a.id) || 0) * 2;
                const sb = (counts.get(b.id)?.like || 0) + (commentCounts.get(b.id) || 0) * 2;
                return sb - sa || Date.parse(b.created_at) - Date.parse(a.created_at);
            });
            return res.json({ ...paginate(await mapPosts(items, viewer), req.query), scope, sort });
        }
        if (sort === 'for-you' || sort === 'discussed') {
            if (viewer && sort === 'for-you') {
                // Adjuntar follows para el punto "Autor que seguís".
                const following = await query('SELECT followee_id FROM user_follows WHERE follower_id = ?', [viewer.id]);
                // Se resuelve dentro de rankedPosts vía closure abajo.
                req._followingSet = new Set(following.map((f) => f.followee_id));
            }
            const ranked = await rankedPosts(items, viewer, sort);
            const ranks = new Map(ranked.map((e) => [e.post.id, e.rank]));
            const mapped = await mapPosts(ranked.map((e) => e.post), viewer, ranks);
            return res.json({ ...paginate(mapped, req.query), scope, sort });
        }
        items = [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
        return res.json({ ...paginate(await mapPosts(items, viewer), req.query), scope, sort });
    });

    router.get('/social/posts/:id', tenant, async (req, res) => {
        const { viewer } = await resolveViewer(req);
        const post = await findVisiblePostRow(req.tenant.id, req.params.id, viewer);
        if (!post) return sendError(res, fail('post_not_found'));
        return res.json({ post: await mapPost(post, viewer) });
    });

    router.post('/social/posts', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;

        const content = normalizeContent(req.body || {});
        if (content.error) return sendError(res, fail(content.error));
        const visibility = normalizeVisibility((req.body || {}).visibility, 'public');
        if (!visibility) return sendError(res, fail('invalid_visibility'));
        const attachments = normalizeAttachments((req.body || {}).attachments);
        if (!attachments) return sendError(res, fail('invalid_attachments'));
        const tags = normalizeTags((req.body || {}).tags);
        if (!tags) return sendError(res, fail('invalid_tags'));
        if (!(await rateAllowed(`post:${viewer.id}`, POST_RATE))) {
            return sendError(res, fail('rate_limited'));
        }

        const publicId = createId('post');
        const result = await query(
            `INSERT INTO posts (server_id, public_id, author_id, format, source, html, visibility, attachments, tags, moderation)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                req.tenant.id, publicId, viewer.id, content.format, content.source, content.html, visibility,
                JSON.stringify(attachments.map((e) => ({ id: createId('att'), ...e }))),
                JSON.stringify(tags), JSON.stringify({ hidden: false })
            ]
        );
        const rows = await query('SELECT * FROM posts WHERE id = ? LIMIT 1', [result.insertId]);
        const post = rows[0];
        const permalink = `/pcn/post/${post.id}`;
        const authorLabel = cleanSocialText(viewer.display_name || viewer.alias || viewer.username, 80) || 'Un creador';
        const followers = await query('SELECT follower_id FROM user_follows WHERE followee_id = ?', [viewer.id]);
        for (const f of followers) {
            await notifyUser(req.tenant.id, f.follower_id, 'post', viewer.id, post.id, `${authorLabel} publicó una novedad.`, permalink);
        }
        await recordActivity(req.tenant.id, viewer.id, 'post', post.id, 'Publicaste una novedad', permalink);
        await evaluateBadges(req.tenant.id, viewer.id);
        return res.status(201).json({ post: await mapPost(post, viewer) });
    });

    router.patch('/social/posts/:id', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;

        const rows = await query(
            'SELECT * FROM posts WHERE server_id = ? AND (id = ? OR public_id = ?) AND deleted_at IS NULL LIMIT 1',
            [req.tenant.id, Number(req.params.id) || 0, String(req.params.id)]
        );
        const post = rows[0];
        if (!post) return sendError(res, fail('post_not_found'));
        if (post.author_id !== viewer.id) return sendError(res, fail('forbidden'));

        const current = {
            format: post.format, source: post.source, html: post.html,
            visibility: post.visibility,
            attachments: parseJson(post.attachments, []),
            tags: parseJson(post.tags, [])
        };
        const content = normalizeContent(req.body || {}, current);
        if (content.error) return sendError(res, fail(content.error));
        const visibility = normalizeVisibility((req.body || {}).visibility, post.visibility);
        if (!visibility) return sendError(res, fail('invalid_visibility'));
        const attachments = normalizeAttachments((req.body || {}).attachments ?? current.attachments);
        if (!attachments) return sendError(res, fail('invalid_attachments'));
        const tags = normalizeTags((req.body || {}).tags ?? current.tags.map((e) => e.label));
        if (!tags) return sendError(res, fail('invalid_tags'));

        await query(
            `UPDATE posts SET format = ?, source = ?, html = ?, visibility = ?, attachments = ?, tags = ?,
             edited_at = UTC_TIMESTAMP(3) WHERE id = ?`,
            [
                content.format, content.source, content.html, visibility,
                JSON.stringify(attachments.map((e, i) => ({ id: current.attachments[i]?.id || createId('att'), ...e }))),
                JSON.stringify(tags), post.id
            ]
        );
        await recordActivity(req.tenant.id, viewer.id, 'post_edit', post.id, 'Editaste una publicación', `/pcn/post/${post.id}`);
        const [updated] = await query('SELECT * FROM posts WHERE id = ? LIMIT 1', [post.id]);
        return res.json({ post: await mapPost(updated, viewer) });
    });

    router.delete('/social/posts/:id', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;

        const rows = await query(
            'SELECT * FROM posts WHERE server_id = ? AND (id = ? OR public_id = ?) AND deleted_at IS NULL LIMIT 1',
            [req.tenant.id, Number(req.params.id) || 0, String(req.params.id)]
        );
        const post = rows[0];
        if (!post) return sendError(res, fail('post_not_found'));
        if (!canManagePost(post, viewer)) return sendError(res, fail('forbidden'));

        await query('UPDATE posts SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [post.id]);
        await recordActivity(req.tenant.id, viewer.id, 'post_delete', post.id, 'Eliminaste una publicación', '');
        return res.json({ deleted: true, postId: String(post.id) });
    });

    router.post('/social/posts/:id/moderate', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;
        if (!isProfileManager(viewer)) return sendError(res, fail('forbidden'));

        const rows = await query(
            'SELECT * FROM posts WHERE server_id = ? AND (id = ? OR public_id = ?) LIMIT 1',
            [req.tenant.id, Number(req.params.id) || 0, String(req.params.id)]
        );
        const post = rows[0];
        if (!post) return sendError(res, fail('post_not_found'));
        if (!['hide', 'unhide'].includes((req.body || {}).action)) {
            return sendError(res, fail('invalid_action'));
        }
        const hidden = req.body.action === 'hide';
        await query(
            'UPDATE posts SET moderation = ? WHERE id = ?',
            [JSON.stringify({ hidden }), post.id]
        );
        await notifyUser(
            req.tenant.id, post.author_id, hidden ? 'moderation' : 'restored', viewer.id, post.id,
            hidden ? 'Una publicación tuya fue oculta por moderación.' : 'Una publicación tuya fue restaurada.',
            `/pcn/post/${post.id}`
        );
        await recordActivity(req.tenant.id, viewer.id, hidden ? 'moderation_hide' : 'moderation_unhide', post.id,
            hidden ? 'Ocultaste una publicación' : 'Restauraste una publicación', `/pcn/post/${post.id}`);
        const [updated] = await query('SELECT * FROM posts WHERE id = ? LIMIT 1', [post.id]);
        return res.json({ post: await mapPost(updated, viewer) });
    });

    router.get('/social/posts/:id/permalink', tenant, async (req, res) => {
        const { viewer } = await resolveViewer(req);
        const post = await findVisiblePostRow(req.tenant.id, req.params.id, viewer);
        if (!post) return sendError(res, fail('post_not_found'));
        return res.json({ id: String(post.id), permalink: `/pcn/post/${post.id}`, deleted: Boolean(post.deleted_at) });
    });

    // --- Reacciones ---
    async function setReaction(req, res, active) {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;
        const post = await findVisiblePostRow(req.tenant.id, req.params.id, viewer);
        if (!post) return sendError(res, fail('post_not_found'));
        const kind = (req.body || {}).kind || 'like';
        if (!REACTION_KINDS.has(kind)) return sendError(res, fail('invalid_reaction'));

        if (active) {
            if (!(await rateAllowed(`reaction:${viewer.id}`, REACTION_RATE))) {
                return sendError(res, fail('rate_limited'));
            }
            await query(
                'INSERT IGNORE INTO post_reactions (post_id, user_id, kind) VALUES (?, ?, ?)',
                [post.id, viewer.id, kind]
            );
            const actorLabel = cleanSocialText(viewer.display_name || viewer.alias || viewer.username, 80) || 'Un creador';
            await notifyUser(req.tenant.id, post.author_id, 'reaction', viewer.id, post.id, `${actorLabel} reaccionó a tu publicación.`, `/pcn/post/${post.id}`);
            await recordActivity(req.tenant.id, viewer.id, 'reaction', post.id, 'Reaccionaste a una publicación', `/pcn/post/${post.id}`);
            await evaluateBadges(req.tenant.id, viewer.id);
            await evaluateBadges(req.tenant.id, post.author_id);
        } else {
            if (!(await rateAllowed(`reaction:${viewer.id}`, REACTION_RATE))) {
                return sendError(res, fail('rate_limited'));
            }
            await query('DELETE FROM post_reactions WHERE post_id = ? AND user_id = ? AND kind = ?', [post.id, viewer.id, kind]);
        }

        const counts = await reactionCountsFor([post.id]);
        const remaining = await query(
            'SELECT kind FROM post_reactions WHERE post_id = ? AND user_id = ? LIMIT 1',
            [post.id, viewer.id]
        );
        return res.json({
            postId: String(post.id),
            kind,
            active: Boolean(active),
            reactionCounts: counts.get(post.id) || { like: 0 },
            viewerReaction: remaining[0]?.kind || null
        });
    }

    router.post('/social/posts/:id/reactions', tenant, authenticate, requireSession, requireClaimMatchesSession, (req, res) => setReaction(req, res, true));
    router.delete('/social/posts/:id/reactions', tenant, authenticate, requireSession, requireClaimMatchesSession, (req, res) => setReaction(req, res, false));

    // --- Comentarios ---
    router.get('/social/posts/:id/comments', tenant, async (req, res) => {
        const { viewer } = await resolveViewer(req);
        const post = await findVisiblePostRow(req.tenant.id, req.params.id, viewer);
        if (!post) return sendError(res, fail('post_not_found'));
        const rows = await query(
            `${COMMENT_SELECT} WHERE c.post_id = ? AND c.deleted_at IS NULL ORDER BY c.created_at ASC, c.id ASC`,
            [post.id]
        );
        const items = rows.map((r) => {
            const out = mapCommentRow(r, viewer);
            out.author = r.author_id != null ? toPublicUser({
                id: r.author_id,
                public_id: r.author_public_id,
                username: r.author_username,
                display_name: r.author_display,
                alias: r.author_alias,
                avatar_url: r.author_avatar,
                banner_url: null,
                bio: '',
                role: r.author_role,
                activated_at: r.author_activated_at ?? null,
                email_verified_at: null,
                status: 'active'
            }) : null;
            return out;
        });
        return res.json(paginate(items, req.query));
    });

    router.post('/social/posts/:id/comments', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;
        const post = await findVisiblePostRow(req.tenant.id, req.params.id, viewer);
        if (!post) return sendError(res, fail('post_not_found'));

        const text = cleanSocialText((req.body || {}).body, COMMENT_MAX);
        if (!text) return sendError(res, fail('invalid_comment'));

        let parentId = null;
        if ((req.body || {}).parentId !== undefined && (req.body || {}).parentId !== null) {
            const parents = await query(
                'SELECT * FROM post_comments WHERE post_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
                [post.id, Number((req.body || {}).parentId) || 0]
            );
            if (!parents.length) return sendError(res, fail('invalid_parent'));
            parentId = parents[0].id;
        }

        if (!(await rateAllowed(`comment:${viewer.id}`, COMMENT_RATE))) {
            return sendError(res, fail('rate_limited'));
        }

        const result = await query(
            'INSERT INTO post_comments (post_id, parent_id, author_id, body) VALUES (?, ?, ?, ?)',
            [post.id, parentId, viewer.id, text]
        );
        const commentId = result.insertId;
        const actorLabel = cleanSocialText(viewer.display_name || viewer.alias || viewer.username, 80) || 'Un creador';
        await notifyUser(req.tenant.id, post.author_id, 'comment', viewer.id, post.id, `${actorLabel} comentó tu publicación.`, `/pcn/post/${post.id}`);
        if (parentId) {
            const [parent] = await query('SELECT author_id FROM post_comments WHERE id = ? LIMIT 1', [parentId]);
            if (parent && parent.author_id !== post.author_id) {
                await notifyUser(req.tenant.id, parent.author_id, 'reply', viewer.id, commentId, `${actorLabel} respondió tu comentario.`, `/pcn/post/${post.id}`);
            }
        }
        await recordActivity(req.tenant.id, viewer.id, 'comment', post.id, 'Comentaste en una publicación', `/pcn/post/${post.id}`);
        await evaluateBadges(req.tenant.id, viewer.id);

        const [created] = await query(`${COMMENT_SELECT} WHERE c.id = ? LIMIT 1`, [commentId]);
        const counts = await commentCountsFor([post.id]);
        return res.status(201).json({ comment: mapCommentRow(created, viewer), count: counts.get(post.id) || 0 });
    });

    async function findVisibleCommentRow(serverId, commentId, viewer) {
        const rows = await query(
            `${COMMENT_SELECT} WHERE c.id = ? AND c.deleted_at IS NULL LIMIT 1`,
            [Number(commentId) || 0]
        );
        const comment = rows[0];
        if (!comment) return null;
        const post = await findVisiblePostRow(serverId, comment.post_id, viewer);
        return post ? comment : null;
    }

    router.patch('/social/comments/:id', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;
        const comment = await findVisibleCommentRow(req.tenant.id, req.params.id, viewer);
        if (!comment) return sendError(res, fail('comment_not_found'));
        if (comment.author_id !== viewer.id) return sendError(res, fail('forbidden'));

        const text = cleanSocialText((req.body || {}).body, COMMENT_MAX);
        if (!text) return sendError(res, fail('invalid_comment'));

        await query('UPDATE post_comments SET body = ?, edited_at = UTC_TIMESTAMP(3) WHERE id = ?', [text, comment.id]);
        await recordActivity(req.tenant.id, viewer.id, 'comment_edit', comment.id, 'Editaste un comentario', `/pcn/post/${comment.post_id}`);
        const [updated] = await query(`${COMMENT_SELECT} WHERE c.id = ? LIMIT 1`, [comment.id]);
        return res.json({ comment: mapCommentRow(updated, viewer) });
    });

    router.delete('/social/comments/:id', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;
        const comment = await findVisibleCommentRow(req.tenant.id, req.params.id, viewer);
        if (!comment) return sendError(res, fail('comment_not_found'));
        if (comment.author_id !== viewer.id && !isProfileManager(viewer)) {
            return sendError(res, fail('forbidden'));
        }

        await query('UPDATE post_comments SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [comment.id]);
        await recordActivity(req.tenant.id, viewer.id, 'comment_delete', comment.id, 'Eliminaste un comentario', '');
        const counts = await commentCountsFor([comment.post_id]);
        return res.json({ deleted: true, commentId: String(comment.id), count: counts.get(comment.post_id) || 0 });
    });

    // --- Reportes y bloqueos ---
    router.post('/social/reports', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;
        const body = req.body || {};
        const targetType = body.targetType;
        const reason = cleanSocialText(body.reason, REPORT_MAX);
        if (!['post', 'comment'].includes(targetType) || !reason) {
            return sendError(res, fail('invalid_report'));
        }

        let targetId = null;
        if (targetType === 'post') {
            const post = await findVisiblePostRow(req.tenant.id, body.targetId, viewer);
            if (!post) return sendError(res, fail('post_not_found'));
            targetId = post.id;
        } else {
            const comment = await findVisibleCommentRow(req.tenant.id, body.targetId, viewer);
            if (!comment) return sendError(res, fail('comment_not_found'));
            targetId = comment.id;
        }

        const numericTarget = targetType === 'post' ? targetId : targetId;
        const existing = await query(
            'SELECT 1 AS ok FROM post_reports WHERE target_type = ? AND target_id = ? AND reporter_id = ? LIMIT 1',
            [targetType, numericTarget, viewer.id]
        );
        if (existing.length) return sendError(res, fail('already_reported'));
        if (!(await rateAllowed(`report:${viewer.id}`, REPORT_RATE))) {
            return sendError(res, fail('rate_limited'));
        }

        const anchorPostId = targetType === 'post'
            ? targetId
            : (await query('SELECT post_id FROM post_comments WHERE id = ? LIMIT 1', [targetId]))[0]?.post_id;
        await query(
            "INSERT INTO post_reports (post_id, target_type, target_id, reporter_id, reason, status) VALUES (?, ?, ?, ?, ?, 'pending')",
            [anchorPostId, targetType, numericTarget, viewer.id, reason]
        );
        return res.status(201).json({ report: { id: createId('report'), status: 'open', createdAt: new Date().toISOString() } });
    });

    router.post('/social/users/:userId/block', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;
        const target = await findUserById(req.tenant.id, req.params.userId);
        if (!target) return sendError(res, fail('user_not_found'));
        if (target.id === viewer.id) return sendError(res, fail('cannot_block_self'));
        await query(
            'INSERT IGNORE INTO user_blocks (blocker_id, blocked_id) VALUES (?, ?)',
            [viewer.id, target.id]
        );
        return res.json({ blocked: true, userId: target.id });
    });

    router.delete('/social/users/:userId/block', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;
        const result = await query(
            'DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?',
            [viewer.id, Number(req.params.userId) || 0]
        );
        if (!result.affectedRows) return sendError(res, fail('not_blocked'));
        return res.json({ blocked: false, userId: Number(req.params.userId) || 0 });
    });

    // --- Followers (mismo contrato que creatorRoutes) ---
    router.post('/users/:userId/follow', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const { creator } = req.body || {};
        if (typeof creator !== 'string' || !creator.trim()) {
            return res.status(400).json({ error: 'missing_fields' });
        }
        const viewer = await findUserByUsername(req.tenant.id, creator.trim());
        if (!viewer) return res.status(401).json({ error: 'unknown_creator' });

        const target = await findUserById(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        if (viewer.id === target.id) return res.status(400).json({ error: 'cannot_follow_self' });
        if (!isRegisteredUser(viewer) || !isActiveNetworkUser(target)) {
            return res.status(400).json({ error: 'not_activated' });
        }
        if (await isFollowing(req.tenant.id, viewer.id, target.id)) {
            return res.status(400).json({ error: 'already_following' });
        }

        await query(
            'INSERT INTO user_follows (server_id, follower_id, followee_id) VALUES (?, ?, ?)',
            [req.tenant.id, viewer.id, target.id]
        );
        const actorLabel = cleanSocialText(viewer.display_name || viewer.alias || viewer.username, 80) || 'Un creador';
        await notifyUser(req.tenant.id, target.id, 'follow', viewer.id, target.id, `${actorLabel} comenzó a seguirte.`, `/pcn/user/${target.public_id || target.id}`);
        await evaluateBadges(req.tenant.id, target.id);

        const [[row]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM user_follows WHERE followee_id = ?', [target.id])
        ]);
        return res.json({ following: true, followers: Number(row.n) || 0 });
    });

    router.delete('/users/:userId/follow', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const { creator } = req.body || {};
        if (typeof creator !== 'string' || !creator.trim()) {
            return res.status(400).json({ error: 'missing_fields' });
        }
        const viewer = await findUserByUsername(req.tenant.id, creator.trim());
        if (!viewer) return res.status(401).json({ error: 'unknown_creator' });

        const target = await findUserById(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });

        const result = await query(
            'DELETE FROM user_follows WHERE follower_id = ? AND followee_id = ?',
            [viewer.id, target.id]
        );
        if (!result.affectedRows) return res.status(404).json({ error: 'not_following' });

        const [[row]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM user_follows WHERE followee_id = ?', [target.id])
        ]);
        return res.json({ following: false, followers: Number(row.n) || 0 });
    });

    // --- Notificaciones ---
    router.get('/social/notifications', tenant, async (req, res) => {
        const { viewer } = await resolveViewer(req);
        if (!viewer) return sendError(res, fail('missing_fields'));
        const rows = await query(
            `SELECT n.*, u.public_id AS actor_public_id, u.username AS actor_username,
                    u.display_name AS actor_display_name, u.alias AS actor_alias,
                    u.avatar_url AS actor_avatar, u.role AS actor_role
             FROM notifications n LEFT JOIN users u ON u.id = n.actor_id
             WHERE n.user_id = ? ORDER BY n.created_at DESC, n.id DESC`,
            [viewer.id]
        );
        const items = rows.map((row) => ({
            id: String(row.id),
            type: row.type,
            actor: row.actor_id != null ? toPublicUser({
                id: row.actor_id, public_id: row.actor_public_id, username: row.actor_username,
                display_name: row.actor_display_name, alias: row.actor_alias, avatar_url: row.actor_avatar,
                banner_url: null, bio: '', role: row.actor_role, activated_at: null, email_verified_at: null, status: 'active'
            }) : null,
            actorName: row.actor_display_name || row.actor_alias || row.actor_username || 'Prisma Creator Network',
            targetId: row.target_id,
            message: cleanSocialText(row.message, 300) || '',
            href: safeSocialUrl(row.href, 'link') || '',
            createdAt: toIsoDateTime(row.created_at),
            read: Boolean(row.read_at)
        }));
        return res.json({ ...paginate(items, req.query), unread: items.filter((i) => !i.read).length });
    });

    router.post('/social/notifications/read', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const auth = await requireCreator(req, (req.body || {}).creator);
        if (auth.error) return sendError(res, fail(auth.error));
        const viewer = auth.viewer;
        const requested = Array.isArray((req.body || {}).ids)
            ? (req.body || {}).ids.filter((id) => typeof id === 'string')
            : null;
        let updated = 0;
        if (requested && requested.length) {
            const numericIds = requested.map((id) => Number(id)).filter((n) => Number.isInteger(n) && n > 0);
            if (numericIds.length) {
                const result = await query(
                    `UPDATE notifications SET read_at = UTC_TIMESTAMP(3)
                     WHERE user_id = ? AND read_at IS NULL AND id IN (${numericIds.map(() => '?').join(', ')})`,
                    [viewer.id, ...numericIds]
                );
                updated = result.affectedRows;
            }
        } else if (!requested) {
            const result = await query(
                'UPDATE notifications SET read_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND read_at IS NULL',
                [viewer.id]
            );
            updated = result.affectedRows;
        }
        const [[row]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', [viewer.id])
        ]);
        return res.json({ updated, unread: Number(row.n) || 0 });
    });

    // --- Insignias y actividad ---
    router.get('/social/users/:userId/badges', tenant, async (req, res) => {
        const target = await findUserById(req.tenant.id, req.params.userId);
        if (!target) return sendError(res, fail('user_not_found'));
        const { viewer } = await resolveViewer(req);
        if (viewer && await isBlockedBetween(req.tenant.id, target.id, viewer.id)) {
            return sendError(res, fail('forbidden'));
        }
        const privileged = viewer && (viewer.id === target.id || isProfileManager(viewer));
        const metrics = privileged ? await badgeMetrics(req.tenant.id, target.id) : null;
        const rows = await query(
            `SELECT b.*, ub.awarded_at FROM user_badges ub
             JOIN badges b ON b.id = ub.badge_id
             WHERE ub.user_id = ? ORDER BY ub.awarded_at DESC`,
            [target.id]
        );
        const items = rows.map((badge) => ({
            id: String(badge.id),
            key: badge.key,
            name: badge.name,
            category: badge.category,
            description: badge.description,
            awardedAt: toIsoDateTime(badge.awarded_at),
            progress: metrics ? Math.min(metrics[badge.metric] || 0, badge.threshold) : null,
            threshold: metrics ? badge.threshold : null
        }));
        const earnedKeys = new Set(items.map((i) => i.key));
        const catalog = BADGE_RULES.map((rule) => ({
            key: rule.key,
            name: rule.name,
            category: rule.category,
            description: rule.description,
            threshold: rule.threshold,
            unlocked: earnedKeys.has(rule.key),
            progress: metrics ? Math.min(metrics[rule.metric] || 0, rule.threshold) : null
        }));
        return res.json({ items, total: items.length, catalog });
    });

    router.get('/social/users/:userId/activity', tenant, async (req, res) => {
        const target = await findUserById(req.tenant.id, req.params.userId);
        if (!target) return sendError(res, fail('user_not_found'));
        const { viewer } = await resolveViewer(req);
        if (viewer && await isBlockedBetween(req.tenant.id, target.id, viewer.id)) {
            return res.json(paginate([], req.query));
        }
        const rows = await query(
            'SELECT * FROM activity WHERE user_id = ? ORDER BY created_at DESC, id DESC',
            [target.id]
        );
        const items = rows.map((row) => ({
            id: String(row.id),
            type: row.type,
            targetId: row.target_id,
            label: cleanSocialText(row.label, 300) || '',
            href: safeSocialUrl(row.href, 'link') || '',
            createdAt: toIsoDateTime(row.created_at)
        }));
        return res.json(paginate(items, req.query));
    });

    router.get('/social/users/:userId/common-followers', tenant, async (req, res) => {
        const target = await findUserById(req.tenant.id, req.params.userId);
        if (!target) return sendError(res, fail('user_not_found'));
        const { viewer } = await resolveViewer(req);
        if (!viewer || await isBlockedBetween(req.tenant.id, target.id, viewer.id)) {
            return res.json({ items: [], total: 0 });
        }
        const rows = await query(
            `SELECT u.* FROM user_follows a
             JOIN user_follows b ON b.follower_id = a.follower_id AND b.follower_id <> ?
             JOIN users u ON u.id = a.follower_id
             WHERE a.followee_id = ? AND b.followee_id = ?
               AND u.status = 'active' AND u.deleted_at IS NULL`,
            [viewer.id, target.id, viewer.id]
        );
        // La consulta anterior devuelve también al propio viewer si sigue a
        // ambos; se excluye como en el mock (intersección sin el viewer).
        const items = rows
            .filter((u) => u.id !== viewer.id)
            .map(toPublicUser);
        return res.json({ items, total: items.length });
    });

    router.get('/social/recommendations', tenant, async (req, res) => {
        const { viewer } = await resolveViewer(req);
        if (!viewer) return sendError(res, fail('missing_fields'));
        const rows = await query(
            `SELECT u.*,
                    (SELECT COUNT(*) FROM user_follows f2 WHERE f2.followee_id = u.id
                     AND f2.follower_id IN (SELECT followee_id FROM user_follows WHERE follower_id = ?)) AS mutual,
                    (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id AND p.deleted_at IS NULL) AS post_count
             FROM users u
             WHERE u.server_id = ? AND u.id <> ? AND u.status = 'active' AND u.deleted_at IS NULL
               AND u.id NOT IN (SELECT followee_id FROM user_follows WHERE follower_id = ?)
             ORDER BY mutual DESC, post_count DESC, u.username ASC`,
            [viewer.id, req.tenant.id, viewer.id, viewer.id]
        );
        const blockedRows = await query(
            'SELECT blocked_id FROM user_blocks WHERE blocker_id = ?',
            [viewer.id]
        );
        const blockedSet = new Set(blockedRows.map((r) => r.blocked_id));
        const candidates = rows
            .filter((u) => !blockedSet.has(u.id))
            .map((u) => ({ ...toPublicUser(u), mutualFollowers: Number(u.mutual) || 0, postCount: Number(u.post_count) || 0 }));
        return res.json(paginate(candidates, req.query));
    });

    router.get('/social/featured', tenant, async (req, res) => {
        const { viewer } = await resolveViewer(req);
        let rows = await query(
            `SELECT * FROM posts WHERE server_id = ? AND deleted_at IS NULL AND visibility = 'public'
             ORDER BY created_at DESC, id DESC`,
            [req.tenant.id]
        );
        rows = rows.filter((p) => !parseJson(p.moderation, {})?.hidden);
        if (viewer) {
            const filtered = [];
            for (const p of rows) {
                if (!(await isBlockedBetween(req.tenant.id, p.author_id, viewer.id))) filtered.push(p);
            }
            rows = filtered;
        }
        const counts = await reactionCountsFor(rows.map((r) => r.id));
        const commentCounts = await commentCountsFor(rows.map((r) => r.id));
        rows.sort((a, b) => {
            const sa = (counts.get(a.id)?.like || 0) + (commentCounts.get(a.id) || 0) * 2;
            const sb = (counts.get(b.id)?.like || 0) + (commentCounts.get(b.id) || 0) * 2;
            return sb - sa || Date.parse(b.created_at) - Date.parse(a.created_at);
        });
        return res.json(paginate(await mapPosts(rows, viewer), req.query));
    });

    router.get('/social/users/:userId/posts', tenant, async (req, res) => {
        const target = await findUserById(req.tenant.id, req.params.userId);
        const { viewer } = await resolveViewer(req);
        if (!target) return res.json(paginate([], req.query));
        let items = await visiblePosts(req.tenant.id, viewer);
        items = items.filter((p) => p.author_id === target.id);
        items.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
        return res.json(paginate(await mapPosts(items, viewer), req.query));
    });

    // --- Perfil: comentarios, seguidores y edición (migrado del mock en §223) ---
    const PROFILE_BIO_MAX = 600;
    const PROFILE_NAME_MAX = 80;
    const PROFILE_COMMENT_MAX = 500;
    const PROFILE_IMAGE_MAX_LENGTH = 9_000_000;
    const PROFILE_AVATAR_PATTERN = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/;
    // URL hospedada (fileserver o servicio externo): la imagen ya no viaja en el JSON.
    const PROFILE_IMAGE_URL_PATTERN = /^https?:\/\/[^\s"'<>]{1,2000}$/i;
    const PROFILE_URL_MAX_LENGTH = 2048;
    const isProfileImageValue = (value) => typeof value === 'string'
        && (PROFILE_AVATAR_PATTERN.test(value) || PROFILE_IMAGE_URL_PATTERN.test(value));
    const profileImageFits = (value) => value.length <= (value.startsWith('data:')
        ? PROFILE_IMAGE_MAX_LENGTH
        : PROFILE_URL_MAX_LENGTH);
    const profileImageStorage = (value) => storageKindOfUrl(value);

    function canManageProfile(target, viewer) {
        if (!target || !viewer) return false;
        if (viewer.id === target.id) return true;
        // §239: sin privilegios de gestión para el creador del PCN; sólo
        // el Founder local (o la aserción del emisor, más abajo).
        const role = String(viewer.role || '').toLowerCase();
        return role === 'founder';
    }

    // Ningún rol inferior toca a un Founder (§238): ningún gestor puede
    // editar la cuenta de un Founder ajena sin ser Founder, sin ser él
    // mismo, o sin la aserción firmada.
    function founderTargetBlocked(target, viewer, req) {
        if (!target || !viewer) return false;
        if (String(target.role || '').toLowerCase() !== 'founder') return false;
        if (viewer.id === target.id) return false;
        if (String(viewer.role || '').toLowerCase() === 'founder') return false;
        return !validFounderAssertionFromRequest(req || {});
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

    async function hasActiveSanction(userId, action) {
        const rows = await query('SELECT * FROM user_sanctions WHERE user_id = ? AND action = ? LIMIT 1', [userId, action]);
        const row = rows[0];
        if (!row) return false;
        return !(row.until_at && Date.parse(row.until_at) <= Date.now());
    }

    function publicProfileUser(row) {
        return { ...(toPublicUser(row) || {}), privacy: profilePrivacyOf(row) };
    }

    async function serializeProfileComment(row) {
        const author = row.author_id
            ? (await query('SELECT * FROM users WHERE id = ? LIMIT 1', [row.author_id]))[0]
            : null;
        return {
            id: row.id,
            author: author ? publicProfileUser(author) : null,
            authorName: author ? (author.display_name || author.alias || author.username) : 'Usuario eliminado',
            body: row.body,
            createdAt: toIsoDateTime(row.created_at)
        };
    }

    router.get('/users/:userId/comments', tenant, async (req, res) => {
        const target = await findUserFlexible(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        const viewer = req.query.creator ? await findUserByUsername(req.tenant.id, String(req.query.creator)) : null;
        const enabled = canManageProfile(target, viewer) || profilePrivacyOf(target).allowComments;
        const rows = enabled
            ? await query(
                'SELECT * FROM user_profile_comments WHERE server_id = ? AND profile_user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC',
                [req.tenant.id, target.id]
            )
            : [];
        const comments = [];
        for (const row of rows) comments.push(await serializeProfileComment(row));
        return res.json({ enabled, comments });
    });

    router.post('/users/:userId/comments', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const target = await findUserFlexible(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        const viewer = req.sessionUser;
        if (!canManageProfile(target, viewer) && !profilePrivacyOf(target).allowComments) {
            return res.status(403).json({ error: 'comments_disabled' });
        }
        if (!isRegisteredUser(viewer) || !isActiveNetworkUser(target)) {
            return res.status(400).json({ error: 'not_activated' });
        }
        if (await hasActiveSanction(viewer.id, 'comment')) {
            return res.status(403).json({ error: 'action_restricted', action: 'comment' });
        }
        const text = cleanSocialText((req.body || {}).body, PROFILE_COMMENT_MAX);
        if (!text) return res.status(400).json({ error: 'invalid_comment' });
        const result = await query(
            'INSERT INTO user_profile_comments (server_id, profile_user_id, author_id, body) VALUES (?, ?, ?, ?)',
            [req.tenant.id, target.id, viewer.id, text]
        );
        const row = (await query('SELECT * FROM user_profile_comments WHERE id = ? LIMIT 1', [result.insertId]))[0];
        const count = (await query(
            'SELECT COUNT(*) AS n FROM user_profile_comments WHERE profile_user_id = ? AND deleted_at IS NULL',
            [target.id]
        ))[0].n;
        return res.status(201).json({ comment: await serializeProfileComment(row), count });
    });

    router.delete('/users/:userId/comments', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const target = await findUserFlexible(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        const commentId = Number((req.body || {}).commentId) || 0;
        const row = (await query(
            'SELECT * FROM user_profile_comments WHERE id = ? AND profile_user_id = ? AND deleted_at IS NULL LIMIT 1',
            [commentId, target.id]
        ))[0];
        if (!row) return res.status(404).json({ error: 'comment_not_found' });
        if (row.author_id !== req.sessionUser.id && !canManageProfile(target, req.sessionUser)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        await query('UPDATE user_profile_comments SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [row.id]);
        const count = (await query(
            'SELECT COUNT(*) AS n FROM user_profile_comments WHERE profile_user_id = ? AND deleted_at IS NULL',
            [target.id]
        ))[0].n;
        return res.json({ deleted: true, count });
    });

    async function followEntries(target, direction, viewer) {
        const rows = direction === 'followers'
            ? await query(
                'SELECT u.* FROM user_follows f JOIN users u ON u.id = f.follower_id WHERE f.followee_id = ? ORDER BY f.created_at DESC, u.id',
                [target.id]
            )
            : await query(
                'SELECT u.* FROM user_follows f JOIN users u ON u.id = f.followee_id WHERE f.follower_id = ? ORDER BY f.created_at DESC, u.id',
                [target.id]
            );
        const entries = [];
        for (const row of rows) {
            let followingByViewer = false;
            if (viewer) {
                const rel = await query('SELECT follower_id FROM user_follows WHERE follower_id = ? AND followee_id = ? LIMIT 1', [viewer.id, row.id]);
                followingByViewer = rel.length > 0;
            }
            entries.push({ ...publicProfileUser(row), followingByViewer });
        }
        return entries;
    }

    router.get('/users/:userId/followers', tenant, async (req, res) => {
        const target = await findUserFlexible(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        const viewer = req.query.creator ? await findUserByUsername(req.tenant.id, String(req.query.creator)) : null;
        if (!canManageProfile(target, viewer) && !profilePrivacyOf(target).showFollowers) {
            return res.status(403).json({ error: 'forbidden' });
        }
        return res.json(await followEntries(target, 'followers', viewer));
    });

    router.get('/users/:userId/following', tenant, async (req, res) => {
        const target = await findUserFlexible(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        const viewer = req.query.creator ? await findUserByUsername(req.tenant.id, String(req.query.creator)) : null;
        return res.json(await followEntries(target, 'following', viewer));
    });

    router.patch('/users/:userId/profile', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const target = await findUserFlexible(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        if (!canManageProfile(target, req.sessionUser)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        // Cuenta fundadora protegida (§236): sólo ella misma (o una
        // aserción firmada válida) puede editarla; otro gestor, no.
        if (target.is_protected_founder && req.sessionUser.id !== target.id
            && !validFounderAssertionFromRequest(req)) {
            return res.status(403).json({ error: 'protected_founder' });
        }
        if (founderTargetBlocked(target, req.sessionUser, req)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        const { displayName, bio, privacy } = req.body || {};
        let { avatar, banner } = req.body || {};
        // Host externo provisional (imgbb): si llega un data URL y hay
        // IMGBB_API_KEY, se sube una vez y en la BD queda sólo la URL.
        if (typeof avatar === 'string' && avatar.startsWith('data:image/')) {
            const inspected = inspectImageDataUrl(avatar);
            if (!inspected.ok) {
                return res.status(inspected.reason === 'image_too_large' ? 413 : 400).json({ error: 'invalid_avatar' });
            }
            const hosted = await hostImageDataUrl(avatar, { name: `prisma/avatar/${target.id}` });
            if (hosted) avatar = hosted;
        }
        if (typeof banner === 'string' && banner.startsWith('data:image/')) {
            const inspected = inspectImageDataUrl(banner);
            if (!inspected.ok) {
                return res.status(inspected.reason === 'image_too_large' ? 413 : 400).json({ error: 'invalid_banner' });
            }
            const hosted = await hostImageDataUrl(banner, { name: `prisma/banner/${target.id}` });
            if (hosted) banner = hosted;
        }
        if (typeof bio === 'string' && bio.trim() && bio.length > PROFILE_BIO_MAX) {
            return res.status(400).json({ error: 'invalid_bio' });
        }
        if (displayName !== undefined
            && (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > PROFILE_NAME_MAX)) {
            return res.status(400).json({ error: 'invalid_display_name' });
        }
        if (avatar !== undefined && avatar !== null && avatar !== ''
            && (!isProfileImageValue(avatar) || !profileImageFits(avatar))) {
            return res.status(400).json({ error: 'invalid_avatar' });
        }
        if (banner !== undefined && banner !== null && banner !== ''
            && (!isProfileImageValue(banner) || !profileImageFits(banner))) {
            return res.status(400).json({ error: 'invalid_banner' });
        }
        const nextPrivacy = privacy && typeof privacy === 'object' ? privacy : {};
        for (const key of Object.keys(PROFILE_PRIVACY_COLUMNS)) {
            if (nextPrivacy[key] !== undefined && typeof nextPrivacy[key] !== 'boolean') {
                return res.status(400).json({ error: 'invalid_privacy' });
            }
        }
        const sets = [];
        const params = [];
        if (typeof displayName === 'string') {
            const nextName = cleanSocialText(displayName, PROFILE_NAME_MAX);
            if (!nextName) return res.status(400).json({ error: 'invalid_display_name' });
            sets.push('display_name = ?', 'alias = ?');
            params.push(nextName, nextName);
        }
        if (typeof bio === 'string') {
            sets.push('bio = ?');
            params.push(bio.trim() ? bio.slice(0, PROFILE_BIO_MAX) : null);
        }
        if (avatar !== undefined) {
            sets.push('avatar_url = ?', 'avatar_storage = ?');
            params.push(avatar || null, profileImageStorage(avatar || ''));
        }
        if (banner !== undefined) {
            sets.push('banner_url = ?', 'banner_storage = ?');
            params.push(banner || null, profileImageStorage(banner || ''));
        }
        const privacyColumns = PROFILE_PRIVACY_COLUMNS;
        for (const [key, column] of Object.entries(privacyColumns)) {
            if (nextPrivacy[key] !== undefined) {
                sets.push(`${column} = ?`);
                params.push(nextPrivacy[key] ? 1 : 0);
            }
        }
        if (sets.length) {
            await query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...params, target.id]);
        }
        const updated = (await query('SELECT * FROM users WHERE id = ? LIMIT 1', [target.id]))[0];
        return res.json({ profile: publicProfileUser(updated) });
    });

    // Hospedaje de imágenes del launcher (covers, capturas, logos de DLC/media):
    // el cliente manda un data URL y el backend lo guarda UNA vez; la respuesta
    // trae la URL que después viaja en el JSON del formulario.
    router.post('/assets', authenticate, requireSession, async (req, res) => {
        const image = typeof req.body?.image === 'string' ? req.body.image : '';
        // Chequeo de seguridad: imagen real, tipo permitido y bytes coherentes
        // con lo declarado (ver server/services/imageSafety.js).
        const inspected = inspectImageDataUrl(image);
        if (!inspected.ok) {
            return res.status(inspected.reason === 'image_too_large' ? 413 : 400).json({ error: inspected.reason });
        }
        if (image.length > PROFILE_IMAGE_MAX_LENGTH) {
            return res.status(413).json({ error: 'image_too_large' });
        }
        const url = await hostImageDataUrl(image, { name: `prisma/media/${req.sessionUser?.id || 'anon'}` });
        if (!url) {
            return res.status(503).json({ error: 'image_host_unavailable' });
        }
        return res.status(201).json({ url });
    });

    router.patch('/users/:userId/password', tenant, authenticate, requireSession, requireClaimMatchesSession, async (req, res) => {
        const target = await findUserFlexible(req.tenant.id, req.params.userId);
        if (!target) return res.status(404).json({ error: 'user_not_found' });
        if (!canManageProfile(target, req.sessionUser)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        if (target.is_protected_founder && req.sessionUser.id !== target.id
            && !validFounderAssertionFromRequest(req)) {
            return res.status(403).json({ error: 'protected_founder' });
        }
        if (founderTargetBlocked(target, req.sessionUser, req)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        const { currentPassword, newPassword } = req.body || {};
        if (typeof currentPassword !== 'string' || !(await verifyPassword(currentPassword, target.password_hash))) {
            return res.status(400).json({ error: 'invalid_current_password' });
        }
        if (typeof newPassword !== 'string' || newPassword.length < 6) {
            return res.status(400).json({ error: 'invalid_new_password' });
        }
        const newHash = await hashPassword(newPassword);
        if (target.is_protected_founder) {
            // El trigger de la migración 018 exige la variable por
            // conexión: aquí ya se verificó identidad (sesión propia o
            // aserción firmada) y la contraseña actual.
            const conn = await getPool().getConnection();
            try {
                await conn.query('SET @prisma_allow_protected_founder_change = 1');
                await conn.query('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, target.id]);
            } finally {
                conn.release();
            }
        } else {
            await query('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, target.id]);
        }
        return res.json({ ok: true });
    });

    return router;
}

export { createMysqlSocialRouter };
