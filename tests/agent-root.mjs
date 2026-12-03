// Ruta canónica del agente de aprovisionamiento dentro del Launcher.
// El agente vive en `tools/tigris/`; sus módulos `provision/` y los loaders
// `no-open-*.mjs` se resuelven desde ahí. `PRISMA_AGENT_ROOT` permite apuntar
// a otra copia sin editar los tests cuando se pruebe un worktree.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const AGENT_ROOT = process.env.PRISMA_AGENT_ROOT
    ? path.resolve(process.env.PRISMA_AGENT_ROOT)
    : path.resolve(import.meta.dirname, "../tools/tigris");

if (!fs.existsSync(AGENT_ROOT)) {
    throw new Error(
        `No se encontró el agente de aprovisionamiento en ${AGENT_ROOT}. ` +
        "Define PRISMA_AGENT_ROOT si vive en otra ruta."
    );
}

// Ruta absoluta: para require(), spawn y comparaciones.
export function agentPath(...segments) {
    return path.join(AGENT_ROOT, ...segments);
}

// URL file://: para import() dinámico y fs.readFileSync.
export function agentFile(...segments) {
    return pathToFileURL(agentPath(...segments));
}
