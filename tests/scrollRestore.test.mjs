import { readFileSync } from "node:fs";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const app = source("../src/App.jsx");
const configuration = source("../src/components/Configuration.jsx");

record("App guarda el scroll del contenedor principal por vista en localStorage",
    app.includes('const SCROLL_POSITIONS_KEY = "prisma-scroll-positions";')
    && app.includes("function readScrollPositions()")
    && app.includes("positions[currentScrollKey()] = Math.round(el.scrollTop);")
    && app.includes("ref={mainScrollRef}")
    && app.includes("onScroll={handleMainScroll}"));

record("al volver a una vista (o recargar) el scroll se restaura, reintentando mientras crece el contenido",
    app.includes("function restoreScrollPosition()")
    && app.includes("el.scrollTop = target;")
    && app.includes("attempts++ > 40")
    && app.includes("}, [activeTab]);"));

record("cada sub-tab de Configuración tiene su propio scroll recordado",
    app.includes('`configuration:${configTabRef.current}`')
    && app.includes('"prisma-config-tab-changed"')
    && configuration.includes('new CustomEvent("prisma-config-tab-changed", { detail: configTab })'));

if (failed) {
    process.exit(1);
}

console.log("scroll restore ok");
