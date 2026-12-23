import { readFileSync } from "node:fs";
import {
    DEFAULT_SHADOW_COLOR,
    DESKTOP_TEXT_SHADOW,
    desktopShadowGradient,
    normalizeShadowColor
} from "../src/utils/shadowColor.js";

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

record("color de sombra por defecto es el amarillo original", DEFAULT_SHADOW_COLOR === "#d9cd00");
record("color hexadecimal válido se conserva", normalizeShadowColor("#101820") === "#101820");
record("color inválido cae al amarillo original", normalizeShadowColor("rojo") === "#d9cd00");
record("gradiente del pie usa el color elegido",
    desktopShadowGradient("#101820") === "linear-gradient(to top, rgba(16, 24, 32, 0.72), rgba(16, 24, 32, 0.32) 45%, rgba(16, 24, 32, 0))");
record("gradiente por defecto replica el amarillo publicado",
    desktopShadowGradient(null) === "linear-gradient(to top, rgba(217, 205, 0, 0.72), rgba(217, 205, 0, 0.32) 45%, rgba(217, 205, 0, 0))");
record("sombra del texto es negra y fija",
    DESKTOP_TEXT_SHADOW === "0 2px 14px rgba(0, 0, 0, 0.92), 0 1px 3px rgba(0, 0, 0, 0.65)");

const catalog = source("../server/mock/catalog.mock-source.js");
record("mockup de la API expone m_shadowcolor en amarillo",
    catalog.includes("m_shadowcolor") && catalog.includes("'#d9cd00'"));

const creatorRoutes = source("../server/mock/creatorRoutes.snapshot.js");
record("normalizeAssets persiste shadowColor",
    creatorRoutes.includes("shadowColor,") && creatorRoutes.includes("/^#[0-9a-f]{6}$/i"));

const creator = source("../src/components/Creator.jsx");
record("formulario de assets incluye la sombra",
    creator.includes('t("creator.shadowColor")') && creator.includes("onShadowColorChange"));

const home = source("../src/components/Home.jsx");
record("escritorio original usa el gradiente de sombra y texto negro fijo",
    home.includes("desktopShadowGradient(previewItem.shadowColor)") && home.includes("textShadow: DESKTOP_TEXT_SHADOW"));

const preview = source("../src/components/CreatorPreview.jsx");
record("barra del escritorio incluye selector de sombra",
    preview.includes("shadow-control") && preview.includes("desktopShadowGradient(shadowColor)")
    && preview.includes("textShadow: DESKTOP_TEXT_SHADOW"));

const modViewCss = source("../src/components/ModView.module.css");
record("banner del ModView usa 42% y mínimo 260px",
    /\.banner\s*\{[\s\S]*?height:\s*42%;[\s\S]*?min-height:\s*260px;/.test(modViewCss));

if (failed) {
    process.exitCode = 1;
}
