import { readFileSync } from "node:fs";
import { buildProjectStats, NO_DATA } from "../src/utils/projectStats.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "✅" : "❌"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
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

const project = {
    name: "Proyecto Prisma: Testeo",
    testers: [
        { id: 2, username: "tester" },
        { id: 5, username: "tester2" }
    ]
};

const sections = buildProjectStats(project);
const section = (id) => sections.find((entry) => entry.id === id);
const metric = (sectionId, metricId) => section(sectionId)?.metrics.find((entry) => entry.id === metricId);
const labels = (sectionId) => section(sectionId)?.metrics.map((entry) => entry.label).join(" | ") ?? "";

record("la vista agrupa Stats normales y Stats dev en ese orden",
    sections.map((entry) => entry.title).join(" | ") === "Stats normales | Stats dev",
    sections.map((entry) => entry.title).join(" | "));

record("Stats normales cubre las cinco métricas del mock",
    labels("normal") === "Visitas en la página del mod (ModView) | Veces descargado | Estrellas por puntuación | Rating total | Reviews",
    labels("normal"));

record("Stats dev cubre las cuatro métricas del mock",
    labels("dev") === "Inicio del testeo | Testers | Reportes de hoy | Reportes totales",
    labels("dev"));

record("los testers salen del proyecto real",
    metric("dev", "testers")?.value === "2"
    && buildProjectStats({ testers: [] })[1].metrics[1].value === "0"
    && buildProjectStats({})[1].metrics[1].value === "0",
    metric("dev", "testers")?.value);

record("las métricas sin fuente se declaran Sin datos",
    metric("normal", "views")?.value === NO_DATA
    && metric("normal", "downloads")?.value === NO_DATA
    && metric("normal", "stars")?.value === NO_DATA
    && metric("normal", "rating")?.value === NO_DATA
    && metric("normal", "reviews")?.value === NO_DATA
    && metric("dev", "testingStart")?.value === NO_DATA
    && metric("dev", "reportsToday")?.value === NO_DATA
    && metric("dev", "reportsTotal")?.value === NO_DATA);

record("no se copian las cifras de ejemplo del mock",
    !/9\.5|1 estrella|4 estrellas|5 estrellas/.test(JSON.stringify(sections)));

const component = source("../src/components/ProjectStats.jsx");
const creator = source("../src/components/Creator.jsx");
const creatorCss = source("../src/components/Creator.module.css");
const statsCss = source("../src/components/ProjectStats.module.css");
const packageJson = JSON.parse(source("../package.json"));

record("el componente muestra el nombre del proyecto y el subtítulo",
    component.includes("{project.name}")
    && component.includes("Estadísticas de tu proyecto."));

record("el componente pinta grupos y valores desde el modelo",
    component.includes("buildProjectStats(project)")
    && component.includes("section.metrics.map")
    && component.includes("{metric.value}")
    && component.includes("NO_DATA"));

record("el detalle ya no muestra la card del mod",
    !creator.includes('className={styles["detail-card-trigger"]}')
    && !creator.includes("onClick={() => openStats(project)}"));

record("la vista de estadísticas sigue disponible para un nuevo punto de entrada",
    /function openStats\(project\)/.test(creator)
    && creator.includes("setView(\"stats\")"));

record("la vista stats usa la welcome bar",
    /if \(view === "stats"\)[\s\S]*?renderWelcomeBar\(\)[\s\S]*?<ProjectStats project=\{project\} \/>/.test(creator));

record("Volver desde stats regresa al detalle",
    /function handleBack\(\)[\s\S]*?if \(view === "stats"\) \{\s*setError\(""\);\s*setView\("detail"\);\s*return;\s*\}/.test(creator));

record("el disparador de la card se retiró del CSS",
    !creatorCss.includes(".detail-card-trigger")
    && !creatorCss.includes(".detail-meta-row"));

const panelBlock = cssBlock(statsCss, ".statsPanel");
record("panel de estadísticas plano, sin borde ni radio",
    panelBlock.includes("background-color:")
    && !/\bborder(?:-(?:top|bottom|left|right|color|radius))?\s*:/.test(panelBlock)
    && !statsCss.includes("border-radius"));

record("las secciones se separan con un borde superior",
    cssBlock(statsCss, ".statsGroup + .statsGroup").includes("border-top: 1px solid"));

record("sin violeta ni acentos ajenos al launcher",
    !/#7c3aed|#8b5cf6|--accent/i.test(statsCss + component));

record("la suite queda registrada en npm test",
    packageJson.scripts.test.includes("node tests/projectStats.test.mjs"));

if (failed) {
    process.exitCode = 1;
}
