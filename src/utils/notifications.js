// Sistema centralizado de notificaciones Toast. Modelo puro: catálogo de
// eventos notificables, preferencias tolerantes y operaciones sobre la pila.
// El contexto React (`NotificationsContext`) sólo guarda estado y temporiza;
// ningún módulo decide por su cuenta si algo debe avisarse.

export const TOAST_TYPES = ["info", "success", "warning", "error", "progress"];

export const NOTIFICATION_POSITIONS = ["top-right", "top-left", "bottom-right", "bottom-left"];

export const NOTIFICATION_CATEGORIES = [
    { id: "downloads", label: "Descargas" },
    { id: "updates", label: "Actualizaciones" },
    { id: "dlcs", label: "DLCs" },
    { id: "mods", label: "Administración de mods" },
    { id: "desktop", label: "Escritorio y carpetas" },
    { id: "community", label: "Comunidad e invitaciones" },
    { id: "workshop", label: "Carpetas Workshop" },
    { id: "errors", label: "Errores y advertencias" },
    { id: "system", label: "Sistema y launcher" }
];

// Eventos individuales. Cada uno puede apagarse sin tocar su categoría.
// Los defaults están pensados para avisar lo importante sin generar ruido:
// inicios de descarga silenciosos, finales y errores visibles.
export const NOTIFICATION_EVENTS = [
    { id: "download_started", category: "downloads", label: "Cuando comienza una descarga", defaultEnabled: false },
    { id: "download_completed", category: "downloads", label: "Cuando termina una descarga", defaultEnabled: true },
    { id: "download_error", category: "downloads", label: "Cuando una descarga falla", defaultEnabled: true },
    { id: "download_cancelled", category: "downloads", label: "Cuando se cancela una descarga", defaultEnabled: true },
    { id: "update_started", category: "updates", label: "Cuando comienza una actualización", defaultEnabled: false },
    { id: "update_completed", category: "updates", label: "Cuando termina una actualización", defaultEnabled: true },
    { id: "update_error", category: "updates", label: "Cuando una actualización falla", defaultEnabled: true },
    { id: "update_cancelled", category: "updates", label: "Cuando se cancela una actualización", defaultEnabled: false },
    { id: "dlc_started", category: "dlcs", label: "Cuando comienza un DLC", defaultEnabled: false },
    { id: "dlc_completed", category: "dlcs", label: "Cuando termina un DLC", defaultEnabled: true },
    { id: "dlc_error", category: "dlcs", label: "Cuando un DLC falla", defaultEnabled: true },
    { id: "dlc_cancelled", category: "dlcs", label: "Cuando se cancela un DLC", defaultEnabled: false },
    { id: "mod_created", category: "mods", label: "Al crear un mod", defaultEnabled: true },
    { id: "mod_updated", category: "mods", label: "Al editar un mod", defaultEnabled: false },
    { id: "version_published", category: "mods", label: "Al publicar una versión", defaultEnabled: true },
    { id: "media_published", category: "mods", label: "Al publicar multimedia", defaultEnabled: false },
    { id: "dlc_created", category: "mods", label: "Al crear un DLC", defaultEnabled: true },
    { id: "dlc_deleted", category: "mods", label: "Al eliminar un DLC", defaultEnabled: false },
    { id: "folder_created", category: "desktop", label: "Al crear una carpeta del escritorio", defaultEnabled: false },
    { id: "folder_deleted", category: "desktop", label: "Al eliminar una carpeta del escritorio", defaultEnabled: true },
    { id: "workshop_created", category: "workshop", label: "Al crear una Carpeta Workshop", defaultEnabled: true },
    { id: "workshop_removed", category: "workshop", label: "Al quitar una Carpeta Workshop", defaultEnabled: true },
    { id: "workshop_default_changed", category: "workshop", label: "Al cambiar la Carpeta Workshop predeterminada", defaultEnabled: false },
    { id: "workshop_error", category: "workshop", label: "Errores de Carpetas Workshop", defaultEnabled: true },
    { id: "invitation_received", category: "community", label: "Al recibir una invitación", defaultEnabled: true },
    { id: "invitation_accepted", category: "community", label: "Al aceptar una invitación", defaultEnabled: true },
    { id: "invitation_declined", category: "community", label: "Al rechazar una invitación", defaultEnabled: false },
    { id: "system_ready", category: "system", label: "Avisos del sistema", defaultEnabled: true }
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

// Ejemplos para la vista previa del tab Notificaciones.
export function previewToasts() {
    return [
        createToast({ id: "preview-progress", type: "progress", title: "Descargando mod", description: "Syndicate: The Empire", progress: 42 }, "preview-progress"),
        createToast({ id: "preview-success", type: "success", title: "Descarga completa", description: "Neon Drift quedó instalado." }, "preview-success"),
        createToast({ id: "preview-warning", type: "warning", title: "Descarga cancelada", description: "Podés volver a descargar cuando quieras." }, "preview-warning"),
        createToast({ id: "preview-error", type: "error", title: "No se pudo guardar", description: "Revisá el espacio en disco e intentá de nuevo." }, "preview-error"),
        createToast({ id: "preview-info", type: "info", title: "Carpeta Workshop lista", description: "E:\\Mods\\Prisma Workshop Folder" }, "preview-info")
    ];
}
