import { getSessionToken } from "./session.js";
import { formatApiError, hasErrorCode } from "./apiErrorText.js";

// Base de la API del reino activo (small_notes §3): al cambiar de servidor
// se persiste el reino en localStorage y la app recarga, así que la base se
// resuelve una vez al cargar el módulo. Sin reino externo, el oficial:
// http://localhost:3000/api
function resolveCreatorApiBase()
{
    try {
        const active = JSON.parse(localStorage.getItem("prisma-active-server") || "null");
        const base = typeof active?.baseUrl === "string" ? active.baseUrl.replace(/\/+$/, "") : "";
        if (/^https?:\/\//i.test(base)) {
            return `${base}/api`;
        }
    } catch {
        // sin almacenamiento: reino oficial por defecto
    }
    return "http://localhost:3000/api";
}

export const CREATOR_API = resolveCreatorApiBase();

export const API_ERRORS = {
    missing_fields: "Faltan campos obligatorios.",
    unknown_creator: "Creador desconocido.",
    not_found: "Proyecto no encontrado.",
    invalid_visibility: "Visibilidad inválida.",
    invalid_max_uses: "Cantidad de usos inválida.",
    user_not_found: "Usuario no encontrado.",
    not_activated: "Ese usuario no está activado.",
    invalid_action: "Acción inválida.",
    group_not_found: "Grupo no encontrado.",
    invalid_group_code: "Código de grupo inválido.",
    already_member: "Ese usuario ya pertenece al grupo.",
    already_invited: "Ya hay una invitación pendiente para ese usuario.",
    owner_cannot_leave: "El dueño no puede salir del grupo.",
    not_a_member: "No pertenecés a ese grupo.",
    forbidden: "No tenés permiso para esta acción.",
    unauthorized: "Tu sesión expiró: inicia sesión de nuevo.",
    invites_blocked: "Ese usuario no acepta invitaciones.",
    email_taken: "Ese correo ya tiene una cuenta.",
    public_id_taken: "Ese Public ID ya está ocupado: elige otro.",
    invalid_public_id: "Public ID inválido: 3-32 caracteres, letras, números, punto, guion o guion bajo.",
    public_id_change_too_soon: "Todavía no puedes cambiar tu Public ID este mes.",
    request_not_found: "La invitación ya no está disponible.",
    invalid_publish_as: "No podés publicar con ese grupo.",
    invalid_logo: "El logo del grupo no es válido.",
    invalid_banner: "El banner del grupo no es válido.",
    invalid_invites: "Los usuarios invitados no son válidos.",
    creator_cannot_be_invited: "El creador ya pertenece al grupo.",
    cannot_follow_self: "No podés seguirte a vos mismo.",
    already_following: "Ya seguís a este usuario.",
    not_following: "No seguías a este usuario.",
    invalid_comment: "El comentario no puede estar vacío.",
    comment_not_found: "El comentario ya no está disponible.",
    comments_disabled: "Este usuario no acepta comentarios.",
    invalid_display_name: "El nombre visible no es válido.",
    invalid_bio: "La descripción es demasiado larga.",
    invalid_avatar: "La foto de perfil no es válida.",
    invalid_privacy: "La privacidad no es válida.",
    post_not_found: "La publicación ya no está disponible.",
    invalid_post: "La publicación no es válida.",
    invalid_format: "El formato de la publicación no es válido.",
    invalid_attachments: "Los archivos adjuntos no son válidos.",
    invalid_tags: "Las etiquetas no son válidas.",
    invalid_reaction: "La reacción no es válida.",
    invalid_parent: "El comentario padre no está disponible.",
    invalid_report: "El reporte no es válido.",
    already_reported: "Ya reportaste este contenido.",
    username_taken: "Ese nombre de usuario o correo ya está en uso.",
    invalid_username: "El usuario debe tener entre 3 y 64 caracteres.",
    invalid_email: "El correo no es válido.",
    invalid_password: "La contraseña debe tener al menos 6 caracteres.",
    missing_token: "Pegá el código que llegó a tu correo.",
    invalid_token: "Código inválido o ya usado.",
    expired_token: "El código venció: reenviá uno nuevo desde la pantalla de verificación.",
    rate_limited: "Demasiados intentos seguidos. Esperá un momento y reintentá.",
    account_suspended: "Esta cuenta está suspendida.",
    cannot_block_self: "No podés bloquearte a vos mismo.",
    not_blocked: "Ese usuario no estaba bloqueado.",
    rate_limited: "Demasiadas acciones seguidas. Esperá un momento.",
    section_not_found: "La sección del Kanban ya no existe.",
    invalid_tasks: "Las tareas del Kanban no son válidas.",
    kanban_full: "El Kanban alcanzó su límite de secciones o tareas.",
    report_not_found: "El reporte ya no está disponible.",
    report_section_not_found: "La sección de reportes ya no existe.",
    report_sections_full: "Alcanzaste el máximo de secciones de reportes.",
    invalid_reports: "La selección de reportes no es válida.",
    missing_kanban_section: "Elegí una sección del Kanban para la tarea.",
    unknown_author: "No se pudo identificar al autor del reporte.",
    reports_full: "Alcanzaste el máximo de reportes del proyecto.",
    invalid_cover: "La portada del reporte no es válida.",
    invalid_images: "Las imágenes del cuerpo no son válidas.",
    duplicate_version: "Ya existe una versión con ese nombre o número.",
    version_locked: "Sólo la versión más reciente se puede editar.",
    version_not_found: "Esa versión ya no existe.",
    missing_mod: "Elegí el mod donde publicar.",
    missing_media: "Agregá al menos una imagen o un video.",
    media_not_found: "Esa publicación ya no está disponible.",
    dlc_not_found: "Ese DLC ya no está disponible.",
    protected_founder: "La cuenta fundadora protegida no se puede modificar.",
    invalid_current_password: "La contraseña actual no coincide.",
    invalid_new_password: "La contraseña nueva debe tener al menos 6 caracteres."
};

export function mapApiError(error) {
    const message = String(error?.message || error);
    if (message.includes("fetch") || message.includes("Failed")) {
        return "No se pudo conectar con el servidor.";
    }
    // Ya viene con código, nombre y razón del catálogo del backend.
    if (hasErrorCode(message)) {
        return message;
    }
    return API_ERRORS[message] || message;
}

export async function fetchJson(url, options) {
    // Identidad por sesión (§221): el token opaco viaja si existe; el
    // backend MySQL lo exige en escrituras y lo contrasta con lo declarado.
    const token = getSessionToken();
    const merged = token
        ? { ...options, headers: { ...((options && options.headers) || {}), Authorization: `Bearer ${token}` } }
        : options;
    const response = await fetch(url, merged);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        // 404 sin JSON significa que el proceso en ejecución no tiene montada
        // esta ruta (backend viejo), distinto de un recurso inexistente.
        if (response.status === 404 && !data?.error) {
            throw new Error("El backend no reconoce esta ruta (404). Reiniciá el servidor y reintentá.");
        }
        const failure = new Error(formatApiError(data, API_ERRORS) || `Error HTTP ${response.status}`);
        failure.code = data?.code || "";
        failure.errorName = data?.name || data?.error || "";
        failure.reason = data?.reason || "";
        failure.status = response.status;
        throw failure;
    }
    return data;
}

export function jsonOptions(method, body) {
    return {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    };
}

function profileQuery(creator) {
    return creator ? `?creator=${encodeURIComponent(creator)}` : "";
}

export function fetchProfile(userId, creator) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/profile${profileQuery(creator)}`
    );
}

export function fetchFollowList(userId, kind, creator) {
    const list = kind === "following" ? "following" : "followers";
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/${list}${profileQuery(creator)}`
    );
}

export function fetchProfileComments(userId, creator) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/comments${profileQuery(creator)}`
    );
}

export function addProfileComment(userId, creator, body) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/comments`,
        jsonOptions("POST", { creator, body })
    );
}

export function removeProfileComment(userId, creator, commentId) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/comments`,
        jsonOptions("DELETE", { creator, commentId })
    );
}

export function updateAccountPassword(userId, creator, changes) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/password`,
        jsonOptions("PATCH", { creator, ...changes })
    );
}

// Public ID/Tag de la cuenta (§2.4): máximo un cambio por mes, validado en el backend.
export function updatePublicId(publicId) {
    return fetchJson(`${CREATOR_API}/auth/public-id`, jsonOptions("PATCH", { publicId }));
}

export function updateUserStatus(userId, creator, status) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/status`,
        jsonOptions("PATCH", { creator, status })
    );
}

export function removeStoreMod(modId, creator) {
    return fetchJson(
        `${CREATOR_API}/creator/store-mods/${encodeURIComponent(modId)}?creator=${encodeURIComponent(creator)}`,
        { method: "DELETE" }
    );
}

export function updateUserRole(userId, creator, role) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/role`,
        jsonOptions("PATCH", { creator, role })
    );
}

export function fetchPcUsers() {
    return fetchJson(`${CREATOR_API}/users`);
}

export function updateUserSanctions(userId, creator, sanctions) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/sanctions`,
        jsonOptions("PATCH", { creator, sanctions })
    );
}

export function fetchModeration(userId, viewer, kind = "all", q = "") {
    const params = new URLSearchParams({ creator: viewer || "", kind });
    if (q) {
        params.set("q", q);
    }
    return fetchJson(`${CREATOR_API}/users/${encodeURIComponent(userId)}/moderation?${params.toString()}`);
}

export function setStoreModHidden(modId, creator, hidden) {
    return fetchJson(
        `${CREATOR_API}/creator/store-mods/${encodeURIComponent(modId)}/visibility`,
        jsonOptions("PATCH", { creator, hidden })
    );
}

export function setGroupSuspension(groupId, creator, payload) {
    return fetchJson(
        `${CREATOR_API}/creator/groups/${encodeURIComponent(groupId)}/suspension`,
        jsonOptions("PATCH", { creator, ...payload })
    );
}

export function fetchGroupSuspension(groupId, creator) {
    return fetchJson(`${CREATOR_API}/creator/groups/${encodeURIComponent(groupId)}/suspension?creator=${encodeURIComponent(creator || "")}`);
}

export function fetchModeratedMods(creator, q = "") {
    const params = new URLSearchParams({ creator: creator || "" });
    if (q) {
        params.set("q", q);
    }
    return fetchJson(`${CREATOR_API}/creator/moderated-mods?${params.toString()}`);
}

export function updateProfile(userId, creator, changes) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/profile`,
        jsonOptions("PATCH", { creator, ...changes })
    );
}

// Sube una imagen (data URL) al reino una sola vez y devuelve su URL pública.
// Los formularios guardan la URL, nunca el base64.
export function uploadImageAsset(image) {
    return fetchJson(`${CREATOR_API}/assets`, jsonOptions("POST", { image }));
}

export function setFollowState(userId, creator, following) {
    return fetchJson(
        `${CREATOR_API}/users/${encodeURIComponent(userId)}/follow`,
        jsonOptions(following ? "POST" : "DELETE", { creator })
    );
}

function socialQuery(query = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null && value !== "") {
            params.set(key, String(value));
        }
    }
    const serialized = params.toString();
    return serialized ? `?${serialized}` : "";
}

export function fetchSocialPosts(query = {}) {
    return fetchJson(`${CREATOR_API}/social/posts${socialQuery(query)}`);
}

export function fetchUserSocialPosts(userId, query = {}) {
    return fetchJson(
        `${CREATOR_API}/social/users/${encodeURIComponent(userId)}/posts${socialQuery(query)}`
    );
}

export function fetchSocialPost(postId, query = {}) {
    return fetchJson(
        `${CREATOR_API}/social/posts/${encodeURIComponent(postId)}${socialQuery(query)}`
    );
}

export function createSocialPost(input) {
    return fetchJson(`${CREATOR_API}/social/posts`, jsonOptions("POST", input));
}

export function updateSocialPost(postId, input) {
    return fetchJson(
        `${CREATOR_API}/social/posts/${encodeURIComponent(postId)}`,
        jsonOptions("PATCH", input)
    );
}

export function deleteSocialPost(postId, creator) {
    return fetchJson(
        `${CREATOR_API}/social/posts/${encodeURIComponent(postId)}`,
        jsonOptions("DELETE", { creator })
    );
}

export function listSocialComments(postId, query = {}) {
    return fetchJson(
        `${CREATOR_API}/social/posts/${encodeURIComponent(postId)}/comments${socialQuery(query)}`
    );
}

export function addSocialComment(postId, input) {
    return fetchJson(
        `${CREATOR_API}/social/posts/${encodeURIComponent(postId)}/comments`,
        jsonOptions("POST", input)
    );
}

export function updateSocialComment(commentId, input) {
    return fetchJson(
        `${CREATOR_API}/social/comments/${encodeURIComponent(commentId)}`,
        jsonOptions("PATCH", input)
    );
}

export function deleteSocialComment(commentId, input) {
    return fetchJson(
        `${CREATOR_API}/social/comments/${encodeURIComponent(commentId)}`,
        jsonOptions("DELETE", input)
    );
}

export function addSocialReaction(postId, input) {
    return fetchJson(
        `${CREATOR_API}/social/posts/${encodeURIComponent(postId)}/reactions`,
        jsonOptions("POST", input)
    );
}

export function removeSocialReaction(postId, input) {
    return fetchJson(
        `${CREATOR_API}/social/posts/${encodeURIComponent(postId)}/reactions`,
        jsonOptions("DELETE", input)
    );
}

export function reportSocialContent(input) {
    return fetchJson(`${CREATOR_API}/social/reports`, jsonOptions("POST", input));
}

export function blockSocialUser(userId, creator) {
    return fetchJson(
        `${CREATOR_API}/social/users/${encodeURIComponent(userId)}/block`,
        jsonOptions("POST", { creator })
    );
}

export function unblockSocialUser(userId, creator) {
    return fetchJson(
        `${CREATOR_API}/social/users/${encodeURIComponent(userId)}/block`,
        jsonOptions("DELETE", { creator })
    );
}

export function moderateSocialPost(postId, input) {
    return fetchJson(
        `${CREATOR_API}/social/posts/${encodeURIComponent(postId)}/moderate`,
        jsonOptions("POST", input)
    );
}

export function fetchSocialNotifications(query = {}) {
    return fetchJson(`${CREATOR_API}/social/notifications${socialQuery(query)}`);
}

export function markSocialNotificationsRead(input) {
    return fetchJson(`${CREATOR_API}/social/notifications/read`, jsonOptions("POST", input));
}

export function fetchSocialBadges(userId, query = {}) {
    return fetchJson(
        `${CREATOR_API}/social/users/${encodeURIComponent(userId)}/badges${socialQuery(query)}`
    );
}

export function fetchSocialActivity(userId, query = {}) {
    return fetchJson(
        `${CREATOR_API}/social/users/${encodeURIComponent(userId)}/activity${socialQuery(query)}`
    );
}

export function fetchCommonFollowers(userId, query = {}) {
    return fetchJson(
        `${CREATOR_API}/social/users/${encodeURIComponent(userId)}/common-followers${socialQuery(query)}`
    );
}

export function fetchSocialRecommendations(query = {}) {
    return fetchJson(`${CREATOR_API}/social/recommendations${socialQuery(query)}`);
}

export function fetchFeaturedPosts(query = {}) {
    return fetchJson(`${CREATOR_API}/social/featured${socialQuery(query)}`);
}

export function fetchSocialPermalink(postId, query = {}) {
    return fetchJson(
        `${CREATOR_API}/social/posts/${encodeURIComponent(postId)}/permalink${socialQuery(query)}`
    );
}

// ---------------------------------------------------------------------------
// PCN — historial de versiones y publicaciones multimedia independientes
// ---------------------------------------------------------------------------

function projectUrl(projectId, suffix = "") {
    return `${CREATOR_API}/creator/projects/${encodeURIComponent(projectId)}${suffix}`;
}

export function createProjectVersion(projectId, payload) {
    return fetchJson(projectUrl(projectId, "/versions"), jsonOptions("POST", payload));
}

export function updateProjectVersion(projectId, versionId, payload) {
    return fetchJson(
        projectUrl(projectId, `/versions/${encodeURIComponent(versionId)}`),
        jsonOptions("PATCH", payload)
    );
}

export function deleteProjectVersion(projectId, versionId) {
    return fetchJson(
        projectUrl(projectId, `/versions/${encodeURIComponent(versionId)}`),
        { method: "DELETE" }
    );
}

export function createProjectMedia(projectId, payload) {
    return fetchJson(projectUrl(projectId, "/media"), jsonOptions("POST", payload));
}

export function deleteProjectMedia(projectId, mediaId) {
    return fetchJson(
        projectUrl(projectId, `/media/${encodeURIComponent(mediaId)}`),
        { method: "DELETE" }
    );
}

export function createProjectDlc(projectId, payload) {
    return fetchJson(projectUrl(projectId, "/dlcs"), jsonOptions("POST", payload));
}

export function updateProjectDlc(projectId, dlcId, payload) {
    return fetchJson(
        projectUrl(projectId, `/dlcs/${encodeURIComponent(dlcId)}`),
        jsonOptions("PATCH", payload)
    );
}

export function deleteProjectDlc(projectId, dlcId) {
    return fetchJson(
        projectUrl(projectId, `/dlcs/${encodeURIComponent(dlcId)}`),
        { method: "DELETE" }
    );
}

export function createProjectCode(projectId, payload) {
    return fetchJson(projectUrl(projectId, "/codes"), jsonOptions("POST", payload));
}

export function updateProjectCode(projectId, code, payload) {
    return fetchJson(
        projectUrl(projectId, `/codes/${encodeURIComponent(code)}`),
        jsonOptions("PATCH", payload)
    );
}

// ---------------------------------------------------------------------------
// Kanban de Testing — secciones y tareas en la DB del backend
// ---------------------------------------------------------------------------

function kanbanUrl(projectId, suffix = "") {
    return `${CREATOR_API}/creator/projects/${encodeURIComponent(projectId)}/kanban${suffix}`;
}

export function fetchKanban(projectId) {
    return fetchJson(kanbanUrl(projectId));
}

export function createKanbanSection(projectId, name) {
    return fetchJson(kanbanUrl(projectId, "/sections"), jsonOptions("POST", { name }));
}

export function updateKanbanSection(projectId, sectionId, name) {
    return fetchJson(
        kanbanUrl(projectId, `/sections/${encodeURIComponent(sectionId)}`),
        jsonOptions("PATCH", { name })
    );
}

export function deleteKanbanSection(projectId, sectionId) {
    return fetchJson(
        kanbanUrl(projectId, `/sections/${encodeURIComponent(sectionId)}`),
        { method: "DELETE" }
    );
}

export function saveKanbanTasks(projectId, sectionId, tasks) {
    return fetchJson(
        kanbanUrl(projectId, `/sections/${encodeURIComponent(sectionId)}/tasks`),
        jsonOptions("PUT", { tasks })
    );
}

// ---------------------------------------------------------------------------
// Reportes de Testing — secciones, borrado, movimiento y acciones masivas
// ---------------------------------------------------------------------------

function reportsUrl(projectId, suffix = "") {
    return `${CREATOR_API}/creator/projects/${encodeURIComponent(projectId)}/reports${suffix}`;
}

export function fetchReports(projectId) {
    return fetchJson(reportsUrl(projectId));
}

export function createReport(projectId, input) {
    return fetchJson(reportsUrl(projectId), jsonOptions("POST", input));
}

export function createReportSection(projectId, name) {
    return fetchJson(reportsUrl(projectId, "/sections"), jsonOptions("POST", { name }));
}

export function updateReportSection(projectId, sectionId, name) {
    return fetchJson(
        reportsUrl(projectId, `/sections/${encodeURIComponent(sectionId)}`),
        jsonOptions("PATCH", { name })
    );
}

export function deleteReportSection(projectId, sectionId) {
    return fetchJson(
        reportsUrl(projectId, `/sections/${encodeURIComponent(sectionId)}`),
        { method: "DELETE" }
    );
}

export function moveReport(projectId, reportId, sectionId) {
    return fetchJson(
        reportsUrl(projectId, `/${encodeURIComponent(reportId)}`),
        jsonOptions("PATCH", { sectionId })
    );
}

export function deleteReport(projectId, reportId) {
    return fetchJson(
        reportsUrl(projectId, `/${encodeURIComponent(reportId)}`),
        { method: "DELETE" }
    );
}

export function bulkReports(projectId, payload) {
    return fetchJson(reportsUrl(projectId, "/bulk"), jsonOptions("POST", payload));
}
