// Prueba de estructura de repositorio en imgbb.
//
// imgbb no tiene carpetas: cada imagen es un id opaco. La estructura se
// impone con el parámetro `name` del upload (ruta lógica) y un manifiesto
// local que mapea ruta -> id/URL, para poder organizar, listar y borrar.
//
// Uso: node tools/imgbb/test-structure.cjs
// Requiere IMGBB_API_KEY en el entorno o en server/.env.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const MANIFEST = path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Roaming"), ".prisma", "imgbb-manifest.json");

// PNG 1x1 transparente: suficiente para probar la estructura sin subir basura.
const TEST_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function apiKey() {
    const explicit = String(process.env.IMGBB_API_KEY || "").trim();
    if (explicit) return explicit;
    try {
        const env = fs.readFileSync(path.join(ROOT, "server", ".env"), "utf8");
        const line = env.split(/\r?\n/).find((entry) => /^\s*IMGBB_API_KEY\s*=/.test(entry));
        return line ? line.split("=").slice(1).join("=").trim() : "";
    } catch {
        return "";
    }
}

function loadManifest() {
    try {
        return JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    } catch {
        return {};
    }
}

function saveManifest(manifest) {
    fs.mkdirSync(path.dirname(MANIFEST), { recursive: true });
    fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2), { encoding: "utf8", mode: 0o600 });
}

async function upload(key, { name, imageBase64 }) {
    const body = new URLSearchParams({ image: imageBase64, name });
    const response = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(key)}`, {
        method: "POST",
        body
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success) {
        throw new Error(`imgbb respondió ${response.status}: ${data?.error?.message || "sin detalle"}`);
    }
    return data.data;
}

(async () => {
    const key = apiKey();
    if (!key) {
        console.error("falta IMGBB_API_KEY (entorno o server/.env)");
        process.exit(1);
    }
    const manifest = loadManifest();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const targets = [
        `prisma/avatars/test-${stamp}`,
        `prisma/banners/test-${stamp}`
    ];
    for (const logicalPath of targets) {
        const uploaded = await upload(key, { name: logicalPath, imageBase64: TEST_PNG });
        manifest[logicalPath] = {
            id: uploaded.id,
            url: uploaded.url,
            displayUrl: uploaded.display_url,
            uploadedAt: new Date().toISOString()
        };
        console.log(`${logicalPath} -> id ${uploaded.id} · ${uploaded.url}`);
    }
    saveManifest(manifest);
    console.log(`manifiesto: ${MANIFEST} (${Object.keys(manifest).length} entradas)`);
})().catch((error) => {
    console.error("ERR", error.message);
    process.exit(1);
});
