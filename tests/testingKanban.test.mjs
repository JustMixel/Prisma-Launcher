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
const testingCss = source("../src/components/UpdateMod/Testing.module.css");
const creator = source("../src/components/Creator.jsx");
const routes = source("../server/mock/creatorRoutes.snapshot.js");
const api = source("../src/utils/creatorApi.js");
const packageJson = JSON.parse(source("../package.json"));

// ---------------------------------------------------------------------------
// Contrato del cliente
// ---------------------------------------------------------------------------

record("el tab To-do no usa almacenamiento del equipo del usuario",
    !/localStorage|sessionStorage|indexedDB/.test(testing));

record("Testing recibe el id del proyecto y Creator se lo pasa",
    testing.includes('projectId = ""')
    && creator.includes("projectId={project.id}"));

record("el tablero carga las secciones desde la API",
    testing.includes("fetchKanban(projectId)")
    && api.includes("export function fetchKanban(projectId)")
    && api.includes("/kanban${suffix}"));

record("cada edición de tareas reemplaza la sección en la API",
    testing.includes("saveKanbanTasks(projectId, sectionId, nextTasks)")
    && testing.includes("persistTasks(sectionId, nextTasks)")
    && ["commitTask", "removeTask", "moveTask"].every((fn) => {
        const start = testing.indexOf(`function ${fn}(`);
        const end = testing.indexOf("\n    function ", start + 1);
        return start !== -1 && testing.slice(start, end === -1 ? undefined : end).includes("applyTasks(");
    }));

record("las secciones se crean, renombran y borran contra la API",
    testing.includes("createKanbanSection(projectId, name)")
    && testing.includes("updateKanbanSection(projectId, section.id, name)")
    && testing.includes("deleteKanbanSection(projectId, section.id)")
    && api.includes("export function createKanbanSection")
    && api.includes("export function updateKanbanSection")
    && api.includes("export function deleteKanbanSection"));

record("el sidebar de secciones queda a la derecha del tablero",
    testing.indexOf("<div className={styles.todoMain}>") !== -1
    && testing.indexOf("<div className={styles.todoMain}>") < testing.indexOf("styles.sectionSidebar"));

record("el sidebar se despliega con un botón de carpeta",
    testing.includes("FOLDER_ICON")
    && testing.includes("aria-expanded={sectionsOpen}")
    && testing.includes("toggleSections")
    && testingCss.includes(".folderButton"));

record("el sidebar muestra «Crear nueva sección» a ancho completo y la lista debajo",
    testing.includes("className={styles.newSectionButton} onClick={startSectionCreate}")
    && testing.includes("styles.sectionSidebar")
    && testing.includes("styles.sectionList"));

record("sin secciones el Kanban invita a crear una",
    testing.includes("sections.length === 0")
    && testing.includes("Todavía no hay un Kanban")
    && testing.includes("Creá una sección para empezar tu to-do list")
    && testingCss.includes(".boardEmpty"));

record("el nombre de la sección se edita inline, sin window.prompt",
    testing.includes("renamingSectionId")
    && testing.includes("renameValue")
    && testing.includes("commitSectionRename")
    && !testing.includes("window.prompt"));

record("el tablero ya no arranca con tareas de ejemplo",
    !testing.includes("INITIAL_TASKS")
    && testing.includes("const tasks = activeSection ? activeSection.tasks : []"));

record("la sección activa se conserva al recargar si sigue existiendo",
    testing.includes("list.some((section) => section.id === previous)"));

// ---------------------------------------------------------------------------
// Contrato del backend
// ---------------------------------------------------------------------------

record("la API declara las columnas fijas y los límites del Kanban",
    routes.includes("const KANBAN_COLUMNS = ['pendiente', 'progreso', 'hecho']")
    && routes.includes("KANBAN_MAX_SECTIONS")
    && routes.includes("KANBAN_MAX_TASKS")
    && routes.includes("KANBAN_TASK_TITLE_MAX"));

record("la API sanea tareas: título obligatorio, columna válida e ids únicos",
    routes.includes("normalizeKanbanTask")
    && routes.includes("normalizeKanbanTasks")
    && routes.includes("seen.has(task.id)")
    && routes.includes("KANBAN_COLUMNS.includes(entry.column)"));

record("el proyecto y el alta inicializan el Kanban vacío",
    (routes.match(/kanban: \{ sections: \[\] \}/g) || []).length >= 2);

record("las rutas del Kanban viven sobre el proyecto",
    routes.includes("router.get('/creator/projects/:id/kanban'")
    && routes.includes("router.post('/creator/projects/:id/kanban/sections'")
    && routes.includes("router.patch('/creator/projects/:id/kanban/sections/:sectionId'")
    && routes.includes("router.delete('/creator/projects/:id/kanban/sections/:sectionId'")
    && routes.includes("router.put('/creator/projects/:id/kanban/sections/:sectionId/tasks'"));

record("la suite queda registrada en npm test",
    packageJson.scripts.test.includes("node tests/testingKanban.test.mjs"));

// ---------------------------------------------------------------------------
// Prueba funcional del contrato (router real en un puerto efímero)
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json({ limit: "32mb" }));
app.use("/api", creatorRouter);

const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}/api/creator/projects/prj-1/kanban`;

async function call(path, options) {
    const response = await fetch(`${base}${path}`, options);
    const body = await response.json().catch(() => null);
    return { status: response.status, body };
}

const json = (method, body) => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
});

let result = await call("");
record("GET devuelve un Kanban vacío al inicio",
    result.status === 200 && Array.isArray(result.body?.sections) && result.body.sections.length === 0,
    JSON.stringify(result));

result = await call("/sections", json("POST", { name: "  Sprint 1  " }));
const sectionId = result.body?.section?.id;
record("POST crea una sección vacía con el nombre recortado",
    result.status === 201 && result.body.section.name === "Sprint 1" && Array.isArray(result.body.section.tasks),
    JSON.stringify(result));

result = await call("/sections", json("POST", { name: "   " }));
record("POST rechaza secciones sin nombre",
    result.status === 400 && result.body.error === "missing_fields",
    JSON.stringify(result));

result = await call(`/sections/${sectionId}/tasks`, json("PUT", {
    tasks: [
        { id: "task-a", column: "progreso", title: "  Revisar build  " },
        { column: "inventada", title: "Tarea sin id" },
        { id: "task-a", column: "hecho", title: "Duplicada" },
        { id: "task-empty", column: "pendiente", title: "   " }
    ]
}));
const tasks = result.body?.section?.tasks || [];
record("PUT guarda, sanea y deduplica las tareas",
    result.status === 200
    && tasks.length === 2
    && tasks[0].title === "Revisar build"
    && tasks[0].column === "progreso"
    && tasks[1].column === "pendiente"
    && Boolean(tasks[1].id)
    && tasks[1].title === "Tarea sin id",
    JSON.stringify(result));

result = await call(`/sections/${sectionId}/tasks`, json("PUT", { tasks: "nope" }));
record("PUT rechaza un cuerpo de tareas inválido",
    result.status === 400 && result.body.error === "invalid_tasks",
    JSON.stringify(result));

result = await call(`/sections/${sectionId}`, json("PATCH", { name: "Sprint 1B" }));
record("PATCH renombra la sección",
    result.status === 200 && result.body.section.name === "Sprint 1B",
    JSON.stringify(result));

result = await call(`/sections/${sectionId}`, json("PATCH", { name: "" }));
record("PATCH rechaza nombres vacíos",
    result.status === 400 && result.body.error === "missing_fields",
    JSON.stringify(result));

result = await call("");
record("GET conserva sección y tareas guardadas",
    result.body?.sections?.[0]?.id === sectionId && result.body.sections[0].tasks.length === 2,
    JSON.stringify(result.body));

result = await call(`/sections/${sectionId}`, { method: "DELETE" });
record("DELETE borra la sección completa",
    result.status === 200 && result.body.deleted === true,
    JSON.stringify(result));

result = await call(`/sections/${sectionId}/tasks`, json("PUT", { tasks: [] }));
record("PUT responde section_not_found tras borrar",
    result.status === 404 && result.body.error === "section_not_found",
    JSON.stringify(result));

const missing = await fetch(`http://127.0.0.1:${port}/api/creator/projects/nope/kanban`).then(async (response) => ({
    status: response.status,
    body: await response.json()
}));
record("GET responde not_found con un proyecto inexistente",
    missing.status === 404 && missing.body.error === "not_found",
    JSON.stringify(missing));

server.close();

if (failed) {
    process.exitCode = 1;
}
