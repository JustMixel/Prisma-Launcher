export const PROFILE_TABS = [
    { id: "summary", label: "Resumen" },
    { id: "mural", label: "Mural" },
    { id: "mods", label: "Mods" },
    { id: "groups", label: "Grupos" }
];

export const PROFILE_NAME_MAX = 80;
export const PROFILE_BIO_MAX = 600;
export const PROFILE_COMMENT_MAX = 500;

export const MOD_ORDERS = [
    { value: "recent", label: "Más recientes" },
    { value: "name", label: "Nombre A-Z" },
    { value: "updated", label: "Más actualizados" }
];

export const VISIBILITY_LABELS = {
    draft: "Borrador",
    hidden: "Oculto",
    published: "Publicado"
};

export const STATUS_LABELS = {
    active: "Activo",
    inactive: "Inactivo",
    suspended: "Suspendido"
};

const INACTIVE_STATUSES = new Set([
    "inactive", "inactivo", "suspended", "suspendido", "deleted", "eliminado", "banned"
]);

function parseDate(value) {
    if (!value) {
        return null;
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function timeOf(value) {
    const date = parseDate(value);
    return date ? date.getTime() : 0;
}

function text(value) {
    return String(value ?? "").trim();
}

export function resolveProfileUser(users, profileId, session) {
    const list = Array.isArray(users) ? users : [];
    const targetId = profileId == null ? session?.id : profileId;
    if (targetId == null) {
        return null;
    }
    return list.find((user) => String(user.id) === String(targetId)) || null;
}

export function isOwnProfile(profile, session) {
    if (!profile || !session) {
        return false;
    }
    return String(profile.id ?? profile.profile?.id) === String(session.id);
}

export function canFollowUser(user, session) {
    if (!user || !session) {
        return false;
    }
    if (String(user.id) === String(session.id)) {
        return false;
    }
    const status = text(user.status).toLowerCase();
    if (INACTIVE_STATUSES.has(status) || user.deleted === true) {
        return false;
    }
    return user.activated === true || status === "active";
}

export function initialsFor(user) {
    const label = text(user?.displayName || user?.alias || user?.username || "?");
    const parts = label.split(/\s+/).filter(Boolean);
    const initials = parts.length > 1
        ? `${parts[0][0]}${parts[1][0]}`
        : label.slice(0, 2);
    return initials.toUpperCase() || "?";
}

export function roleLabel(role, labels = {}) {
    if (text(role).toLowerCase() === "founder") {
        return "Founder";
    }
    return labels[role] || text(role) || "Miembro";
}

export function statusLabel(status) {
    return STATUS_LABELS[text(status).toLowerCase()] || "";
}

export function visibilityLabel(visibility) {
    const value = text(visibility).toLowerCase();
    return VISIBILITY_LABELS[value] || text(visibility);
}

export function formatDate(value) {
    const date = parseDate(value);
    return date ? date.toLocaleDateString("es-ES", { day: "2-digit", month: "short", year: "numeric" }) : "";
}

export function formatMemberSince(value) {
    const date = parseDate(value);
    if (!date) {
        return "";
    }
    const monthYear = date.toLocaleDateString("es-ES", { month: "long", year: "numeric" });
    return `Miembro desde ${monthYear}`;
}

export function formatCommentDate(value) {
    const date = parseDate(value);
    return date
        ? date.toLocaleString("es-ES", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
        : "";
}

function identityMatches(value, candidate) {
    if (value == null || candidate == null) {
        return false;
    }
    if (typeof value === "object") {
        return identityMatches(value.id, candidate)
            || identityMatches(value.publicId, candidate)
            || identityMatches(value.username, candidate);
    }
    if (typeof candidate === "object") {
        return identityMatches(value, candidate.id)
            || identityMatches(value, candidate.publicId)
            || identityMatches(value, candidate.username);
    }
    return String(value) === String(candidate);
}

export function canSeeProject(project, options = {}) {
    if (!project) {
        return false;
    }
    if (project.visibility === "published" || options.privileged) {
        return true;
    }

    const viewer = options.viewer ?? null;
    if (!viewer) {
        return false;
    }
    if (["developer", "founder"].includes(String(viewer.role || "").toLowerCase())) {
        return true;
    }

    const members = [
        ...(Array.isArray(project.testers) ? project.testers : []),
        ...(Array.isArray(project.members) ? project.members : []),
        ...(Array.isArray(project.participants) ? project.participants : [])
    ];
    if (members.some((member) => identityMatches(member, viewer))) {
        return true;
    }

    const publishAs = project.publishAs;
    if (!publishAs || publishAs === "self") {
        return false;
    }

    const groups = Array.isArray(options.groups) ? options.groups : [];
    const group = groups.find((entry) => identityMatches(entry, publishAs) || identityMatches(entry?.id, publishAs));
    if (!group) {
        return false;
    }
    return identityMatches(group.ownerId, viewer)
        || (Array.isArray(group.members) && group.members.some((member) => identityMatches(member, viewer)));
}

export function visibleProjects(projects, access = false, viewer = null, groups = []) {
    const options = access && typeof access === "object"
        ? { privileged: Boolean(access.privileged), viewer: access.viewer ?? viewer, groups: access.groups ?? groups }
        : { privileged: Boolean(access), viewer, groups };
    const list = Array.isArray(projects) ? projects : [];
    return list.filter((project) => canSeeProject(project, options));
}

export function sortProjects(projects, order = "recent") {
    const list = Array.isArray(projects) ? [...projects] : [];
    if (order === "name") {
        return list.sort((a, b) => text(a.name).localeCompare(text(b.name), "es"));
    }
    if (order === "updated") {
        return list.sort((a, b) => timeOf(b.updatedAt || b.createdAt) - timeOf(a.updatedAt || a.createdAt));
    }
    return list.sort((a, b) => timeOf(b.createdAt || b.updatedAt) - timeOf(a.createdAt || a.updatedAt));
}

export function visibleGroups(groups, privileged, viewer, revealInvite = false) {
    const list = Array.isArray(groups) ? groups : [];
    const viewerId = viewer?.id;
    return list
        .filter((group) => {
            if (privileged || group.visibility !== "private") {
                return true;
            }
            if (viewerId == null) {
                return false;
            }
            return String(group.ownerId) === String(viewerId)
                || (Array.isArray(group.members) && group.members.some((id) => String(id) === String(viewerId)));
        })
        .map((group) => {
            if (revealInvite) {
                return group;
            }
            const { inviteCode, ...publicGroup } = group;
            return publicGroup;
        });
}

export function groupRole(group, profile) {
    if (!group || !profile) {
        return "Miembro";
    }
    return String(group.ownerId) === String(profile.id ?? profile.profile?.id) ? "Propietario" : "Miembro";
}

export function sortedComments(comments) {
    const list = Array.isArray(comments) ? comments : [];
    return [...list].sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
}

export function canDeleteComment(comment, profile, session) {
    if (!comment || !session) {
        return false;
    }
    const privileged = isOwnProfile(profile, session)
        || ["developer", "founder"].includes(String(session.role || "").toLowerCase());
    return privileged || String(comment.author?.id ?? comment.authorId) === String(session.id);
}

export function canCommentOn(profile, session) {
    if (!profile || !session) {
        return false;
    }
    if (isOwnProfile(profile, session)) {
        return true;
    }
    const status = text(profile.status).toLowerCase();
    return !INACTIVE_STATUSES.has(status)
        && profile.activated !== false
        && profile.privacy?.allowComments !== false;
}

export function buildRecentActivity(projects, groups) {
    const events = [];

    (Array.isArray(projects) ? projects : []).forEach((project) => {
        if (project.createdAt) {
            events.push({
                id: `project-created-${project.id}`,
                date: project.createdAt,
                text: `Publicó ${text(project.name) || "un proyecto"}`
            });
        }
        if (project.updatedAt && project.updatedAt !== project.createdAt) {
            events.push({
                id: `project-updated-${project.id}`,
                date: project.updatedAt,
                text: `Actualizó ${text(project.name) || "un proyecto"}`
            });
        }
    });

    (Array.isArray(groups) ? groups : []).forEach((group) => {
        if (group.createdAt) {
            events.push({
                id: `group-created-${group.id}`,
                date: group.createdAt,
                text: `Creó el grupo ${text(group.name) || "de desarrollo"}`
            });
        }
    });

    return events
        .sort((a, b) => timeOf(b.date) - timeOf(a.date))
        .slice(0, 6);
}

export function defaultProfilePrivacy() {
    return {
        showBio: true,
        showFollowers: true,
        allowComments: true,
        allowGroupInvites: true,
        allowTestingInvites: true
    };
}

export function normalizedPrivacy(privacy) {
    const defaults = defaultProfilePrivacy();
    if (!privacy || typeof privacy !== "object") {
        return defaults;
    }
    return {
        showBio: typeof privacy.showBio === "boolean" ? privacy.showBio : defaults.showBio,
        showFollowers: typeof privacy.showFollowers === "boolean" ? privacy.showFollowers : defaults.showFollowers,
        allowComments: typeof privacy.allowComments === "boolean" ? privacy.allowComments : defaults.allowComments,
        allowGroupInvites: typeof privacy.allowGroupInvites === "boolean" ? privacy.allowGroupInvites : defaults.allowGroupInvites,
        allowTestingInvites: typeof privacy.allowTestingInvites === "boolean" ? privacy.allowTestingInvites : defaults.allowTestingInvites
    };
}

export function searchFollowUsers(users, query) {
    const list = Array.isArray(users) ? users : [];
    const term = text(query).toLowerCase().replace(/^@/, "");
    if (!term) {
        return list;
    }
    return list.filter((user) => [
        user.displayName,
        user.username,
        user.alias,
        user.publicId
    ].some((value) => text(value).toLowerCase().includes(term)));
}
