import { readFileSync } from "node:fs";
import {
    buildFontStack,
    fontFamilyFromPath,
    isFontFile,
    normalizeFont,
    parseStoredFont,
    serializeFont
} from "../src/utils/fonts.js";
import {
    FILTER_PRESETS,
    FILTER_TARGET_KEYS,
    buildFilterStylesheet,
    createFilter,
    filterCssValue,
    parseFilterList,
    serializeFilters
} from "../src/utils/visualFilters.js";
import { hasFounderPrivileges } from "../src/utils/roles.js";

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

const configuration = source("../src/components/Configuration.jsx");
const configCss = source("../src/components/Configuration.module.css");
const app = source("../src/App.jsx");
const appCss = source("../src/App.css");
const home = source("../src/components/Home.jsx");
const homeCss = source("../src/components/Home.module.css");
const settings = source("../src/utils/settings.js");
const roles = source("../src/utils/roles.js");
const fonts = source("../src/components/FontSettings.jsx");
const filters = source("../src/components/VisualFilters.jsx");
const desktop = source("../src/components/DesktopSettings.jsx");

record("Configuración usa tabs y ya no muestra los cards de Perfil ni Cuentas",
    configuration.includes("configTab")
    && configuration.includes("config-tabs")
    && !configuration.includes("<h2>Perfil</h2>")
    && !configuration.includes("<h2>Cuentas</h2>")
    && configuration.includes('{ key: "apariencia", label: t("config.apariencia") }')
    && configuration.includes('{ key: "launcher", label: t("config.launcher") }')
    && configuration.includes('{ key: "idiomas", label: t("config.idiomas") }')
    && configuration.includes('{ key: "acerca", label: t("config.acerca") }'));

record("Apariencia integra Fuentes, Filtros y Escritorio como tabs internos",
    configuration.includes('aparienciaTab === "fuentes"')
    && configuration.includes("<FontSettings")
    && configuration.includes('aparienciaTab === "filtros"')
    && configuration.includes("<VisualFilters")
    && configuration.includes('aparienciaTab === "escritorio"')
    && configuration.includes("<DesktopSettings")
    && configCss.includes(".config-tab-active"));

record("el tab Dev sólo aparece con privilegios de fundador y no usa el rol visible",
    configuration.includes('configTab === "dev" && founder')
    && configuration.includes("const founder = hasFounderPrivileges(getSession())")
    && roles.includes("export function hasFounderPrivileges")
    && roles.includes("normalizedRole(session?.role) === \"Founder\"")
    && !configuration.includes("isFounder(settings.activeRole)")
    && hasFounderPrivileges({ role: "Founder" }) === true
    && hasFounderPrivileges({ role: "member" }) === false
    && hasFounderPrivileges(null) === false);

record("la fuente se guarda por ruta y se construye un stack con alternativa",
    isFontFile("Inter.ttf") && isFontFile("font.OTF") && !isFontFile("foto.png")
    && fontFamilyFromPath("C:\\Windows\\Fonts\\My_Font-Bold.ttf") === "My Font Bold"
    && normalizeFont({ path: "C:\\x\\A.ttf", family: "A" })?.family === "A"
    && normalizeFont({ family: "sin ruta" }) === null
    && serializeFont({ path: "C:\\x\\A.ttf", family: "A" }).includes("A.ttf")
    && parseStoredFont("no-json") === null
    && buildFontStack("Inter") === "\"Inter\", \"Bahnschrift\", sans-serif"
    && buildFontStack("") === "\"Bahnschrift\", sans-serif");

record("FontSettings carga fuentes instaladas y registra la elegida",
    fonts.includes("C:\\\\Windows\\\\Fonts")
    && fonts.includes("list_directory")
    && fonts.includes("new FontFace")
    && fonts.includes("document.fonts.add")
    && fonts.includes("--font-ui")
    && fonts.includes("read_file_as_data_url"));

record("los filtros son declarativos: sin eval ni Function",
    !filters.includes("eval(")
    && !filters.includes("new Function")
    && !source("../src/utils/visualFilters.js").includes("eval(")
    && !source("../src/utils/visualFilters.js").includes("new Function")
    && FILTER_TARGET_KEYS.includes("sidebar")
    && FILTER_TARGET_KEYS.includes("mainscreen")
    && FILTER_TARGET_KEYS.includes("buttons")
    && FILTER_TARGET_KEYS.includes("home")
    && FILTER_PRESETS.some((preset) => preset.name === "Vignette")
    && FILTER_PRESETS.some((preset) => preset.name === "Old School")
    && FILTER_PRESETS.some((preset) => preset.name === "CCTV"));

record("normaliza parámetros fuera de rango y descarta destinos/overlays desconocidos",
    (() => {
        const filter = createFilter({
            id: "x<script>",
            name: "Test",
            params: { blur: 999, contrast: -5, grayscale: 2, hueRotate: 500 },
            overlay: "hack",
            targets: ["sidebar", "nope"]
        });
        return filter.params.blur === 12
            && filter.params.contrast === 0.2
            && filter.params.grayscale === 1
            && filter.params.hueRotate === 360
            && filter.overlay === "none"
            && filter.targets.join(",") === "sidebar"
            && /^[a-zA-Z0-9_-]+$/.test(filter.id);
    })());

record("parsea listas tolerantes y serializa sólo el modelo",
    parseFilterList("no-json").length === 0
    && parseFilterList("[{\"id\":\"a\",\"name\":\"A\",\"targets\":[\"mainscreen\"],\"params\":{\"sepia\":0.4}}]").length === 1
    && serializeFilters([{ id: "a", name: "A", targets: ["mainscreen"], params: {}, evil: true }])
        === JSON.stringify([{ id: "a", name: "A", params: { blur: 0, brightness: 1, contrast: 1, grayscale: 0, sepia: 0, saturate: 1, hueRotate: 0 }, overlay: "none", targets: ["mainscreen"] }]));

record("el CSS del filtro sólo usa selectores conocidos y valores acotados",
    (() => {
        const css = buildFilterStylesheet(
            [{ id: "a", name: "A", params: { contrast: 1.4, grayscale: 0.5 }, overlay: "scanlines", targets: ["mainscreen"] }],
            "a"
        );
        return css.includes(".main-content { filter: contrast(1.4) grayscale(0.5); }")
            && css.includes("repeating-linear-gradient")
            && buildFilterStylesheet([], "a") === ""
            && buildFilterStylesheet([{ id: "a", name: "A", params: {}, targets: [] }], "a") === "";
    })()
    && filterCssValue({ blur: 2, hueRotate: 90 }) === "blur(2px) hue-rotate(90deg)");

record("App aplica fuente, filtros, tamaños de icono y data-attributes",
    app.includes("parseStoredFont(settings.uiFont)")
    && app.includes("new FontFace")
    && app.includes("buildFontStack")
    && app.includes("buildFilterStylesheet")
    && app.includes("<style>{filterStylesheet}</style>")
    && app.includes("data-prisma-scope=\"sidebar\"")
    && app.includes("data-prisma-scope=\"mainscreen\"")
    && app.includes("data-prisma-view={activeTab}")
    && app.includes("--desktop-mod-icon")
    && app.includes("--desktop-folder-icon")
    && appCss.includes("--font-ui")
    && appCss.includes("font-family: var(--font-ui)")
    && homeCss.includes("var(--desktop-mod-icon, 64px)")
    && homeCss.includes("var(--desktop-folder-icon, 64px)"));

record("Home respeta los toggles de hover de imagen y música",
    home.includes("function Home({ hoverImageEnabled = true, hoverMusicEnabled = true })")
    && home.includes("if (!hoverMusicEnabled)")
    && home.includes("if (!hoverImageEnabled && !hoverMusicEnabled)")
    && home.includes("[preview, hoverImageEnabled]")
    && desktop.includes("hoverImageEnabled")
    && desktop.includes("hoverMusicEnabled")
    && settings.includes("hoverImageEnabled: \"prisma-hover-image-enabled\"")
    && settings.includes("hoverMusicEnabled: \"prisma-hover-music-enabled\"")
    && settings.includes("customFilters: \"prisma-custom-filters\"")
    && settings.includes("desktopModIconSize: \"prisma-desktop-mod-icon-size\""));

if (failed) {
    process.exit(1);
}

console.log("config tabs ok");
