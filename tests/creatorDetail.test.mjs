import { readFileSync } from "node:fs";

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

function cssBlock(css, selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return css.match(new RegExp(`^${escaped} \\{([^}]*)\\}`, "m"))?.[1] || "";
}

const creator = source("../src/components/Creator.jsx");
const creatorCss = source("../src/components/Creator.module.css");
const packageJson = JSON.parse(source("../package.json"));

const detailStart = creator.indexOf('\n    if (view === "detail") {');
const detailEnd = creator.indexOf('\n    if (view === "stats") {', detailStart);
const detail = detailStart === -1 || detailEnd === -1 ? "" : creator.slice(detailStart, detailEnd);

record("la vista de detalle conserva Volver y ya no muestra la ProjectCard",
    detail.includes('t("common.back")')
    && !detail.includes("<ProjectCard")
    && !detail.includes("detail-card-trigger"),
    detail.slice(0, 120));

record("el detalle ya no muestra categoría, fecha de actualización ni badge de visibilidad",
    !detail.includes("detail-meta-row")
    && !detail.includes("project.category")
    && !detail.includes("project.updatedAt")
    && !detail.includes("badge-")
    && !detail.includes("actualizado "),
    detail.slice(0, 200));

record("el estado de visibilidad se lee en el botón activo",
    detail.includes('project.visibility === "hidden" ? styles["visibility-active"]')
    && detail.includes('project.visibility === "published" ? styles["visibility-active"]')
    && !detail.includes("VISIBILITY_OPTIONS.find"));

record("el detalle ya no tiene botón Editar ni descripción duplicada",
    !detail.includes("openEdit(project)")
    && !detail.includes("detail-meta-edit")
    && !detail.includes("detail-desc")
    && !detail.includes("renderMarkdown(project.description)"));

record("el detalle ya no tiene códigos de activación ni testers",
    !detail.includes("Códigos de activación")
    && !detail.includes("handleGenerateCode")
    && !detail.includes("handleAddTester")
    && !detail.includes("handleRemoveTester")
    && !detail.includes("testerCandidates"));

record("visibilidad queda reducida a Oculto y Publicado",
    detail.includes('setVisibilityConfirm("hidden")')
    && detail.includes('setVisibilityConfirm("published")')
    && !detail.includes("VISIBILITY_OPTIONS.map")
    && !detail.includes('setVisibilityConfirm("draft")'));

record("el cambio de visibilidad pide confirmación antes de ejecutarse",
    detail.includes('styles["confirm-overlay"]')
    && detail.includes('role="dialog"')
    && detail.includes('t("creator.visibilityConfirm"')
    && detail.includes("onClick={confirmVisibilityChange}")
    && /async function confirmVisibilityChange\(\)[\s\S]*?await changeVisibility\(target\)/.test(creator));

record("el formulario de edición vive debajo de la visibilidad",
    detail.indexOf('t("creator.visibility")') !== -1
    && detail.indexOf('t("creator.visibility")') < detail.indexOf("renderModForm(true)")
    && detail.includes("renderModForm(true)"));

record("«Editar mod» es el encabezado del formulario embebido",
    (() => {
        const formStart = creator.indexOf("function renderModForm(embedded = false) {");
        const headerIndex = creator.indexOf('{embedded && <h2 className={styles["form-header"]}>{t("creator.editMod")}</h2>}');
        const infoIndex = creator.indexOf('<span className={styles["group-title"]}>{t("creator.info")}</span>', formStart);
        return formStart !== -1
            && headerIndex > formStart
            && headerIndex < infoIndex;
    })()
    && !detail.includes('section-title"]}>Editar mod'));

record("abrir el detalle carga el proyecto en el formulario",
    /function openDetail\(id\)[\s\S]*?loadProjectForm\(project\)[\s\S]*?setView\("detail"\)/.test(creator)
    && /function loadProjectForm\(project\)[\s\S]*?setEditingId\(project.id\)/.test(creator));

record("Cancelar dentro del detalle descarta los cambios",
    creator.includes("onClick={embedded ? discardDetailChanges : goBackFromForm}")
    && /function discardDetailChanges\(\)[\s\S]*?loadProjectForm\(project\)/.test(creator));

record("cancelar en el detalle no vuelve a la lista",
    !/function discardDetailChanges\(\)[\s\S]{0,240}setView\("list"\)/.test(creator));

const detailPanel = cssBlock(creatorCss, ".detail-panel");
record("el panel del detalle es plano, sin borde decorativo",
    detailPanel.includes("background-color:")
    && !/\bborder(?:-(?:top|bottom|left|right|color|radius))?\s*:/.test(detailPanel));

const embeddedPanel = cssBlock(creatorCss, ".meta-panel-embedded");
record("el formulario embebido no repite el borde del formulario de creación",
    embeddedPanel.includes("border: none")
    && embeddedPanel.includes("background-color: transparent"));

const confirmPanel = cssBlock(creatorCss, ".confirm-panel");
record("la confirmación es una ventana pequeña y transparente, sin borde ni radio",
    confirmPanel.includes("background-color: rgba(0, 0, 0, 0.5)")
    && !/\bborder(?:-(?:top|bottom|left|right|color|radius))?\s*:/.test(confirmPanel)
    && !confirmPanel.includes("border-radius"));

record("la primera sección del detalle no lleva línea bajo Volver",
    !cssBlock(creatorCss, ".section").includes("border")
    && cssBlock(creatorCss, ".section + .section").includes("border-top: 1px solid"));

record("la suite queda registrada en npm test",
    packageJson.scripts.test.includes("node tests/creatorDetail.test.mjs"));

if (failed) {
    process.exitCode = 1;
}
