import { readFileSync } from "node:fs";

// §8 de small_notes: parallax opcional del fondo, sólo del fondo, persistente,
// eficiente (un frame por scroll) y respetando prefers-reduced-motion.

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

const settings = source("../src/utils/settings.js");
const app = source("../src/App.jsx");
const config = source("../src/components/Configuration.jsx");
const css = source("../src/App.css");

record("la preferencia de parallax se persiste y tiene control en Imagen de fondo",
    settings.includes('backgroundParallax: "prisma-background-parallax"')
    && config.includes("SETTINGS_KEYS.backgroundParallax")
    && config.includes('t("config.backgroundParallaxHint")'));

record("el efecto mueve sólo el fondo, en un frame por scroll",
    app.includes('--prisma-bg-parallax')
    && app.includes("requestAnimationFrame")
    && app.includes("scrollSaveFrameRef.current = requestAnimationFrame")
    && css.includes("background-position: center calc(50% + var(--prisma-bg-parallax, 0px))"));

record("respeta prefers-reduced-motion y cubre gradientes",
    app.includes('(prefers-reduced-motion: reduce)')
    && app.includes('backgroundSize: "160% 160%"'));

if (failed) {
    process.exit(1);
}
console.log("background parallax ok");
