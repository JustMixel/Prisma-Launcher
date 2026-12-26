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

const creator = source("../src/components/Creator.jsx");
const updateMod = source("../src/components/UpdateMod/UpdateMod.jsx");
const routes = source("../server/mock/creatorRoutes.snapshot.js");
const packageJson = JSON.parse(source("../package.json"));

const thumbnailUsages = (creator.match(/project\.assets\?\.projectCardImage \|\| project\.cover \|\| generateModPlaceholderDataUrl/g) || []).length;

record("el formulario registra la imagen de ProjectCard en assets",
    creator.includes('projectCardImage: "",')
    && creator.includes('{ key: "projectCardImage", label: "Imagen de ProjectCard"'));

record("el asset declara las dimensiones de la card",
    creator.includes("320 × 192 px (card 160 × 96 @2x)"));

record("el alta y la edición envían projectCardImage",
    creator.includes("projectCardImage: assets.projectCardImage || null")
    && creator.includes("projectCardImage: formData.projectCardImage?.dataUrl || existingAssets.projectCardImage || null"));

record("Tus mods, Mods que estás testeando, Actualizar Mod y Testing priorizan la imagen de ProjectCard",
    thumbnailUsages >= 4, `usos: ${thumbnailUsages}`);

record("UpdateMod ofrece el campo en su sección Assets y lo envía",
    updateMod.includes("projectCardImage: null,")
    && updateMod.includes('setDialog("projectCardImage")')
    && updateMod.includes("projectCardImage: form.projectCardImage,")
    && updateMod.includes('dialog === "projectCardImage"')
    && updateMod.includes("previewAssets.projectCardImage || thumbnail || DEFAULT_THUMBNAIL"));

record("la API normaliza projectCardImage en los assets",
    routes.includes("projectCardImage: typeof source.projectCardImage === 'string' ? source.projectCardImage : null"));

record("la suite queda registrada en npm test",
    packageJson.scripts.test.includes("node tests/projectCardAsset.test.mjs"));

if (failed) {
    process.exitCode = 1;
}
