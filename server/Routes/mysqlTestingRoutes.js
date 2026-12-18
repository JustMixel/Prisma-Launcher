import express from 'express';
import { marked } from 'marked';
import { query, withTransaction } from '../db/mysql/pool.js';
import { sessionAuth, requireSession, requireClaimMatchesSession, isPrivilegedRole } from '../utils/sessionAuth.js';
import { toPublicUser } from '../services/authService.js';
import { cleanSocialText, safeSocialUrl, sanitizeSocialHtml } from '../utils/socialSanitize.js';
import { rateLimit } from '../utils/rateLimit.js';

// Testing del PCN sobre MySQL (Etapa 5): códigos de activación, testers,
// kanban y reportes con el mismo contrato HTTP que el mock. El canje es
// un UPDATE atómico condicionado (used_count<max_uses, activo, no expirado).

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const KANBAN_COLUMNS = ['pendiente', 'progreso', 'hecho'];
const KANBAN_MAX_SECTIONS = 50;
const KANBAN_MAX_TASKS = 500;
const KANBAN_TASK_TITLE_MAX = 240;
const KANBAN_SECTION_NAME_MAX = 80;
const REPORT_NAME_MAX = 240;
const REPORT_SECTION_NAME_MAX = 80;
const REPORT_MAX_SECTIONS = 50;
const REPORT_MAX_ITEMS = 500;
const REPORT_BULK_LIMIT = 500;
const REPORT_SOURCE_MAX = 20000;
const REPORT_HTML_MAX = 60000;
const REPORT_TAG_MAX = 32;
const REPORT_MAX_TAGS = 10;
const REPORT_MAX_ATTACHMENTS = 8;
const REPORT_MAX_IMAGES = 8;
const REPORT_IMAGE_NAME_MAX = 120;
const REPORT_IMAGE_DESCRIPTION_MAX = 400;
const REPORT_IMAGE_DATA_MAX = 3000000;
const REPORT_ATTACHMENT_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const REPORT_FORMATS = new Set(['markdown', 'html']);
const REPORT_BULK_ACTIONS = ['delete', 'move', 'todo'];

let sequence = 0;
function createId(prefix) {
    sequence += 1;
    return `${prefix}-${Date.now()}-${sequence}`;
}

function generateCode(maxUses, expiresAt = null) {
    let token = '';
    for (let i = 0; i < 8; i += 1) {
        token += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    return {
        code: `PCN-${token}`,
        maxUses,
        used: 0,
        expiresAt: expiresAt || null,
        active: true,
        createdAt: new Date().toISOString()
    };
}

function parseCodeExpiresAt(value) {
    if (value === undefined || value === null || value === '') {
        return { ok: true, expiresAt: null };
    }
    const time = Date.parse(value);
    if (!Number.isFinite(time)) return { ok: false };
    return { ok: true, expiresAt: new Date(time) };
}

function serializeCode(row) {
    return {
        code: row.code,
        maxUses: row.max_uses,
        used: row.used_count,
        expiresAt: row.expires_at || null,
        active: Boolean(row.active),
        createdAt: row.created_at || null
    };
}

function serializeKanbanTask(row) {
    return { id: String(row.id), column: row.status, title: row.title };
}

function serializeReport(row, mediaRows) {
    const images = [];
    const attachments = [];
    for (const m of mediaRows) {
        if (m.kind === 'attachment') {
            attachments.push({
                id: m.item_key || String(m.id),
                kind: 'image',
                url: m.url,
                mime: m.mime || '',
                alt: m.alt || '',
                width: m.width || 0,
                height: m.height || 0
            });
        } else {
            images.push({
                id: m.item_key || String(m.id),
                url: m.url,
                name: m.name || '',
                description: m.description || ''
            });
        }
    }
    return {
        id: String(row.id),
        name: row.title || '',
        body: row.body || '',
        source: row.source || '',
        html: row.html || '',
        format: row.format || null,
        visibility: row.visibility || 'public',
        tags: Array.isArray(row.tags) ? row.tags : [],
        attachments,
        images,
        tester: row.tester_name || '',
        authorId: row.author_public_id || row.author_id,
        image: row.cover_url || null,
        sectionId: row.section_id ? String(row.section_id) : null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

async function loadReports(projectId) {
    const sections = await query(
        'SELECT * FROM report_sections WHERE project_id = ? ORDER BY sort_order, id',
        [projectId]
    );
    const reports = await query(
        `SELECT r.*, u.public_id AS author_public_id
         FROM reports r LEFT JOIN users u ON u.id = r.author_id
         WHERE r.project_id = ? AND r.deleted_at IS NULL
         ORDER BY r.created_at DESC, r.id DESC`,
        [projectId]
    );
    const mediaByReport = new Map();
    if (reports.length) {
        const media = await query(
            `SELECT * FROM report_media WHERE report_id IN (${reports.map(() => '?').join(', ')}) ORDER BY sort_order, id`,
            reports.map((r) => r.id)
        );
        for (const m of media) {
            if (!mediaByReport.has(m.report_id)) mediaByReport.set(m.report_id, []);
            mediaByReport.get(m.report_id).push(m);
        }
    }
    return {
        sections: sections.map((s) => ({
            id: String(s.id), name: s.name, createdAt: s.created_at, updatedAt: s.updated_at
        })),
        reports: reports.map((r) => serializeReport(r, mediaByReport.get(r.id) || []))
    };
}

async function loadKanban(projectId) {
    const sections = await query(
        'SELECT * FROM kanban_sections WHERE project_id = ? ORDER BY sort_order, id',
        [projectId]
    );
    const cards = sections.length
        ? await query(
            'SELECT * FROM kanban_cards WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order, id',
            [projectId]
        )
        : [];
    const bySection = new Map();
    for (const card of cards) {
        if (!card.section_id) continue;
        if (!bySection.has(card.section_id)) bySection.set(card.section_id, []);
        bySection.get(card.section_id).push(serializeKanbanTask(card));
    }
    return {
        sections: sections.map((s) => ({
            id: String(s.id),
            name: s.name,
            tasks: bySection.get(s.id) || [],
            createdAt: s.created_at,
            updatedAt: s.updated_at
        }))
    };
}

function normalizeSectionName(value) {
    if (typeof value !== 'string') return null;
    const name = value.trim().slice(0, KANBAN_SECTION_NAME_MAX);
    return name || null;
}

function normalizeReportText(value, maxLength) {
    if (typeof value !== 'string') return '';
    return value.trim().slice(0, maxLength);
}

function normalizeReportTags(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > REPORT_MAX_TAGS) return null;
    const tags = [];
    for (const entry of value) {
        if (typeof entry !== 'string') return null;
        const tag = cleanSocialText(entry.replace(/^#+/, ''), REPORT_TAG_MAX);
        if (!tag || !/^[\p{L}\p{N}_-]+$/u.test(tag)) return null;
        if (!tags.some((c) => c.toLowerCase() === tag.toLowerCase())) tags.push(tag);
    }
    return tags;
}

function normalizeReportMediaUrl(value, maxLength = REPORT_IMAGE_DATA_MAX) {
    if (typeof value !== 'string') return null;
    const url = value.trim();
    if (!url || url.length > maxLength) return null;
    if (/^data:image\/(?:png|jpe?g|webp|gif|svg\+xml)(?:;base64)?,/i.test(url)) return url;
    return safeSocialUrl(url, 'image');
}

function normalizeReportAttachments(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > REPORT_MAX_ATTACHMENTS) return null;
    const attachments = [];
    for (const entry of value) {
        if (!entry || entry.kind !== 'image' || !REPORT_ATTACHMENT_MIMES.has(entry.mime)) return null;
        const url = safeSocialUrl(entry.url, 'image');
        if (!url) return null;
        const width = Number(entry.width);
        const height = Number(entry.height);
        if (!Number.isInteger(width) || width < 1 || width > 8192
            || !Number.isInteger(height) || height < 1 || height > 8192) return null;
        attachments.push({
            id: createId('ratt'), kind: 'image', url, mime: entry.mime,
            alt: cleanSocialText(entry.alt, 200) || '', width, height
        });
    }
    return attachments;
}

function normalizeReportImages(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > REPORT_MAX_IMAGES) return null;
    const images = [];
    const usedIds = new Set();
    for (const entry of value) {
        if (!entry || typeof entry !== 'object') return null;
        const url = normalizeReportMediaUrl(entry.url, REPORT_IMAGE_DATA_MAX);
        const name = cleanSocialText(entry.name, REPORT_IMAGE_NAME_MAX);
        if (!url || !name) return null;
        const requestedId = typeof entry.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(entry.id) ? entry.id : null;
        const id = requestedId || createId('rimg');
        if (usedIds.has(id)) return null;
        usedIds.add(id);
        images.push({ id, url, name, description: cleanSocialText(entry.description, REPORT_IMAGE_DESCRIPTION_MAX) || '' });
    }
    return images;
}

function escapeAttr(value) {
    return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const REPORT_IMAGE_TOKEN = /<p>\s*report-image:\/\/([A-Za-z0-9_-]{1,64})\s*<\/p>|report-image:\/\/([A-Za-z0-9_-]{1,64})/g;
const REPORT_IMAGE_TOKEN_ATTR = /\bsrc\s*=\s*["']report-image:\/\/([A-Za-z0-9_-]{1,64})["']/i;

function liftReportImageTokens(html) {
    return String(html || '').replace(/<img\b[^>]*>/gi, (tag) => {
        const match = REPORT_IMAGE_TOKEN_ATTR.exec(tag);
        return match ? `<p>report-image://${match[1]}</p>` : tag;
    });
}

function renderReportHtml(source, format, images = []) {
    try {
        const rendered = format === 'markdown'
            ? marked.parse(source, { gfm: true, breaks: true })
            : source;
        const sanitized = sanitizeSocialHtml(liftReportImageTokens(rendered));
        if (sanitized.length > REPORT_HTML_MAX) return null;
        if (!sanitized || !images.length) return sanitized;
        const byId = new Map(images.map((image) => [image.id, image]));
        return sanitized.replace(REPORT_IMAGE_TOKEN, (match, blockId, inlineId) => {
            const image = byId.get(blockId || inlineId);
            if (!image) return '';
            const name = escapeAttr(image.name || 'Imagen');
            const description = image.description ? escapeAttr(image.description) : '';
            const caption = description
                ? `<figcaption><strong>${name}</strong> ${description}</figcaption>`
                : `<figcaption><strong>${name}</strong></figcaption>`;
            return `<figure><img src="${escapeAttr(image.url)}" alt="${name}">${caption}</figure>`;
        });
    } catch {
        return null;
    }
}

export default function createMysqlTestingRouter(getTenant) {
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

    // (§156/§220) La cuenta pendiente no gestiona códigos del PCN.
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

    // Kanban/reportes: dueño, tester del proyecto o rol privilegiado,
    // siempre con sesión e identidad declarada coincidente.
    async function requireProjectMember(req, res, next) {
        try {
            const project = await findProject(req.tenant.id, req.params.id);
            if (!project) return res.status(404).json({ error: 'not_found' });
            const user = req.sessionUser;
            if (!user) return res.status(401).json({ error: 'unauthorized' });
            if (user.id === project.creator_id || isPrivilegedRole(user.role)) return next();
            const rows = await query('SELECT id FROM project_testers WHERE project_id = ? AND user_id = ? LIMIT 1', [project.id, user.id]);
            if (!rows.length) return res.status(403).json({ error: 'forbidden' });
            return next();
        } catch (error) {
            return next(error);
        }
    }

    const redeemLimit = rateLimit({ limit: 20, windowMs: 60_000, keyPrefix: 'codes-redeem' });

    async function userByIdOrUsername(serverId, value) {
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

    async function listCodes(projectId) {
        const rows = await query(
            'SELECT * FROM redeem_codes WHERE project_id = ? ORDER BY created_at, id',
            [projectId]
        );
        return rows.map(serializeCode);
    }

    // --- Códigos ---
    router.post('/creator/projects/:id/codes', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const maxUses = Number((req.body || {}).maxUses);
        if (!Number.isFinite(maxUses) || maxUses < 1 || maxUses > 100000) {
            return res.status(400).json({ error: 'invalid_max_uses' });
        }
        const expires = parseCodeExpiresAt((req.body || {}).expiresAt);
        if (!expires.ok) {
            return res.status(400).json({ error: 'invalid_expires_at' });
        }

        const generated = generateCode(Math.floor(maxUses), expires.expiresAt);
        await query(
            `INSERT INTO redeem_codes (project_id, code, max_uses, used_count, expires_at, active, created_by)
             VALUES (?, ?, ?, 0, ?, 1, ?)`,
            [project.id, generated.code, generated.maxUses, generated.expiresAt, project.creator_id]
        );
        return res.status(201).json({ code: generated, codes: await listCodes(project.id) });
    });

    router.patch('/creator/projects/:id/codes/:code', tenant, authenticate, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const wanted = String(req.params.code || '').trim().toUpperCase();
        const rows = await query(
            'SELECT * FROM redeem_codes WHERE project_id = ? AND UPPER(code) = ? LIMIT 1',
            [project.id, wanted]
        );
        const entry = rows[0];
        if (!entry) return res.status(404).json({ error: 'code_not_found' });

        const body = req.body || {};
        const sets = [];
        const params = [];
        if (body.active !== undefined) {
            sets.push('active = ?');
            params.push(body.active ? 1 : 0);
        }
        if (body.maxUses !== undefined) {
            const maxUses = Number(body.maxUses);
            if (!Number.isFinite(maxUses) || maxUses < 1 || maxUses > 100000 || maxUses < entry.used_count) {
                return res.status(400).json({ error: 'invalid_max_uses' });
            }
            sets.push('max_uses = ?');
            params.push(Math.floor(maxUses));
        }
        if (body.expiresAt !== undefined) {
            const expires = parseCodeExpiresAt(body.expiresAt);
            if (!expires.ok) {
                return res.status(400).json({ error: 'invalid_expires_at' });
            }
            sets.push('expires_at = ?');
            params.push(expires.expiresAt);
        }
        if (sets.length) {
            await query(`UPDATE redeem_codes SET ${sets.join(', ')} WHERE id = ?`, [...params, entry.id]);
        }
        const [updated] = await query('SELECT * FROM redeem_codes WHERE id = ? LIMIT 1', [entry.id]);
        return res.json({ code: serializeCode(updated), codes: await listCodes(project.id) });
    });

    // Canje global por valor de código (consumo atómico condicionado).
    router.post('/codes/redeem', redeemLimit, tenant, async (req, res) => {
        const { code } = req.body || {};
        if (typeof code !== 'string' || !code.trim()) {
            return res.status(400).json({ error: 'missing_code' });
        }
        const normalized = code.trim().toUpperCase();
        const rows = await query(
            `SELECT rc.*, p.public_id AS project_public_id
             FROM redeem_codes rc
             JOIN projects p ON p.id = rc.project_id
             WHERE p.server_id = ? AND UPPER(rc.code) = ?
             ORDER BY rc.created_at, rc.id LIMIT 1`,
            [req.tenant.id, normalized]
        );
        const entry = rows[0];
        if (!entry) return res.status(404).json({ error: 'invalid' });
        if (!entry.active) return res.status(400).json({ error: 'inactive' });
        if (entry.expires_at && new Date(entry.expires_at).getTime() < Date.now()) {
            return res.status(400).json({ error: 'expired' });
        }
        if (entry.used_count >= entry.max_uses) {
            return res.status(400).json({ error: 'limit' });
        }

        const affected = await withTransaction(async (conn) => {
            const [result] = await conn.query(
                `UPDATE redeem_codes SET used_count = used_count + 1
                 WHERE id = ? AND active = 1
                   AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP(3))
                   AND used_count < max_uses`,
                [entry.id]
            );
            return result.affectedRows;
        });
        if (!affected) {
            return res.status(400).json({ error: 'limit' });
        }

        const [project] = await query(
            `SELECT p.public_id, p.name, p.description, p.category, p.cover_url, p.legacy_version,
                    p.executable_path, p.link, p.visibility
             FROM projects p WHERE p.id = ? LIMIT 1`,
            [entry.project_id]
        );
        return res.json({
            project: {
                id: project.public_id,
                name: project.name,
                description: project.description || '',
                category: project.category,
                cover: project.cover_url || null,
                tags: [],
                version: project.legacy_version || '0.1.0',
                executablePath: project.executable_path || null,
                link: project.link || null,
                creatorName: '',
                visibility: project.visibility
            },
            remainingUses: Math.max(0, entry.max_uses - entry.used_count - 1)
        });
    });

    // --- Testers ---
    router.post('/creator/projects/:id/testers', tenant, authenticate, requireSession, requireClaimMatchesSession, requireActivatedProjectOwner, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const { userId, action } = req.body || {};
        const user = await userByIdOrUsername(req.tenant.id, userId);
        if (!user) return res.status(404).json({ error: 'user_not_found' });

        if (action === 'add') {
            if (!user.activated_at) {
                return res.status(400).json({ error: 'not_activated' });
            }
            // Preferencia de privacidad del invitado a testeo (§7.2).
            if (user.id !== req.sessionUser.id && user.allow_testing_invites === 0) {
                return res.status(403).json({ error: 'invites_blocked' });
            }
            await query(
                'INSERT IGNORE INTO project_testers (project_id, user_id, added_by) VALUES (?, ?, ?)',
                [project.id, user.id, project.creator_id]
            );
        } else if (action === 'remove') {
            await query('DELETE FROM project_testers WHERE project_id = ? AND user_id = ?', [project.id, user.id]);
        } else {
            return res.status(400).json({ error: 'invalid_action' });
        }

        const rows = await query(
            `SELECT p.*, g.public_id AS group_public_id, g.name AS group_name
             FROM projects p LEFT JOIN creator_groups g ON g.id = p.group_id
             WHERE p.id = ? LIMIT 1`,
            [project.id]
        );
        // Serialización mínima consistente con el mock: el detalle
        // completo lo sirve GET /creator/projects (repo de proyectos).
        const testerRows = await query(
            `SELECT u.* FROM project_testers pt JOIN users u ON u.id = pt.user_id
             WHERE pt.project_id = ? ORDER BY pt.created_at`,
            [project.id]
        );
        return res.json({ project: { ...rows[0], public_id: rows[0].public_id, testers: testerRows.map(toPublicUser) } });
    });

    // --- Kanban ---
    router.get('/creator/projects/:id/kanban', tenant, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });
        return res.json(await loadKanban(project.id));
    });

    router.post('/creator/projects/:id/kanban/sections', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const name = normalizeSectionName((req.body || {}).name);
        if (!name) return res.status(400).json({ error: 'missing_fields' });

        const [[countRow]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM kanban_sections WHERE project_id = ?', [project.id])
        ]);
        if (countRow.n >= KANBAN_MAX_SECTIONS) {
            return res.status(400).json({ error: 'kanban_full' });
        }

        await query(
            'INSERT INTO kanban_sections (project_id, name) VALUES (?, ?)',
            [project.id, name]
        );
        const kanban = await loadKanban(project.id);
        return res.status(201).json({ section: kanban.sections[kanban.sections.length - 1] });
    });

    router.patch('/creator/projects/:id/kanban/sections/:sectionId', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const name = normalizeSectionName((req.body || {}).name);
        if (!name) return res.status(400).json({ error: 'missing_fields' });

        const result = await query(
            'UPDATE kanban_sections SET name = ? WHERE project_id = ? AND id = ?',
            [name, project.id, Number(req.params.sectionId) || 0]
        );
        if (!result.affectedRows) return res.status(404).json({ error: 'section_not_found' });

        const kanban = await loadKanban(project.id);
        const section = kanban.sections.find((s) => String(s.id) === String(req.params.sectionId));
        return res.json({ section });
    });

    router.delete('/creator/projects/:id/kanban/sections/:sectionId', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const result = await query(
            'DELETE FROM kanban_sections WHERE project_id = ? AND id = ?',
            [project.id, Number(req.params.sectionId) || 0]
        );
        if (!result.affectedRows) return res.status(404).json({ error: 'section_not_found' });
        return res.json({ deleted: true });
    });

    router.put('/creator/projects/:id/kanban/sections/:sectionId/tasks', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const sectionId = Number(req.params.sectionId) || 0;
        const sections = await query(
            'SELECT * FROM kanban_sections WHERE project_id = ? AND id = ? LIMIT 1',
            [project.id, sectionId]
        );
        if (!sections.length) return res.status(404).json({ error: 'section_not_found' });

        const rawTasks = (req.body || {}).tasks;
        if (!Array.isArray(rawTasks)) {
            return res.status(400).json({ error: 'invalid_tasks' });
        }
        const seen = new Set();
        const tasks = [];
        for (const entry of rawTasks) {
            const title = typeof entry?.title === 'string' ? entry.title.trim().slice(0, KANBAN_TASK_TITLE_MAX) : '';
            if (!title) continue;
            const numericId = Number(entry?.id);
            const id = Number.isInteger(numericId) && numericId > 0 && !seen.has(numericId) ? numericId : null;
            if (id) seen.add(id);
            tasks.push({
                existingId: id,
                column: KANBAN_COLUMNS.includes(entry.column) ? entry.column : 'pendiente',
                title
            });
            if (tasks.length >= KANBAN_MAX_TASKS) break;
        }

        await withTransaction(async (conn) => {
            await conn.query('DELETE FROM kanban_cards WHERE section_id = ?', [sectionId]);
            for (const task of tasks) {
                await conn.query(
                    `INSERT INTO kanban_cards (project_id, section_id, title, status, created_by)
                     VALUES (?, ?, ?, ?, ?)`,
                    [project.id, sectionId, task.title, task.column, project.creator_id]
                );
            }
        });

        const kanban = await loadKanban(project.id);
        const section = kanban.sections.find((s) => String(s.id) === String(sectionId));
        return res.json({ section });
    });

    // --- Reportes ---
    router.get('/creator/projects/:id/reports', tenant, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });
        return res.json(await loadReports(project.id));
    });

    async function resolveReportAuthor(project, body) {
        let author = null;
        const rawId = Number(body?.authorId);
        if (Number.isInteger(rawId) && rawId > 0) {
            const rows = await query('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL LIMIT 1', [rawId]);
            author = rows[0] || null;
        }
        if (!author && typeof body?.author === 'string') {
            author = await userByIdOrUsername(project.server_id, body.author.trim());
        }
        if (!author) return { error: 'unknown_author' };
        if (author.id !== project.creator_id) {
            const testerRows = await query(
                'SELECT 1 AS ok FROM project_testers WHERE project_id = ? AND user_id = ? LIMIT 1',
                [project.id, author.id]
            );
            if (!testerRows.length) return { error: 'forbidden' };
        }
        return { author };
    }

    async function findReportSection(projectId, sectionId) {
        const rows = await query(
            'SELECT * FROM report_sections WHERE project_id = ? AND id = ? LIMIT 1',
            [projectId, Number(sectionId) || 0]
        );
        return rows[0] || null;
    }

    router.post('/creator/projects/:id/reports', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const body = req.body || {};
        const author = await resolveReportAuthor(project, body);
        if (author.error === 'unknown_author') {
            return res.status(401).json({ error: 'unknown_author' });
        }
        if (author.error) {
            return res.status(403).json({ error: author.error });
        }

        const name = normalizeReportText(body.name, REPORT_NAME_MAX);
        if (!name) return res.status(400).json({ error: 'missing_fields' });

        const format = body.format || 'markdown';
        if (!REPORT_FORMATS.has(format)) {
            return res.status(400).json({ error: 'invalid_format' });
        }

        const source = cleanSocialText(body.source ?? body.body, REPORT_SOURCE_MAX);
        if (!source) return res.status(400).json({ error: 'invalid_report' });

        const images = normalizeReportImages(body.images);
        if (!images) return res.status(400).json({ error: 'invalid_images' });

        const html = renderReportHtml(source, format, images);
        if (!html) return res.status(400).json({ error: 'invalid_report' });

        const tags = normalizeReportTags(body.tags);
        if (!tags) return res.status(400).json({ error: 'invalid_tags' });

        const attachments = normalizeReportAttachments(body.attachments);
        if (!attachments) return res.status(400).json({ error: 'invalid_attachments' });

        let cover = null;
        if (body.cover !== undefined && body.cover !== null && body.cover !== '') {
            cover = normalizeReportMediaUrl(body.cover, REPORT_IMAGE_DATA_MAX);
            if (!cover) return res.status(400).json({ error: 'invalid_cover' });
        }

        let sectionId = null;
        if (body.sectionId !== undefined && body.sectionId !== null && body.sectionId !== '') {
            if (typeof body.sectionId !== 'string') {
                return res.status(400).json({ error: 'report_section_not_found' });
            }
            const section = await findReportSection(project.id, body.sectionId);
            if (!section) return res.status(404).json({ error: 'report_section_not_found' });
            sectionId = section.id;
        }

        const [[countRow]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM reports WHERE project_id = ? AND deleted_at IS NULL', [project.id])
        ]);
        if (countRow.n >= REPORT_MAX_ITEMS) {
            return res.status(400).json({ error: 'reports_full' });
        }

        const reportId = await withTransaction(async (conn) => {
            const [result] = await conn.query(
                `INSERT INTO reports
                 (server_id, project_id, author_id, section_id, title, body, source, format, html,
                  visibility, tags, cover_url, tester_name)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'public', ?, ?, ?)`,
                [
                    req.tenant.id, project.id, author.author.id, sectionId, name, source, source,
                    format, html, JSON.stringify(tags), cover,
                    author.author.display_name || author.author.username
                ]
            );
            const newId = result.insertId;
            let order = 0;
            for (const image of images) {
                await conn.query(
                    `INSERT INTO report_media (report_id, kind, url, name, description, item_key, sort_order)
                     VALUES (?, 'image', ?, ?, ?, ?, ?)`,
                    [newId, image.url, image.name, image.description || null, image.id, order++]
                );
            }
            order = 0;
            for (const attachment of attachments) {
                await conn.query(
                    `INSERT INTO report_media (report_id, kind, url, name, item_key, mime, alt, width, height, sort_order)
                     VALUES (?, 'attachment', ?, NULL, ?, ?, ?, ?, ?, ?)`,
                    [newId, attachment.url, attachment.id, attachment.mime, attachment.alt || null,
                        attachment.width, attachment.height, order++]
                );
            }
            return newId;
        });

        const data = await loadReports(project.id);
        const report = data.reports.find((r) => String(r.id) === String(reportId));
        return res.status(201).json({ report });
    });

    router.post('/creator/projects/:id/reports/sections', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const name = normalizeSectionName((req.body || {}).name);
        if (!name) return res.status(400).json({ error: 'missing_fields' });

        const [[countRow]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM report_sections WHERE project_id = ?', [project.id])
        ]);
        if (countRow.n >= REPORT_MAX_SECTIONS) {
            return res.status(400).json({ error: 'report_sections_full' });
        }

        await query(
            'INSERT INTO report_sections (project_id, name) VALUES (?, ?)',
            [project.id, name]
        );
        const data = await loadReports(project.id);
        return res.status(201).json({ section: data.sections[data.sections.length - 1] });
    });

    router.patch('/creator/projects/:id/reports/sections/:sectionId', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const section = await findReportSection(project.id, req.params.sectionId);
        if (!section) return res.status(404).json({ error: 'report_section_not_found' });

        const name = normalizeSectionName((req.body || {}).name);
        if (!name) return res.status(400).json({ error: 'missing_fields' });

        await query('UPDATE report_sections SET name = ? WHERE id = ?', [name, section.id]);
        const data = await loadReports(project.id);
        return res.json({ section: data.sections.find((s) => String(s.id) === String(section.id)) });
    });

    router.delete('/creator/projects/:id/reports/sections/:sectionId', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const section = await findReportSection(project.id, req.params.sectionId);
        if (!section) return res.status(404).json({ error: 'report_section_not_found' });

        const result = await query(
            'UPDATE reports SET section_id = NULL WHERE project_id = ? AND section_id = ?',
            [project.id, section.id]
        );
        await query('DELETE FROM report_sections WHERE id = ?', [section.id]);
        return res.json({ deleted: true, detached: result.affectedRows });
    });

    router.patch('/creator/projects/:id/reports/:reportId', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const rows = await query(
            'SELECT * FROM reports WHERE project_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
            [project.id, Number(req.params.reportId) || 0]
        );
        if (!rows.length) return res.status(404).json({ error: 'report_not_found' });

        const body = req.body || {};
        if (body.sectionId === undefined) {
            return res.status(400).json({ error: 'missing_fields' });
        }
        let sectionId = null;
        if (body.sectionId !== null && body.sectionId !== '') {
            if (typeof body.sectionId !== 'string') {
                return res.status(400).json({ error: 'report_section_not_found' });
            }
            const section = await findReportSection(project.id, body.sectionId);
            if (!section) return res.status(404).json({ error: 'report_section_not_found' });
            sectionId = section.id;
        }

        await query('UPDATE reports SET section_id = ? WHERE id = ?', [sectionId, rows[0].id]);
        const data = await loadReports(project.id);
        return res.json({ report: data.reports.find((r) => String(r.id) === String(rows[0].id)) });
    });

    router.delete('/creator/projects/:id/reports/:reportId', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const result = await query(
            'UPDATE reports SET deleted_at = UTC_TIMESTAMP(3) WHERE project_id = ? AND id = ? AND deleted_at IS NULL',
            [project.id, Number(req.params.reportId) || 0]
        );
        if (!result.affectedRows) return res.status(404).json({ error: 'report_not_found' });
        return res.json({ deleted: true });
    });

    router.post('/creator/projects/:id/reports/bulk', tenant, authenticate, requireSession, requireClaimMatchesSession, requireProjectMember, async (req, res) => {
        const project = await findProject(req.tenant.id, req.params.id);
        if (!project) return res.status(404).json({ error: 'not_found' });

        const body = req.body || {};
        if (!REPORT_BULK_ACTIONS.includes(body.action)) {
            return res.status(400).json({ error: 'invalid_action' });
        }

        const ids = Array.isArray(body.reportIds)
            ? [...new Set(body.reportIds.filter((e) => typeof e === 'string' && e.trim()).map((e) => e.trim()))].slice(0, REPORT_BULK_LIMIT)
            : [];
        if (!ids.length) return res.status(400).json({ error: 'invalid_reports' });

        const numericIds = ids.map((id) => Number(id)).filter((n) => Number.isInteger(n) && n > 0);
        if (!numericIds.length) return res.status(404).json({ error: 'report_not_found' });
        const selected = await query(
            `SELECT * FROM reports WHERE project_id = ? AND id IN (${numericIds.map(() => '?').join(', ')}) AND deleted_at IS NULL`,
            [project.id, ...numericIds]
        );
        if (!selected.length) return res.status(404).json({ error: 'report_not_found' });
        const selectedIds = selected.map((r) => r.id);

        if (body.action === 'delete') {
            await query(
                `UPDATE reports SET deleted_at = UTC_TIMESTAMP(3) WHERE id IN (${selectedIds.map(() => '?').join(', ')})`,
                selectedIds
            );
            return res.json({ deleted: selected.length });
        }

        if (body.action === 'move') {
            let sectionId = null;
            if (body.sectionId !== null && body.sectionId !== undefined && body.sectionId !== '') {
                if (typeof body.sectionId !== 'string') {
                    return res.status(400).json({ error: 'report_section_not_found' });
                }
                const section = await findReportSection(project.id, body.sectionId);
                if (!section) return res.status(404).json({ error: 'report_section_not_found' });
                sectionId = section.id;
            }
            await query(
                `UPDATE reports SET section_id = ? WHERE id IN (${selectedIds.map(() => '?').join(', ')})`,
                [sectionId, ...selectedIds]
            );
            const data = await loadReports(project.id);
            const updated = data.reports.filter((r) => selectedIds.map(String).includes(r.id));
            return res.json({ moved: selected.length, reports: updated });
        }

        // action === 'todo': una tarea de Kanban por reporte (con vínculo).
        let kanbanSectionId = null;
        const requestedSectionId = typeof body.kanbanSectionId === 'string' ? body.kanbanSectionId.trim() : '';
        if (requestedSectionId) {
            const rows = await query(
                'SELECT * FROM kanban_sections WHERE project_id = ? AND id = ? LIMIT 1',
                [project.id, Number(requestedSectionId) || 0]
            );
            if (!rows.length) return res.status(404).json({ error: 'section_not_found' });
            kanbanSectionId = rows[0].id;
        } else {
            const name = normalizeSectionName(body.newSectionName);
            if (!name) return res.status(400).json({ error: 'missing_kanban_section' });
            const [[countRow]] = await Promise.all([
                query('SELECT COUNT(*) AS n FROM kanban_sections WHERE project_id = ?', [project.id])
            ]);
            if (countRow.n >= KANBAN_MAX_SECTIONS) {
                return res.status(400).json({ error: 'kanban_full' });
            }
            await query('INSERT INTO kanban_sections (project_id, name) VALUES (?, ?)', [project.id, name]);
            const [[created]] = await Promise.all([
                query('SELECT * FROM kanban_sections WHERE project_id = ? ORDER BY id DESC LIMIT 1', [project.id])
            ]);
            kanbanSectionId = created.id;
        }

        const [[taskCount]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM kanban_cards WHERE section_id = ? AND deleted_at IS NULL', [kanbanSectionId])
        ]);
        if (taskCount.n + selected.length > KANBAN_MAX_TASKS) {
            return res.status(400).json({ error: 'kanban_full' });
        }

        const baseTitle = typeof body.taskTitle === 'string' ? body.taskTitle.trim().slice(0, KANBAN_TASK_TITLE_MAX) : '';
        await withTransaction(async (conn) => {
            for (const report of selected) {
                const title = baseTitle
                    ? (selected.length === 1 ? baseTitle : `${baseTitle} · ${report.title}`)
                    : report.title;
                await conn.query(
                    `INSERT INTO kanban_cards (project_id, section_id, report_id, title, status, created_by)
                     VALUES (?, ?, ?, ?, 'pendiente', ?)`,
                    [project.id, kanbanSectionId, report.id, String(title).slice(0, KANBAN_TASK_TITLE_MAX), project.creator_id]
                );
            }
        });

        const kanban = await loadKanban(project.id);
        const section = kanban.sections.find((s) => String(s.id) === String(kanbanSectionId));
        return res.json({ created: selected.length, section });
    });

    return router;
}

export { loadKanban, loadReports };
