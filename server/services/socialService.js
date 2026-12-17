import { marked } from 'marked';
import {
    cleanSocialText,
    safeSocialUrl,
    sanitizeCommentHtml,
    sanitizeSocialHtml
} from '../utils/socialSanitize.js';

const POST_VISIBILITIES = new Set(['public', 'followers', 'private']);
const POST_FORMATS = new Set(['markdown', 'html']);
const REACTION_KINDS = new Set(['like']);
const ATTACHMENT_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const FEED_SCOPES = new Set(['all', 'following', 'mine', 'user']);
const FEED_SORTS = new Set(['recent', 'popular', 'for-you', 'discussed']);

const POST_CONTENT_MAX = 20_000;
const POST_HTML_MAX = 60_000;
const COMMENT_MAX = 1000;
const REPORT_MAX = 500;
const TAG_MAX = 32;
const MAX_TAGS = 10;
const MAX_ATTACHMENTS = 8;
const MAX_PAGE_SIZE = 20;

const POST_RATE = { limit: 5, windowMs: 60_000 };
const COMMENT_RATE = { limit: 10, windowMs: 60_000 };
const REACTION_RATE = { limit: 30, windowMs: 60_000 };
const REPORT_RATE = { limit: 10, windowMs: 60_000 };

const BADGE_RULES = [
    {
        key: 'first_post',
        name: 'Primera publicación',
        category: 'creación',
        description: 'Publicaste tu primera novedad en la red.',
        metric: 'posts',
        threshold: 1
    },
    {
        key: 'five_posts',
        name: 'Cinco novedades',
        category: 'creación',
        description: 'Publicaste cinco novedades en tu mural.',
        metric: 'posts',
        threshold: 5
    },
    {
        key: 'first_comment',
        name: 'Primera conversación',
        category: 'comunidad',
        description: 'Participaste por primera vez en una conversación.',
        metric: 'comments',
        threshold: 1
    },
    {
        key: 'ten_comments',
        name: 'Voz de la comunidad',
        category: 'comunidad',
        description: 'Dejaste diez comentarios en publicaciones.',
        metric: 'comments',
        threshold: 10
    },
    {
        key: 'first_reaction',
        name: 'Primer respaldo',
        category: 'comunidad',
        description: 'Reaccionaste a una publicación ajena.',
        metric: 'reactions',
        threshold: 1
    },
    {
        key: 'popular_post',
        name: 'Publicación destacada',
        category: 'reconocimiento',
        description: 'Una de tus publicaciones alcanzó cinco reacciones.',
        metric: 'likes',
        threshold: 5
    },
    {
        key: 'connector',
        name: 'Conector',
        category: 'comunidad',
        description: 'Cinco creadores te siguen.',
        metric: 'followers',
        threshold: 5
    }
];

const ERROR_STATUS = {
    missing_fields: 400,
    unknown_creator: 401,
    user_not_found: 404,
    not_activated: 400,
    forbidden: 403,
    invalid_post: 400,
    invalid_format: 400,
    invalid_visibility: 400,
    invalid_attachments: 400,
    invalid_tags: 400,
    invalid_reaction: 400,
    invalid_comment: 400,
    invalid_parent: 400,
    invalid_report: 400,
    post_not_found: 404,
    comment_not_found: 404,
    already_reported: 409,
    cannot_block_self: 400,
    not_blocked: 404,
    rate_limited: 429
};

export function socialErrorStatus(error) {
    return ERROR_STATUS[error] || 400;
}

function ok(data, status = 200) {
    return { data, status };
}

function fail(error, status = socialErrorStatus(error)) {
    return { error, status };
}

function renderContent(source, format) {
    try {
        const html = format === 'markdown'
            ? marked.parse(source, { gfm: true, breaks: true })
            : source;
        const sanitized = sanitizeSocialHtml(html);
        return sanitized.length <= POST_HTML_MAX ? sanitized : null;
    } catch {
        return null;
    }
}

function normalizeContent(input, current = null) {
    const hasContent = ['source', 'body', 'format'].some((key) =>
        Object.prototype.hasOwnProperty.call(input || {}, key));
    if (!hasContent && current) {
        return {
            format: current.format,
            source: current.source,
            html: current.html
        };
    }

    const format = input?.format || current?.format || 'markdown';
    if (!POST_FORMATS.has(format)) {
        return { error: 'invalid_format' };
    }
    const source = cleanSocialText(input?.source ?? input?.body, POST_CONTENT_MAX);
    if (!source) {
        return { error: 'invalid_post' };
    }
    const html = renderContent(source, format);
    if (!html) {
        return { error: 'invalid_post' };
    }
    return { format, source, html };
}

function normalizeVisibility(value, current = 'public') {
    if (value === undefined) {
        return current;
    }
    return POST_VISIBILITIES.has(value) ? value : null;
}

function normalizeAttachments(value) {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) {
        return null;
    }

    const attachments = [];
    for (const entry of value) {
        if (!entry || entry.kind !== 'image' || !ATTACHMENT_MIMES.has(entry.mime)) {
            return null;
        }
        const url = safeSocialUrl(entry.url, 'image');
        if (!url) {
            return null;
        }
        const width = Number(entry.width);
        const height = Number(entry.height);
        if (!Number.isInteger(width) || width < 1 || width > 8192
            || !Number.isInteger(height) || height < 1 || height > 8192) {
            return null;
        }
        attachments.push({
            kind: 'image',
            url,
            mime: entry.mime,
            alt: cleanSocialText(entry.alt, 200) || '',
            width,
            height
        });
    }
    return attachments;
}

function normalizeTags(value) {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value) || value.length > MAX_TAGS) {
        return null;
    }

    const tags = [];
    for (const entry of value) {
        if (typeof entry !== 'string') {
            return null;
        }
        const tag = cleanSocialText(entry.replace(/^#+/, ''), TAG_MAX);
        if (!tag || !/^[\p{L}\p{N}_-]+$/u.test(tag)) {
            return null;
        }
        const key = tag.toLocaleLowerCase('es');
        if (!tags.some((current) => current.key === key)) {
            tags.push({ key, label: tag });
        }
    }
    return tags;
}

export function createSocialService(dependencies) {
    const {
        findUserById,
        findUserByUsername,
        publicUser,
        isFollowingUser,
        isProfileManager,
        isActiveNetworkUser,
        createId,
        followerCount = () => 0,
        followerIds = () => [],
        followingIds = () => [],
        listActiveUsers = () => [],
        store = null
    } = dependencies;

    const posts = [];
    const postComments = [];
    const reactions = [];
    const reports = [];
    const blocks = [];
    const rateEvents = [];
    const notifications = [];
    const badges = [];
    const activity = [];

    function snapshot() {
        return JSON.parse(JSON.stringify({
            posts,
            postComments,
            reactions,
            reports,
            blocks,
            rateEvents,
            notifications,
            badges,
            activity
        }));
    }

    function hydrate(state) {
        const entries = state && typeof state === 'object' ? state : {};
        for (const [name, target] of [
            ['posts', posts],
            ['postComments', postComments],
            ['reactions', reactions],
            ['reports', reports],
            ['blocks', blocks],
            ['rateEvents', rateEvents],
            ['notifications', notifications],
            ['badges', badges],
            ['activity', activity]
        ]) {
            target.length = 0;
            if (Array.isArray(entries[name])) {
                target.push(...JSON.parse(JSON.stringify(entries[name])));
            }
        }
    }

    function persist() {
        if (!store || typeof store.save !== 'function') {
            return;
        }
        try {
            store.save(snapshot());
        } catch {
            // El mock sigue respondiendo desde memoria si el disco falla.
        }
    }

    function viewerFrom(query, body) {
        const candidate = query?.viewer || query?.creator || body?.creator;
        return findUserByUsername(candidate);
    }

    function requireCreator(value) {
        if (typeof value !== 'string' || !value.trim()) {
            return { error: 'missing_fields' };
        }
        const viewer = findUserByUsername(value.trim());
        if (!viewer) {
            return { error: 'unknown_creator' };
        }
        if (!isActiveNetworkUser(viewer)) {
            return { error: 'not_activated' };
        }
        return { viewer };
    }

    function rateAllowed(key, config) {
        const now = Date.now();
        for (let i = rateEvents.length - 1; i >= 0; i -= 1) {
            if (now - rateEvents[i].at >= config.windowMs) {
                rateEvents.splice(i, 1);
            }
        }
        if (rateEvents.filter((entry) => entry.key === key).length >= config.limit) {
            return false;
        }
        rateEvents.push({ key, at: now });
        return true;
    }

    function notifyUser(userId, type, actorId, targetId, message, href = '') {
        if (!userId) {
            return null;
        }
        if (type !== 'badge' && Number(userId) === Number(actorId)) {
            return null;
        }
        const key = `${type}:${actorId}:${targetId}:${href}`;
        if (notifications.some((entry) => entry.key === key)) {
            return null;
        }
        const notification = {
            id: createId('notif'),
            key,
            userId: Number(userId),
            type,
            actorId: Number(actorId),
            targetId: String(targetId),
            message,
            href,
            createdAt: new Date().toISOString(),
            read: false
        };
        notifications.push(notification);
        return notification;
    }

    function recordActivity(userId, type, targetId, label, href = '') {
        const entry = {
            id: createId('act'),
            userId: Number(userId),
            type,
            targetId: String(targetId),
            label,
            href,
            createdAt: new Date().toISOString()
        };
        activity.push(entry);
        const owned = activity.filter((item) => Number(item.userId) === Number(userId));
        if (owned.length > 200) {
            const drop = owned[0].id;
            const index = activity.findIndex((item) => item.id === drop);
            if (index !== -1) {
                activity.splice(index, 1);
            }
        }
        return entry;
    }

    function badgeMetrics(userId) {
        const ownedPosts = posts.filter((post) => !post.deletedAt
            && Number(post.authorId) === Number(userId));
        const likedPosts = new Set(ownedPosts.map((post) => post.id));
        return {
            posts: ownedPosts.length,
            comments: postComments.filter((comment) => !comment.deletedAt
                && Number(comment.authorId) === Number(userId)).length,
            reactions: reactions.filter((entry) => Number(entry.userId) === Number(userId)).length,
            likes: reactions.filter((entry) => likedPosts.has(entry.postId)).length,
            followers: Number(followerCount(userId)) || 0
        };
    }

    function evaluateBadges(userId) {
        const metrics = badgeMetrics(userId);
        const awarded = [];
        for (const rule of BADGE_RULES) {
            if ((metrics[rule.metric] || 0) < rule.threshold) {
                continue;
            }
            if (badges.some((entry) => Number(entry.userId) === Number(userId) && entry.key === rule.key)) {
                continue;
            }
            const badge = {
                id: createId('badge'),
                userId: Number(userId),
                key: rule.key,
                name: rule.name,
                category: rule.category,
                description: rule.description,
                metric: rule.metric,
                threshold: rule.threshold,
                awardedAt: new Date().toISOString()
            };
            badges.push(badge);
            awarded.push(badge);
            notifyUser(userId, 'badge', userId, rule.key, `Obtuviste la insignia ${rule.name}.`, `/pcn/user/${userId}`);
        }
        return awarded;
    }

    function isBlocked(firstId, secondId) {
        return blocks.some((entry) =>
            (Number(entry.blockerId) === Number(firstId) && Number(entry.blockedId) === Number(secondId))
            || (Number(entry.blockerId) === Number(secondId) && Number(entry.blockedId) === Number(firstId)));
    }

    function canManagePost(post, viewer) {
        if (!post || !viewer) {
            return false;
        }
        return Number(post.authorId) === Number(viewer.id) || isProfileManager(viewer);
    }

    function canViewPost(post, viewer) {
        if (!post) {
            return false;
        }
        if (post.deletedAt) {
            return false;
        }
        if (canManagePost(post, viewer)) {
            return true;
        }
        if (post.moderation?.hidden) {
            return false;
        }
        if (viewer && isBlocked(post.authorId, viewer.id)) {
            return false;
        }
        if (post.visibility === 'public') {
            return true;
        }
        if (post.visibility === 'followers' && viewer) {
            return isFollowingUser(viewer.id, post.authorId);
        }
        return false;
    }

    function reactionCounts(postId) {
        const counts = { like: 0 };
        reactions.forEach((entry) => {
            if (entry.postId === postId && counts[entry.kind] !== undefined) {
                counts[entry.kind] += 1;
            }
        });
        return counts;
    }

    function activeCommentCount(postId) {
        return postComments.filter((entry) => entry.postId === postId && !entry.deletedAt).length;
    }

    function hoursSince(timestamp) {
        const time = Date.parse(timestamp);
        if (!Number.isFinite(time)) {
            return 24 * 30;
        }
        return Math.max(0, (Date.now() - time) / 3_600_000);
    }

    function latestCommentTime(postId) {
        const times = postComments
            .filter((entry) => entry.postId === postId && !entry.deletedAt)
            .map((entry) => Date.parse(entry.createdAt))
            .filter((time) => Number.isFinite(time));
        return times.length ? Math.max(...times) : 0;
    }

    function pushReason(reasons, label) {
        if (label && !reasons.includes(label)) {
            reasons.push(label);
        }
    }

    function interestProfile(viewer) {
        const viewerId = viewer ? Number(viewer.id) : null;
        const authors = new Set();
        const tags = new Map();
        const liked = new Set();
        const commented = new Set();
        if (!viewerId) {
            return { authors, tags, liked, commented };
        }
        const visibleById = new Map(posts
            .filter((post) => !post.deletedAt)
            .map((post) => [post.id, post]));
        const collect = (post) => {
            if (!post) {
                return;
            }
            authors.add(Number(post.authorId));
            for (const tag of post.tags) {
                tags.set(tag.key, (tags.get(tag.key) || 0) + 1);
            }
        };
        for (const entry of reactions) {
            if (Number(entry.userId) !== viewerId) {
                continue;
            }
            liked.add(entry.postId);
            collect(visibleById.get(entry.postId));
        }
        for (const entry of postComments) {
            if (entry.deletedAt || Number(entry.authorId) !== viewerId) {
                continue;
            }
            commented.add(entry.postId);
            collect(visibleById.get(entry.postId));
        }
        return { authors, tags, liked, commented };
    }

    function rankPost(post, viewer, profile, mode) {
        const likes = reactionCounts(post.id).like;
        const comments = activeCommentCount(post.id);
        const ageHours = hoursSince(post.createdAt);
        const reasons = [];
        let score = 0;

        if (mode === 'discussed') {
            score = comments * 10 + Math.min(likes, 10) * 0.5 + Math.max(0, 6 - ageHours / 12);
            if (comments > 0) {
                pushReason(reasons, 'Conversación activa');
            }
            const lastCommentHours = latestCommentTime(post.id)
                ? (Date.now() - latestCommentTime(post.id)) / 3_600_000
                : 24 * 30;
            if (lastCommentHours <= 48) {
                score += Math.max(0, 8 - lastCommentHours / 6);
                pushReason(reasons, 'Comentarios recientes');
            }
            if (likes >= 3) {
                pushReason(reasons, 'Popular');
            }
        } else {
            score += Math.max(0, 8 - ageHours / 12);
            if (ageHours <= 24) {
                pushReason(reasons, 'Reciente');
            }
            score += Math.min(likes, 5) * 0.8;
            score += Math.min(comments, 5) * 1.2;
            if (likes >= 3) {
                pushReason(reasons, 'Popular');
            }
            if (comments >= 2) {
                pushReason(reasons, 'Conversación activa');
            }
            if (viewer) {
                if (isFollowingUser(viewer.id, post.authorId)) {
                    score += 10;
                    pushReason(reasons, 'Autor que seguís');
                }
                if (profile.authors.has(Number(post.authorId))) {
                    score += 5;
                    pushReason(reasons, 'Autor de tus interacciones');
                }
                let tagScore = 0;
                for (const tag of post.tags) {
                    if (profile.tags.has(tag.key)) {
                        tagScore += 2;
                        if (tagScore <= 4) {
                            pushReason(reasons, `Te interesa #${tag.label}`);
                        }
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

        if (!reasons.length) {
            pushReason(reasons, ageHours <= 72 ? 'Actividad reciente' : 'Disponible en la comunidad');
        }
        return {
            score: Math.round(score * 10) / 10,
            reasons: reasons.slice(0, 3)
        };
    }

    function rankedPosts(items, viewer, mode) {
        const profile = interestProfile(viewer);
        return items
            .map((post) => ({ post, rank: rankPost(post, viewer, profile, mode) }))
            .sort((a, b) => b.rank.score - a.rank.score
                || Date.parse(b.post.createdAt) - Date.parse(a.post.createdAt)
                || String(a.post.id).localeCompare(String(b.post.id)));
    }

    function mapPost(post, viewer, rank = null) {
        const author = findUserById(post.authorId);
        const viewerReaction = viewer
            ? reactions.find((entry) => entry.postId === post.id && Number(entry.userId) === Number(viewer.id))
            : null;
        return {
            id: post.id,
            author: author ? publicUser(author) : null,
            authorName: author ? (author.displayName || author.alias || author.username) : 'Usuario eliminado',
            format: post.format,
            source: post.source,
            html: post.html,
            visibility: post.visibility,
            attachments: post.attachments.map((entry) => ({ ...entry })),
            tags: post.tags.map((entry) => entry.label),
            reactionCounts: reactionCounts(post.id),
            viewerReaction: viewerReaction?.kind || null,
            commentCount: activeCommentCount(post.id),
            rank: rank ? { score: rank.score, reasons: [...rank.reasons] } : null,
            createdAt: post.createdAt,
            updatedAt: post.updatedAt,
            editedAt: post.editedAt || null,
            deleted: Boolean(post.deletedAt),
            hidden: Boolean(post.moderation?.hidden),
            permalink: `/pcn/post/${post.id}`
        };
    }

    function mapComment(comment, viewer) {
        const author = findUserById(comment.authorId);
        return {
            id: comment.id,
            postId: comment.postId,
            parentId: comment.parentId || null,
            author: author ? publicUser(author) : null,
            authorName: author ? (author.displayName || author.alias || author.username) : 'Usuario eliminado',
            body: comment.body,
            html: sanitizeCommentHtml(comment.body),
            createdAt: comment.createdAt,
            updatedAt: comment.updatedAt,
            editedAt: comment.editedAt || null,
            canEdit: Boolean(viewer && Number(viewer.id) === Number(comment.authorId))
        };
    }

    function mapNotification(notification) {
        const actor = findUserById(notification.actorId);
        return {
            id: notification.id,
            type: notification.type,
            actor: actor ? publicUser(actor) : null,
            actorName: actor ? (actor.displayName || actor.alias || actor.username) : 'Prisma Creator Network',
            targetId: notification.targetId,
            message: cleanSocialText(notification.message, 300) || '',
            href: safeSocialUrl(notification.href, 'link') || '',
            createdAt: notification.createdAt,
            read: Boolean(notification.read)
        };
    }

    function mapActivity(entry) {
        return {
            id: entry.id,
            type: entry.type,
            targetId: entry.targetId,
            label: cleanSocialText(entry.label, 300) || '',
            href: safeSocialUrl(entry.href, 'link') || '',
            createdAt: entry.createdAt
        };
    }

    function mapBadge(badge, metrics = null) {
        return {
            id: badge.id,
            key: badge.key,
            name: badge.name,
            category: badge.category,
            description: badge.description,
            awardedAt: badge.awardedAt,
            progress: metrics ? Math.min(metrics[badge.metric] || 0, badge.threshold) : null,
            threshold: metrics ? badge.threshold : null
        };
    }

    function parsePage(query) {
        const page = Math.max(1, Number.parseInt(query?.page, 10) || 1);
        const requested = Number.parseInt(query?.pageSize, 10) || 10;
        const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, requested));
        return { page, pageSize };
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

    function findVisiblePost(postId, viewer) {
        const post = posts.find((entry) => entry.id === postId);
        if (!canViewPost(post, viewer)) {
            return null;
        }
        return post;
    }

    function findVisibleComment(commentId, viewer) {
        const comment = postComments.find((entry) => entry.id === commentId && !entry.deletedAt);
        if (!comment) {
            return null;
        }
        const post = posts.find((entry) => entry.id === comment.postId);
        return canViewPost(post, viewer) ? comment : null;
    }

    function listPosts(query, viewer) {
        const scope = FEED_SCOPES.has(query?.scope) ? query.scope : 'all';
        const sort = FEED_SORTS.has(query?.sort) ? query.sort : 'recent';
        const term = cleanSocialText(query?.q, 100)?.toLocaleLowerCase('es') || null;
        const tag = cleanSocialText(query?.tag, TAG_MAX)?.replace(/^#+/, '').toLocaleLowerCase('es') || null;

        let items = posts.filter((post) => !post.deletedAt && canViewPost(post, viewer));

        if (scope === 'following') {
            if (!viewer) {
                return ok({ ...paginate([], query), scope, sort });
            }
            items = items.filter((post) => isFollowingUser(viewer.id, post.authorId));
        } else if (scope === 'mine') {
            if (!viewer) {
                return ok({ ...paginate([], query), scope, sort });
            }
            items = items.filter((post) => Number(post.authorId) === Number(viewer.id));
        } else if (scope === 'user') {
            const target = findUserById(query?.userId);
            items = target ? items.filter((post) => Number(post.authorId) === Number(target.id)) : [];
        }

        if (tag) {
            items = items.filter((post) => post.tags.some((entry) => entry.key === tag));
        }

        if (term) {
            items = items.filter((post) => {
                const author = findUserById(post.authorId);
                const haystack = [
                    post.source,
                    post.html,
                    post.tags.map((entry) => entry.label).join(' '),
                    author?.displayName,
                    author?.alias,
                    author?.username
                ].filter(Boolean).join(' ').toLocaleLowerCase('es');
                return haystack.includes(term);
            });
        }

        if (sort === 'popular') {
            items = [...items].sort((a, b) => {
                const scoreA = reactionCounts(a.id).like + activeCommentCount(a.id) * 2;
                const scoreB = reactionCounts(b.id).like + activeCommentCount(b.id) * 2;
                return scoreB - scoreA || Date.parse(b.createdAt) - Date.parse(a.createdAt);
            });
        } else if (sort === 'for-you' || sort === 'discussed') {
            const ranked = rankedPosts(items, viewer, sort);
            return ok({
                ...paginate(ranked.map((entry) => mapPost(entry.post, viewer, entry.rank)), query),
                scope,
                sort
            });
        } else {
            items = [...items].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        }

        return ok({ ...paginate(items.map((post) => mapPost(post, viewer)), query), scope, sort });
    }

    function getPost(postId, query, viewer) {
        const activeViewer = viewer || viewerFrom(query);
        const post = findVisiblePost(postId, activeViewer);
        if (!post) {
            return fail('post_not_found');
        }
        return ok({ post: mapPost(post, activeViewer) });
    }

    function createPost(body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;

        const content = normalizeContent(body);
        if (content.error) {
            return fail(content.error);
        }
        const visibility = normalizeVisibility(body.visibility, 'public');
        if (!visibility) {
            return fail('invalid_visibility');
        }
        const attachments = normalizeAttachments(body.attachments);
        if (!attachments) {
            return fail('invalid_attachments');
        }
        const tags = normalizeTags(body.tags);
        if (!tags) {
            return fail('invalid_tags');
        }
        if (!rateAllowed(`post:${viewer.id}`, POST_RATE)) {
            return fail('rate_limited');
        }

        const now = new Date().toISOString();
        const post = {
            id: createId('post'),
            authorId: viewer.id,
            format: content.format,
            source: content.source,
            html: content.html,
            visibility,
            attachments: attachments.map((entry) => ({ id: createId('att'), ...entry })),
            tags,
            createdAt: now,
            updatedAt: now,
            editedAt: null,
            deletedAt: null,
            moderation: { hidden: false }
        };
        posts.push(post);
        const permalink = `/pcn/post/${post.id}`;
        const authorLabel = cleanSocialText(viewer.displayName || viewer.alias || viewer.username, 80)
            || 'Un creador';
        for (const followerId of followerIds(viewer.id)) {
            notifyUser(followerId, 'post', viewer.id, post.id, `${authorLabel} publicó una novedad.`, permalink);
        }
        recordActivity(viewer.id, 'post', post.id, 'Publicaste una novedad', permalink);
        evaluateBadges(viewer.id);
        persist();
        return ok({ post: mapPost(post, viewer) }, 201);
    }

    function updatePost(postId, body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const post = posts.find((entry) => entry.id === postId && !entry.deletedAt);
        if (!post) {
            return fail('post_not_found');
        }
        if (Number(post.authorId) !== Number(viewer.id)) {
            return fail('forbidden');
        }

        const content = normalizeContent(body, post);
        if (content.error) {
            return fail(content.error);
        }
        const visibility = normalizeVisibility(body.visibility, post.visibility);
        if (!visibility) {
            return fail('invalid_visibility');
        }
        const attachments = normalizeAttachments(body.attachments ?? post.attachments);
        if (!attachments) {
            return fail('invalid_attachments');
        }
        const tags = normalizeTags(body.tags ?? post.tags.map((entry) => entry.label));
        if (!tags) {
            return fail('invalid_tags');
        }

        post.format = content.format;
        post.source = content.source;
        post.html = content.html;
        post.visibility = visibility;
        post.attachments = attachments.map((entry, index) => ({
            id: post.attachments[index]?.id || createId('att'),
            ...entry
        }));
        post.tags = tags;
        post.updatedAt = new Date().toISOString();
        post.editedAt = post.updatedAt;
        recordActivity(viewer.id, 'post_edit', post.id, 'Editaste una publicación', `/pcn/post/${post.id}`);
        persist();
        return ok({ post: mapPost(post, viewer) });
    }

    function deletePost(postId, body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const post = posts.find((entry) => entry.id === postId && !entry.deletedAt);
        if (!post) {
            return fail('post_not_found');
        }
        if (!canManagePost(post, viewer)) {
            return fail('forbidden');
        }
        post.deletedAt = new Date().toISOString();
        post.updatedAt = post.deletedAt;
        recordActivity(viewer.id, 'post_delete', post.id, 'Eliminaste una publicación', '');
        persist();
        return ok({ deleted: true, postId: post.id });
    }

    function setReaction(postId, body, active) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const post = findVisiblePost(postId, viewer);
        if (!post) {
            return fail('post_not_found');
        }
        const kind = body.kind || 'like';
        if (!REACTION_KINDS.has(kind)) {
            return fail('invalid_reaction');
        }

        const index = reactions.findIndex((entry) =>
            entry.postId === post.id && Number(entry.userId) === Number(viewer.id) && entry.kind === kind);
        const alreadySet = index !== -1;

        if (active && !alreadySet) {
            if (!rateAllowed(`reaction:${viewer.id}`, REACTION_RATE)) {
                return fail('rate_limited');
            }
            reactions.push({
                postId: post.id,
                userId: viewer.id,
                kind,
                createdAt: new Date().toISOString()
            });
            const actorLabel = cleanSocialText(viewer.displayName || viewer.alias || viewer.username, 80)
                || 'Un creador';
            notifyUser(post.authorId, 'reaction', viewer.id, post.id, `${actorLabel} reaccionó a tu publicación.`, `/pcn/post/${post.id}`);
            recordActivity(viewer.id, 'reaction', post.id, 'Reaccionaste a una publicación', `/pcn/post/${post.id}`);
            evaluateBadges(viewer.id);
            evaluateBadges(post.authorId);
            persist();
        } else if (!active && alreadySet) {
            if (!rateAllowed(`reaction:${viewer.id}`, REACTION_RATE)) {
                return fail('rate_limited');
            }
            reactions.splice(index, 1);
            persist();
        }

        const remaining = reactions.find((entry) =>
            entry.postId === post.id && Number(entry.userId) === Number(viewer.id));
        return ok({
            postId: post.id,
            kind,
            active: Boolean(active),
            reactionCounts: reactionCounts(post.id),
            viewerReaction: remaining?.kind || null
        });
    }

    function listComments(postId, query) {
        const viewer = viewerFrom(query);
        const post = findVisiblePost(postId, viewer);
        if (!post) {
            return fail('post_not_found');
        }
        const items = postComments
            .filter((entry) => entry.postId === post.id && !entry.deletedAt)
            .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
            .map((entry) => mapComment(entry, viewer));
        return ok(paginate(items, query));
    }

    function addComment(postId, body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const post = findVisiblePost(postId, viewer);
        if (!post) {
            return fail('post_not_found');
        }
        const text = cleanSocialText(body?.body, COMMENT_MAX);
        if (!text) {
            return fail('invalid_comment');
        }
        if (body.parentId !== undefined && body.parentId !== null) {
            const parent = postComments.find((entry) =>
                entry.id === body.parentId && entry.postId === post.id && !entry.deletedAt);
            if (!parent) {
                return fail('invalid_parent');
            }
        }
        if (!rateAllowed(`comment:${viewer.id}`, COMMENT_RATE)) {
            return fail('rate_limited');
        }

        const now = new Date().toISOString();
        const comment = {
            id: createId('post-cmt'),
            postId: post.id,
            parentId: body.parentId || null,
            authorId: viewer.id,
            body: text,
            createdAt: now,
            updatedAt: now,
            editedAt: null,
            deletedAt: null
        };
        postComments.push(comment);
        const actorLabel = cleanSocialText(viewer.displayName || viewer.alias || viewer.username, 80)
            || 'Un creador';
        notifyUser(post.authorId, 'comment', viewer.id, post.id, `${actorLabel} comentó tu publicación.`, `/pcn/post/${post.id}`);
        if (comment.parentId) {
            const parent = postComments.find((entry) => entry.id === comment.parentId);
            if (parent && Number(parent.authorId) !== Number(post.authorId)) {
                notifyUser(parent.authorId, 'reply', viewer.id, comment.id, `${actorLabel} respondió tu comentario.`, `/pcn/post/${post.id}`);
            }
        }
        recordActivity(viewer.id, 'comment', post.id, 'Comentaste en una publicación', `/pcn/post/${post.id}`);
        evaluateBadges(viewer.id);
        persist();
        return ok({ comment: mapComment(comment, viewer), count: activeCommentCount(post.id) }, 201);
    }

    function updateComment(commentId, body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const comment = findVisibleComment(commentId, viewer);
        if (!comment) {
            return fail('comment_not_found');
        }
        if (Number(comment.authorId) !== Number(viewer.id)) {
            return fail('forbidden');
        }
        const text = cleanSocialText(body?.body, COMMENT_MAX);
        if (!text) {
            return fail('invalid_comment');
        }
        comment.body = text;
        comment.updatedAt = new Date().toISOString();
        comment.editedAt = comment.updatedAt;
        recordActivity(viewer.id, 'comment_edit', comment.id, 'Editaste un comentario', `/pcn/post/${comment.postId}`);
        persist();
        return ok({ comment: mapComment(comment, viewer) });
    }

    function deleteComment(commentId, body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const comment = findVisibleComment(commentId, viewer);
        if (!comment) {
            return fail('comment_not_found');
        }
        const post = posts.find((entry) => entry.id === comment.postId);
        if (Number(comment.authorId) !== Number(viewer.id) && !isProfileManager(viewer)) {
            return fail('forbidden');
        }
        comment.deletedAt = new Date().toISOString();
        comment.updatedAt = comment.deletedAt;
        recordActivity(viewer.id, 'comment_delete', comment.id, 'Eliminaste un comentario', '');
        persist();
        return ok({ deleted: true, commentId: comment.id, count: activeCommentCount(post.id) });
    }

    function reportTarget(body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const targetType = body.targetType;
        const reason = cleanSocialText(body.reason, REPORT_MAX);
        if (!['post', 'comment'].includes(targetType) || !reason) {
            return fail('invalid_report');
        }

        let target;
        if (targetType === 'post') {
            target = findVisiblePost(body.targetId, viewer);
        } else {
            target = findVisibleComment(body.targetId, viewer);
        }
        if (!target) {
            return fail(targetType === 'post' ? 'post_not_found' : 'comment_not_found');
        }
        if (reports.some((entry) => entry.targetType === targetType
            && entry.targetId === target.id && Number(entry.reporterId) === Number(viewer.id))) {
            return fail('already_reported');
        }
        if (!rateAllowed(`report:${viewer.id}`, REPORT_RATE)) {
            return fail('rate_limited');
        }

        const report = {
            id: createId('report'),
            targetType,
            targetId: target.id,
            reporterId: viewer.id,
            reason,
            status: 'open',
            createdAt: new Date().toISOString()
        };
        reports.push(report);
        persist();
        return ok({ report: { id: report.id, status: report.status, createdAt: report.createdAt } }, 201);
    }

    function blockUser(userId, body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const target = findUserById(userId);
        if (!target) {
            return fail('user_not_found');
        }
        if (Number(target.id) === Number(viewer.id)) {
            return fail('cannot_block_self');
        }
        if (!blocks.some((entry) =>
            Number(entry.blockerId) === Number(viewer.id) && Number(entry.blockedId) === Number(target.id))) {
            blocks.push({
                blockerId: viewer.id,
                blockedId: target.id,
                createdAt: new Date().toISOString()
            });
        }
        persist();
        return ok({ blocked: true, userId: target.id });
    }

    function unblockUser(userId, body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const index = blocks.findIndex((entry) =>
            Number(entry.blockerId) === Number(viewer.id) && Number(entry.blockedId) === Number(userId));
        if (index === -1) {
            return fail('not_blocked');
        }
        blocks.splice(index, 1);
        persist();
        return ok({ blocked: false, userId: Number(userId) });
    }

    function moderatePost(postId, body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        if (!isProfileManager(viewer)) {
            return fail('forbidden');
        }
        const post = posts.find((entry) => entry.id === postId);
        if (!post) {
            return fail('post_not_found');
        }
        if (!['hide', 'unhide'].includes(body?.action)) {
            return fail('invalid_action');
        }
        const hidden = body.action === 'hide';
        post.moderation.hidden = hidden;
        post.updatedAt = new Date().toISOString();
        notifyUser(post.authorId, hidden ? 'moderation' : 'restored', viewer.id, post.id,
            hidden ? 'Una publicación tuya fue oculta por moderación.' : 'Una publicación tuya fue restaurada.',
            `/pcn/post/${post.id}`);
        recordActivity(viewer.id, hidden ? 'moderation_hide' : 'moderation_unhide', post.id,
            hidden ? 'Ocultaste una publicación' : 'Restauraste una publicación', `/pcn/post/${post.id}`);
        persist();
        return ok({ post: mapPost(post, viewer) });
    }

    function resolveViewer(query, body) {
        if (query?.viewer || query?.creator || body?.creator) {
            return requireCreator(query?.creator || query?.viewer || body?.creator);
        }
        return { viewer: null };
    }

    function listNotifications(query, viewer) {
        const auth = viewer ? { viewer } : resolveViewer(query);
        if (auth.error) {
            return fail(auth.error);
        }
        if (!auth.viewer) {
            return fail('missing_fields');
        }
        const items = notifications
            .filter((entry) => Number(entry.userId) === Number(auth.viewer.id))
            .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
            .map(mapNotification);
        return ok({
            ...paginate(items, query),
            unread: items.filter((entry) => !entry.read).length
        });
    }

    function markNotificationsRead(body) {
        const auth = requireCreator(body?.creator);
        if (auth.error) {
            return fail(auth.error);
        }
        const viewer = auth.viewer;
        const requested = Array.isArray(body?.ids)
            ? new Set(body.ids.filter((id) => typeof id === 'string'))
            : null;
        let updated = 0;
        for (const entry of notifications) {
            if (Number(entry.userId) !== Number(viewer.id) || entry.read) {
                continue;
            }
            if (requested && !requested.has(entry.id)) {
                continue;
            }
            entry.read = true;
            updated += 1;
        }
        const unread = notifications.filter((entry) =>
            Number(entry.userId) === Number(viewer.id) && !entry.read).length;
        if (updated) {
            persist();
        }
        return ok({ updated, unread });
    }

    function listBadges(userId, query, viewer) {
        const target = findUserById(userId);
        if (!target) {
            return fail('user_not_found');
        }
        const auth = viewer ? { viewer } : resolveViewer(query);
        if (auth.error) {
            return fail(auth.error);
        }
        if (auth.viewer && isBlocked(target.id, auth.viewer.id)) {
            return fail('forbidden');
        }
        const privileged = Number(auth.viewer?.id) === Number(target.id) || isProfileManager(auth.viewer);
        const metrics = privileged ? badgeMetrics(target.id) : null;
        const earned = badges
            .filter((entry) => Number(entry.userId) === Number(target.id))
            .sort((a, b) => Date.parse(b.awardedAt) - Date.parse(a.awardedAt))
            .map((entry) => mapBadge(entry, metrics));
        const earnedKeys = new Set(earned.map((entry) => entry.key));
        const catalog = BADGE_RULES.map((rule) => ({
            key: rule.key,
            name: rule.name,
            category: rule.category,
            description: rule.description,
            threshold: rule.threshold,
            unlocked: earnedKeys.has(rule.key),
            progress: metrics ? Math.min(metrics[rule.metric] || 0, rule.threshold) : null
        }));
        return ok({ items: earned, total: earned.length, catalog });
    }

    function listActivity(userId, query, viewer) {
        const target = findUserById(userId);
        if (!target) {
            return fail('user_not_found');
        }
        const auth = viewer ? { viewer } : resolveViewer(query);
        if (auth.error) {
            return fail(auth.error);
        }
        if (auth.viewer && isBlocked(target.id, auth.viewer.id)) {
            return ok(paginate([], query));
        }
        const items = activity
            .filter((entry) => Number(entry.userId) === Number(target.id))
            .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
            .map(mapActivity);
        return ok(paginate(items, query));
    }

    function commonFollowers(userId, query, viewer) {
        const target = findUserById(userId);
        if (!target) {
            return fail('user_not_found');
        }
        const auth = viewer ? { viewer } : resolveViewer(query);
        if (auth.error) {
            return fail(auth.error);
        }
        if (!auth.viewer || isBlocked(target.id, auth.viewer.id)) {
            return ok({ items: [], total: 0 });
        }
        const shared = new Set(followerIds(target.id).map(Number));
        const items = followerIds(auth.viewer.id)
            .map(Number)
            .filter((id) => shared.has(id))
            .map((id) => findUserById(id))
            .filter((user) => isActiveNetworkUser(user))
            .map((user) => publicUser(user));
        return ok({ items, total: items.length });
    }

    function recommendations(query, viewer) {
        const auth = viewer ? { viewer } : resolveViewer(query);
        if (auth.error) {
            return fail(auth.error);
        }
        if (!auth.viewer) {
            return fail('missing_fields');
        }
        const viewerId = Number(auth.viewer.id);
        const viewerFollowers = new Set(followerIds(viewerId).map(Number));
        const candidates = listActiveUsers()
            .filter((user) => Number(user.id) !== viewerId)
            .filter((user) => !isBlocked(viewerId, user.id))
            .filter((user) => !isFollowingUser(viewerId, user.id))
            .map((user) => {
                const mutual = followerIds(user.id)
                    .map(Number)
                    .filter((id) => viewerFollowers.has(id)).length;
                const postCount = posts.filter((post) => !post.deletedAt
                    && Number(post.authorId) === Number(user.id)).length;
                return { ...publicUser(user), mutualFollowers: mutual, postCount };
            })
            .sort((a, b) => b.mutualFollowers - a.mutualFollowers
                || b.postCount - a.postCount
                || String(a.username).localeCompare(String(b.username), 'es'));
        return ok(paginate(candidates, query));
    }

    function featuredPosts(query, viewer) {
        const auth = viewer ? { viewer } : resolveViewer(query);
        if (auth.error) {
            return fail(auth.error);
        }
        const items = posts
            .filter((post) => !post.deletedAt && post.visibility === 'public' && !post.moderation?.hidden)
            .filter((post) => !auth.viewer || !isBlocked(post.authorId, auth.viewer.id))
            .sort((a, b) => {
                const scoreA = reactionCounts(a.id).like + activeCommentCount(a.id) * 2;
                const scoreB = reactionCounts(b.id).like + activeCommentCount(b.id) * 2;
                return scoreB - scoreA || Date.parse(b.createdAt) - Date.parse(a.createdAt);
            })
            .map((post) => mapPost(post, auth.viewer));
        return ok(paginate(items, query));
    }

    function postPermalink(postId, query, viewer) {
        const result = getPost(postId, query, viewer);
        if (result.error) {
            return result;
        }
        return ok({
            id: result.data.post.id,
            permalink: result.data.post.permalink,
            deleted: result.data.post.deleted
        });
    }

    function notifyFollow(targetUserId, actor) {
        const target = findUserById(targetUserId);
        if (!target || !actor) {
            return;
        }
        const actorLabel = cleanSocialText(actor.displayName || actor.alias || actor.username, 80)
            || 'Un creador';
        notifyUser(target.id, 'follow', actor.id, target.id, `${actorLabel} comenzó a seguirte.`, `/pcn/user/${target.publicId || target.id}`);
        evaluateBadges(target.id);
        persist();
    }

    return {
        hydrate,
        snapshot,
        listPosts,
        getPost,
        createPost,
        updatePost,
        deletePost,
        setReaction,
        listComments,
        addComment,
        updateComment,
        deleteComment,
        reportTarget,
        blockUser,
        unblockUser,
        moderatePost,
        listNotifications,
        markNotificationsRead,
        listBadges,
        listActivity,
        commonFollowers,
        recommendations,
        featuredPosts,
        postPermalink,
        notifyFollow,
        viewerFrom
    };
}
