import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// `t()` sólo existe dentro de un componente (useLanguage). En el scope del
// módulo es un ReferenceError que React muestra como "algo salió mal en esta
// vista" (así cayeron PCN y Configuración: FontSettings y PostEditor llamaban
// t() al definir sus constantes). Este test recorre los inicializadores
// top-level de src y falla si llaman a t().

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

const offenders = [];

function scan(file) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    let block = null;
    lines.forEach((line, index) => {
        if (!block) {
            const single = line.match(/^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*t\(/);
            if (single) {
                offenders.push(`${file}:${index + 1} ${single[1]} llama t() en el scope del módulo`);
                return;
            }
            const open = line.match(/^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*[[{]\s*$/);
            if (open) {
                block = { name: open[1] };
            }
            return;
        }
        if (/^[\]}];?\s*$/.test(line)) {
            block = null;
            return;
        }
        if (/\bt\(/.test(line) && !/\(\s*t\s*\)\s*=>/.test(line)) {
            offenders.push(`${file}:${index + 1} ${block.name} llama t() en el scope del módulo`);
        }
    });
}

// Segundo síntoma de la misma tanda: `t("clave")` escrito como texto JSX
// (sin llaves) se muestra literal en pantalla.
const jsxTextOffenders = [];

function scanJsxText(file) {
    if (!file.endsWith(".jsx")) {
        return;
    }
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
        if (!/^\s+t\("[^"]+"\)\s*$/.test(line)) {
            return;
        }
        let prev = index - 1;
        while (prev >= 0 && !lines[prev].trim()) prev--;
        let next = index + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        if (prev >= 0 && lines[prev].trimEnd().endsWith(">") && lines[next]?.trim().startsWith("</")) {
            jsxTextOffenders.push(`${file}:${index + 1}`);
        }
    });
}

function walk(dir, visit) {
    for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        const stats = statSync(path);
        if (stats.isDirectory()) {
            walk(path, visit);
        } else if (/\.(js|jsx)$/.test(entry)) {
            visit(path);
        }
    }
}

const sourceRoot = fileURLToPath(new URL("../src", import.meta.url));
walk(sourceRoot, scan);
walk(sourceRoot, scanJsxText);

record("ningún inicializador de módulo llama t() fuera de un componente",
    offenders.length === 0,
    offenders.join("\n   "));

record("ningún hijo JSX quedó con t(...) como texto sin llaves",
    jsxTextOffenders.length === 0,
    jsxTextOffenders.join(", "));

if (failed) {
    process.exit(1);
}
console.log("module scope i18n ok");
