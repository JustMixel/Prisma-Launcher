import { readFileSync } from "node:fs";
import {
    MEDIA_DEFAULT_NOTICE,
    buildMediaNotice,
    createMediaItem,
    createPublication,
    formatTimeLeft,
    insertMediaItem,
    nextReleaseAt,
    parsePublicationList,
    resolvePublicationStatus,
    serializePublications
} from "../src/utils/mediaPublishing.js";
import {
    compareVersionNumbers,
    countPendingVersions,
    hasPendingUpdate,
    isDuplicateVersion,
    isEditableVersion,
    latestVersionId,
    normalizeVersionEntry,
    resolveVersionStatus,
    sortVersions
} from "../src/utils/versionHistory.js";
import {
    hasAdminPrivileges,
    hasFounderPrivileges,
    resolveDynamicRole
} from "../src/utils/roles.js";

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

const NOW = new Date("2026-12-14T12:00:00.000Z").getTime();
const inDays = (days) => new Date(NOW + days * 86400000).toISOString();

// ---------------------------------------------------------------------------
// Modelo de publicaciones multimedia
// ---------------------------------------------------------------------------

record("una publicación con items sin fecha queda publicada; sin items, borrador",
    (() => {
        const published = createPublication({ modId: "1", items: [{ url: "a.png" }] });
        const draft = createPublication({ modId: "1", items: [] });
        return resolvePublicationStatus(published, NOW) === "published"
            && resolvePublicationStatus(draft, NOW) === "draft";
    })());

record("el estado se deriva de releaseAt y nunca se persiste",
    (() => {
        const scheduled = createPublication({ modId: "1", items: [{ url: "a.png" }], releaseAt: inDays(3) });
        const past = createPublication({ modId: "1", items: [{ url: "a.png" }], releaseAt: inDays(-1) });
        const serialized = serializePublications([scheduled]);
        return resolvePublicationStatus(scheduled, NOW) === "scheduled"
            && resolvePublicationStatus(past, NOW) === "published"
            && !serialized.includes("\"status\"");
    })());

record("los items descartan url vacía y normalizan tipo desconocido a imagen",
    (() => {
        const publication = createPublication({
            modId: "1",
            items: [{ url: "" }, { url: "ok.png", kind: "audio" }]
        });
        return publication.items.length === 1
            && publication.items[0].kind === "image"
            && publication.items[0].url === "ok.png";
    })());

record("createMediaItem recorta textos largos y usa thumb = url por defecto",
    (() => {
        const item = createMediaItem({ url: "x.png", title: "t".repeat(500) });
        return item.title.length === 120 && item.thumb === "x.png";
    })());

// ---------------------------------------------------------------------------
// Aviso de contenido programado
// ---------------------------------------------------------------------------

record("buildMediaNotice arma el mensaje con el tiempo del próximo estreno",
    (() => {
        const notice = buildMediaNotice([
            {
                id: "p1",
                modId: "1",
                items: [{ url: "a.png" }],
                releaseAt: inDays(2),
                showDates: true
            }
        ], NOW);
        return notice !== null
            && notice.message.startsWith("Nuevas imágenes y videos estarán disponibles en")
            && notice.message.includes("2 d")
            && notice.message === MEDIA_DEFAULT_NOTICE.replace("{time}", notice.time);
    })());

record("buildMediaNotice no expone fechas si el autor las ocultó",
    buildMediaNotice([
        { id: "p1", modId: "1", items: [{ url: "a.png" }], releaseAt: inDays(2), showDates: false }
    ], NOW) === null);

record("buildMediaNotice ignora publicaciones ya liberadas",
    buildMediaNotice([
        { id: "p1", modId: "1", items: [{ url: "a.png" }], releaseAt: inDays(-1), showDates: true }
    ], NOW) === null);

record("nextReleaseAt toma el estreno más cercano",
    nextReleaseAt([
        { id: "p1", modId: "1", items: [{ url: "a.png" }], releaseAt: inDays(5) },
        { id: "p2", modId: "1", items: [{ url: "b.png" }], releaseAt: inDays(2) }
    ], NOW) === inDays(2));

record("formatTimeLeft usa la unidad más alta con valor",
    formatTimeLeft(inDays(1), NOW) === "1 d"
    && formatTimeLeft(new Date(NOW + 3 * 3600000).toISOString(), NOW) === "3 h"
    && formatTimeLeft(new Date(NOW + 45 * 60000).toISOString(), NOW) === "45 min"
    && formatTimeLeft(inDays(-1), NOW) === "");

// ---------------------------------------------------------------------------
// Orden relativo de los assets publicados
// ---------------------------------------------------------------------------

record("insertMediaItem respeta inicio, fin y anclas conocidas",
    (() => {
        const base = [{ id: "a" }, { id: "b" }, { id: "c" }];
        const start = insertMediaItem(base, { id: "x" }, { mode: "start" });
        const end = insertMediaItem(base, { id: "x" }, { mode: "end" });
        const before = insertMediaItem(base, { id: "x" }, { mode: "before", anchorId: "b" });
        const after = insertMediaItem(base, { id: "x" }, { mode: "after", anchorId: "b" });
        const missing = insertMediaItem(base, { id: "x" }, { mode: "after", anchorId: "zz" });
        return start[0].id === "x"
            && end[end.length - 1].id === "x"
            && before.findIndex((entry) => entry.id === "x") === 1
            && after.findIndex((entry) => entry.id === "x") === 2
            && missing[missing.length - 1].id === "x"
            && base.length === 3;
    })());

record("parsePublicationList sanea JSON roto y descarta ids repetidos",
    (() => {
        const raw = JSON.stringify([
            { id: "ok", modId: "1", items: [{ url: "a.png" }] },
            { id: "ok", modId: "1", items: [{ url: "b.png" }] }
        ]);
        return parsePublicationList("no-json").length === 0
            && parsePublicationList(raw).length === 1;
    })());

// ---------------------------------------------------------------------------
// Historial de versiones
// ---------------------------------------------------------------------------

record("compareVersionNumbers ordena por segmento numérico",
    compareVersionNumbers("1.10.0", "1.9.9") === 1
    && compareVersionNumbers("1.0", "1.0.0") === 0
    && compareVersionNumbers("2.0", "10.0") === -1);

record("sortVersions pone primero la más reciente por fecha de creación",
    (() => {
        const ordered = sortVersions([
            { id: "old", version: "1.0.0", createdAt: "2026-01-01T00:00:00.000Z" },
            { id: "new", version: "1.1.0", createdAt: "2026-06-01T00:00:00.000Z" }
        ]);
        return ordered[0].id === "new" && ordered[1].id === "old";
    })());

record("sólo son editables la versión más reciente y las programadas",
    (() => {
        const versions = [
            { id: "a", version: "1.0.0", createdAt: "2026-01-01T00:00:00.000Z", releaseAt: inDays(-10) },
            { id: "c", version: "1.0.5", createdAt: "2026-03-01T00:00:00.000Z", releaseAt: inDays(3) },
            { id: "b", version: "1.1.0", createdAt: "2026-06-01T00:00:00.000Z", releaseAt: inDays(-1) }
        ];
        return latestVersionId(versions) === "b"
            && isEditableVersion(versions, "b", NOW)
            && isEditableVersion(versions, "c", NOW)
            && !isEditableVersion(versions, "a", NOW);
    })());

record("isDuplicateVersion detecta colisión de nombre o número e ignora la propia entrada",
    (() => {
        const versions = [{ id: "a", name: "Sinister", version: "1.0.0" }];
        return isDuplicateVersion(versions, { name: "sinister", version: "2.0.0" })
            && isDuplicateVersion(versions, { name: "Otra", version: "1.0.0" })
            && !isDuplicateVersion(versions, { name: "Otra", version: "2.0.0" })
            && !isDuplicateVersion(versions, { name: "sinister", version: "1.0.0" }, "a");
    })());

record("resolveVersionStatus y hasPendingUpdate marcan programadas pendientes",
    (() => {
        const versions = [
            { id: "a", version: "1.0.0", releaseAt: inDays(-1) },
            { id: "b", version: "1.1.0", releaseAt: inDays(4) }
        ];
        return resolveVersionStatus(versions[0], NOW) === "published"
            && resolveVersionStatus(versions[1], NOW) === "scheduled"
            && countPendingVersions(versions, NOW) === 1
            && hasPendingUpdate(normalizeVersions(versions), NOW) === true;
    })());

function normalizeVersions(versions) {
    return versions.map((entry) => normalizeVersionEntry(entry, entry.id));
}

record("normalizeVersionEntry recorta y conserva showCountdown por defecto",
    (() => {
        const entry = normalizeVersionEntry({ name: "n".repeat(200) }, "v1");
        return entry.id === "v1" && entry.name.length === 80 && entry.showCountdown === true;
    })());

// ---------------------------------------------------------------------------
// Cableado real del código
// ---------------------------------------------------------------------------

const creatorRoutes = source("../server/mock/creatorRoutes.snapshot.js");
const launcherRoutes = source("../server/mock/launcherRoutes.snapshot.js");
const modMedia = source("../server/mock/modMedia.snapshot.js");
const modView = source("../src/components/ModView.jsx");
const updateMod = source("../src/components/UpdateMod/UpdateMod.jsx");
const creator = source("../src/components/Creator.jsx");
const creatorApi = source("../src/utils/creatorApi.js");
const versionHistoryUi = source("../src/components/UpdateMod/VersionHistory.jsx");
const updateModCss = source("../src/components/UpdateMod/UpdateMod.module.css");
const accountSettings = source("../src/components/AccountSettings.jsx");
const profileEditor = source("../src/components/ProfileEditor.jsx");
const store = source("../src/components/Store.jsx");
const userProfileUi = source("../src/components/UserProfile.jsx");

record("el backend expone versiones y media independientes en el proyecto",
    creatorRoutes.includes("/creator/projects/:id/versions")
    && creatorRoutes.includes("/creator/projects/:id/media")
    && creatorRoutes.includes("'duplicate_version'")
    && creatorRoutes.includes("'version_locked'")
    && creatorRoutes.includes("mediaPublications"));

record("las publicaciones se vuelcan al catálogo y la ruta de detalle trae el aviso",
    modMedia.includes("export function applyToCatalog")
    && modMedia.includes("export function scheduleFor")
    && launcherRoutes.includes("applyToCatalog(req.params.id)")
    && launcherRoutes.includes("detail.media.schedule = scheduleFor(req.params.id)"));

record("el cliente tiene helpers para versiones y media",
    creatorApi.includes("createProjectVersion")
    && creatorApi.includes("updateProjectVersion")
    && creatorApi.includes("deleteProjectVersion")
    && creatorApi.includes("createProjectMedia")
    && creatorApi.includes("deleteProjectMedia"));

record("el panel de Actualizar Mod usa los colores de Nuevo Mod (meta-panel)",
    updateModCss.includes("background-color: rgba(10, 10, 9, 0.92)")
    && updateModCss.includes("border: 1px solid rgba(255, 255, 255, 0.1)")
    && updateModCss.includes("background-color: rgba(18, 18, 17, 0.92)")
    && !updateModCss.includes("background-color: var(--c-gris-4, #1e1e1e);\n    border: 1px solid var(--c-gris-6"));

record("el engranaje del PCN abre la configuración de la cuenta sin duplicar el perfil",
    creator.includes('setView("accountSettings")')
    && creator.includes('aria-label={t("creator.accountSettings")}')
    && creator.includes("<AccountSettings")
    && !accountSettings.includes("updateAccountPassword")
    && profileEditor.includes("updateAccountPassword")
    && accountSettings.includes('t("accountSettings.statusTitle")')
    && accountSettings.includes('t("accountSettings.editPublicProfile")')
    && !accountSettings.includes("Foto de Perfil")
    && !accountSettings.includes("Tu nombre público")
    && creatorApi.includes("export function updateAccountPassword")
    && creatorRoutes.includes("router.patch('/users/:userId/password'"));

record("el rol visible es dinámico y el Administrador está por debajo del Fundador",
    resolveDynamicRole({ role: "member", activated: true }, { hasPublishedProject: true }) === "developer"
    && resolveDynamicRole({ role: "member", activated: true }, { isTesting: true }) === "tester"
    && resolveDynamicRole({ role: "developer", activated: true }, {}) === "activated"
    && resolveDynamicRole({ role: "administrator" }, { hasPublishedProject: true }) === "administrator"
    && resolveDynamicRole({ role: "Founder" }, {}) === "Founder"
    && hasAdminPrivileges({ role: "administrator" })
    && hasAdminPrivileges({ role: "Founder" })
    && !hasAdminPrivileges({ role: "developer" })
    && hasFounderPrivileges({ role: "Founder" })
    && !hasFounderPrivileges({ role: "administrator" }));

record("sin sección Administración en el PCN; el ascenso vive en el menú del perfil",
    !creator.includes('sectionToggle("admin", "Administración")')
    && !creator.includes("handleSanctionUser")
    && !creator.includes("handleRemoveStoreMod")
    && !creator.includes("Mods de la Store")
    && userProfileUi.includes("Hacer administrador")
    && userProfileUi.includes("handlePromoteProfile")
    && userProfileUi.includes("Sancionar funciones…")
    && creatorRoutes.includes("router.patch('/users/:userId/status'")
    && creatorRoutes.includes("router.delete('/creator/store-mods/:id'")
    && creatorRoutes.includes("canAdministerNetwork")
    && creatorRoutes.includes("cannot_sanction_self")
    && creatorApi.includes("export function updateUserStatus")
    && creatorApi.includes("export function removeStoreMod")
    && creatorApi.includes("export function updateUserRole")
    && creatorRoutes.includes("router.patch('/users/:userId/role'")
    && creatorRoutes.includes("cannot_change_own_role"));

record("la Store muestra el listado general de mods baneados para administración",
    creatorRoutes.includes("router.get('/creator/moderated-mods'")
    && creatorApi.includes("export function fetchModeratedMods")
    && store.includes("setShowModeratedMods(true)")
    && store.includes("globalScope"));

record("cada sección de la home del PCN tiene su propio buscador",
    creator.includes("function renderSectionSearch")
    && creator.includes('renderSectionSearch("requests", t("pcn.requests"))')
    && creator.includes('renderSectionSearch("ownMods", t("pcn.ownMods"))')
    && creator.includes('renderSectionSearch("testing", t("pcn.testing"))')
    && creator.includes("filteredOwnMods")
    && creator.includes("filteredTesting")
    && creator.includes("filteredRequests"));

record("las secciones de la home del PCN se pueden contraer y desplegar",
    creator.includes("pcn-collapsed-sections")
    && creator.includes("function toggleSection")
    && creator.includes('sectionToggle("requests", t("pcn.requests"))')
    && !creator.includes("Tus requests")
    && creator.includes('sectionToggle("ownMods", t("pcn.ownMods"))')
    && creator.includes('sectionToggle("testing", t("pcn.testing"))'));

record("Actualizar Mod tiene botón Volver a la lista de proyectos",
    updateMod.includes('className={styles["backBtn"]}')
    && updateMod.includes('aria-label={t("updateMod.backAria")}')
    && updateMod.includes("onClick={onCancel}"));

record("el historial sólo muestra acciones en la más reciente y en las programadas",
    versionHistoryUi.includes("isEditableVersion(versions, version.id)")
    && versionHistoryUi.includes("onEditVersion")
    && versionHistoryUi.includes('t("versions.deleteConfirm")')
    && !versionHistoryUi.includes("disabled={!editable"));

record("UpdateMod integra la multimedia en la sección Videos e imágenes, sin tab separado",
    updateMod.includes('{ key: "version", label: t("updateMod.tabVersions") }')
    && !updateMod.includes('label: "Versiones creadas"')
    && updateMod.includes('t("updateMod.newVersion")')
    && updateMod.includes("startEditVersion")
    && creatorRoutes.includes("targetRelease > Date.now()")
    && updateMod.includes('{t("dlcPublish.videosImages")}</h2>')
    && updateMod.includes('t("updateMod.mediaEmptySubtitle")')
    && updateMod.includes('t("dlcPublish.newImageTile")')
    && updateMod.includes('t("dlcPublish.newVideoTile")')
    && updateMod.includes("isUpdateFormEmpty")
    && updateMod.includes("handlePublishMediaOnly")
    && !updateMod.includes("{ key: \"media\"")
    && !updateMod.includes("MediaPublishing")
    && updateMod.includes("isDuplicateVersion"));

record("las tiles se reordenan arrastrando con el mouse (puntero, no HTML5 DnD)",
    updateMod.includes("beginTileDrag")
    && updateMod.includes("handleTilePointerMove")
    && updateMod.includes("data-media-tile")
    && updateMod.includes("media-drag-ghost")
    && !updateMod.includes("onDragStart={beginTileDrag")
    && !updateMod.includes("handleShotDragOver"));

record("Creator registra la versión y resalta el icono con una programada pendiente",
    creator.includes("createProjectVersion")
    && creator.includes("mediaSequenceFor")
    && creator.includes("update-action-pending")
    && creator.includes("hasPendingUpdate")
    && creator.includes("import { hasPendingUpdate } from \"../utils/versionHistory.js\""));

record("ModView muestra el aviso de media programada",
    modView.includes("media?.schedule")
    && modView.includes("mediaScheduleTime")
    && modView.includes("Nuevas imágenes y videos estarán disponibles en"));

record("Subir Mod arrastra capturas y videos con el mismo mecanismo y tile de alta",
    creator.includes("function beginMediaDrag(event, kind, index)")
    && creator.includes('onPointerDown={(event) => beginMediaDrag(event, "shot", index)}')
    && creator.includes('onPointerDown={(event) => beginMediaDrag(event, "video", index)}')
    && creator.includes("data-video-index={index}")
    && (creator.match(/styles\["shot-add"\]/g) || []).length === 2);

record("el preview de media replica el arrastre y las tiles de alta de Subir Mod",
    creator.includes("onReorderScreenshots")
    && creator.includes("onReorderVideos")
    && source("../src/components/CreatorPreview.jsx").includes('beginMediaDrag(event, "shot", index)')
    && source("../src/components/CreatorPreview.jsx").includes('beginMediaDrag(event, "video", index)')
    && source("../src/components/CreatorPreview.jsx").includes("data-preview-media")
    && (source("../src/components/CreatorPreview.jsx").match(/styles\["media-add"\]/g) || []).length === 2);

record("Subir Mod sube el paquete al fileserver antes de guardar",
    creator.includes("await uploadPackage(form.packagePath")
    && creator.includes("packageDownloadUrl || form.downloadMain.trim()")
    && creator.includes('t("creator.uploadError"'));

record("la subida nueva sigue en segundo plano con card de progreso y badge PCN",
    source("../src/context/UploadsContext.jsx").includes("startProjectUpload")
    && source("../src/context/UploadsContext.jsx").includes("uploadPackage(filePath")
    && source("../src/context/UploadsContext.jsx").includes('jsonOptions("POST"')
    && creator.includes("startProjectUpload({")
    && creator.includes('t("pcn.uploadingPercent"')
    && creator.includes("upload-bar-fill")
    && source("../src/App.jsx").includes("pcnBadgeNotifications")
    && source("../src/App.jsx").includes("download-badge")
    && source("../src/components/AccountSettings.jsx").includes("prisma-pcn-badge-setting"));

record("la subida se puede pausar y reanudar sin perder las partes enviadas",
    source("../src/utils/fileserver/storageManager.js").includes("waitIfPaused")
    && source("../src/utils/fileserver/storageManager.js").includes("await waitIfPaused?.()")
    && source("../src/context/UploadsContext.jsx").includes("function createPauseControl")
    && source("../src/context/UploadsContext.jsx").includes("const pauseUpload")
    && source("../src/context/UploadsContext.jsx").includes("const resumeUpload")
    && creator.includes('t("pcn.resumeUpload")'));

record("el badge del PCN también avisa novedades de mods en testing",
    source("../src/App.jsx").includes("prisma-pcn-seen-testing")
    && source("../src/App.jsx").includes("setTestingNews")
    && source("../src/App.jsx").includes("pcnBadgeCount = activeUploadCount + pendingRequests + testingNews"));

record("una subida cerrada con el launcher se reanuda al abrir",
    source("../src/context/UploadsContext.jsx").includes("prisma-resumable-uploads")
    && source("../src/context/UploadsContext.jsx").includes("onCheckpoint")
    && source("../src/context/UploadsContext.jsx").includes("resume: record.checkpoint")
    && source("../src/context/UploadsContext.jsx").includes("pcnAutoResumeUploads")
    && source("../src/context/UploadsContext.jsx").includes('status: error ? "error" : "interrupted"')
    && source("../src/utils/fileserver/storageManager.js").includes("const resumed = resume && resume.uploadId")
    && source("../src/utils/fileserver/storageManager.js").includes("onCheckpoint?.({")
    && source("../src/utils/fileserver/storageManager.js").includes("completedNumbers.has(part.partNumber)"));

record("la lectura de chunks usa el nombre de argumento que espera Rust",
    source("../src/utils/fileserver/s3.js").includes('invoke("read_file_chunk", { path, offset, len: length })')
    && source("../src-tauri/src/lib.rs").includes("fn read_file_chunk(path: &str, offset: u64, len: u64)"));

record("una subida fallida se puede reintentar, editar o eliminar",
    source("../src/utils/fileserver/storageManager.js").includes("resume = null,")
    && source("../src/utils/fileserver/storageManager.js").includes("onCheckpoint = null")
    && source("../src/context/UploadsContext.jsx").includes("lastError")
    && source("../src/context/UploadsContext.jsx").includes("getUploadRecord")
    && creator.includes('t("pcn.retryUpload")')
    && creator.includes('t("pcn.editUpload")')
    && creator.includes("function editUpload(upload)")
    && creator.includes("setUploadMenu({ x: event.clientX, y: event.clientY, upload })"));

record("borrar un mod guarda antes un reporte con su data", (() => {
    const moderationRoutes = source("../server/Routes/mysqlModerationRoutes.js");
    return moderationRoutes.includes("mod_deletion_reports")
        && moderationRoutes.includes("buildModDeletionReport")
        && moderationRoutes.includes("JSON.stringify(report)")
        && moderationRoutes.includes("reportId: reportResult.insertId")
        && moderationRoutes.includes("router.get('/creator/store-mods/:id/report'")
        && source("../server/db/mysql/migrations/026_mod_deletion_reports.sql").includes("payload             JSON NOT NULL");
})());

record("el reporte de borrado sólo lo ve la administración del reino", (() => {
    const moderationRoutes = source("../server/Routes/mysqlModerationRoutes.js");
    const start = moderationRoutes.indexOf("'/creator/store-mods/:id/report'");
    const route = start === -1 ? "" : moderationRoutes.slice(start, start + 700);
    return route.includes("isAdminRole(req.sessionUser.role)")
        && route.includes("WHERE server_id = ? AND mod_public_id = ?");
})());

if (failed) {
    console.log("\nfallaron checks de PCN media");
    process.exit(1);
}
console.log("pcn media ok");
