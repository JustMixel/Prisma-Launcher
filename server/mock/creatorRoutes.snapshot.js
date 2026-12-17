import express from 'express';
import { marked } from 'marked';
import { createSocialService, socialErrorStatus } from '../services/socialService.js';
import { createSocialStore } from '../services/socialStore.js';
import { addPublication, removePublication } from './modMedia.snapshot.js';
import { addDlc, findDlc, normalizeDlc, removeDlc, updateDlc } from './modDlcs.snapshot.js';
import { cleanSocialText, safeSocialUrl, sanitizeSocialHtml } from '../utils/socialSanitize.js';
import { mods as catalogMods } from './catalog.mock-source.js';

const router = express.Router();

// ---------------------------------------------------------------------------
// Prisma Creator Network — datos mock en memoria (F0/F2).
// Cuentas, proyectos ocultos, códigos de canje y gestión de testers.
// ---------------------------------------------------------------------------

const users = [
    {
        id: 1,
        username: 'dev',
        password: 'dev123',
        displayName: 'Prisma Dev',
        role: 'Founder',
        // Identidad global de fundador (small_notes §3.5): el mock la afirma
        // en el login; en producción debe derivar de un sujeto firmado.
        globalFounder: true,
        activated: true,
        publicId: 'pcn-user-dev',
        alias: 'Prisma Dev',
        avatar: null,
        banner: null,
        bio: 'Desarrollador de Prisma Launcher.\nHerramientas y testeo de la Creator Network.',
        status: 'active',
        createdAt: '2026-11-01T12:00:00.000Z'
    },
    {
        id: 2,
        username: 'tester',
        password: 'tester123',
        displayName: 'Tester Uno',
        role: 'tester',
        activated: true,
        publicId: 'pcn-user-tester',
        alias: 'Tester Uno',
        avatar: null,
        banner: null,
        bio: 'Pruebas de builds y reportes de errores.',
        status: 'active',
        createdAt: '2026-11-05T10:30:00.000Z'
    },
    {
        id: 3,
        username: 'user',
        password: 'user123',
        displayName: 'Miembro Común',
        role: 'member',
        activated: false,
        publicId: 'pcn-user-user',
        alias: 'Miembro Común',
        avatar: null,
        banner: null,
        bio: null,
        status: 'inactive',
        createdAt: '2026-11-10T08:00:00.000Z'
    },
    {
        id: 4,
        username: 'tester2',
        password: 'tester123',
        displayName: 'Tester Dos',
        role: 'member',
        activated: true,
        publicId: 'pcn-user-tester2',
        alias: 'Tester Dos',
        avatar: null,
        banner: null,
        bio: 'Colaboración en grupos de desarrollo.',
        status: 'active',
        createdAt: '2026-11-12T16:45:00.000Z'
    },
    {
        id: 5,
        username: 'admin',
        password: 'admin123',
        displayName: 'Prisma Admin',
        role: 'administrator',
        activated: true,
        publicId: 'pcn-user-admin',
        alias: 'Prisma Admin',
        avatar: null,
        banner: null,
        bio: 'Administración de la Creator Network.',
        status: 'active',
        createdAt: '2026-11-15T09:00:00.000Z'
    }
];

// Registro de moderación (mock en memoria): cada acción administrativa
// (baneo de usuario, ocultación/borrado de mod, suspensión de grupo) guarda
// quién la hizo para poder listar "lo que sancionó este administrador".
const moderationLog = [];
let moderationSeq = 0;

// Suspensiones de grupos del catálogo de la Store (devgroups), por id.
// Los grupos del PCN guardan su suspensión en su propia ficha.
const catalogGroupSuspensions = new Map();

// Relaciones de seguimiento y comentarios del perfil (mock en memoria).
const follows = [
    { followerId: 2, followedId: 1, createdAt: '2026-11-20T10:00:00.000Z' }
];

const comments = [
    {
        id: 'cmt-1',
        targetUserId: 1,
        authorId: 2,
        body: 'El launcher quedó muy cómodo para probar builds.',
        createdAt: '2026-11-27T11:30:00.000Z'
    },
    {
        id: 'cmt-2',
        targetUserId: 2,
        authorId: 1,
        body: 'Gracias por reportar los errores del último build.',
        createdAt: '2026-11-28T09:15:00.000Z'
    }
];

const SEED_REPORT_SECTIONS = [
    {
        id: 'rsec-1',
        name: 'Errores críticos',
        createdAt: '2026-11-20T09:00:00.000Z',
        updatedAt: '2026-11-20T09:00:00.000Z'
    },
    {
        id: 'rsec-2',
        name: 'Sugerencias',
        createdAt: '2026-11-21T09:00:00.000Z',
        updatedAt: '2026-11-21T09:00:00.000Z'
    }
];

const SEED_REPORT_IMAGE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='360'%3E%3Crect width='640' height='360' fill='%23111111'/%3E%3Crect x='40' y='40' width='560' height='280' fill='%23202020'/%3E%3Ctext x='320' y='195' fill='%23d9cd00' font-family='sans-serif' font-size='30' text-anchor='middle'%3EBuild%200.9.0%3C/text%3E%3C/svg%3E";

const SEED_REPORTS = [
    {
        id: 'report-1',
        name: 'Error al iniciar en resolución 4K',
        tester: 'Lucía Ferrer',
        body: 'Al abrir el juego en 3840 × 2160 la pantalla queda en negro y el launcher deja de responder. Ocurre siempre en el primer arranque de la sesión.',
        image: SEED_REPORT_IMAGE,
        sectionId: 'rsec-1',
        createdAt: '2026-11-26T10:14:00.000Z',
        updatedAt: '2026-11-26T10:14:00.000Z'
    },
    {
        id: 'report-2',
        name: 'La textura del casco parpadea',
        tester: 'Diego Ramos',
        body: 'En la cinemática de entrada el casco parpadea entre dos capas. Se nota más con el sombreado en alto y con el vsync desactivado.',
        image: null,
        sectionId: null,
        createdAt: '2026-11-25T19:38:00.000Z',
        updatedAt: '2026-11-25T19:38:00.000Z'
    },
    {
        id: 'report-3',
        name: 'La partida guardada no persiste',
        tester: 'Sofía Vidal',
        body: 'Cierro el juego y al volver a entrar la partida aparece en el inicio. Probé con dos ranuras distintas y pasó lo mismo.',
        image: null,
        sectionId: 'rsec-1',
        createdAt: '2026-11-24T22:05:00.000Z',
        updatedAt: '2026-11-24T22:05:00.000Z'
    },
    {
        id: 'report-4',
        name: 'El audio se corta en las cinemáticas',
        tester: 'Lucía Ferrer',
        body: 'A los pocos segundos de empezar una cinemática el audio se corta y no vuelve hasta que salgo al menú principal.',
        image: null,
        sectionId: 'rsec-2',
        createdAt: '2026-11-23T17:42:00.000Z',
        updatedAt: '2026-11-23T17:42:00.000Z'
    }
];

const projects = [
    {
        id: 'prj-1',
        creatorId: 1,
        name: 'Proyecto Prisma: Testeo',
        description: 'Proyecto oculto de prueba para el flujo de códigos de la Creator Network.',
        category: 'Total Conversion',
        cover: 'http://localhost:3000/static/placeholders/cover-generic.svg',
        tags: ['prisma', 'testeo'],
        version: '0.9.0',
        executablePath: null,
        link: null,
        visibility: 'hidden', // draft | hidden | published
        publishAs: 'grp-1',
        testers: [2],
        codes: [
            { code: 'PRISMA-TEST', maxUses: 100, used: 1, expiresAt: null, active: true }
        ],
        kanban: { sections: [] },
        reports: { sections: SEED_REPORT_SECTIONS, items: SEED_REPORTS },
        versions: [],
        mediaPublications: [],
        // DLCs semilla del catálogo adjuntos al proyecto semilla para que
        // sean editables/eliminables desde Actualizar Mod como el resto.
        dlcs: [findDlc('dlc-11'), findDlc('dlc-12')].filter(Boolean),
        createdAt: '2026-11-19T12:00:00.000Z',
        updatedAt: '2026-11-19T12:00:00.000Z'
    }
];

// Grupos de desarrollo (mock en memoria). Cualquier cuenta puede crear uno.
const groups = [
    {
        id: 'grp-1',
        name: 'Prisma Studios',
        description: 'Estudio de desarrollo de Prisma Launcher.',
        logo: null,
        banner: null,
        handle: 'prisma-studios',
        ownerId: 1,
        members: [1, 4],
        inviteCode: 'GRP-PRISMA01',
        createdAt: '2026-11-20T12:00:00.000Z'
    },
    {
        id: 'grp-2',
        name: 'Nebula Works',
        description: 'Proyectos colaborativos de la comunidad.',
        logo: null,
        banner: null,
        handle: 'nebula-works',
        ownerId: 4,
        members: [4, 2],
        inviteCode: 'GRP-NEBULA01',
        createdAt: '2026-11-21T12:00:00.000Z'
    }
];

// Invitaciones pendientes (por ahora sólo a grupos de desarrollo).
const requests = [
    {
        id: 'req-1',
        type: 'group_invite',
        groupId: 'grp-2',
        userId: 1,
        invitedBy: 4,
        status: 'pending',
        createdAt: '2026-11-21T12:00:00.000Z'
    }
];

const VISIBILITIES = ['draft', 'hidden', 'published'];

// Lista curada de idiomas para el form (el usuario solo elige, no escribe)
const LANGUAGES = [
    'Español', 'English', 'Português', 'Français', 'Deutsch', 'Italiano',
    'Nederlands', 'Русский', 'Українська', 'Polski', 'Türkçe', 'Svenska',
    'Norsk', 'Dansk', 'Suomi', 'Íslenska', 'Čeština', 'Slovenčina',
    'Magyar', 'Română', 'Български', 'Ελληνικά', 'Srpski', 'Hrvatski',
    'Slovenščina', 'Lietuvių', 'Latviešu', 'Eesti', '日本語', '中文 (简体)',
    '한국어', 'العربية', 'فارسی', 'עברית', 'हिन्दी', 'বাংলা',
    'ไทย', 'Tiếng Việt', 'Bahasa Indonesia', 'Bahasa Melayu', 'Filipino',
    'Català', 'Galego', 'Euskara', 'Gaeilge', 'Cymraeg', 'Gàidhlig',
    'Esperanto'
];

const PROFILE_STATUSES = new Set(['active', 'inactive', 'suspended']);
const PROFILE_NAME_MAX = 80;
const PROFILE_BIO_MAX = 600;
const PROFILE_COMMENT_MAX = 500;
const PROFILE_IMAGE_MAX_LENGTH = 9_000_000;
const PROFILE_AVATAR_PATTERN = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/;
const PROFILE_BANNER_PATTERN = PROFILE_AVATAR_PATTERN;

function cleanProfileText(value, maxLength) {
    if (typeof value !== 'string') {
        return null;
    }
    const cleaned = value
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim();
    return cleaned ? cleaned.slice(0, maxLength) : null;
}

function safeProfileAsset(value) {
    if (typeof value !== 'string') {
        return null;
    }
    const asset = value.trim();
    if (/^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(asset)) {
        return asset;
    }
    if (/^https?:\/\/\S+$/i.test(asset)) {
        return asset;
    }
    return null;
}

function validIso(value) {
    if (typeof value !== 'string') {
        return null;
    }
    return Number.isNaN(Date.parse(value)) ? null : value;
}

function normalizeProfileStatus(user) {
    const status = cleanProfileText(user.status, 24);
    if (status && PROFILE_STATUSES.has(status.toLowerCase())) {
        return status.toLowerCase();
    }
    return user.activated === false ? 'inactive' : 'active';
}

function findUserById(userId) {
    return users.find((user) => user.id === Number(userId));
}

function findUserByUsername(username) {
    if (typeof username !== 'string') {
        return null;
    }
    const normalized = username.trim();
    return normalized ? users.find((user) => user.username === normalized) || null : null;
}

function viewerFromQuery(query) {
    return findUserByUsername(query && (query.viewer || query.creator));
}

function isFollowingUser(followerId, followedId) {
    return follows.some((entry) => entry.followerId === Number(followerId) && entry.followedId === Number(followedId));
}

function followerCount(userId) {
    return follows.filter((entry) => entry.followedId === Number(userId)).length;
}

function followingCount(userId) {
    return follows.filter((entry) => entry.followerId === Number(userId)).length;
}

function followerIds(userId) {
    return follows
        .filter((entry) => Number(entry.followedId) === Number(userId))
        .map((entry) => Number(entry.followerId));
}

function followingIds(userId) {
    return follows
        .filter((entry) => Number(entry.followerId) === Number(userId))
        .map((entry) => Number(entry.followedId));
}

function listActiveUsers() {
    return users.filter(isActiveNetworkUser);
}

function createdTime(entry) {
    const time = Date.parse(entry && entry.createdAt);
    return Number.isNaN(time) ? 0 : time;
}

function profilePrivacy(user) {
    return {
        showBio: user?.showBio !== false,
        showFollowers: user?.showFollowers !== false,
        allowComments: user?.allowComments !== false
    };
}

function publicUser(user) {
    const { password, ...rest } = user;
    return {
        ...rest,
        publicId: cleanProfileText(rest.publicId || (rest.username ? `pcn-user-${rest.username}` : null), 80),
        alias: cleanProfileText(rest.alias || rest.displayName || rest.username, 80),
        avatar: safeProfileAsset(rest.avatar),
        banner: safeProfileAsset(rest.banner),
        bio: cleanProfileText(rest.bio, PROFILE_BIO_MAX),
        privacy: profilePrivacy(user),
        status: normalizeProfileStatus(rest),
        createdAt: validIso(rest.createdAt)
    };
}

function visibleProfile(target, viewer) {
    const mapped = publicUser(target);
    if (!canManageProfile(target, viewer) && !mapped.privacy.showBio) {
        mapped.bio = null;
    }
    // Las sanciones granulares sólo las ve el propio usuario y la
    // administración; para el resto el campo va vacío.
    const canSeeSanctions = Boolean(viewer && (Number(viewer.id) === Number(target.id) || canAdministerNetwork(viewer)));
    mapped.sanctions = canSeeSanctions
        ? Object.fromEntries(Object.keys(target.sanctions || {}).map((key) => [key, activeSanction(target, key) ? target.sanctions[key] : null]).filter(([, value]) => value))
        : null;
    return mapped;
}

function isValidProfileImage(value, kind) {
    if (typeof value !== 'string' || value.length > PROFILE_IMAGE_MAX_LENGTH) {
        return false;
    }
    const pattern = kind === 'avatar' ? PROFILE_AVATAR_PATTERN : PROFILE_BANNER_PATTERN;
    return pattern.test(value);
}

function mapComment(comment) {
    const author = findUserById(comment.authorId);
    return {
        id: comment.id,
        author: author ? publicUser(author) : null,
        authorName: author ? (author.displayName || author.alias || author.username) : 'Usuario eliminado',
        body: cleanProfileText(comment.body, PROFILE_COMMENT_MAX),
        createdAt: validIso(comment.createdAt)
    };
}

function commentsFor(targetId) {
    return comments
        .filter((comment) => Number(comment.targetUserId) === Number(targetId))
        .sort((a, b) => createdTime(b) - createdTime(a));
}

function isProfileManager(viewer) {
    if (!viewer) {
        return false;
    }
    const role = String(viewer.role || '').toLowerCase();
    return role === 'developer' || role === 'founder';
}

function canManageProfile(target, viewer) {
    return Boolean(target && viewer && (Number(viewer.id) === Number(target.id) || isProfileManager(viewer)));
}

// Administradores (y Fundador por encima de ellos): sancionan usuarios y
// gestionan el catálogo. No heredan los paneles propios del Fundador.
function canAdministerNetwork(viewer) {
    const role = String(viewer?.role || '').toLowerCase();
    return role === 'administrator' || role === 'founder';
}

function recordModeration({ kind, action, targetId, targetName, by, meta = {} }) {
    moderationLog.push({
        id: `mod-${++moderationSeq}`,
        kind,
        action,
        targetId: String(targetId),
        targetName: String(targetName || targetId),
        byId: by ? Number(by.id) : null,
        byUsername: by ? by.username : null,
        at: new Date().toISOString(),
        ...meta
    });
}

// Sanciones granulares por acción. Cada entrada vence sola: al vencer se
// limpia esa clave y el resto de las restricciones no se toca.
const SANCTION_ACTIONS = ['create_post', 'comment', 'reply', 'send_invitation', 'create_group', 'publish_as_group', 'create_project'];

function activeSanction(user, action, now = Date.now()) {
    if (!user || !user.sanctions || typeof user.sanctions !== 'object') {
        return null;
    }
    const entry = user.sanctions[action];
    if (!entry) {
        return null;
    }
    if (entry.until && Date.parse(entry.until) <= now) {
        delete user.sanctions[action];
        return null;
    }
    return entry;
}

function sanctionBlock(res, user, action) {
    if (activeSanction(user, action)) {
        res.status(403).json({ error: 'action_restricted', action });
        return true;
    }
    return false;
}

function userFromBody(body) {
    if (!body || typeof body !== 'object') {
        return null;
    }
    if (typeof body.creator === 'string' && body.creator.trim()) {
        return findUserByUsername(body.creator) || null;
    }
    const id = body.authorId ?? body.userId ?? body.author ?? null;
    if (id !== null && id !== undefined && id !== '') {
        return findUserById(id) || findUserByUsername(String(id)) || null;
    }
    return null;
}

// Estado de suspensión de un grupo del PCN o del catálogo (clave `catalog-<id>`).
function groupSuspensionState(groupKey) {
    if (String(groupKey).startsWith('catalog-')) {
        return catalogGroupSuspensions.get(String(groupKey)) || null;
    }
    const group = findGroup(groupKey);
    if (!group || !group.suspendedBy) {
        return null;
    }
    return { until: group.suspendedUntil || null, byId: group.suspendedBy };
}

function isGroupSuspended(groupKey, now = Date.now()) {
    const state = groupSuspensionState(groupKey);
    if (!state) {
        return false;
    }
    return !state.until || Date.parse(state.until) > now;
}

function identityMatches(value, candidate) {
    if (value == null || candidate == null) {
        return false;
    }
    if (typeof value === 'object') {
        return identityMatches(value.id, candidate)
            || identityMatches(value.publicId, candidate)
            || identityMatches(value.username, candidate);
    }
    if (typeof candidate === 'object') {
        return identityMatches(value, candidate.id)
            || identityMatches(value, candidate.publicId)
            || identityMatches(value, candidate.username);
    }
    return String(value) === String(candidate);
}

function canViewProject(project, target, viewer) {
    if (!project) {
        return false;
    }
    if (project.visibility === 'published' || canManageProfile(target, viewer)) {
        return true;
    }
    if (!viewer) {
        return false;
    }

    const members = [
        ...(Array.isArray(project.testers) ? project.testers : []),
        ...(Array.isArray(project.members) ? project.members : []),
        ...(Array.isArray(project.participants) ? project.participants : [])
    ];
    if (members.some((member) => identityMatches(member, viewer))) {
        return true;
    }

    if (!project.publishAs || project.publishAs === 'self') {
        return false;
    }
    const group = findGroup(project.publishAs);
    return Boolean(group && isGroupMember(group, viewer.id));
}

function visibleProjectsFor(target, viewer) {
    return projects.filter((project) => Number(project.creatorId) === Number(target.id)
        && canViewProject(project, target, viewer));
}

function visibleGroupsFor(target, viewer) {
    const privileged = canManageProfile(target, viewer);
    return groups
        .filter((group) => isGroupMember(group, target.id))
        .filter((group) => privileged
            || group.visibility !== 'private'
            || Boolean(viewer && isGroupMember(group, viewer.id)))
        .map((group) => {
            const mapped = mapGroup(group);
            if (privileged) {
                return mapped;
            }
            const { inviteCode, ...publicGroup } = mapped;
            return publicGroup;
        });
}

function publicFollowEntry(user, viewer) {
    return {
        ...publicUser(user),
        followingByViewer: Boolean(viewer && isFollowingUser(viewer.id, user.id))
    };
}

function creatorName(project) {
    const creator = users.find((user) => user.id === project.creatorId);
    return creator ? creator.displayName : null;
}

function findGroup(id) {
    return groups.find((group) => group.id === id);
}

function isGroupMember(group, userId) {
    return Boolean(group) && (group.ownerId === userId || group.members.includes(userId));
}

function isActiveNetworkUser(user) {
    if (!user || typeof user !== 'object') {
        return false;
    }
    if (user.activated === false || user.active === false || user.isActive === false) {
        return false;
    }
    const status = String(user.status || user.estado || '').toLowerCase();
    if (['suspended', 'suspendido', 'deleted', 'eliminado', 'banned', 'inactive', 'inactivo'].includes(status)) {
        return false;
    }
    return user.deleted !== true && user.isDeleted !== true;
}

function publisherName(project) {
    if (project.publishAs && project.publishAs !== 'self') {
        const group = findGroup(project.publishAs);
        if (group) {
            return group.name;
        }
    }
    return creatorName(project);
}

function mapGroup(group) {
    return {
        id: group.id,
        name: group.name,
        description: group.description || '',
        logo: group.logo || null,
        banner: group.banner || null,
        handle: group.handle,
        inviteCode: group.inviteCode,
        ownerId: group.ownerId,
        owner: publicUser(users.find((user) => user.id === group.ownerId) || {}),
        members: group.members
            .map((id) => users.find((user) => user.id === id))
            .filter(Boolean)
            .map(publicUser),
        memberCount: group.members.length,
        createdAt: group.createdAt,
        suspendedUntil: isGroupSuspended(group.id) ? (group.suspendedUntil || null) : null,
        suspendedBy: isGroupSuspended(group.id) ? (group.suspendedBy || null) : null
    };
}

function mapRequest(request) {
    const group = findGroup(request.groupId);
    const invitedBy = users.find((user) => user.id === request.invitedBy);

    return {
        id: request.id,
        type: request.type,
        status: request.status,
        groupId: request.groupId,
        userId: request.userId,
        groupName: group ? group.name : null,
        invitedBy: invitedBy ? publicUser(invitedBy) : null,
        memberCount: group ? group.members.length : 0,
        createdAt: request.createdAt
    };
}

function slugify(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
}

function uniqueHandle(name) {
    const base = slugify(name) || 'grupo';
    let handle = base;
    let suffix = 2;
    while (groups.some((group) => group.handle === handle)) {
        handle = `${base}-${suffix}`;
        suffix += 1;
    }
    return handle;
}

function generateGroupCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let token = '';
    for (let i = 0; i < 8; i += 1) {
        token += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return `GRP-${token}`;
}

let sequence = 0;

function createId(prefix) {
    sequence += 1;
    return `${prefix}-${Date.now()}-${sequence}`;
}

const socialStore = createSocialStore();
const social = createSocialService({
    findUserById,
    findUserByUsername,
    publicUser,
    isFollowingUser,
    isProfileManager,
    isActiveNetworkUser,
    createId,
    followerCount,
    followerIds,
    followingIds,
    listActiveUsers,
    store: socialStore
});
social.hydrate(socialStore.load());

function socialViewer(req) {
    return social.viewerFrom(req.query);
}

function sendSocialResult(res, result) {
    const status = result?.status || (result?.error ? socialErrorStatus(result.error) : 200);
    if (result?.error) {
        return res.status(status).json({ error: result.error });
    }
    return res.status(status).json(result?.data);
}

const GROUP_NAME_MAX = 50;
const GROUP_DESCRIPTION_MAX = 500;
const GROUP_IMAGE_MAX_LENGTH = 9_000_000;
const GROUP_LOGO_PATTERN = /^data:image\/(?:png|gif);base64,[A-Za-z0-9+/=\r\n]+$/;
const GROUP_BANNER_PATTERN = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/;

function isValidGroupImage(value, kind) {
    if (typeof value !== 'string' || value.length > GROUP_IMAGE_MAX_LENGTH) {
        return false;
    }
    const pattern = kind === 'logo' ? GROUP_LOGO_PATTERN : GROUP_BANNER_PATTERN;
    return pattern.test(value);
}

function normalizeInvitedIds(value) {
    if (value === undefined || value === null) {
        return [];
    }
    if (!Array.isArray(value)) {
        return null;
    }

    const ids = [];
    for (const entry of value) {
        const id = Number(entry);
        if (!Number.isInteger(id) || id <= 0) {
            return null;
        }
        if (!ids.includes(id)) {
            ids.push(id);
        }
    }
    return ids;
}

function pendingInvite(group, userId) {
    return requests.some((entry) =>
        entry.status === 'pending'
        && entry.groupId === group.id
        && entry.userId === userId
    );
}

function registerInvitation(group, sender, userId) {
    const target = users.find((entry) => entry.id === Number(userId));
    if (!target) {
        return { error: 'user_not_found' };
    }
    if (!isActiveNetworkUser(target)) {
        return { error: 'not_activated' };
    }
    if (target.id === sender.id || target.id === group.ownerId) {
        return { error: 'creator_cannot_be_invited' };
    }
    if (isGroupMember(group, target.id)) {
        return { error: 'already_member' };
    }
    if (pendingInvite(group, target.id)) {
        return { error: 'already_invited' };
    }

    const request = {
        id: createId('req'),
        type: 'group_invite',
        groupId: group.id,
        userId: target.id,
        invitedBy: sender.id,
        status: 'pending',
        createdAt: new Date().toISOString()
    };
    requests.push(request);
    return { request };
}

function findProject(id) {
    return projects.find((project) => project.id === id);
}

function generateCode(maxUses, expiresAt = null) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let token = '';
    for (let i = 0; i < 8; i += 1) {
        token += alphabet[Math.floor(Math.random() * alphabet.length)];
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
    if (!Number.isFinite(time)) {
        return { ok: false };
    }
    return { ok: true, expiresAt: new Date(time).toISOString() };
}

function mapProject(project) {
    return {
        id: project.id,
        creatorId: project.creatorId,
        name: project.name,
        description: project.description,
        category: project.category,
        cover: project.cover,
        tags: project.tags,
        version: project.version,
        executablePath: project.executablePath,
        link: project.link,
        downloadMain: project.downloadMain || null,
        downloadUpdate: project.downloadUpdate || null,
        releasedate: project.releasedate || null,
        countdownBadge: Boolean(project.countdownBadge),
        credits: project.credits || '',
        links: Array.isArray(project.links) ? project.links : [],
        requirements: project.requirements || '',
        changelog: project.changelog || '',
        languages: Array.isArray(project.languages)
            ? project.languages
            : (typeof project.languages === 'string' && project.languages ? [project.languages] : []),
        assets: project.assets || {},
        screenshots: normalizeScreenshots(project.screenshots),
        videos: normalizeVideoList(project.videos),
        visibility: project.visibility,
        creatorName: creatorName(project),
        publishAs: project.publishAs || 'self',
        publisherName: publisherName(project),
        testers: project.testers
            .map((id) => users.find((user) => user.id === id))
            .filter(Boolean)
            .map(publicUser),
        codes: project.codes.map((entryCode) => ({
            code: entryCode.code,
            maxUses: entryCode.maxUses,
            used: entryCode.used,
            expiresAt: entryCode.expiresAt || null,
            active: entryCode.active !== false,
            createdAt: entryCode.createdAt || null
        })),
        versions: Array.isArray(project.versions) ? project.versions : [],
        mediaPublications: Array.isArray(project.mediaPublications) ? project.mediaPublications : [],
        dlcs: Array.isArray(project.dlcs) ? project.dlcs : [],
        createdAt: project.createdAt,
        updatedAt: project.updatedAt
    };
}

function touch(project) {
    project.updatedAt = new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Kanban del tab «To-do» de Testing.
// Las secciones y sus tareas viven en el registro del proyecto (DB mock):
// nunca en localStorage ni en el equipo del usuario.
// ---------------------------------------------------------------------------

const KANBAN_COLUMNS = ['pendiente', 'progreso', 'hecho'];
const KANBAN_SECTION_NAME_MAX = 80;
const KANBAN_TASK_TITLE_MAX = 240;
const KANBAN_MAX_SECTIONS = 50;
const KANBAN_MAX_TASKS = 500;

function kanbanFor(project) {
    if (!project.kanban || typeof project.kanban !== 'object') {
        project.kanban = { sections: [] };
    }
    if (!Array.isArray(project.kanban.sections)) {
        project.kanban.sections = [];
    }
    return project.kanban;
}

function findKanbanSection(project, sectionId) {
    return kanbanFor(project).sections.find((section) => section.id === sectionId);
}

function normalizeKanbanSectionName(value) {
    if (typeof value !== 'string') {
        return null;
    }
    const name = value.trim().slice(0, KANBAN_SECTION_NAME_MAX);
    return name || null;
}

function normalizeKanbanTask(entry) {
    if (!entry || typeof entry !== 'object') {
        return null;
    }
    const title = typeof entry.title === 'string' ? entry.title.trim().slice(0, KANBAN_TASK_TITLE_MAX) : '';
    if (!title) {
        return null;
    }
    const id = typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim().slice(0, 80)
        : createId('task');
    return {
        id,
        column: KANBAN_COLUMNS.includes(entry.column) ? entry.column : 'pendiente',
        title
    };
}

function normalizeKanbanTasks(list) {
    if (!Array.isArray(list)) {
        return null;
    }
    const seen = new Set();
    const tasks = [];
    for (const entry of list) {
        const task = normalizeKanbanTask(entry);
        if (!task || seen.has(task.id)) {
            continue;
        }
        seen.add(task.id);
        tasks.push(task);
        if (tasks.length >= KANBAN_MAX_TASKS) {
            break;
        }
    }
    return tasks;
}

function mapKanbanSection(section) {
    return {
        id: section.id,
        name: section.name,
        tasks: section.tasks.map((task) => ({ id: task.id, column: task.column, title: task.title })),
        createdAt: section.createdAt,
        updatedAt: section.updatedAt
    };
}

function mapKanban(project) {
    return {
        sections: kanbanFor(project).sections.map(mapKanbanSection)
    };
}

// ---------------------------------------------------------------------------
// Reportes del tab «Reportes» de Testing.
// Las secciones y los reportes viven en el registro del proyecto: nunca en
// localStorage ni en el equipo del usuario.
// ---------------------------------------------------------------------------

const REPORT_NAME_MAX = 240;
const REPORT_BODY_MAX = 4000;
const REPORT_TESTER_MAX = 80;
const REPORT_SECTION_NAME_MAX = 80;
const REPORT_MAX_SECTIONS = 50;
const REPORT_MAX_ITEMS = 500;
const REPORT_BULK_LIMIT = 500;
const REPORT_BULK_ACTIONS = ['delete', 'move', 'todo'];

// El formulario de alta reutiliza el editor de Comunidad: mismo contenido
// rico, etiquetas y adjuntos, más portada y galería del cuerpo. Los reportes
// son siempre públicos.
const REPORT_FORMATS = new Set(['markdown', 'html']);
const REPORT_SOURCE_MAX = 20_000;
const REPORT_HTML_MAX = 60_000;
const REPORT_TAG_MAX = 32;
const REPORT_MAX_TAGS = 10;
const REPORT_MAX_ATTACHMENTS = 8;
const REPORT_MAX_IMAGES = 8;
const REPORT_IMAGE_NAME_MAX = 120;
const REPORT_IMAGE_DESCRIPTION_MAX = 400;
const REPORT_IMAGE_DATA_MAX = 3_000_000;
const REPORT_ATTACHMENT_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function reportsFor(project) {
    if (!project.reports || typeof project.reports !== 'object') {
        project.reports = { sections: [], items: [] };
    }
    if (!Array.isArray(project.reports.sections)) {
        project.reports.sections = [];
    }
    if (!Array.isArray(project.reports.items)) {
        project.reports.items = [];
    }
    return project.reports;
}

function findReportSection(project, sectionId) {
    return reportsFor(project).sections.find((section) => section.id === sectionId);
}

function findReport(project, reportId) {
    return reportsFor(project).items.find((report) => report.id === reportId);
}

function normalizeReportSectionName(value) {
    if (typeof value !== 'string') {
        return null;
    }
    const name = value.trim().slice(0, REPORT_SECTION_NAME_MAX);
    return name || null;
}

function normalizeReportText(value, maxLength) {
    if (typeof value !== 'string') {
        return '';
    }
    return value.trim().slice(0, maxLength);
}

function normalizeReportIds(value) {
    if (!Array.isArray(value)) {
        return null;
    }
    const seen = new Set();
    const ids = [];
    for (const entry of value) {
        if (typeof entry !== 'string') {
            continue;
        }
        const id = entry.trim();
        if (!id || seen.has(id)) {
            continue;
        }
        seen.add(id);
        ids.push(id);
        if (ids.length >= REPORT_BULK_LIMIT) {
            break;
        }
    }
    return ids;
}

function mapReportSection(section) {
    return {
        id: section.id,
        name: section.name,
        createdAt: section.createdAt,
        updatedAt: section.updatedAt
    };
}

function normalizeReportTags(value) {
    if (value === undefined || value === null) {
        return [];
    }
    if (!Array.isArray(value) || value.length > REPORT_MAX_TAGS) {
        return null;
    }
    const tags = [];
    for (const entry of value) {
        if (typeof entry !== 'string') {
            return null;
        }
        const tag = cleanSocialText(entry.replace(/^#+/, ''), REPORT_TAG_MAX);
        if (!tag || !/^[\p{L}\p{N}_-]+$/u.test(tag)) {
            return null;
        }
        if (!tags.some((current) => current.toLowerCase() === tag.toLowerCase())) {
            tags.push(tag);
        }
    }
    return tags;
}

function normalizeReportMediaUrl(value, maxLength = REPORT_IMAGE_DATA_MAX) {
    if (typeof value !== 'string') {
        return null;
    }
    const url = value.trim();
    if (!url || url.length > maxLength) {
        return null;
    }
    if (/^data:image\/(?:png|jpe?g|webp|gif|svg\+xml)(?:;base64)?,/i.test(url)) {
        return url;
    }
    return safeSocialUrl(url, 'image');
}

function normalizeReportAttachments(value) {
    if (value === undefined || value === null) {
        return [];
    }
    if (!Array.isArray(value) || value.length > REPORT_MAX_ATTACHMENTS) {
        return null;
    }
    const attachments = [];
    for (const entry of value) {
        if (!entry || entry.kind !== 'image' || !REPORT_ATTACHMENT_MIMES.has(entry.mime)) {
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
            id: createId('ratt'),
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

// Imágenes adicionales del cuerpo: cada una lleva su nombre y descripción.
// El id puede venir del cliente para que el token incrustado en el texto
// (report-image://id) apunte a la misma entrada.
function normalizeReportImages(value) {
    if (value === undefined || value === null) {
        return [];
    }
    if (!Array.isArray(value) || value.length > REPORT_MAX_IMAGES) {
        return null;
    }
    const images = [];
    const usedIds = new Set();
    for (const entry of value) {
        if (!entry || typeof entry !== 'object') {
            return null;
        }
        const url = normalizeReportMediaUrl(entry.url, REPORT_IMAGE_DATA_MAX);
        const name = cleanSocialText(entry.name, REPORT_IMAGE_NAME_MAX);
        if (!url || !name) {
            return null;
        }
        const requestedId = typeof entry.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(entry.id)
            ? entry.id
            : null;
        const id = requestedId || createId('rimg');
        if (usedIds.has(id)) {
            return null;
        }
        usedIds.add(id);
        images.push({
            id,
            url,
            name,
            description: cleanSocialText(entry.description, REPORT_IMAGE_DESCRIPTION_MAX) || ''
        });
    }
    return images;
}

function escapeReportAttribute(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function reportImageFigure(image) {
    const name = escapeReportAttribute(image.name || 'Imagen');
    const description = image.description ? escapeReportAttribute(image.description) : '';
    const caption = description
        ? `<figcaption><strong>${name}</strong> ${description}</figcaption>`
        : `<figcaption><strong>${name}</strong></figcaption>`;
    return `<figure><img src="${escapeReportAttribute(image.url)}" alt="${name}">${caption}</figure>`;
}

// Un token ocupa una línea entera en Markdown o queda suelto dentro de un
// párrafo en HTML. Se expande después de sanitizar: el saneador común rechaza
// `data:` en src y la figura se arma en el servidor con valores escapados.
const REPORT_IMAGE_TOKEN = /<p>\s*report-image:\/\/([A-Za-z0-9_-]{1,64})\s*<\/p>|report-image:\/\/([A-Za-z0-9_-]{1,64})/g;

// En modo Visual el editor inserta `<img src="report-image://id">` y el
// saneador descarta ese esquema por no ser http(s). Antes de sanitizar, el
// token se sube a texto plano para conservar la posición exacta de la imagen
// y expandirlo después a la figura final con nombre y descripción.
const REPORT_IMAGE_TOKEN_ATTR = /\bsrc\s*=\s*["']report-image:\/\/([A-Za-z0-9_-]{1,64})["']/i;

function liftReportImageTokens(html) {
    return String(html || '').replace(/<img\b[^>]*>/gi, (tag) => {
        const match = REPORT_IMAGE_TOKEN_ATTR.exec(tag);
        return match ? `<p>report-image://${match[1]}</p>` : tag;
    });
}

function expandReportImageTokens(html, images) {
    const list = Array.isArray(images) ? images : [];
    if (!html || list.length === 0) {
        return html;
    }
    const byId = new Map(list.map((image) => [image.id, image]));
    return html.replace(REPORT_IMAGE_TOKEN, (match, blockId, inlineId) => {
        const image = byId.get(blockId || inlineId);
        return image ? reportImageFigure(image) : '';
    });
}

function renderReportHtml(source, format, images = []) {
    try {
        const rendered = format === 'markdown'
            ? marked.parse(source, { gfm: true, breaks: true })
            : source;
        // El texto saneado no puede pasar de REPORT_HTML_MAX; los tokens se
        // expanden después porque sus imágenes pueden ser data URLs de hasta
        // 3 MB y el saneador común rechaza ese esquema.
        const sanitized = sanitizeSocialHtml(liftReportImageTokens(rendered));
        if (sanitized.length > REPORT_HTML_MAX) {
            return null;
        }
        return expandReportImageTokens(sanitized, images);
    } catch {
        return null;
    }
}

function resolveReportAuthor(project, body) {
    const rawId = Number(body?.authorId);
    let author = Number.isInteger(rawId) && rawId > 0
        ? users.find((user) => user.id === rawId)
        : null;
    if (!author && typeof body?.author === 'string') {
        const username = body.author.trim();
        author = users.find((user) => user.username === username) || null;
    }
    if (!author) {
        return { error: 'unknown_author' };
    }
    const isCreator = Number(project.creatorId) === Number(author.id);
    const isTester = Array.isArray(project.testers)
        && project.testers.some((id) => Number(id) === Number(author.id));
    if (!isCreator && !isTester) {
        return { error: 'forbidden' };
    }
    return { author };
}

function mapReport(report) {
    return {
        id: report.id,
        name: report.name,
        body: report.body || '',
        source: report.source || '',
        html: report.html || '',
        format: report.format || null,
        visibility: report.visibility || 'public',
        tags: Array.isArray(report.tags) ? report.tags : [],
        attachments: Array.isArray(report.attachments) ? report.attachments : [],
        images: Array.isArray(report.images) ? report.images : [],
        tester: report.tester || '',
        authorId: report.authorId ?? null,
        image: report.image || null,
        sectionId: report.sectionId || null,
        createdAt: report.createdAt,
        updatedAt: report.updatedAt
    };
}

function mapReports(project) {
    const reports = reportsFor(project);
    return {
        sections: reports.sections.map(mapReportSection),
        reports: reports.items
            .slice()
            .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
            .map(mapReport)
    };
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

function normalizeLanguages(list) {
    if (!Array.isArray(list)) {
        return [];
    }
    const seen = new Set();
    const result = [];
    list.forEach((entry) => {
        if (typeof entry !== 'string') {
            return;
        }
        const value = entry.trim();
        const key = value.toLowerCase();
        if (!value || seen.has(key)) {
            return;
        }
        seen.add(key);
        result.push(value);
    });
    return result;
}

function normalizeScreenshots(list) {
    if (!Array.isArray(list)) {
        return [];
    }
    return list
        .map((entry) => {
            if (typeof entry === 'string') {
                return { src: entry, name: '', description: '' };
            }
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
    if (!Array.isArray(list)) {
        return [];
    }
    return list
        .map((entry) => (typeof entry === 'string' ? entry.trim() : String(entry?.url || '').trim()))
        .filter(Boolean);
}

// POST /api/auth/login — mock: usuario + contraseña en claro en memoria
router.post('/auth/login', (req, res) => {
    const { username, password } = req.body || {};

    if (typeof username !== 'string' || typeof password !== 'string') {
        return res.status(400).json({ error: 'missing_fields' });
    }

    const user = users.find(
        (entry) => entry.username === username.trim() && entry.password === password
    );

    if (!user) {
        return res.status(401).json({ error: 'invalid' });
    }

    res.json({ user: publicUser(user) });
});

// GET /api/users — usuarios (para asignar testers en F2)
router.get('/users', (req, res) => {
    res.json(users.map(publicUser));
});

// GET /api/users/:userId/profile — identidad pública, contadores y estado del visitante
router.get('/users/:userId/profile', (req, res) => {
    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }

    const viewer = viewerFromQuery(req.query);
    const privileged = canManageProfile(target, viewer);
    const privacy = profilePrivacy(target);
    res.json({
        profile: visibleProfile(target, viewer),
        stats: {
            followers: privileged || privacy.showFollowers ? followerCount(target.id) : null,
            following: followingCount(target.id),
            mods: visibleProjectsFor(target, viewer).length,
            groups: visibleGroupsFor(target, viewer).length,
            comments: privileged || privacy.allowComments ? commentsFor(target.id).length : 0
        },
        viewer: {
            following: Boolean(viewer && isFollowingUser(viewer.id, target.id))
        }
    });
});

// GET /api/users/:userId/followers — seguidores del usuario, más recientes primero
router.get('/users/:userId/followers', (req, res) => {
    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }

    const viewer = viewerFromQuery(req.query);
    if (!canManageProfile(target, viewer) && !profilePrivacy(target).showFollowers) {
        return res.status(403).json({ error: 'forbidden' });
    }

    const followers = follows
        .filter((entry) => Number(entry.followedId) === Number(target.id))
        .sort((a, b) => createdTime(b) - createdTime(a))
        .map((entry) => findUserById(entry.followerId))
        .filter(Boolean)
        .map((user) => publicFollowEntry(user, viewer));

    res.json(followers);
});

// GET /api/users/:userId/following — usuarios seguidos, más recientes primero
router.get('/users/:userId/following', (req, res) => {
    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }

    const viewer = viewerFromQuery(req.query);
    const following = follows
        .filter((entry) => Number(entry.followerId) === Number(target.id))
        .sort((a, b) => createdTime(b) - createdTime(a))
        .map((entry) => findUserById(entry.followedId))
        .filter(Boolean)
        .map((user) => publicFollowEntry(user, viewer));

    res.json(following);
});

// POST /api/users/:userId/follow — seguir a un usuario activo
router.post('/users/:userId/follow', (req, res) => {
    const { creator } = req.body || {};
    if (typeof creator !== 'string' || !creator.trim()) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }

    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }
    if (Number(viewer.id) === Number(target.id)) {
        return res.status(400).json({ error: 'cannot_follow_self' });
    }
    if (!isActiveNetworkUser(viewer) || !isActiveNetworkUser(target)) {
        return res.status(400).json({ error: 'not_activated' });
    }
    if (isFollowingUser(viewer.id, target.id)) {
        return res.status(400).json({ error: 'already_following' });
    }

    follows.push({
        followerId: viewer.id,
        followedId: target.id,
        createdAt: new Date().toISOString()
    });
    social.notifyFollow(target.id, viewer);
    res.json({ following: true, followers: followerCount(target.id) });
});

// DELETE /api/users/:userId/follow — dejar de seguir
router.delete('/users/:userId/follow', (req, res) => {
    const { creator } = req.body || {};
    if (typeof creator !== 'string' || !creator.trim()) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }

    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }

    const index = follows.findIndex((entry) =>
        Number(entry.followerId) === Number(viewer.id) && Number(entry.followedId) === Number(target.id));
    if (index === -1) {
        return res.status(404).json({ error: 'not_following' });
    }

    follows.splice(index, 1);
    res.json({ following: false, followers: followerCount(target.id) });
});

// GET /api/users/:userId/comments — comentarios públicos del perfil
router.get('/users/:userId/comments', (req, res) => {
    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }

    const viewer = viewerFromQuery(req.query);
    const privileged = canManageProfile(target, viewer);
    const enabled = privileged || profilePrivacy(target).allowComments;
    res.json({
        enabled,
        comments: enabled ? commentsFor(target.id).map(mapComment) : []
    });
});

// POST /api/users/:userId/comments — comentar un perfil activo
router.post('/users/:userId/comments', (req, res) => {
    const { creator, body } = req.body || {};
    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }

    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }
    if (!canManageProfile(target, viewer) && !profilePrivacy(target).allowComments) {
        return res.status(403).json({ error: 'comments_disabled' });
    }
    if (!isActiveNetworkUser(viewer) || !isActiveNetworkUser(target)) {
        return res.status(400).json({ error: 'not_activated' });
    }
    if (sanctionBlock(res, viewer, 'comment')) {
        return;
    }

    const text = cleanProfileText(body, PROFILE_COMMENT_MAX);
    if (!text) {
        return res.status(400).json({ error: 'invalid_comment' });
    }

    const comment = {
        id: createId('cmt'),
        targetUserId: target.id,
        authorId: viewer.id,
        body: text,
        createdAt: new Date().toISOString()
    };
    comments.push(comment);
    res.status(201).json({ comment: mapComment(comment), count: commentsFor(target.id).length });
});

// DELETE /api/users/:userId/comments — borrar comentario propio o del perfil
router.delete('/users/:userId/comments', (req, res) => {
    const { creator, commentId } = req.body || {};
    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }

    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }

    const index = comments.findIndex((comment) =>
        comment.id === commentId && Number(comment.targetUserId) === Number(target.id));
    if (index === -1) {
        return res.status(404).json({ error: 'comment_not_found' });
    }
    const comment = comments[index];
    if (Number(viewer.id) !== Number(comment.authorId) && !canManageProfile(target, viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }

    comments.splice(index, 1);
    res.json({ deleted: true, count: commentsFor(target.id).length });
});

// PATCH /api/users/:userId/profile — editar identidad y privacidad del propio perfil
router.patch('/users/:userId/profile', (req, res) => {
    const { creator, displayName, avatar, banner, bio, privacy } = req.body || {};
    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }

    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }
    if (!canManageProfile(target, viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }

    if (typeof bio === 'string' && bio.trim() && bio.length > PROFILE_BIO_MAX) {
        return res.status(400).json({ error: 'invalid_bio' });
    }
    if (displayName !== undefined) {
        if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > PROFILE_NAME_MAX) {
            return res.status(400).json({ error: 'invalid_display_name' });
        }
    }
    if (avatar !== undefined && avatar !== null && avatar !== '' && !isValidProfileImage(avatar, 'avatar')) {
        return res.status(400).json({ error: 'invalid_avatar' });
    }
    if (banner !== undefined && banner !== null && banner !== '' && !isValidProfileImage(banner, 'banner')) {
        return res.status(400).json({ error: 'invalid_banner' });
    }

    const nextPrivacy = privacy && typeof privacy === 'object' ? privacy : {};
    for (const key of ['showBio', 'showFollowers', 'allowComments']) {
        if (nextPrivacy[key] !== undefined && typeof nextPrivacy[key] !== 'boolean') {
            return res.status(400).json({ error: 'invalid_privacy' });
        }
    }

    if (typeof displayName === 'string') {
        const nextName = cleanProfileText(displayName, PROFILE_NAME_MAX);
        if (!nextName) {
            return res.status(400).json({ error: 'invalid_display_name' });
        }
        target.displayName = nextName;
        target.alias = nextName;
    }
    if (typeof bio === 'string') {
        target.bio = bio.trim() ? bio.slice(0, PROFILE_BIO_MAX) : null;
    }
    if (avatar !== undefined) {
        target.avatar = avatar || null;
    }
    if (banner !== undefined) {
        target.banner = banner || null;
    }
    for (const key of ['showBio', 'showFollowers', 'allowComments']) {
        if (nextPrivacy[key] !== undefined) {
            target[key] = nextPrivacy[key];
        }
    }

    res.json({ profile: publicUser(target) });
});

// PATCH /api/users/:userId/password — cambiar la contraseña de la cuenta.
// Es configuración de cuenta, no identidad pública: vive fuera del perfil.
router.patch('/users/:userId/password', (req, res) => {
    const { creator, currentPassword, newPassword } = req.body || {};
    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }

    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }
    if (!canManageProfile(target, viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }
    if (typeof currentPassword !== 'string' || currentPassword !== target.password) {
        return res.status(400).json({ error: 'invalid_current_password' });
    }
    if (typeof newPassword !== 'string' || newPassword.length < 6) {
        return res.status(400).json({ error: 'invalid_new_password' });
    }

    target.password = newPassword;
    res.json({ ok: true });
});

// PATCH /api/users/:userId/status — sanción de cuenta (Administrador/Fundador):
// suspender o rehabilitar. No se puede sancionar a uno mismo.
router.patch('/users/:userId/status', (req, res) => {
    const { creator, status } = req.body || {};
    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }
    if (!canAdministerNetwork(viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }

    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }
    if (Number(viewer.id) === Number(target.id)) {
        return res.status(400).json({ error: 'cannot_sanction_self' });
    }
    const nextStatus = String(status || '').toLowerCase();
    if (!PROFILE_STATUSES.has(nextStatus)) {
        return res.status(400).json({ error: 'invalid_status' });
    }

    target.status = nextStatus;
    target.activated = nextStatus === 'active';
    recordModeration({
        kind: 'user',
        action: nextStatus === 'suspended' ? 'ban' : 'unban',
        targetId: target.id,
        targetName: target.displayName || target.username,
        by: viewer
    });
    res.json({ profile: publicUser(target), users: users.map(publicUser) });
});

// DELETE /api/creator/store-mods/:id?creator=usuario — retirar un mod del
// catálogo de la Store (Administrador/Fundador).
router.delete('/creator/store-mods/:id', (req, res) => {
    const viewer = findUserByUsername(req.query.creator || (req.body || {}).creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }
    if (!canAdministerNetwork(viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }

    const index = catalogMods.findIndex((entry) => String(entry.m_id) === String(req.params.id));
    if (index === -1) {
        return res.status(404).json({ error: 'mod_not_found' });
    }

    const [removed] = catalogMods.splice(index, 1);
    recordModeration({
        kind: 'mod',
        action: 'delete',
        targetId: removed.m_id,
        targetName: removed.m_name || String(removed.m_id),
        by: viewer
    });
    res.json({ removed: removed.m_id });
});

// PATCH /api/creator/store-mods/:id/visibility — ocultar/mostrar un mod en la
// Store sin eliminarlo (Administrador/Fundador). Mientras esté oculto por
// moderación, sólo la administración puede volver a mostrarlo.
router.patch('/creator/store-mods/:id/visibility', (req, res) => {
    const viewer = findUserByUsername((req.body || {}).creator || req.query.creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }
    if (!canAdministerNetwork(viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }

    const mod = catalogMods.find((entry) => String(entry.m_id) === String(req.params.id));
    if (!mod) {
        return res.status(404).json({ error: 'mod_not_found' });
    }

    const hidden = Boolean((req.body || {}).hidden);
    mod.adminHidden = hidden;
    mod.adminHiddenBy = hidden ? viewer.id : null;
    recordModeration({
        kind: 'mod',
        action: hidden ? 'hide' : 'unhide',
        targetId: mod.m_id,
        targetName: mod.m_name || String(mod.m_id),
        by: viewer
    });
    res.json({ mod: { id: mod.m_id, adminHidden: mod.adminHidden } });
});

// PATCH /api/users/:id/sanctions — restricciones granulares por acción (con
// vencimiento independiente por acción). Aplicar una no toca las demás.
router.patch('/users/:userId/sanctions', (req, res) => {
    const { creator, sanctions } = req.body || {};
    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }
    if (!canAdministerNetwork(viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }

    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }
    if (!sanctions || typeof sanctions !== 'object' || Array.isArray(sanctions)) {
        return res.status(400).json({ error: 'invalid_sanctions' });
    }

    if (!target.sanctions || typeof target.sanctions !== 'object') {
        target.sanctions = {};
    }
    for (const action of SANCTION_ACTIONS) {
        if (!(action in sanctions)) {
            continue;
        }
        const value = sanctions[action];
        if (value === null) {
            delete target.sanctions[action];
            continue;
        }
        const until = value && typeof value === 'object' ? (value.until ?? null) : null;
        if (until !== null && !Number.isFinite(Date.parse(until))) {
            return res.status(400).json({ error: 'invalid_sanction_duration' });
        }
        target.sanctions[action] = {
            until: until ? new Date(until).toISOString() : null,
            by: viewer.id,
            byUsername: viewer.username,
            at: new Date().toISOString()
        };
    }

    res.json({ sanctions: target.sanctions });
});

// GET /api/creator/groups/:id/suspension?creator=usuario — estado actual de
// la suspensión de un grupo (sólo administración).
router.get('/creator/groups/:id/suspension', (req, res) => {
    const viewer = findUserByUsername(req.query.creator);
    if (!viewer || !canAdministerNetwork(viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }
    const state = groupSuspensionState(String(req.params.id));
    res.json({
        suspended: isGroupSuspended(String(req.params.id)),
        until: state ? state.until : null
    });
});

// PATCH /api/creator/groups/:id/suspension — suspender/levantar un grupo
// (del PCN o del catálogo) con duración opcional. Permanente si until es null
// y suspended es true.
router.patch('/creator/groups/:id/suspension', (req, res) => {
    const { creator, suspended, until } = req.body || {};
    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }
    if (!canAdministerNetwork(viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }

    const groupKey = String(req.params.id);
    const isCatalog = groupKey.startsWith('catalog-');
    const group = isCatalog ? null : findGroup(groupKey);
    let targetName = group ? group.name : null;
    if (isCatalog) {
        const catalogId = Number(groupKey.slice('catalog-'.length));
        targetName = (req.body || {}).name || `Grupo ${catalogId}`;
    }
    if (!isCatalog && !group) {
        return res.status(404).json({ error: 'group_not_found' });
    }

    if (until !== null && until !== undefined && !Number.isFinite(Date.parse(until))) {
        return res.status(400).json({ error: 'invalid_sanction_duration' });
    }

    if (suspended) {
        const state = {
            until: until ? new Date(until).toISOString() : null,
            byId: viewer.id,
            byUsername: viewer.username,
            at: new Date().toISOString()
        };
        if (isCatalog) {
            catalogGroupSuspensions.set(groupKey, state);
        } else {
            group.suspendedUntil = state.until;
            group.suspendedBy = viewer.id;
        }
        recordModeration({
            kind: 'group',
            action: 'suspend',
            targetId: groupKey,
            targetName,
            by: viewer,
            meta: { until: state.until }
        });
    } else {
        if (isCatalog) {
            catalogGroupSuspensions.delete(groupKey);
        } else {
            group.suspendedUntil = null;
            group.suspendedBy = null;
        }
        recordModeration({
            kind: 'group',
            action: 'unsuspend',
            targetId: groupKey,
            targetName,
            by: viewer
        });
    }

    res.json({
        groupId: groupKey,
        suspended: isGroupSuspended(groupKey),
        until: groupSuspensionState(groupKey)?.until || null
    });
});

// Deriva las entradas vigentes de un administrador para un tipo de elemento:
// manda la última acción registrada sobre cada objetivo por ese admin.
function deriveModerationEntries(profileUserId, kind) {
    const latestByTarget = new Map();
    for (const entry of moderationLog) {
        if (Number(entry.byId) !== Number(profileUserId) || entry.kind !== kind) {
            continue;
        }
        latestByTarget.set(String(entry.targetId), entry);
    }

    const now = Date.now();
    const entries = [];
    for (const entry of latestByTarget.values()) {
        if (kind === 'user') {
            if (entry.action !== 'ban') {
                continue;
            }
            const user = findUserById(entry.targetId);
            if (!user || String(user.status || '').toLowerCase() !== 'suspended') {
                continue;
            }
            entries.push({ ...entry, state: 'banned', detail: `@${user.username}` });
        } else if (kind === 'mod') {
            if (entry.action === 'hide') {
                const mod = catalogMods.find((candidate) => String(candidate.m_id) === String(entry.targetId));
                if (!mod || !mod.adminHidden) {
                    continue;
                }
                entries.push({ ...entry, state: 'hidden', detail: 'Oculto de la Store' });
            } else if (entry.action === 'delete') {
                entries.push({ ...entry, state: 'deleted', detail: 'Eliminado de la Store' });
            }
        } else if (kind === 'group') {
            if (entry.action !== 'suspend') {
                continue;
            }
            if (!isGroupSuspended(entry.targetId, now)) {
                continue;
            }
            const state = groupSuspensionState(entry.targetId);
            entries.push({
                ...entry,
                state: state && state.until ? 'suspended' : 'suspended-permanent',
                until: state ? state.until : null,
                detail: state && state.until ? `Suspendido hasta ${state.until}` : 'Suspensión permanente'
            });
        }
    }
    return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

// GET /api/creator/moderated-mods — mods baneados/ocultados por cualquier
// administrador (vista general de la Store, sólo administración).
router.get('/creator/moderated-mods', (req, res) => {
    const viewer = findUserByUsername(req.query.creator);
    if (!viewer || !canAdministerNetwork(viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }

    const query = String(req.query.q || '').trim().toLowerCase();
    const latestByTarget = new Map();
    for (const entry of moderationLog) {
        if (entry.kind !== 'mod') {
            continue;
        }
        latestByTarget.set(String(entry.targetId), entry);
    }

    const entries = [];
    for (const entry of latestByTarget.values()) {
        if (entry.action === 'hide') {
            const mod = catalogMods.find((candidate) => String(candidate.m_id) === String(entry.targetId));
            if (!mod || !mod.adminHidden) {
                continue;
            }
            if (query && !entry.targetName.toLowerCase().includes(query)) {
                continue;
            }
            entries.push({ ...entry, state: 'hidden', detail: 'Oculto de la Store' });
        } else if (entry.action === 'delete') {
            if (query && !entry.targetName.toLowerCase().includes(query)) {
                continue;
            }
            entries.push({ ...entry, state: 'deleted', detail: 'Eliminado de la Store' });
        }
    }

    entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    res.json({ entries, counts: { mod: entries.length } });
});

// GET /api/users/:id/moderation — elementos que ese administrador sancionó
// (sólo visible para administración/fundadores).
router.get('/users/:userId/moderation', (req, res) => {
    const viewer = viewerFromQuery(req.query);
    if (!viewer || !canAdministerNetwork(viewer)) {
        return res.status(403).json({ error: 'forbidden' });
    }

    const profileUser = findUserById(req.params.userId);
    if (!profileUser) {
        return res.status(404).json({ error: 'user_not_found' });
    }

    const kind = String(req.query.kind || 'all');
    const query = String(req.query.q || '').trim().toLowerCase();
    const matches = (entry) => !query || entry.targetName.toLowerCase().includes(query);
    const counts = {};
    for (const candidate of ['user', 'mod', 'group']) {
        counts[candidate] = deriveModerationEntries(profileUser.id, candidate).filter(matches).length;
    }

    const entries = ['user', 'mod', 'group'].includes(kind)
        ? deriveModerationEntries(profileUser.id, kind).filter(matches)
        : [];
    res.json({ counts, entries });
});

// PATCH /api/users/:userId/role — ascender/descender administradores.
// Sólo el Fundador promueve; los administradores no pueden ascender a nadie.
router.patch('/users/:userId/role', (req, res) => {
    const { creator, role } = req.body || {};
    const viewer = findUserByUsername(creator);
    if (!viewer) {
        return res.status(401).json({ error: 'unknown_creator' });
    }
    if (String(viewer.role || '').toLowerCase() !== 'founder') {
        return res.status(403).json({ error: 'forbidden' });
    }

    const target = findUserById(req.params.userId);
    if (!target) {
        return res.status(404).json({ error: 'user_not_found' });
    }
    if (Number(viewer.id) === Number(target.id)) {
        return res.status(400).json({ error: 'cannot_change_own_role' });
    }
    const nextRole = String(role || '').toLowerCase();
    if (nextRole !== 'administrator' && nextRole !== 'member') {
        return res.status(400).json({ error: 'invalid_role' });
    }

    target.role = nextRole;
    res.json({ profile: publicUser(target), users: users.map(publicUser) });
});

// GET /api/languages — lista curada de idiomas para el form
router.get('/languages', (req, res) => {
    res.json([...LANGUAGES].sort((a, b) => a.localeCompare(b, 'es')));
});

// POST /api/codes/redeem — valida un código de activación y devuelve el proyecto
router.post('/codes/redeem', (req, res) => {
    const { code } = req.body || {};

    if (typeof code !== 'string' || !code.trim()) {
        return res.status(400).json({ error: 'missing_code' });
    }

    const normalized = code.trim().toUpperCase();
    const project = projects.find((entry) =>
        entry.codes.some((entryCode) => entryCode.code === normalized)
    );

    if (!project) {
        return res.status(404).json({ error: 'invalid' });
    }

    const projectCode = project.codes.find((entryCode) => entryCode.code === normalized);

    if (!projectCode.active) {
        return res.status(400).json({ error: 'inactive' });
    }

    if (projectCode.expiresAt && new Date(projectCode.expiresAt).getTime() < Date.now()) {
        return res.status(400).json({ error: 'expired' });
    }

    if (projectCode.used >= projectCode.maxUses) {
        return res.status(400).json({ error: 'limit' });
    }

    projectCode.used += 1;
    touch(project);

    res.json({
        project: {
            id: project.id,
            name: project.name,
            description: project.description,
            category: project.category,
            cover: project.cover,
            tags: project.tags,
            version: project.version,
            executablePath: project.executablePath,
            link: project.link,
            creatorName: creatorName(project),
            visibility: project.visibility
        },
        remainingUses: Math.max(0, projectCode.maxUses - projectCode.used)
    });
});

// GET /api/creator/projects — proyectos (opcional ?creator=username o ?tester=username)
// ?tester= devuelve las sesiones de testeo donde el usuario fue agregado.
router.get('/creator/projects', (req, res) => {
    const { creator, tester, viewer: viewerName } = req.query;
    const target = creator ? findUserByUsername(creator) : null;
    if (creator && !target) {
        return res.json([]);
    }
    const testerUser = tester ? findUserByUsername(tester) : null;
    if (tester && !testerUser) {
        return res.json([]);
    }

    const viewer = findUserByUsername(viewerName) || testerUser || null;
    const list = testerUser
        ? projects.filter((project) => Array.isArray(project.testers)
            && project.testers.some((id) => Number(id) === Number(testerUser.id)))
        : target
            ? projects.filter((project) => project.creatorId === target.id)
            : projects;

    res.json(list
        .filter((project) => canViewProject(project, findUserById(project.creatorId), viewer))
        .map(mapProject));
});

// POST /api/creator/projects — crear proyecto (opcionalmente con código inicial)
router.post('/creator/projects', (req, res) => {
    const body = req.body || {};
    const { creator } = body;

    if (typeof creator !== 'string' || typeof body.name !== 'string' || !body.name.trim()) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    const user = users.find((entry) => entry.username === creator.trim());
    if (!user) {
        return res.status(401).json({ error: 'unknown_creator' });
    }
    if (sanctionBlock(res, user, 'create_project')) {
        return;
    }

    const now = new Date().toISOString();
    const project = {
        id: `prj-${Date.now()}`,
        creatorId: user.id,
        name: body.name.trim(),
        description: typeof body.description === 'string' ? body.description : '',
        category: body.category || 'Otro',
        cover: body.cover || null,
        tags: Array.isArray(body.tags) ? body.tags : [],
        version: typeof body.version === 'string' && body.version.trim() ? body.version.trim() : '0.1.0',
        executablePath: body.executablePath || null,
        link: null,
        downloadMain: typeof body.downloadMain === 'string' && body.downloadMain.trim() ? body.downloadMain.trim() : null,
        downloadUpdate: typeof body.downloadUpdate === 'string' && body.downloadUpdate.trim() ? body.downloadUpdate.trim() : null,
        releasedate: typeof body.releasedate === 'string' ? body.releasedate : null,
        countdownBadge: Boolean(body.countdownBadge),
        credits: typeof body.credits === 'string' ? body.credits : '',
        links: Array.isArray(body.links) ? body.links.filter((entry) => typeof entry === 'string') : [],
        requirements: typeof body.requirements === 'string' ? body.requirements : '',
        changelog: typeof body.changelog === 'string' ? body.changelog : '',
        languages: normalizeLanguages(body.languages),
        assets: normalizeAssets(body.assets),
        screenshots: normalizeScreenshots(body.screenshots),
        videos: normalizeVideoList(body.videos),
        visibility: 'hidden', // los proyectos siempre nacen ocultos
        publishAs: 'self',
        testers: [],
        codes: [],
        kanban: { sections: [] },
        reports: { sections: [], items: [] },
        versions: [],
        mediaPublications: [],
        dlcs: normalizeProjectDlcs(body.dlcs),
        createdAt: now,
        updatedAt: now
    };

    const maxUses = Number(body.generateCodeMaxUses);
    if (Number.isFinite(maxUses) && maxUses >= 1) {
        project.codes.push(generateCode(Math.floor(maxUses)));
    }

    if (body.publishAs !== undefined && body.publishAs !== null) {
        if (body.publishAs !== 'self') {
            const group = findGroup(body.publishAs);
            if (!group || !isGroupMember(group, user.id)) {
                return res.status(400).json({ error: 'invalid_publish_as' });
            }
            if (isGroupSuspended(group.id) || sanctionBlock(res, user, 'publish_as_group')) {
                if (isGroupSuspended(group.id)) {
                    return res.status(403).json({ error: 'group_suspended' });
                }
                return;
            }
            project.publishAs = group.id;
        }
    }

    projects.push(project);
    // DLCs cargados en Nuevo Mod con mod destino: se registran en el catálogo.
    (project.dlcs || []).forEach((dlc) => {
        if (dlc.modId) {
            const registered = addDlc(dlc.modId, { ...dlc, origin: 'initial' });
            dlc.id = registered.id;
        }
    });
    res.status(201).json({ project: mapProject(project) });
});

// PATCH /api/creator/projects/:id — actualizar metadatos
router.patch('/creator/projects/:id', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const body = req.body || {};

    if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    ['name', 'description', 'category', 'cover', 'version', 'executablePath', 'releasedate', 'credits', 'requirements', 'changelog', 'languages', 'downloadMain', 'downloadUpdate'].forEach((field) => {
        if (body[field] !== undefined) {
            project[field] = body[field];
        }
    });

    if (body.countdownBadge !== undefined) {
        project.countdownBadge = Boolean(body.countdownBadge);
    }
    if (Array.isArray(body.tags)) {
        project.tags = body.tags;
    }
    if (Array.isArray(body.links)) {
        project.links = body.links.filter((entry) => typeof entry === 'string');
    }
    if (Array.isArray(body.languages)) {
        project.languages = normalizeLanguages(body.languages);
    }
    if (body.screenshots !== undefined) {
        project.screenshots = normalizeScreenshots(body.screenshots);
    }
    if (body.videos !== undefined) {
        project.videos = normalizeVideoList(body.videos);
    }
    if (body.dlcs !== undefined) {
        project.dlcs = normalizeProjectDlcs(body.dlcs);
    }
    if (body.assets !== undefined) {
        project.assets = normalizeAssets(body.assets);
    }
    if (body.publishAs !== undefined && body.publishAs !== null) {
        if (body.publishAs === 'self') {
            project.publishAs = 'self';
        } else {
            const group = findGroup(body.publishAs);
            if (!group || !isGroupMember(group, project.creatorId)) {
                return res.status(400).json({ error: 'invalid_publish_as' });
            }
            if (isGroupSuspended(group.id)) {
                return res.status(403).json({ error: 'group_suspended' });
            }
            project.publishAs = group.id;
        }
    }
    if (typeof project.name === 'string') {
        project.name = project.name.trim();
    }

    touch(project);
    res.json({ project: mapProject(project) });
});

// POST /api/creator/projects/:id/versions — crear una versión. Se rechaza el
// duplicado por nombre o por número; el estado se deriva de releaseAt.
router.post('/creator/projects/:id/versions', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const body = req.body || {};
    const version = typeof body.version === 'string' ? body.version.trim() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';

    if (!version && !name) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    if (!Array.isArray(project.versions)) {
        project.versions = [];
    }

    const duplicated = project.versions.some((entry) => (
        (name && String(entry.name || '').toLowerCase() === name.toLowerCase())
        || (version && String(entry.version || '').toLowerCase() === version.toLowerCase())
    ));
    if (duplicated) {
        return res.status(400).json({ error: 'duplicate_version' });
    }

    const entry = {
        id: `ver-${Date.now()}`,
        version,
        name,
        changelog: typeof body.changelog === 'string' ? body.changelog : '',
        releaseAt: typeof body.releaseAt === 'string' ? body.releaseAt : '',
        showCountdown: body.showCountdown !== false,
        createdAt: new Date().toISOString()
    };

    project.versions.push(entry);
    touch(project);
    res.status(201).json({ version: entry, versions: project.versions });
});

// PATCH /api/creator/projects/:id/versions/:versionId — editable sólo si es
// la más reciente o si está programada (todavía no salió). El resto es
// historial bloqueado.
router.patch('/creator/projects/:id/versions/:versionId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const versions = Array.isArray(project.versions) ? project.versions : [];
    const latest = versions[versions.length - 1];
    const target = versions.find((entry) => String(entry.id) === String(req.params.versionId));

    if (!target) {
        return res.status(404).json({ error: 'version_not_found' });
    }
    const targetRelease = Date.parse(target.releaseAt || '');
    const isScheduled = Number.isFinite(targetRelease) && targetRelease > Date.now();
    if (!latest || (String(latest.id) !== String(target.id) && !isScheduled)) {
        return res.status(409).json({ error: 'version_locked' });
    }

    const body = req.body || {};
    const nextVersion = typeof body.version === 'string' ? body.version.trim() : target.version;
    const nextName = typeof body.name === 'string' ? body.name.trim() : target.name;

    const duplicated = versions.some((entry) => (
        String(entry.id) !== String(target.id)
        && ((nextName && String(entry.name || '').toLowerCase() === nextName.toLowerCase())
            || (nextVersion && String(entry.version || '').toLowerCase() === nextVersion.toLowerCase()))
    ));
    if (duplicated) {
        return res.status(400).json({ error: 'duplicate_version' });
    }

    target.version = nextVersion;
    target.name = nextName;
    if (typeof body.changelog === 'string') {
        target.changelog = body.changelog;
    }
    if (typeof body.releaseAt === 'string') {
        target.releaseAt = body.releaseAt;
    }
    if (body.showCountdown !== undefined) {
        target.showCountdown = Boolean(body.showCountdown);
    }

    touch(project);
    res.json({ version: target, versions: project.versions });
});

// DELETE /api/creator/projects/:id/versions/:versionId — misma regla que la
// edición: sólo la más reciente o una programada.
router.delete('/creator/projects/:id/versions/:versionId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const versions = Array.isArray(project.versions) ? project.versions : [];
    const latest = versions[versions.length - 1];
    const target = versions.find((entry) => String(entry.id) === String(req.params.versionId));
    if (!target) {
        return res.status(404).json({ error: 'version_not_found' });
    }
    const targetRelease = Date.parse(target.releaseAt || '');
    const isScheduled = Number.isFinite(targetRelease) && targetRelease > Date.now();
    if (!latest || (String(latest.id) !== String(target.id) && !isScheduled)) {
        return res.status(409).json({ error: 'version_locked' });
    }

    project.versions = versions.filter((entry) => String(entry.id) !== String(req.params.versionId));
    touch(project);
    res.json({ versions: project.versions });
});

// POST /api/creator/projects/:id/media — publicación multimedia independiente
// de cualquier versión. Se registra en el proyecto y en el mod destino.
router.post('/creator/projects/:id/media', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const body = req.body || {};
    const modId = String(body.modId || '').trim();
    const items = Array.isArray(body.items) ? body.items : [];

    if (!modId) {
        return res.status(400).json({ error: 'missing_mod' });
    }
    if (items.length === 0) {
        return res.status(400).json({ error: 'missing_media' });
    }

    if (!Array.isArray(project.mediaPublications)) {
        project.mediaPublications = [];
    }

    const publication = addPublication(modId, body);
    project.mediaPublications.push(publication);
    touch(project);

    res.status(201).json({
        publication,
        mediaPublications: project.mediaPublications
    });
});

// DELETE /api/creator/projects/:id/media/:mediaId — retira la publicación del
// proyecto y del mod destino.
router.delete('/creator/projects/:id/media/:mediaId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const publications = Array.isArray(project.mediaPublications) ? project.mediaPublications : [];
    const target = publications.find((entry) => String(entry.id) === String(req.params.mediaId));
    if (!target) {
        return res.status(404).json({ error: 'media_not_found' });
    }

    removePublication(target.modId, target.id);
    project.mediaPublications = publications.filter((entry) => String(entry.id) !== String(req.params.mediaId));
    touch(project);

    res.json({ mediaPublications: project.mediaPublications });
});

function normalizeProjectDlcs(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .map((entry, index) => normalizeDlc(String(entry?.modId || ''), entry || {}, `dlc-${index}`))
        .filter((entry) => entry.title || entry.id);
}

// POST /api/creator/projects/:id/dlcs — DLC independiente de la versión.
// Publicarlo no modifica el número de versión del proyecto.
router.post('/creator/projects/:id/dlcs', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const body = req.body || {};
    const modId = String(body.modId || '').trim();
    if (!modId) {
        return res.status(400).json({ error: 'missing_mod' });
    }
    if (!String(body.title || '').trim()) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    if (!Array.isArray(project.dlcs)) {
        project.dlcs = [];
    }

    const dlc = addDlc(modId, { ...body, origin: 'update' });
    project.dlcs.push(dlc);
    touch(project);

    res.status(201).json({ dlc, dlcs: project.dlcs });
});

// PATCH /api/creator/projects/:id/dlcs/:dlcId — editar título, fechas, media
// y ubicación de publicación.
router.patch('/creator/projects/:id/dlcs/:dlcId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const dlcs = Array.isArray(project.dlcs) ? project.dlcs : [];
    const index = dlcs.findIndex((entry) => String(entry.id) === String(req.params.dlcId));
    if (index === -1) {
        return res.status(404).json({ error: 'dlc_not_found' });
    }

    const updated = updateDlc(req.params.dlcId, req.body || {}) || normalizeDlc(dlcs[index].modId, { ...dlcs[index], ...(req.body || {}) }, dlcs[index].id);
    dlcs[index] = updated;
    project.dlcs = dlcs;
    touch(project);

    res.json({ dlc: updated, dlcs: project.dlcs });
});

// DELETE /api/creator/projects/:id/dlcs/:dlcId — retirar el DLC del proyecto
// y del catálogo destino.
router.delete('/creator/projects/:id/dlcs/:dlcId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const dlcs = Array.isArray(project.dlcs) ? project.dlcs : [];
    if (!dlcs.some((entry) => String(entry.id) === String(req.params.dlcId))) {
        return res.status(404).json({ error: 'dlc_not_found' });
    }

    removeDlc(req.params.dlcId);
    project.dlcs = dlcs.filter((entry) => String(entry.id) !== String(req.params.dlcId));
    touch(project);

    res.json({ dlcs: project.dlcs });
});

// POST /api/creator/projects/:id/visibility — publicar / ocultar / borrador
router.post('/creator/projects/:id/visibility', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const { visibility } = req.body || {};
    if (!VISIBILITIES.includes(visibility)) {
        return res.status(400).json({ error: 'invalid_visibility' });
    }

    if (visibility === 'published' && project.publishAs && project.publishAs !== 'self') {
        if (isGroupSuspended(project.publishAs)) {
            return res.status(403).json({ error: 'group_suspended' });
        }
        const owner = users.find((entry) => entry.id === project.creatorId);
        if (owner && sanctionBlock(res, owner, 'publish_as_group')) {
            return;
        }
    }

    project.visibility = visibility;
    touch(project);
    res.json({ project: mapProject(project) });
});

// POST /api/creator/projects/:id/codes — generar código de activación con
// cantidad de usos y expiración elegidas por el creador.
router.post('/creator/projects/:id/codes', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const maxUses = Number((req.body || {}).maxUses);
    if (!Number.isFinite(maxUses) || maxUses < 1 || maxUses > 100000) {
        return res.status(400).json({ error: 'invalid_max_uses' });
    }

    const expires = parseCodeExpiresAt((req.body || {}).expiresAt);
    if (!expires.ok) {
        return res.status(400).json({ error: 'invalid_expires_at' });
    }

    const newCode = generateCode(Math.floor(maxUses), expires.expiresAt);
    project.codes.push(newCode);
    touch(project);
    res.status(201).json({ code: newCode, codes: project.codes });
});

// PATCH /api/creator/projects/:id/codes/:code — revocar/reactivar un código
// y ajustar sus usos o expiración.
router.patch('/creator/projects/:id/codes/:code', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const wanted = String(req.params.code || '').trim().toUpperCase();
    const entry = (Array.isArray(project.codes) ? project.codes : [])
        .find((candidate) => String(candidate.code).toUpperCase() === wanted);
    if (!entry) {
        return res.status(404).json({ error: 'code_not_found' });
    }

    const body = req.body || {};
    if (body.active !== undefined) {
        entry.active = Boolean(body.active);
    }
    if (body.maxUses !== undefined) {
        const maxUses = Number(body.maxUses);
        if (!Number.isFinite(maxUses) || maxUses < 1 || maxUses > 100000 || maxUses < (entry.used || 0)) {
            return res.status(400).json({ error: 'invalid_max_uses' });
        }
        entry.maxUses = Math.floor(maxUses);
    }
    if (body.expiresAt !== undefined) {
        const expires = parseCodeExpiresAt(body.expiresAt);
        if (!expires.ok) {
            return res.status(400).json({ error: 'invalid_expires_at' });
        }
        entry.expiresAt = expires.expiresAt;
    }

    touch(project);
    res.json({ code: entry, codes: project.codes });
});

// POST /api/creator/projects/:id/testers — asignar/quitar tester
router.post('/creator/projects/:id/testers', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const { userId, action } = req.body || {};
    const user = users.find((entry) => entry.id === Number(userId));
    if (!user) {
        return res.status(404).json({ error: 'user_not_found' });
    }

    if (action === 'add') {
        if (!user.activated) {
            return res.status(400).json({ error: 'not_activated' });
        }
        if (!project.testers.includes(user.id)) {
            project.testers.push(user.id);
        }
    } else if (action === 'remove') {
        project.testers = project.testers.filter((id) => id !== user.id);
    } else {
        return res.status(400).json({ error: 'invalid_action' });
    }

    touch(project);
    res.json({ project: mapProject(project) });
});

// ---------------------------------------------------------------------------
// Kanban de Testing — secciones y tareas persistidas en el proyecto
// ---------------------------------------------------------------------------

// GET /api/creator/projects/:id/kanban
router.get('/creator/projects/:id/kanban', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }
    res.json(mapKanban(project));
});

// POST /api/creator/projects/:id/kanban/sections — crear sección vacía
router.post('/creator/projects/:id/kanban/sections', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const name = normalizeKanbanSectionName((req.body || {}).name);
    if (!name) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    const kanban = kanbanFor(project);
    if (kanban.sections.length >= KANBAN_MAX_SECTIONS) {
        return res.status(400).json({ error: 'kanban_full' });
    }

    const now = new Date().toISOString();
    const section = {
        id: createId('section'),
        name,
        tasks: [],
        createdAt: now,
        updatedAt: now
    };
    kanban.sections.push(section);
    touch(project);
    res.status(201).json({ section: mapKanbanSection(section) });
});

// PATCH /api/creator/projects/:id/kanban/sections/:sectionId — renombrar
router.patch('/creator/projects/:id/kanban/sections/:sectionId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const section = findKanbanSection(project, req.params.sectionId);
    if (!section) {
        return res.status(404).json({ error: 'section_not_found' });
    }

    const name = normalizeKanbanSectionName((req.body || {}).name);
    if (!name) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    section.name = name;
    section.updatedAt = new Date().toISOString();
    touch(project);
    res.json({ section: mapKanbanSection(section) });
});

// DELETE /api/creator/projects/:id/kanban/sections/:sectionId
router.delete('/creator/projects/:id/kanban/sections/:sectionId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const kanban = kanbanFor(project);
    const index = kanban.sections.findIndex((section) => section.id === req.params.sectionId);
    if (index < 0) {
        return res.status(404).json({ error: 'section_not_found' });
    }

    kanban.sections.splice(index, 1);
    touch(project);
    res.json({ deleted: true });
});

// PUT /api/creator/projects/:id/kanban/sections/:sectionId/tasks — reemplazo completo
// Cubre alta, edición, borrado, cambio de columna y reordenamiento con un solo guardado.
router.put('/creator/projects/:id/kanban/sections/:sectionId/tasks', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const section = findKanbanSection(project, req.params.sectionId);
    if (!section) {
        return res.status(404).json({ error: 'section_not_found' });
    }

    const tasks = normalizeKanbanTasks((req.body || {}).tasks);
    if (!tasks) {
        return res.status(400).json({ error: 'invalid_tasks' });
    }

    section.tasks = tasks;
    section.updatedAt = new Date().toISOString();
    touch(project);
    res.json({ section: mapKanbanSection(section) });
});

// ---------------------------------------------------------------------------
// Reportes de Testing — secciones, borrado, movimiento y acciones masivas
// ---------------------------------------------------------------------------

// GET /api/creator/projects/:id/reports
router.get('/creator/projects/:id/reports', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }
    res.json(mapReports(project));
});

// POST /api/creator/projects/:id/reports — crear reporte
// Solo el creador del proyecto y sus testers agregados pueden reportar.
// El contenido usa el mismo contrato que una publicación de Comunidad:
// format/source, etiquetas y adjuntos, más portada y galería. La visibilidad
// no se negocia: todo reporte es público.
router.post('/creator/projects/:id/reports', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const body = req.body || {};
    const author = resolveReportAuthor(project, body);
    if (author.error === 'unknown_author') {
        return res.status(401).json({ error: 'unknown_author' });
    }
    if (author.error) {
        return res.status(403).json({ error: author.error });
    }

    const name = normalizeReportText(body.name, REPORT_NAME_MAX);
    if (!name) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    const format = body.format || 'markdown';
    if (!REPORT_FORMATS.has(format)) {
        return res.status(400).json({ error: 'invalid_format' });
    }

    const source = cleanSocialText(body.source ?? body.body, REPORT_SOURCE_MAX);
    if (!source) {
        return res.status(400).json({ error: 'invalid_report' });
    }

    const images = normalizeReportImages(body.images);
    if (!images) {
        return res.status(400).json({ error: 'invalid_images' });
    }

    const html = renderReportHtml(source, format, images);
    if (!html) {
        return res.status(400).json({ error: 'invalid_report' });
    }

    // Los reportes de testeo son públicos por contrato: lo que envíe el
    // cliente se ignora.
    const visibility = 'public';

    const tags = normalizeReportTags(body.tags);
    if (!tags) {
        return res.status(400).json({ error: 'invalid_tags' });
    }

    const attachments = normalizeReportAttachments(body.attachments);
    if (!attachments) {
        return res.status(400).json({ error: 'invalid_attachments' });
    }

    let cover = null;
    if (body.cover !== undefined && body.cover !== null && body.cover !== '') {
        cover = normalizeReportMediaUrl(body.cover, REPORT_IMAGE_DATA_MAX);
        if (!cover) {
            return res.status(400).json({ error: 'invalid_cover' });
        }
    }

    let sectionId = null;
    if (body.sectionId !== undefined && body.sectionId !== null && body.sectionId !== '') {
        if (typeof body.sectionId !== 'string') {
            return res.status(400).json({ error: 'report_section_not_found' });
        }
        const section = findReportSection(project, body.sectionId);
        if (!section) {
            return res.status(404).json({ error: 'report_section_not_found' });
        }
        sectionId = section.id;
    }

    const reports = reportsFor(project);
    if (reports.items.length >= REPORT_MAX_ITEMS) {
        return res.status(400).json({ error: 'reports_full' });
    }

    const now = new Date().toISOString();
    const report = {
        id: createId('report'),
        name,
        body: source,
        source,
        format,
        html,
        visibility,
        tags,
        attachments,
        images,
        tester: author.author.displayName || author.author.username,
        authorId: author.author.id,
        image: cover,
        sectionId,
        createdAt: now,
        updatedAt: now
    };
    reports.items.push(report);
    touch(project);
    res.status(201).json({ report: mapReport(report) });
});

// POST /api/creator/projects/:id/reports/sections — crear sección
router.post('/creator/projects/:id/reports/sections', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const name = normalizeReportSectionName((req.body || {}).name);
    if (!name) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    const reports = reportsFor(project);
    if (reports.sections.length >= REPORT_MAX_SECTIONS) {
        return res.status(400).json({ error: 'report_sections_full' });
    }

    const now = new Date().toISOString();
    const section = {
        id: createId('rsec'),
        name,
        createdAt: now,
        updatedAt: now
    };
    reports.sections.push(section);
    touch(project);
    res.status(201).json({ section: mapReportSection(section) });
});

// PATCH /api/creator/projects/:id/reports/sections/:sectionId — renombrar
router.patch('/creator/projects/:id/reports/sections/:sectionId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const section = findReportSection(project, req.params.sectionId);
    if (!section) {
        return res.status(404).json({ error: 'report_section_not_found' });
    }

    const name = normalizeReportSectionName((req.body || {}).name);
    if (!name) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    section.name = name;
    section.updatedAt = new Date().toISOString();
    touch(project);
    res.json({ section: mapReportSection(section) });
});

// DELETE /api/creator/projects/:id/reports/sections/:sectionId
// Los reportes de la sección no se borran: quedan en «Sin sección».
router.delete('/creator/projects/:id/reports/sections/:sectionId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const reports = reportsFor(project);
    const index = reports.sections.findIndex((section) => section.id === req.params.sectionId);
    if (index < 0) {
        return res.status(404).json({ error: 'report_section_not_found' });
    }

    let detached = 0;
    reports.items.forEach((report) => {
        if (report.sectionId === req.params.sectionId) {
            report.sectionId = null;
            report.updatedAt = new Date().toISOString();
            detached += 1;
        }
    });

    reports.sections.splice(index, 1);
    touch(project);
    res.json({ deleted: true, detached });
});

// PATCH /api/creator/projects/:id/reports/:reportId — mover a una sección
router.patch('/creator/projects/:id/reports/:reportId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const report = findReport(project, req.params.reportId);
    if (!report) {
        return res.status(404).json({ error: 'report_not_found' });
    }

    const body = req.body || {};
    if (body.sectionId === undefined) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    let sectionId = null;
    if (body.sectionId !== null && body.sectionId !== '') {
        if (typeof body.sectionId !== 'string') {
            return res.status(400).json({ error: 'report_section_not_found' });
        }
        const section = findReportSection(project, body.sectionId);
        if (!section) {
            return res.status(404).json({ error: 'report_section_not_found' });
        }
        sectionId = section.id;
    }

    report.sectionId = sectionId;
    report.updatedAt = new Date().toISOString();
    touch(project);
    res.json({ report: mapReport(report) });
});

// DELETE /api/creator/projects/:id/reports/:reportId — borrar reporte
router.delete('/creator/projects/:id/reports/:reportId', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const reports = reportsFor(project);
    const index = reports.items.findIndex((report) => report.id === req.params.reportId);
    if (index < 0) {
        return res.status(404).json({ error: 'report_not_found' });
    }

    reports.items.splice(index, 1);
    touch(project);
    res.json({ deleted: true });
});

// POST /api/creator/projects/:id/reports/bulk — acciones masivas
// action: delete | move | todo
router.post('/creator/projects/:id/reports/bulk', (req, res) => {
    const project = findProject(req.params.id);
    if (!project) {
        return res.status(404).json({ error: 'not_found' });
    }

    const body = req.body || {};
    if (!REPORT_BULK_ACTIONS.includes(body.action)) {
        return res.status(400).json({ error: 'invalid_action' });
    }

    const ids = normalizeReportIds(body.reportIds);
    if (!ids || ids.length === 0) {
        return res.status(400).json({ error: 'invalid_reports' });
    }

    const reports = reportsFor(project);
    const selected = ids
        .map((id) => reports.items.find((report) => report.id === id))
        .filter(Boolean);
    if (selected.length === 0) {
        return res.status(404).json({ error: 'report_not_found' });
    }

    if (body.action === 'delete') {
        const deleting = new Set(selected.map((report) => report.id));
        reports.items = reports.items.filter((report) => !deleting.has(report.id));
        touch(project);
        return res.json({ deleted: selected.length });
    }

    if (body.action === 'move') {
        let sectionId = null;
        if (body.sectionId !== null && body.sectionId !== undefined && body.sectionId !== '') {
            if (typeof body.sectionId !== 'string') {
                return res.status(400).json({ error: 'report_section_not_found' });
            }
            const section = findReportSection(project, body.sectionId);
            if (!section) {
                return res.status(404).json({ error: 'report_section_not_found' });
            }
            sectionId = section.id;
        }
        const now = new Date().toISOString();
        selected.forEach((report) => {
            report.sectionId = sectionId;
            report.updatedAt = now;
        });
        touch(project);
        return res.json({ moved: selected.length, reports: selected.map(mapReport) });
    }

    // action === 'todo': crear una tarea de Kanban por cada reporte.
    let kanbanSection = null;
    const requestedSectionId = typeof body.kanbanSectionId === 'string' ? body.kanbanSectionId.trim() : '';
    if (requestedSectionId) {
        kanbanSection = findKanbanSection(project, requestedSectionId);
        if (!kanbanSection) {
            return res.status(404).json({ error: 'section_not_found' });
        }
    } else {
        const name = normalizeKanbanSectionName(body.newSectionName);
        if (!name) {
            return res.status(400).json({ error: 'missing_kanban_section' });
        }
        const kanban = kanbanFor(project);
        if (kanban.sections.length >= KANBAN_MAX_SECTIONS) {
            return res.status(400).json({ error: 'kanban_full' });
        }
        const now = new Date().toISOString();
        kanbanSection = {
            id: createId('section'),
            name,
            tasks: [],
            createdAt: now,
            updatedAt: now
        };
        kanban.sections.push(kanbanSection);
    }

    if (kanbanSection.tasks.length + selected.length > KANBAN_MAX_TASKS) {
        return res.status(400).json({ error: 'kanban_full' });
    }

    const baseTitle = typeof body.taskTitle === 'string'
        ? body.taskTitle.trim().slice(0, KANBAN_TASK_TITLE_MAX)
        : '';
    const now = new Date().toISOString();
    const tasks = selected.map((report) => {
        const title = baseTitle
            ? (selected.length === 1 ? baseTitle : `${baseTitle} · ${report.name}`)
            : report.name;
        return {
            id: createId('task'),
            column: 'pendiente',
            title: title.slice(0, KANBAN_TASK_TITLE_MAX)
        };
    });
    kanbanSection.tasks.push(...tasks);
    kanbanSection.updatedAt = now;
    touch(project);
    res.json({ created: tasks.length, section: mapKanbanSection(kanbanSection) });
});

// ---------------------------------------------------------------------------
// Grupos de desarrollo
// ---------------------------------------------------------------------------

// GET /api/creator/groups?creator=username — grupos del usuario
router.get('/creator/groups', (req, res) => {
    const { creator } = req.query;
    const user = users.find((entry) => entry.username === creator);

    if (!user) {
        return res.json([]);
    }

    res.json(
        groups
            .filter((group) => isGroupMember(group, user.id))
            .map(mapGroup)
    );
});

// POST /api/creator/groups — crear grupo (el creador queda como dueño y miembro)
router.post('/creator/groups', (req, res) => {
    const body = req.body || {};

    if (typeof body.creator !== 'string'
        || typeof body.name !== 'string'
        || !body.name.trim()
        || typeof body.description !== 'string'
        || !body.description.trim()) {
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

    const user = users.find((entry) => entry.username === body.creator.trim());
    if (!user) {
        return res.status(401).json({ error: 'unknown_creator' });
    }
    if (sanctionBlock(res, user, 'create_group')) {
        return;
    }

    const name = body.name.trim().slice(0, GROUP_NAME_MAX);
    const group = {
        id: createId('grp'),
        name,
        description: body.description.trim().slice(0, GROUP_DESCRIPTION_MAX),
        logo: body.logo || null,
        banner: body.banner || null,
        handle: uniqueHandle(name),
        ownerId: user.id,
        members: [user.id],
        inviteCode: generateGroupCode(),
        createdAt: new Date().toISOString()
    };

    groups.push(group);

    const created = [];
    const failed = [];
    for (const userId of invitedUserIds) {
        const outcome = registerInvitation(group, user, userId);
        if (outcome.request) {
            created.push(outcome.request);
        } else {
            failed.push({ userId, error: outcome.error });
        }
    }

    res.status(201).json({
        group: mapGroup(group),
        invitations: {
            created: created.map(mapRequest),
            failed
        }
    });
});

// POST /api/creator/groups/join — unirse con el código de invitación
router.post('/creator/groups/join', (req, res) => {
    const { creator, code } = req.body || {};

    if (typeof creator !== 'string' || typeof code !== 'string' || !code.trim()) {
        return res.status(400).json({ error: 'missing_fields' });
    }

    const user = users.find((entry) => entry.username === creator.trim());
    if (!user) {
        return res.status(401).json({ error: 'unknown_creator' });
    }

    const normalized = code.trim().toUpperCase();
    const group = groups.find((entry) => entry.inviteCode === normalized);

    if (!group) {
        return res.status(404).json({ error: 'invalid_group_code' });
    }

    if (group.members.includes(user.id)) {
        return res.status(400).json({ error: 'already_member' });
    }

    group.members.push(user.id);
    res.json({ group: mapGroup(group) });
});

// POST /api/creator/groups/:id/invite — invitar a un usuario (sólo el dueño)
router.post('/creator/groups/:id/invite', (req, res) => {
    const group = findGroup(req.params.id);
    if (!group) {
        return res.status(404).json({ error: 'group_not_found' });
    }

    const { creator, userId } = req.body || {};
    const sender = users.find((entry) => entry.username === creator);

    if (!sender || sender.id !== group.ownerId) {
        return res.status(403).json({ error: 'forbidden' });
    }
    if (sanctionBlock(res, sender, 'send_invitation')) {
        return;
    }

    const outcome = registerInvitation(group, sender, userId);
    if (outcome.error) {
        const status = outcome.error === 'user_not_found' ? 404 : 400;
        return res.status(status).json({ error: outcome.error });
    }

    res.status(201).json({ request: mapRequest(outcome.request) });
});

// POST /api/creator/groups/:id/leave — salir del grupo (el dueño no puede)
router.post('/creator/groups/:id/leave', (req, res) => {
    const group = findGroup(req.params.id);
    if (!group) {
        return res.status(404).json({ error: 'group_not_found' });
    }

    const user = users.find((entry) => entry.username === (req.body || {}).creator);
    if (!user || !group.members.includes(user.id)) {
        return res.status(404).json({ error: 'not_a_member' });
    }

    if (group.ownerId === user.id) {
        return res.status(400).json({ error: 'owner_cannot_leave' });
    }

    group.members = group.members.filter((id) => id !== user.id);
    res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Requests / invitaciones
// ---------------------------------------------------------------------------

// GET /api/creator/requests?creator=username — invitaciones pendientes
router.get('/creator/requests', (req, res) => {
    const { creator } = req.query;
    const user = users.find((entry) => entry.username === creator);

    if (!user) {
        return res.json([]);
    }

    res.json(
        requests
            .filter((entry) => entry.userId === user.id && entry.status === 'pending')
            .map(mapRequest)
    );
});

// POST /api/creator/requests/:id/respond — aceptar o rechazar una invitación
router.post('/creator/requests/:id/respond', (req, res) => {
    const request = requests.find((entry) => entry.id === req.params.id);
    if (!request || request.status !== 'pending') {
        return res.status(404).json({ error: 'request_not_found' });
    }

    const { creator, action } = req.body || {};
    const user = users.find((entry) => entry.username === creator);

    if (!user || user.id !== request.userId) {
        return res.status(403).json({ error: 'forbidden' });
    }

    if (action === 'accept') {
        const group = findGroup(request.groupId);
        if (!group) {
            return res.status(404).json({ error: 'group_not_found' });
        }
        if (!group.members.includes(user.id)) {
            group.members.push(user.id);
        }
        request.status = 'accepted';
        requests.splice(requests.indexOf(request), 1);
        return res.json({ group: mapGroup(group) });
    }

    if (action === 'decline') {
        request.status = 'declined';
        requests.splice(requests.indexOf(request), 1);
        return res.json({ ok: true });
    }

    res.status(400).json({ error: 'invalid_action' });
});

// ---------------------------------------------------------------------------
// Prisma Creator Network — publicaciones sociales unificadas (Fase 2).
// El mismo servicio alimenta el mural personal y la Comunidad.
// ---------------------------------------------------------------------------

// GET /api/social/posts — feed con alcance, búsqueda, tag, orden y paginación
router.get('/social/posts', (req, res) => {
    sendSocialResult(res, social.listPosts(req.query, socialViewer(req)));
});

// POST /api/social/posts — crea una publicación en el sistema único
router.post('/social/posts', (req, res) => {
    const author = userFromBody(req.body);
    if (author && sanctionBlock(res, author, 'create_post')) {
        return;
    }
    sendSocialResult(res, social.createPost(req.body));
});

// GET /api/social/users/:userId/posts — publicaciones visibles de un usuario
router.get('/social/users/:userId/posts', (req, res) => {
    sendSocialResult(res, social.listPosts(
        { ...req.query, scope: 'user', userId: req.params.userId },
        socialViewer(req)
    ));
});

// GET /api/social/posts/:id — una publicación visible
router.get('/social/posts/:id', (req, res) => {
    sendSocialResult(res, social.getPost(req.params.id, req.query, socialViewer(req)));
});

// PATCH /api/social/posts/:id — edita contenido, visibilidad, tags y adjuntos
router.patch('/social/posts/:id', (req, res) => {
    sendSocialResult(res, social.updatePost(req.params.id, req.body));
});

// DELETE /api/social/posts/:id — borrado lógico del autor o moderación
router.delete('/social/posts/:id', (req, res) => {
    sendSocialResult(res, social.deletePost(req.params.id, req.body));
});

// GET /api/social/posts/:id/comments — comentarios de una publicación visible
router.get('/social/posts/:id/comments', (req, res) => {
    sendSocialResult(res, social.listComments(req.params.id, req.query));
});

// POST /api/social/posts/:id/comments — comenta o responde una publicación
router.post('/social/posts/:id/comments', (req, res) => {
    const author = userFromBody(req.body);
    const action = (req.body || {}).parentId ? 'reply' : 'comment';
    if (author && sanctionBlock(res, author, action)) {
        return;
    }
    sendSocialResult(res, social.addComment(req.params.id, req.body));
});

// POST /api/social/posts/:id/reactions — activa una reacción
router.post('/social/posts/:id/reactions', (req, res) => {
    sendSocialResult(res, social.setReaction(req.params.id, req.body, true));
});

// DELETE /api/social/posts/:id/reactions — quita la reacción del visitante
router.delete('/social/posts/:id/reactions', (req, res) => {
    sendSocialResult(res, social.setReaction(req.params.id, req.body, false));
});

// PATCH /api/social/comments/:id — edita un comentario propio
router.patch('/social/comments/:id', (req, res) => {
    sendSocialResult(res, social.updateComment(req.params.id, req.body));
});

// DELETE /api/social/comments/:id — borra un comentario propio o moderado
router.delete('/social/comments/:id', (req, res) => {
    sendSocialResult(res, social.deleteComment(req.params.id, req.body));
});

// POST /api/social/reports — reporte único por objetivo y usuario
router.post('/social/reports', (req, res) => {
    sendSocialResult(res, social.reportTarget(req.body));
});

// POST /api/social/users/:userId/block — bloquea a otro usuario
router.post('/social/users/:userId/block', (req, res) => {
    sendSocialResult(res, social.blockUser(req.params.userId, req.body));
});

// DELETE /api/social/users/:userId/block — desbloquea a otro usuario
router.delete('/social/users/:userId/block', (req, res) => {
    sendSocialResult(res, social.unblockUser(req.params.userId, req.body));
});

// POST /api/social/posts/:id/moderate — oculta o restaura una publicación
router.post('/social/posts/:id/moderate', (req, res) => {
    sendSocialResult(res, social.moderatePost(req.params.id, req.body));
});

// GET /api/social/notifications — notificaciones del visitante autenticado
router.get('/social/notifications', (req, res) => {
    sendSocialResult(res, social.listNotifications(req.query, socialViewer(req)));
});

// POST /api/social/notifications/read — marca todas o varias notificaciones como leídas
router.post('/social/notifications/read', (req, res) => {
    sendSocialResult(res, social.markNotificationsRead(req.body));
});

// GET /api/social/users/:userId/badges — insignias obtenidas y catálogo con progreso
router.get('/social/users/:userId/badges', (req, res) => {
    sendSocialResult(res, social.listBadges(req.params.userId, req.query, socialViewer(req)));
});

// GET /api/social/users/:userId/activity — cronología pública de actividad
router.get('/social/users/:userId/activity', (req, res) => {
    sendSocialResult(res, social.listActivity(req.params.userId, req.query, socialViewer(req)));
});

// GET /api/social/users/:userId/common-followers — seguidores compartidos con el visitante
router.get('/social/users/:userId/common-followers', (req, res) => {
    sendSocialResult(res, social.commonFollowers(req.params.userId, req.query, socialViewer(req)));
});

// GET /api/social/recommendations — creadores sugeridos por seguidores en común
router.get('/social/recommendations', (req, res) => {
    sendSocialResult(res, social.recommendations(req.query, socialViewer(req)));
});

// GET /api/social/featured — publicaciones públicas destacadas por interacción
router.get('/social/featured', (req, res) => {
    sendSocialResult(res, social.featuredPosts(req.query, socialViewer(req)));
});

// GET /api/social/posts/:id/permalink — enlace estable de una publicación visible
router.get('/social/posts/:id/permalink', (req, res) => {
    sendSocialResult(res, social.postPermalink(req.params.id, req.query, socialViewer(req)));
});

export default router;
