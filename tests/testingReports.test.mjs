import { readFileSync } from "node:fs";
import express from "../server/node_modules/express/index.js";
import creatorRouter from "../server/mock/creatorRoutes.snapshot.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "✅" : "❌"} ${name}`);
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

const testing = source("../src/components/UpdateMod/Testing.jsx");
const reportsView = source("../src/components/UpdateMod/TestingReports.jsx");
const postEditorSource = source("../src/components/PostEditor.jsx");
const testingCss = source("../src/components/UpdateMod/Testing.module.css");
const creator = source("../src/components/Creator.jsx");
const routes = source("../server/mock/creatorRoutes.snapshot.js");
const api = source("../src/utils/creatorApi.js");
const packageJson = JSON.parse(source("../package.json"));

// ---------------------------------------------------------------------------
// Contrato del cliente
// ---------------------------------------------------------------------------

record("los reportes no usan almacenamiento del equipo del usuario",
    !/localStorage|sessionStorage|indexedDB/.test(reportsView));

record("Testing delega el tab Reportes en su propio componente",
    testing.includes("<TestingReports")
    && testing.includes("projectId={projectId}")
    && testing.includes('import TestingReports from "./TestingReports.jsx"')
    && !testing.includes("INITIAL_REPORTS")
    && !testing.includes("Limpiar reportes")
    && !creator.includes("onClearReports"));

record("el tab Reportes carga desde la API y persiste cada cambio",
    reportsView.includes("fetchReports(projectId)")
    && ["createReportSection", "updateReportSection", "deleteReportSection", "moveReport", "deleteReport", "bulkReports"]
        .every((fn) => reportsView.includes(`${fn}(projectId`) && api.includes(`export function ${fn}`)));

record("el propietario puede borrar reportes sueltos y en lote",
    reportsView.includes("askDeleteReports")
    && reportsView.includes("confirmDeleteReports")
    && reportsView.includes('t("reports.deleteReport")')
    && api.includes('reportsUrl(projectId, "/bulk")')
    && routes.includes("router.delete('/creator/projects/:id/reports/:reportId'")
    && routes.includes("router.post('/creator/projects/:id/reports/bulk'"));

record("la selección múltiple tiene checkbox por reporte, seleccionar visibles y barra de acciones",
    reportsView.includes("reportCheckbox")
    && reportsView.includes("toggleSelectAll")
    && reportsView.includes("selectionBar")
    && reportsView.includes('t("reports.addToTodo")')
    && reportsView.includes('t("reports.deleteReport")'));

record("las secciones de reportes viven en un sidebar a la derecha",
    reportsView.indexOf("styles.reportsMain") !== -1
    && reportsView.indexOf("styles.reportsMain") < reportsView.indexOf("styles.sectionSidebar")
    && reportsView.includes('t("testing.createSection")')
    && reportsView.includes('t("reports.allSections")')
    && reportsView.includes('t("reports.noSection")'));

record("las secciones se crean, renombran y borran contra la API",
    reportsView.includes("createReportSection(projectId, name)")
    && reportsView.includes("updateReportSection(projectId, section.id, name)")
    && reportsView.includes("deleteReportSection(projectId, section.id)")
    && reportsView.includes("requestDeleteSection")
    && reportsView.includes("renamingSectionId"));

record("borrar una sección con reportes pide confirmación y muestra la cantidad",
    reportsView.includes("deleteSectionTarget")
    && reportsView.includes("reports.sectionDeleteText")
    && reportsView.includes("reports.countOne")
    && reportsView.includes('role="dialog"')
    && testingCss.includes(".modalOverlay"));

record("el detalle del reporte muestra foto, título, cuerpo y acciones",
    reportsView.includes("detailReport.image")
    && reportsView.includes("reportDetailBody")
    && reportsView.includes("detailReport.name")
    && reportsView.includes("saveDetailSection")
    && reportsView.includes("moveReport(projectId, detailReport.id, sectionId)"));

record("el detalle permite añadir a To-Do List, mover de sección y eliminar",
    reportsView.includes("openTodo([detailReport.id])")
    && reportsView.includes("askDeleteReports([detailReport.id])")
    && reportsView.includes("detailSectionId"));

record("«Añadir a To-Do List» pide el nombre de la tarea y la sección del Kanban",
    reportsView.includes("todoTitle")
    && reportsView.includes('t("reports.todoTaskName")')
    && reportsView.includes("kanbanSections")
    && reportsView.includes("fetchKanban(projectId)")
    && reportsView.includes("newSectionName")
    && reportsView.includes("onKanbanChange"));

record("borrar una sección del Kanban muestra la cantidad de tareas en un recuadro",
    testing.includes("deleteSectionTarget")
    && testing.includes('t("testing.deleteSectionText", { name: deleteSectionTarget.name, count: deleteSectionTarget.tasks.length })')
    && testing.includes("kanban-section-delete-title")
    && !testing.includes("sectionConfirmText"));

record("el alta reutiliza el editor de Comunidad, la portada y la galería del cuerpo",
    reportsView.includes('import PostEditor from "../PostEditor.jsx"')
    && reportsView.includes('import CustomFileDialog, { IMAGE_FILTERS } from "../CustomFileDialog.jsx"')
    && reportsView.includes('invoke("read_file_as_data_url"')
    && reportsView.includes("createReport(projectId")
    && reportsView.includes('t("reports.coverTitle")')
    && reportsView.includes('t("reports.bodyImages")')
    && reportsView.includes("reportBodyImages"),
    "el formulario de reportes no reutiliza PostEditor o le faltan portada/galería");

record("el detalle del reporte conserva cuerpo rico, galería y etiquetas",
    reportsView.includes("detailReport.html")
    && reportsView.includes("reportRichBody")
    && reportsView.includes("detailReport.images")
    && reportsView.includes("detailReport.attachments")
    && reportsView.includes("reportTagRow")
    && !reportsView.includes("VISIBILITY_LABELS"),
    "el detalle no muestra cuerpo rico, etiquetas o galería, o sigue mostrando visibilidad");

record("los reportes no ofrecen visibilidad: el alta fija público",
    reportsView.includes("showVisibility={false}")
    && reportsView.includes('visibility: "public"')
    && !reportsView.includes("VISIBILITY_LABELS")
    && postEditorSource.includes("showVisibility = true")
    && postEditorSource.includes('visibility: showVisibility ? visibility : "public"')
    && routes.includes("const visibility = 'public';")
    && !routes.includes("REPORT_VISIBILITIES"),
    "el contrato de reportes sigue negociando visibilidad");

record("las etiquetas se buscan, se muestran en la tarjeta y en el buscador",
    reportsView.includes('{ value: "tags", labelKey: "reports.searchTags" }')
    && reportsView.includes('searchField === "tags"')
    && reportsView.includes('Array.isArray(report.tags) ? report.tags.join(" ") : ""')
    && reportsView.includes("reports.searchPlaceholder")
    && reportsView.includes("reportCardTags")
    && testingCss.includes(".reportCardTag"),
    "falta el filtro por etiquetas o la etiqueta visible en la tarjeta");

record("las imágenes del cuerpo se insertan en el cursor y viajan como token",
    reportsView.includes("editorRef.current?.insertImage")
    && reportsView.includes("editorRef.current?.removeImage")
    && reportsView.includes("collectInlineImages(payload.source")
    && reportsView.includes("report-image://")
    && reportsView.includes("imageTokens={composerImages}")
    && reportsView.includes('defaultFormat="html"')
    && reportsView.includes('t("reports.uploadImage")')
    && reportsView.includes('composerDraft.url.trim() && !composerDraft.url.startsWith("data:")')
    && !reportsView.includes("Sin descripción")
    && reportsView.includes("Imagen${")
    && reportsView.includes("addBodyImageByUrl")
    && postEditorSource.includes("insertImageAtCursor")
    && postEditorSource.includes("removeImageFromSource")
    && postEditorSource.includes("imageTokens = []")
    && postEditorSource.includes("defaultFormat = null")
    && postEditorSource.includes("expandImageTokens")
    && postEditorSource.includes("tokenizeImageSources")
    && postEditorSource.includes("token: `report-image://${entry.id}`")
    && postEditorSource.includes("useImperativeHandle(ref")
    && routes.includes("REPORT_IMAGE_TOKEN")
    && routes.includes("expandReportImageTokens")
    && routes.includes("reportImageFigure"),
    "el cuerpo no inserta imágenes en el cursor, muestra base64 o el servidor no expande los tokens");

record("subir un archivo inserta la imagen sin pasar por un botón aparte",
    reportsView.includes("} else if (target === \"body\") {")
    && reportsView.includes("insertBodyImage(dataUrl")
    && reportsView.includes("normalizeImageDescription")
    && reportsView.includes("REPORT_IMAGE_MAX_CHARS")
    && reportsView.includes("reports.imageTooBig")
    && !reportsView.includes("Elegir archivo")
    && reportsView.includes("placeholder=\"https://…/imagen.png (opcional)\"")
    && reportsView.includes('placeholder={t("dlcPublish.nameOptional")}')
    && reportsView.includes('placeholder={t("dlcPublish.descriptionOptional")}'),
    "el alta de reportes todavía exige un botón para insertar el archivo elegido");

record("un 404 sin JSON se informa como ruta no montada en el backend",
    api.includes("El backend no reconoce esta ruta (404)"));

record("Testing y Creator pasan la sesión para validar la autoría",
    testing.includes("viewer={viewer}")
    && testing.includes("creatorId={creatorId}")
    && testing.includes("testers={projectTesters}")
    && creator.includes("viewer={session}")
    && creator.includes("creatorId={project.creatorId ?? null}")
    && creator.includes("projectTesters={Array.isArray(project.testers) ? project.testers : []}"));

record("los testers entran a sus sesiones y solo ven Reportes",
    creator.includes('const isTester = session?.role === "tester"')
    && creator.includes("const canAccessCreator = isDeveloper || isTester")
    && creator.includes('t("pcn.testing")')
    && creator.includes("setTestingProjects")
    && creator.includes("tester=${encodeURIComponent(session.username)}")
    && creator.includes("openTesting(project)")
    && creator.includes("canManage={canManageTesting}")
    && creator.includes("testingProjects.find((entry) => entry.id === selectedId)")
    && testing.includes('const visibleTabs = canManage ? TABS : TABS.filter((entry) => entry.id === "reportes" || entry.id === "todo")')
    && testing.includes('useState(canManage ? "codigos" : "reportes")')
    && testing.includes('{ id: "codigos", labelKey: "testing.tabCodes" }')
    && !testing.includes('{ id: "inicio", label: "Inicio" }')
    && testing.includes("canManage={canManage}"),
    "falta el acceso del tester a sus sesiones o la vista reducida de Testing");

record("el tester ve Reportes y el To-do en solo lectura, sin la pestaña Códigos",
    testing.includes('entry.id === "todo"')
    && testing.includes("if (!canManage || event.button !== 0")
    && (testing.split("{canManage && (").length - 1) >= 3
    && !testing.includes('visibleTabs = canManage ? TABS : TABS.filter((entry) => entry.id === "reportes")'));

record("los códigos se crean con usos y expiración, y se pueden revocar",
    testing.includes("createProjectCode(projectId, { maxUses, expiresAt })")
    && testing.includes("updateProjectCode(projectId, entry.code, { active: !entry.active })")
    && testing.includes('type="datetime-local"')
    && testing.includes('t("testing.revoke")')
    && creator.includes("projectCodes={Array.isArray(project.codes) ? project.codes : []}")
    && creator.includes("onCodesChanged={() => reload()}")
    && api.includes("export function createProjectCode")
    && api.includes("export function updateProjectCode")
    && routes.includes("parseCodeExpiresAt")
    && routes.includes("router.patch('/creator/projects/:id/codes/:code'")
    && routes.includes("invalid_expires_at"));

record("solo el propietario administra secciones, mover y borrar reportes",
    reportsView.includes("const isOwner = Boolean(canManage)")
    && reportsView.includes("isOwner && selectedReports.length > 0")
    && reportsView.includes("isOwner && creatingSection")
    && reportsView.includes("isOwner ? (")
    && reportsView.includes("{isOwner && (")
    && (reportsView.match(/isOwner/g) || []).length >= 8,
    "las acciones destructivas o de gestión no están detrás de isOwner");

record("los manejadores de gestión validan isOwner aunque la interfaz no los muestre",
    (reportsView.match(/!isOwner/g) || []).length >= 12
    && reportsView.includes("if (!isOwner || !name || !projectId")
    && reportsView.includes("if (!isOwner || !moveTarget")
    && reportsView.includes("if (!isOwner || !deleteReports")
    && reportsView.includes("if (!isOwner || !detailReport")
    && reportsView.includes("if (!isOwner || todoIds.length === 0"),
    "un manejador de secciones, movimiento, borrado o To-Do puede mutar sin ser propietario");

const ownerReset = /useEffect\(\(\) => \{\s*if \(isOwner\) \{\s*return;\s*\}\s*setSelectedIds\(\[\]\);\s*setMoveTarget\(""\);\s*setDeleteReports\(null\);\s*setDeleteSectionTarget\(null\);\s*setTodoIds\(\[\]\);\s*setCreatingSection\(false\);\s*setRenamingSectionId\(null\);\s*\}, \[isOwner\]\);/;

record("al perder la vista de propietario se limpian selección y diálogos de gestión",
    ownerReset.test(reportsView),
    "quedan selección o confirmaciones abiertas al cambiar de rol");

record("el alta se valida en los manejadores y reconoce al tester por id o por usuario",
    reportsView.includes("const isViewerTester")
    && reportsView.includes("viewerUsername")
    && (reportsView.match(/if \(!canCreateReport\)/g) || []).length >= 2
    && reportsView.includes("reports.onlyCreatorTesters"),
    "el formulario no se blinda con canCreateReport o no resuelve testers por id/usuario");

// ---------------------------------------------------------------------------
// Contrato del backend
// ---------------------------------------------------------------------------

record("el proyecto y el alta inicializan los reportes",
    (routes.match(/reports: \{ sections: \[\]/g) || []).length >= 1
    && routes.includes("reports: { sections: SEED_REPORT_SECTIONS, items: SEED_REPORTS }"));

record("la API declara límites y sanea ids, nombres y textos",
    routes.includes("REPORT_SECTION_NAME_MAX")
    && routes.includes("REPORT_MAX_SECTIONS")
    && routes.includes("REPORT_BULK_LIMIT")
    && routes.includes("normalizeReportIds")
    && routes.includes("reportsFor(project)"),
    "faltan constantes o saneadores de reportes");

record("las rutas de reportes viven sobre el proyecto",
    routes.includes("router.get('/creator/projects/:id/reports'")
    && routes.includes("router.post('/creator/projects/:id/reports', (req, res)")
    && routes.includes("router.post('/creator/projects/:id/reports/sections'")
    && routes.includes("router.patch('/creator/projects/:id/reports/sections/:sectionId'")
    && routes.includes("router.delete('/creator/projects/:id/reports/sections/:sectionId'")
    && routes.includes("router.post('/creator/projects/:id/reports/bulk'")
    && routes.includes("router.patch('/creator/projects/:id/reports/:reportId'")
    && routes.includes("router.delete('/creator/projects/:id/reports/:reportId'"));

record("solo el creador y los testers agregados pueden crear reportes",
    routes.includes("resolveReportAuthor")
    && routes.includes("Number(project.creatorId) === Number(author.id)")
    && routes.includes("project.testers.some")
    && routes.includes("error: 'forbidden'")
    && routes.includes("error: 'unknown_author'"));

record("el alta valida cuerpo rico, portada, galería y adjuntos",
    routes.includes("REPORT_FORMATS")
    && routes.includes("REPORT_IMAGE_TOKEN")
    && routes.includes("expandReportImageTokens")
    && routes.includes("normalizeReportAttachments")
    && routes.includes("normalizeReportImages")
    && routes.includes("renderReportHtml")
    && routes.includes("invalid_cover")
    && routes.includes("invalid_images")
    && routes.includes("REPORT_MAX_ITEMS"));

record("la suite queda registrada en npm test",
    packageJson.scripts.test.includes("node tests/testingReports.test.mjs"));

// ---------------------------------------------------------------------------
// Prueba funcional del contrato (router real en un puerto efímero)
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json({ limit: "32mb" }));
app.use("/api", creatorRouter);

const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}/api/creator/projects/prj-1`;
const reportsBase = `${base}/reports`;

async function call(path, options, root = reportsBase) {
    const response = await fetch(`${root}${path}`, options);
    const body = await response.json().catch(() => null);
    return { status: response.status, body };
}

const json = (method, body) => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
});

let result = await call("");
record("GET devuelve las secciones y reportes sembrados",
    result.status === 200
    && Array.isArray(result.body?.sections)
    && result.body.sections.length === 2
    && Array.isArray(result.body?.reports)
    && result.body.reports.length === 4
    && result.body.reports.some((report) => report.id === "report-1"),
    JSON.stringify(result.body));

result = await call("/sections", json("POST", { name: "  Extras  " }));
const sectionId = result.body?.section?.id;
record("POST crea una sección de reportes con el nombre recortado",
    result.status === 201 && result.body.section.name === "Extras" && Boolean(sectionId),
    JSON.stringify(result));

result = await call("/sections", json("POST", { name: "   " }));
record("POST rechaza secciones sin nombre",
    result.status === 400 && result.body.error === "missing_fields",
    JSON.stringify(result));

result = await call(`/sections/${sectionId}`, json("PATCH", { name: "Extras B" }));
record("PATCH renombra la sección de reportes",
    result.status === 200 && result.body.section.name === "Extras B",
    JSON.stringify(result));

result = await call("/report-2", json("PATCH", { sectionId }));
record("PATCH mueve un reporte a una sección",
    result.status === 200 && result.body.report.sectionId === sectionId,
    JSON.stringify(result));

result = await call("");
record("GET conserva el reporte en su nueva sección",
    result.body?.reports?.find((report) => report.id === "report-2")?.sectionId === sectionId,
    JSON.stringify(result.body));

result = await call("/report-2", json("PATCH", { sectionId: null }));
record("PATCH devuelve un reporte a «Sin sección»",
    result.status === 200 && result.body.report.sectionId === null,
    JSON.stringify(result));

result = await call(`/sections/${sectionId}`, { method: "DELETE" });
record("DELETE borra una sección vacía sin reportes colgados",
    result.status === 200 && result.body.deleted === true && result.body.detached === 0,
    JSON.stringify(result));

result = await call("/sections/rsec-1", { method: "DELETE" });
record("DELETE de una sección con reportes los deja en «Sin sección» y reporta la cantidad",
    result.status === 200 && result.body.detached === 2,
    JSON.stringify(result));

result = await call("");
record("los reportes de la sección borrada quedaron sin sección",
    result.body?.reports?.filter((report) => report.sectionId === null).length >= 3
    && !result.body.sections.some((section) => section.id === "rsec-1"),
    JSON.stringify(result.body));

result = await call("/bulk", json("POST", {
    action: "move",
    reportIds: ["report-1", "report-3"],
    sectionId: "rsec-2"
}));
record("el lote mueve varios reportes a otra sección",
    result.status === 200 && result.body.moved === 2
    && result.body.reports.every((report) => report.sectionId === "rsec-2"),
    JSON.stringify(result));

result = await call("/bulk", json("POST", {
    action: "delete",
    reportIds: ["report-4", "report-4", "inexistente"]
}));
record("el lote borra reportes y deduplica ids",
    result.status === 200 && result.body.deleted === 1,
    JSON.stringify(result));

result = await call("/report-3", { method: "DELETE" });
record("DELETE borra un reporte individual",
    result.status === 200 && result.body.deleted === true,
    JSON.stringify(result));

result = await call("/bulk", json("POST", { action: "inventada", reportIds: ["report-1"] }));
record("el lote rechaza acciones inválidas",
    result.status === 400 && result.body.error === "invalid_action",
    JSON.stringify(result));

result = await call("/bulk", json("POST", { action: "delete", reportIds: "nope" }));
record("el lote rechaza una selección inválida",
    result.status === 400 && result.body.error === "invalid_reports",
    JSON.stringify(result));

result = await call("/bulk", json("POST", { action: "delete", reportIds: ["inexistente"] }));
record("el lote responde report_not_found si ningún id existe",
    result.status === 404 && result.body.error === "report_not_found",
    JSON.stringify(result));

result = await call("/report-inexistente", json("PATCH", { sectionId: "rsec-2" }));
record("PATCH responde report_not_found con un reporte inexistente",
    result.status === 404 && result.body.error === "report_not_found",
    JSON.stringify(result));

result = await call("/sections/inexistente", { method: "DELETE" });
record("DELETE responde report_section_not_found con una sección inexistente",
    result.status === 404 && result.body.error === "report_section_not_found",
    JSON.stringify(result));

// Kanban: crear sección para recibir las tareas.
result = await call("/kanban/sections", json("POST", { name: "Sprint reportes" }), base);
const kanbanSectionId = result.body?.section?.id;
record("el Kanban tiene una sección de destino para las tareas de reportes",
    result.status === 201 && Boolean(kanbanSectionId),
    JSON.stringify(result));

result = await call("/bulk", json("POST", {
    action: "todo",
    reportIds: ["report-1", "report-2"],
    taskTitle: "Revisar reporte",
    kanbanSectionId
}));
record("«Añadir a To-Do List» crea una tarea por reporte en la sección elegida",
    result.status === 200 && result.body.created === 2
    && result.body.section.id === kanbanSectionId
    && result.body.section.tasks.length === 2
    && result.body.section.tasks.every((task) => task.column === "pendiente"),
    JSON.stringify(result));

result = await call("/kanban", null, base);
const sprint = result.body?.sections?.find((section) => section.id === kanbanSectionId);
record("GET del Kanban devuelve las tareas creadas desde Reportes",
    result.status === 200 && sprint?.tasks?.length === 2
    && sprint.tasks.some((task) => task.title.includes("Revisar reporte")),
    JSON.stringify(result.body));

result = await call("/bulk", json("POST", {
    action: "todo",
    reportIds: ["report-1"],
    newSectionName: " Triage ",
    taskTitle: "Triage"
}));
record("«Añadir a To-Do List» puede crear la sección del Kanban",
    result.status === 200 && result.body.created === 1
    && result.body.section.name === "Triage"
    && result.body.section.tasks[0].title === "Triage",
    JSON.stringify(result));

result = await call("/bulk", json("POST", {
    action: "todo",
    reportIds: ["report-1"]
}));
record("el lote exige una sección existente o un nombre para la nueva",
    result.status === 400 && result.body.error === "missing_kanban_section",
    JSON.stringify(result));

result = await call("/bulk", json("POST", {
    action: "todo",
    reportIds: ["report-1"],
    kanbanSectionId: "inexistente"
}));
record("el lote responde section_not_found si la sección del Kanban no existe",
    result.status === 404 && result.body.error === "section_not_found",
    JSON.stringify(result));

const missingProject = await fetch(`http://127.0.0.1:${port}/api/creator/projects/nope/reports`).then(async (response) => ({
    status: response.status,
    body: await response.json()
}));
record("GET responde not_found con un proyecto inexistente",
    missingProject.status === 404 && missingProject.body.error === "not_found",
    JSON.stringify(missingProject));

// ---------------------------------------------------------------------------
// Alta de reportes
// ---------------------------------------------------------------------------

const COVER_DATA = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

result = await call("", json("POST", {
    authorId: 1,
    name: "  Cierre inesperado al cambiar de escena  ",
    format: "markdown",
    source: "## Pasos\n\n1. Abrir el juego.\n2. Cambiar de escena.\n\n**Se cierra** sin error.",
    visibility: "public",
    tags: ["crash", "Escena"],
    cover: COVER_DATA,
    images: [
        { url: "https://example.com/cuerpo.png", name: "Escena rota", description: "El fundido queda negro." }
    ],
    sectionId: "rsec-2"
}));
const createdReportId = result.body?.report?.id;
record("POST crea un reporte del creador con cuerpo rico, portada y galería",
    result.status === 201
    && result.body.report.name === "Cierre inesperado al cambiar de escena"
    && result.body.report.authorId === 1
    && result.body.report.tester === "Prisma Dev"
    && result.body.report.format === "markdown"
    && result.body.report.html.includes("<h2")
    && result.body.report.tags.length === 2
    && result.body.report.image === COVER_DATA
    && result.body.report.images.length === 1
    && result.body.report.images[0].name === "Escena rota"
    && result.body.report.images[0].description === "El fundido queda negro."
    && result.body.report.sectionId === "rsec-2",
    JSON.stringify(result.body));

result = await call("", json("POST", {
    authorId: 1,
    name: "Captura en el cursor",
    format: "markdown",
    source: "Antes.\n\nreport-image://rimg-cursor-1\n\nDespués.",
    images: [
        { id: "rimg-cursor-1", url: "https://example.com/cursor.png", name: "Cursor", description: "Insertada donde estaba el cursor." }
    ]
}));
record("POST expande el token de imagen donde estaba el cursor",
    result.status === 201
    && result.body.report.images.some((image) => image.id === "rimg-cursor-1")
    && result.body.report.html.includes('<img src="https://example.com/cursor.png"')
    && result.body.report.html.includes("<figcaption>")
    && result.body.report.html.includes("Insertada donde estaba el cursor.")
    && result.body.report.html.indexOf("Antes.") < result.body.report.html.indexOf("cursor.png")
    && result.body.report.html.indexOf("cursor.png") < result.body.report.html.indexOf("Después.")
    && !result.body.report.html.includes("report-image://"),
    JSON.stringify(result.body));

result = await call("", json("POST", {
    authorId: 1,
    name: "Imagen en modo Visual",
    format: "html",
    source: "<p>Antes</p><img src=\"report-image://rimg-visual-1\" alt=\"Captura\"><p>Después</p>",
    images: [
        { id: "rimg-visual-1", url: COVER_DATA, name: "Imagen1.png", description: "Sin descripción" }
    ]
}));
record("POST conserva la imagen insertada en modo Visual y la expande como figura",
    result.status === 201
    && result.body.report.images.length === 1
    && result.body.report.html.includes(`<img src="${COVER_DATA}"`)
    && result.body.report.html.includes("<figcaption>")
    && result.body.report.html.includes("Sin descripción")
    && !result.body.report.html.includes("report-image://")
    && result.body.report.html.indexOf("Antes") < result.body.report.html.indexOf(COVER_DATA)
    && result.body.report.html.indexOf(COVER_DATA) < result.body.report.html.indexOf("Después"),
    JSON.stringify(result.body));

result = await call("", json("POST", {
    authorId: 1,
    name: "Ids repetidos",
    format: "markdown",
    source: "Contenido.",
    images: [
        { id: "rimg-dup", url: "https://example.com/a.png", name: "A" },
        { id: "rimg-dup", url: "https://example.com/b.png", name: "B" }
    ]
}));
record("POST rechaza imágenes del cuerpo con el mismo id",
    result.status === 400 && result.body.error === "invalid_images",
    JSON.stringify(result));

result = await call("", json("POST", {
    author: "tester",
    name: "El HUD desaparece al abrir el mapa",
    format: "html",
    source: "<p onclick=\"alert(1)\">Hola<script>alert(1)</script></p>",
    visibility: "private",
    tags: [],
    attachments: [
        { kind: "image", url: "https://example.com/adjunta.png", mime: "image/png", width: 640, height: 360, alt: "Adjunta" }
    ]
}));
const testerReportId = result.body?.report?.id;
record("POST acepta testers, resuelve el autor por usuario y sanea el HTML",
    result.status === 201
    && result.body.report.authorId === 2
    && result.body.report.tester === "Tester Uno"
    && result.body.report.visibility === "public"
    && result.body.report.html.includes("Hola")
    && !result.body.report.html.includes("script")
    && !result.body.report.html.includes("onclick")
    && result.body.report.attachments.length === 1
    && result.body.report.attachments[0].alt === "Adjunta",
    JSON.stringify(result.body));

result = await call("", json("POST", {
    authorId: 3,
    name: "Intento ajeno",
    format: "markdown",
    source: "No debería publicarse."
}));
record("POST rechaza a quien no es creador ni tester",
    result.status === 403 && result.body.error === "forbidden",
    JSON.stringify(result));

result = await call("", json("POST", {
    authorId: 99,
    name: "Autor inexistente",
    format: "markdown",
    source: "Sin autor válido."
}));
record("POST responde unknown_author si el autor no existe",
    result.status === 401 && result.body.error === "unknown_author",
    JSON.stringify(result));

result = await call("", json("POST", {
    authorId: 1,
    source: "Sin nombre."
}));
record("POST exige el nombre del reporte",
    result.status === 400 && result.body.error === "missing_fields",
    JSON.stringify(result));

result = await call("", json("POST", {
    authorId: 1,
    name: "Sin cuerpo",
    format: "markdown"
}));
record("POST exige el contenido del reporte",
    result.status === 400 && result.body.error === "invalid_report",
    JSON.stringify(result));

result = await call("", json("POST", {
    authorId: 1,
    name: "Formato inválido",
    format: "pdf",
    source: "Contenido."
}));
record("POST rechaza formatos fuera de markdown/html",
    result.status === 400 && result.body.error === "invalid_format",
    JSON.stringify(result));

result = await call("", json("POST", {
    authorId: 1,
    name: "Galería inválida",
    format: "markdown",
    source: "Contenido.",
    images: [{ url: "https://example.com/sin-nombre.png", description: "Falta el nombre." }]
}));
record("POST rechaza imágenes del cuerpo sin nombre",
    result.status === 400 && result.body.error === "invalid_images",
    JSON.stringify(result));

result = await call("", json("POST", {
    authorId: 1,
    name: "Portada inválida",
    format: "markdown",
    source: "Contenido.",
    cover: "javascript:alert(1)"
}));
record("POST rechaza portadas que no son imágenes",
    result.status === 400 && result.body.error === "invalid_cover",
    JSON.stringify(result));

result = await call("", json("POST", {
    authorId: 1,
    name: "Etiqueta inválida",
    format: "markdown",
    source: "Contenido.",
    tags: ["no vale"]
}));
record("POST rechaza etiquetas fuera del contrato",
    result.status === 400 && result.body.error === "invalid_tags",
    JSON.stringify(result));

result = await call("", json("POST", {
    authorId: 1,
    name: "Sección inexistente",
    format: "markdown",
    source: "Contenido.",
    sectionId: "rsec-inexistente"
}));
record("POST responde report_section_not_found si la sección no existe",
    result.status === 404 && result.body.error === "report_section_not_found",
    JSON.stringify(result));

result = await call("");
record("GET devuelve los reportes creados con su contrato completo",
    result.status === 200
    && result.body.reports.some((report) => report.id === createdReportId
        && report.images.length === 1
        && report.image === COVER_DATA)
    && result.body.reports.some((report) => report.id === testerReportId
        && report.visibility === "public"
        && report.attachments.length === 1),
    JSON.stringify(result.body));

const projectsRoot = `http://127.0.0.1:${port}/api/creator/projects`;

const testerProjects = await fetch(`${projectsRoot}?tester=tester&viewer=tester`)
    .then(async (response) => ({ status: response.status, body: await response.json() }));
record("GET /creator/projects?tester= devuelve las sesiones donde fue agregado",
    testerProjects.status === 200
    && Array.isArray(testerProjects.body)
    && testerProjects.body.some((project) => project.id === "prj-1")
    && testerProjects.body.every((project) => Array.isArray(project.testers)),
    JSON.stringify(testerProjects.body));

record("la sesión expone al tester con id y usuario para resolver canCreateReport",
    testerProjects.body
        .find((project) => project.id === "prj-1")
        ?.testers?.some((tester) => Number(tester.id) === 2 && tester.username === "tester"),
    JSON.stringify(testerProjects.body?.find((project) => project.id === "prj-1")?.testers));

const strangerProjects = await fetch(`${projectsRoot}?tester=user&viewer=user`)
    .then(async (response) => ({ status: response.status, body: await response.json() }));
record("GET /creator/projects?tester= no filtra sesiones ajenas",
    strangerProjects.status === 200
    && Array.isArray(strangerProjects.body)
    && strangerProjects.body.length === 0,
    JSON.stringify(strangerProjects.body));

const devProjects = await fetch(`${projectsRoot}?creator=dev&viewer=dev`)
    .then(async (response) => ({ status: response.status, body: await response.json() }));
record("GET /creator/projects?creator= sigue devolviendo solo los propios",
    devProjects.status === 200
    && Array.isArray(devProjects.body)
    && devProjects.body.length > 0
    && devProjects.body.every((project) => Number(project.creatorId) === 1),
    JSON.stringify(devProjects.body));

server.close();

if (failed) {
    process.exitCode = 1;
}
