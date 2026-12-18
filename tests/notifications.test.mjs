import { readFileSync } from "node:fs";
import {
    DEFAULT_NOTIFICATION_SETTINGS,
    createToast,
    dismissToast,
    downloadCategory,
    downloadEventIds,
    normalizeNotificationSettings,
    previewToasts,
    pushToast,
    serializeNotificationSettings,
    shouldNotify,
    updateToast
} from "../src/utils/notifications.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) {
            console.log(`   ${detail}`);
        }
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

// ---------------------------------------------------------------------------
// Modelo puro
// ---------------------------------------------------------------------------

record("los settings por defecto avisan finales y errores, no inicios",
    DEFAULT_NOTIFICATION_SETTINGS.enabled === true
    && DEFAULT_NOTIFICATION_SETTINGS.events.download_completed === true
    && DEFAULT_NOTIFICATION_SETTINGS.events.download_started === false
    && DEFAULT_NOTIFICATION_SETTINGS.events.dlc_completed === true
    && DEFAULT_NOTIFICATION_SETTINGS.position === "top-right");

record("normalizeNotificationSettings tolera basura y acota rangos",
    (() => {
        const fromGarbage = normalizeNotificationSettings("no-json");
        const clamped = normalizeNotificationSettings({
            position: "center",
            durationSeconds: 999,
            maxVisible: 0,
            categories: { downloads: false, hack: true },
            events: { download_completed: false, nope: true }
        });
        return fromGarbage.enabled === true
            && clamped.position === "top-right"
            && clamped.durationSeconds === 30
            && clamped.maxVisible === 1
            && clamped.categories.downloads === false
            && clamped.categories.hack === undefined
            && clamped.events.download_completed === false
            && clamped.events.nope === undefined;
    })());

record("serialize + normalize es idempotente",
    (() => {
        const original = { enabled: false, position: "bottom-left", events: { dlc_completed: false } };
        const once = serializeNotificationSettings(original);
        return serializeNotificationSettings(JSON.parse(once)) === once;
    })());

record("shouldNotify respeta switches global, categoría, evento y errores",
    (() => {
        const base = { enabled: true, categories: {}, events: {} };
        const off = { enabled: false, categories: {}, events: {} };
        const catOff = { enabled: true, categories: { downloads: false }, events: {} };
        const eventOff = { enabled: true, categories: {}, events: { download_completed: false } };
        const errorsOff = { enabled: true, categories: { errors: false }, events: {} };
        return shouldNotify(base, { category: "downloads", eventId: "download_completed" }) === true
            && shouldNotify(off, { category: "downloads" }) === false
            && shouldNotify(catOff, { category: "downloads", eventId: "download_completed" }) === false
            && shouldNotify(catOff, { category: "dlcs", eventId: "dlc_completed" }) === true
            && shouldNotify(eventOff, { category: "downloads", eventId: "download_completed" }) === false
            && shouldNotify(errorsOff, { category: "downloads", type: "error" }) === false
            && shouldNotify(base, { category: "downloads", type: "error" }) === true;
    })());

record("createToast sanea tipo, progreso y textos",
    (() => {
        const toast = createToast({ id: "x", type: "banana", title: "T", progress: 150 }, "fallback");
        const noProgress = createToast({ type: "success", title: "Ok" }, "t2");
        return toast.type === "info"
            && toast.progress === 100
            && noProgress.progress === null
            && createToast({}, "fb").id === "fb";
    })());

record("pushToast respeta el máximo y no descarta en curso ni errores primero",
    (() => {
        const settings = { maxVisible: 2 };
        let list = [];
        list = pushToast(list, createToast({ id: "a", type: "success", title: "A" }), settings);
        list = pushToast(list, createToast({ id: "b", type: "progress", title: "B", progress: 10 }), settings);
        list = pushToast(list, createToast({ id: "c", type: "info", title: "C" }), settings);
        return list.length === 2 && list.some((t) => t.id === "b") && list.some((t) => t.id === "c")
            && !list.some((t) => t.id === "a");
    })());

record("updateToast clampea progreso y dismissToast filtra sin mutar",
    (() => {
        const list = [createToast({ id: "a", type: "progress", title: "A", progress: 10 })];
        const updated = updateToast(list, "a", { progress: 250, title: "Listo" });
        return updated[0].progress === 100
            && updated[0].title === "Listo"
            && list[0].progress === 10
            && dismissToast(updated, "a").length === 0
            && dismissToast(updated, "zz").length === 1;
    })());

record("downloadEventIds y downloadCategory separan mod, update y DLC",
    downloadEventIds("mod").completed === "download_completed"
    && downloadEventIds("update").completed === "update_completed"
    && downloadEventIds("dlc").cancelled === "dlc_cancelled"
    && downloadCategory("dlc") === "dlcs"
    && downloadCategory("update") === "updates"
    && downloadCategory("mod") === "downloads");

record("previewToasts trae un ejemplo de cada tipo",
    (() => {
        const types = previewToasts().map((toast) => toast.type);
        return types.includes("progress") && types.includes("success")
            && types.includes("warning") && types.includes("error") && types.includes("info");
    })());

// ---------------------------------------------------------------------------
// Cableado real
// ---------------------------------------------------------------------------

const notificationsCtx = source("../src/context/NotificationsContext.jsx");
const toasts = source("../src/components/Toasts.jsx");
const app = source("../src/App.jsx");
const downloadsCtx = source("../src/context/DownloadsContext.jsx");
const configuration = source("../src/components/Configuration.jsx");
const notificationSettings = source("../src/components/NotificationSettings.jsx");
const creator = source("../src/components/Creator.jsx");
const workshop = source("../src/components/WorkshopFolders.jsx");
const home = source("../src/components/Home.jsx");
const modPlayView = source("../src/components/ModPlayView.jsx");
const modView = source("../src/components/ModView.jsx");
const choiceDialog = source("../src/components/DownloadLocationDialog.jsx");
const dlcView = source("../src/components/DlcView.jsx");
const settingsUtil = source("../src/utils/settings.js");
const rust = source("../src-tauri/src/lib.rs");

record("App monta el provider y la pila de Toasts sobre todo el árbol",
    app.includes("NotificationsProvider")
    && app.includes("<Toasts />")
    && app.includes("import Toasts from \"./components/Toasts.jsx\""));

record("las preferencias de notificaciones persisten en settings",
    settingsUtil.includes("notifications: \"prisma-notifications\"")
    && notificationsCtx.includes("localStorage.setItem(SETTINGS_KEYS.notifications")
    && notificationsCtx.includes("normalizeNotificationSettings(readSetting(SETTINGS_KEYS.notifications))"));

record("las descargas actualizan un único Toast en curso y lo cierran al completar",
    downloadsCtx.includes("downloadEventIds(kind)")
    && downloadsCtx.includes("Descargando ${kindLabel}")
    && downloadsCtx.includes("Descarga cancelada")
    && downloadsCtx.includes("toastCreatedRef")
    && downloadsCtx.includes("progressInt"));

record("Configuración tiene tabs Workshop Folders y Notificaciones independientes",
    configuration.includes("{ key: \"workshop\", label: t(\"config.workshop\") }")
    && configuration.includes("{ key: \"notificaciones\", label: t(\"config.notificaciones\") }")
    && configuration.includes("configTab === \"workshop\"")
    && configuration.includes("<WorkshopFolders />")
    && notificationSettings.includes("updateSettings")
    && notificationSettings.includes("previewToasts()"));

record("la creación de Workshop Folder genera la carpeta física sin sobrescribir",
    rust.includes("join(\"Prisma Workshop Folder\")")
    && rust.includes("Ya existe «Prisma Workshop Folder» en esa ubicación"));

record("operaciones reales emiten Toasts: mods, invitaciones, workshop, escritorio, DLC y update",
    creator.includes("eventId: \"version_published\"")
    && creator.includes("eventId: \"dlc_created\"")
    && creator.includes("\"invitation_accepted\"")
    && creator.includes("eventId: \"invitation_received\"")
    && workshop.includes("eventId: \"workshop_created\"")
    && workshop.includes("eventId: \"workshop_error\"")
    && home.includes("eventId: \"folder_deleted\"")
    && modPlayView.includes("eventId: \"update_started\"")
    && dlcView.includes("startDownload({")
    && dlcView.includes("\"dlc\""));

record("Workshop Folders ya no referencia los estados inline eliminados",
    !workshop.includes("setNotice(")
    && !workshop.includes("setError(")
    && !workshop.includes("{error &&")
    && !workshop.includes("{notice &&")
    && workshop.includes("useNotifications()"));

record("la descarga en ModView pregunta destino si ya hay Workshop Folder",
    modView.includes("DownloadLocationDialog")
    && modView.includes("handleChooseCustomPath")
    && modView.includes("workshopFolderId: null")
    && downloadsCtx.includes("options.installPath")
    && choiceDialog.includes('t("download.customOption")')
    && choiceDialog.includes('t("download.defaultOption")'));

record("Toasts soporta progreso, acción contextual y descarte",
    toasts.includes("role=\"progressbar\"")
    && toasts.includes("toast.actionLabel")
    && toasts.includes("toast-action")
    && notificationsCtx.includes("runAction"));

record("el panel permite probar un aviso con progreso real", (() => {
    const panel = readFileSync(new URL("../src/components/NotificationSettings.jsx", import.meta.url), "utf8");
    return panel.includes("runProgressTest")
        && panel.includes("updateNotification(id, { progress: percent")
        && panel.includes('t("notifications.testProgress")');
})());

if (failed) {
    console.log("\nfallaron checks de toasts/workshop");
    process.exit(1);
}
console.log("toasts ok");
