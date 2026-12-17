// Sistema centralizado de notificaciones Toast. Modelo puro: catálogo de
// eventos notificables, preferencias tolerantes y operaciones sobre la pila.
// El contexto React (`NotificationsContext`) sólo guarda estado y temporiza;
// ningún módulo decide por su cuenta si algo debe avisarse.

export const TOAST_TYPES = ["info", "success", "warning", "error", "progress"];

export const NOTIFICATION_POSITIONS = ["top-right", "top-left", "bottom-right", "bottom-left"];

// `label` se conserva como dato estable; la UI traduce `labelKey`.
export const NOTIFICATION_POSITION_KEYS = {
    "top-right": "notifications.positionTopRight",
    "top-left": "notifications.positionTopLeft",
    "bottom-right": "notifications.positionBottomRight",
    "bottom-left": "notifications.positionBottomLeft"
};

export const NOTIFICATION_CATEGORIES = [
    { id: "downloads", label: "Descargas", labelKey: "notifications.categoryDownloads" },
    { id: "updates", label: "Actualizaciones", labelKey: "notifications.categoryUpdates" },
    { id: "dlcs", label: "DLCs", labelKey: "notifications.categoryDlcs" },
    { id: "mods", label: "Administración de mods", labelKey: "notifications.categoryMods" },
    { id: "desktop", label: "Escritorio y carpetas", labelKey: "notifications.categoryDesktop" },
    { id: "community", label: "Comunidad e invitaciones", labelKey: "notifications.categoryCommunity" },
    { id: "workshop", label: "Carpetas Workshop", labelKey: "notifications.categoryWorkshop" },
    { id: "errors", label: "Errores y advertencias", labelKey: "notifications.categoryErrors" },
    { id: "system", label: "Sistema y launcher", labelKey: "notifications.categorySystem" }
];

// Eventos individuales. Cada uno puede apagarse sin tocar su categoría.
// Los defaults están pensados para avisar lo importante sin generar ruido:
// inicios de descarga silenciosos, finales y errores visibles.
// `label` se conserva como dato estable; la UI traduce `labelKey`.
export const NOTIFICATION_EVENTS = [
    { id: "download_started", category: "downloads", label: "Cuando comienza una descarga", labelKey: "notifications.eventDownloadStarted", defaultEnabled: false },
    { id: "download_completed", category: "downloads", label: "Cuando termina una descarga", labelKey: "notifications.eventDownloadCompleted", defaultEnabled: true },
    { id: "download_error", category: "downloads", label: "Cuando una descarga falla", labelKey: "notifications.eventDownloadError", defaultEnabled: true },
    { id: "download_cancelled", category: "downloads", label: "Cuando se cancela una descarga", labelKey: "notifications.eventDownloadCancelled", defaultEnabled: true },
    { id: "update_started", category: "updates", label: "Cuando comienza una actualización", labelKey: "notifications.eventUpdateStarted", defaultEnabled: false },
    { id: "update_completed", category: "updates", label: "Cuando termina una actualización", labelKey: "notifications.eventUpdateCompleted", defaultEnabled: true },
    { id: "update_error", category: "updates", label: "Cuando una actualización falla", labelKey: "notifications.eventUpdateError", defaultEnabled: true },
    { id: "update_cancelled", category: "updates", label: "Cuando se cancela una actualización", labelKey: "notifications.eventUpdateCancelled", defaultEnabled: false },
    { id: "dlc_started", category: "dlcs", label: "Cuando comienza un DLC", labelKey: "notifications.eventDlcStarted", defaultEnabled: false },
    { id: "dlc_completed", category: "dlcs", label: "Cuando termina un DLC", labelKey: "notifications.eventDlcCompleted", defaultEnabled: true },
    { id: "dlc_error", category: "dlcs", label: "Cuando un DLC falla", labelKey: "notifications.eventDlcError", defaultEnabled: true },
    { id: "dlc_cancelled", category: "dlcs", label: "Cuando se cancela un DLC", labelKey: "notifications.eventDlcCancelled", defaultEnabled: false },
    { id: "mod_created", category: "mods", label: "Al crear un mod", labelKey: "notifications.eventModCreated", defaultEnabled: true },
    { id: "mod_updated", category: "mods", label: "Al editar un mod", labelKey: "notifications.eventModUpdated", defaultEnabled: false },
    { id: "version_published", category: "mods", label: "Al publicar una versión", labelKey: "notifications.eventVersionPublished", defaultEnabled: true },
    { id: "media_published", category: "mods", label: "Al publicar multimedia", labelKey: "notifications.eventMediaPublished", defaultEnabled: false },
    { id: "dlc_created", category: "mods", label: "Al crear un DLC", labelKey: "notifications.eventDlcCreated", defaultEnabled: true },
    { id: "dlc_deleted", category: "mods", label: "Al eliminar un DLC", labelKey: "notifications.eventDlcDeleted", defaultEnabled: false },
    { id: "folder_created", category: "desktop", label: "Al crear una carpeta del escritorio", labelKey: "notifications.eventFolderCreated", defaultEnabled: false },
    { id: "folder_deleted", category: "desktop", label: "Al eliminar una carpeta del escritorio", labelKey: "notifications.eventFolderDeleted", defaultEnabled: true },
    { id: "workshop_created", category: "workshop", label: "Al crear una Carpeta Workshop", labelKey: "notifications.eventWorkshopCreated", defaultEnabled: true },
    { id: "workshop_removed", category: "workshop", label: "Al quitar una Carpeta Workshop", labelKey: "notifications.eventWorkshopRemoved", defaultEnabled: true },
    { id: "workshop_default_changed", category: "workshop", label: "Al cambiar la Carpeta Workshop predeterminada", labelKey: "notifications.eventWorkshopDefaultChanged", defaultEnabled: false },
    { id: "workshop_error", category: "workshop", label: "Errores de Carpetas Workshop", labelKey: "notifications.eventWorkshopError", defaultEnabled: true },
    { id: "invitation_received", category: "community", label: "Al recibir una invitación", labelKey: "notifications.eventInvitationReceived", defaultEnabled: true },
    { id: "invitation_accepted", category: "community", label: "Al aceptar una invitación", labelKey: "notifications.eventInvitationAccepted", defaultEnabled: true },
    { id: "invitation_declined", category: "community", label: "Al rechazar una invitación", labelKey: "notifications.eventInvitationDeclined", defaultEnabled: false },
    { id: "system_ready", category: "system", label: "Avisos del sistema", labelKey: "notifications.eventSystemReady", defaultEnabled: true }
];

const EVENT_IDS = new Set(NOTIFICATION_EVENTS.map((event) => event.id));
const CATEGORY_IDS = new Set(NOTIFICATION_CATEGORIES.map((category) => category.id));

export function downloadEventIds(kind = "mod") {
    const prefix = kind === "update" ? "update" : kind === "dlc" ? "dlc" : "download";
    return {
        started: `${prefix}_started`,
        completed: `${prefix}_completed`,
        error: `${prefix}_error`,
        cancelled: `${prefix}_cancelled`
    };
}

export function downloadCategory(kind = "mod") {
    return kind === "update" ? "updates" : kind === "dlc" ? "dlcs" : "downloads";
}

export const DEFAULT_NOTIFICATION_SETTINGS = {
    enabled: true,
    position: "top-right",
    durationSeconds: 6,
    maxVisible: 4,
    animations: true,
    stickyCompleted: false,
    categories: Object.fromEntries(NOTIFICATION_CATEGORIES.map((category) => [category.id, true])),
    events: Object.fromEntries(NOTIFICATION_EVENTS.map((event) => [event.id, event.defaultEnabled]))
};

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

export function normalizeNotificationSettings(raw) {
    let parsed = raw;
    if (typeof raw === "string") {
        try {
            parsed = JSON.parse(raw || "{}");
        } catch {
            parsed = {};
        }
    }
    const input = parsed && typeof parsed === "object" ? parsed : {};
    const defaults = DEFAULT_NOTIFICATION_SETTINGS;

    const categories = { ...defaults.categories };
    if (input.categories && typeof input.categories === "object") {
        Object.keys(input.categories).forEach((id) => {
            if (CATEGORY_IDS.has(id)) {
                categories[id] = Boolean(input.categories[id]);
            }
        });
    }

    const events = { ...defaults.events };
    if (input.events && typeof input.events === "object") {
        Object.keys(input.events).forEach((id) => {
            if (EVENT_IDS.has(id)) {
                events[id] = Boolean(input.events[id]);
            }
        });
    }

    return {
        enabled: input.enabled !== false,
        position: NOTIFICATION_POSITIONS.includes(input.position) ? input.position : defaults.position,
        durationSeconds: clampNumber(input.durationSeconds, 2, 30, defaults.durationSeconds),
        maxVisible: Math.round(clampNumber(input.maxVisible, 1, 8, defaults.maxVisible)),
        animations: input.animations !== false,
        stickyCompleted: input.stickyCompleted === true,
        categories,
        events
    };
}

export function serializeNotificationSettings(settings) {
    return JSON.stringify(normalizeNotificationSettings(settings));
}

// ¿Debe mostrarse este aviso con las preferencias actuales? Los errores
// dependen además de la categoría «Errores y advertencias».
export function shouldNotify(settings, { category = "", eventId = "", type = "info" } = {}) {
    const normalized = normalizeNotificationSettings(settings);
    if (!normalized.enabled) {
        return false;
    }
    if (type === "error" && normalized.categories.errors === false) {
        return false;
    }
    if (category && CATEGORY_IDS.has(category) && normalized.categories[category] === false) {
        return false;
    }
    if (eventId && EVENT_IDS.has(eventId) && normalized.events[eventId] === false) {
        return false;
    }
    return true;
}

function cleanText(value, limit) {
    return String(value ?? "").trim().slice(0, limit);
}

export function createToast(input = {}, fallbackId = `toast-${Date.now()}`) {
    const type = TOAST_TYPES.includes(input.type) ? input.type : "info";
    const progress = input.progress === null || input.progress === undefined
        ? null
        : clampNumber(input.progress, 0, 100, 0);

    return {
        id: cleanText(input.id, 80) || fallbackId,
        type,
        title: cleanText(input.title, 120) || "Aviso",
        description: cleanText(input.description, 240),
        progress,
        category: CATEGORY_IDS.has(input.category) ? input.category : "",
        eventId: EVENT_IDS.has(input.eventId) ? input.eventId : "",
        actionLabel: cleanText(input.action?.label || input.actionLabel, 40),
        createdAt: Date.now()
    };
}

// Agrega respetando el máximo visible: primero salen los avisos terminados
// más viejos; uno en curso nunca se descarta por exceso de pila.
export function pushToast(list, toast, settings) {
    const normalized = normalizeNotificationSettings(settings);
    const max = normalized.maxVisible;
    const next = [...(Array.isArray(list) ? list : []).filter((entry) => entry.id !== toast.id), toast];

    while (next.length > max) {
        const removable = next.findIndex((entry) => entry.progress === null && entry.type !== "error");
        next.splice(removable === -1 ? 0 : removable, 1);
    }
    return next;
}

export function updateToast(list, id, patch = {}) {
    return (Array.isArray(list) ? list : []).map((entry) => {
        if (entry.id !== id) {
            return entry;
        }
        const next = { ...entry, ...patch };
        if (patch.progress !== undefined && patch.progress !== null) {
            next.progress = clampNumber(patch.progress, 0, 100, entry.progress ?? 0);
        }
        if (patch.title !== undefined) {
            next.title = cleanText(patch.title, 120) || entry.title;
        }
        if (patch.description !== undefined) {
            next.description = cleanText(patch.description, 240);
        }
        return next;
    });
}

export function dismissToast(list, id) {
    return (Array.isArray(list) ? list : []).filter((entry) => entry.id !== id);
}

// Ejemplos para la vista previa del tab Notificaciones. `title`/`description`
// se conservan como datos; la UI traduce `titleKey`/`descriptionKey`.
export function previewToasts() {
    return [
        { ...createToast({ id: "preview-progress", type: "progress", title: "Descargando mod", description: "Syndicate: The Empire", progress: 42 }, "preview-progress"), titleKey: "notifications.previewDownloading" },
        { ...createToast({ id: "preview-success", type: "success", title: "Descarga completa", description: "Neon Drift quedó instalado." }, "preview-success"), titleKey: "notifications.previewSuccess", descriptionKey: "notifications.previewSuccessDesc" },
        { ...createToast({ id: "preview-warning", type: "warning", title: "Descarga cancelada", description: "Podés volver a descargar cuando quieras." }, "preview-warning"), titleKey: "notifications.previewWarning", descriptionKey: "notifications.previewWarningDesc" },
        { ...createToast({ id: "preview-error", type: "error", title: "No se pudo guardar", description: "Revisá el espacio en disco e intentá de nuevo." }, "preview-error"), titleKey: "notifications.previewError", descriptionKey: "notifications.previewErrorDesc" },
        { ...createToast({ id: "preview-info", type: "info", title: "Carpeta Workshop lista", description: "E:\\Mods\\Prisma Workshop Folder" }, "preview-info"), titleKey: "workshop.createdTitle" }
    ];
}
