import { readFileSync } from "node:fs";
import {
    HOVER_MUSIC_DURATION_ERROR,
    HOVER_MUSIC_FILTERS,
    HOVER_MUSIC_FORMAT_ERROR,
    HOVER_MUSIC_INVALID_ERROR,
    HOVER_MUSIC_MAX_SECONDS,
    HOVER_MUSIC_READ_ERROR,
    isOggPath,
    validateHoverMusic
} from "../src/utils/hoverMusic.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "✅" : "❌"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

class FakeAudio {
    constructor() {
        queueMicrotask(() => {
            if (FakeAudio.reject) {
                this.onerror?.();
                return;
            }
            this.duration = FakeAudio.duration;
            this.onloadedmetadata?.();
        });
    }

    removeAttribute() {}

    load() {}
}

FakeAudio.duration = 60;
FakeAudio.reject = false;
globalThis.Audio = FakeAudio;

const dataUrl = "data:audio/ogg;base64,AAAA";

record("límite de hover music = 60 s", HOVER_MUSIC_MAX_SECONDS === 60);
record("filtro principal solo acepta .ogg",
    HOVER_MUSIC_FILTERS[0].extensions.length === 1 && HOVER_MUSIC_FILTERS[0].extensions[0] === "ogg");
record("extensión .ogg se acepta con mayúsculas", isOggPath("C:\\mods\\tema.OGG"));
record("extensión .mp3 se rechaza", !isOggPath("C:\\mods\\tema.mp3"));
record("ruta sin extensión se rechaza", !isOggPath("C:\\mods\\tema"));

record("archivo .ogg de 60 s se acepta",
    (await validateHoverMusic("tema.ogg", dataUrl)) === "");

FakeAudio.duration = 60.01;
record("archivo .ogg de 60.01 s se rechaza",
    (await validateHoverMusic("tema.ogg", dataUrl)) === HOVER_MUSIC_DURATION_ERROR,
    String(await validateHoverMusic("tema.ogg", dataUrl)));

FakeAudio.duration = 1;
record("archivo mp3 se rechaza antes de leer duración",
    (await validateHoverMusic("tema.mp3", dataUrl)) === HOVER_MUSIC_FORMAT_ERROR);

FakeAudio.reject = true;
record("archivo .ogg inválido se rechaza",
    (await validateHoverMusic("tema.ogg", dataUrl)) === HOVER_MUSIC_INVALID_ERROR);
FakeAudio.reject = false;

record("sin datos se rechaza",
    (await validateHoverMusic("tema.ogg", "")) === HOVER_MUSIC_READ_ERROR);

const updateModSource = readFileSync(new URL("../src/components/UpdateMod/UpdateMod.jsx", import.meta.url), "utf8");
const creatorSource = readFileSync(new URL("../src/components/Creator.jsx", import.meta.url), "utf8");

record("UpdateMod usa el validador compartido y el selector integrado de hover music",
    updateModSource.includes("validateHoverMusic(file.name, dataUrl)")
    && updateModSource.includes("HOVER_MUSIC_FILTERS")
    && updateModSource.includes("validateSelection={validateHoverMusicSelection}")
    && !updateModSource.includes('type="file"'));
record("UpdateMod usa el selector integrado del launcher en todos los assets",
    updateModSource.includes('import CustomFileDialog, { IMAGE_FILTERS } from "../CustomFileDialog.jsx"')
    && ["cover", "projectCardImage", "banner", "hoverImages", "hoverMusic", "downloadFile", "patchFile", "newImages"]
        .every((key) => updateModSource.includes(`setDialog("${key}")`))
    && !/showOpenDialog|open\(/.test(updateModSource));
record("UpdateMod permite seleccionar varias imágenes en galerías",
    updateModSource.includes('onSelect={(paths) => selectImages("hoverImages", paths)}')
    && updateModSource.includes('onSelect={(paths) => selectImages("newImages", paths)}')
    && (updateModSource.match(/\r?\n\s+multiple\r?\n/g) || []).length === 2);

const fileDialogSource = readFileSync(new URL("../src/components/CustomFileDialog.jsx", import.meta.url), "utf8");
const fileDialogCss = readFileSync(new URL("../src/components/CustomFileDialog.module.css", import.meta.url), "utf8");
record("El selector integrado admite selección múltiple sin alterar el modo simple",
    fileDialogSource.includes("multiple = false")
    && fileDialogSource.includes("selectedPaths")
    && fileDialogSource.includes("confirmMultiple")
    && fileDialogSource.includes("onSelect([...selectedPaths])")
    && fileDialogCss.includes(".file-check")
    && fileDialogCss.includes(".multi-count"));
record("UpdateMod reutiliza CreatorPreview",
    updateModSource.includes('import CreatorPreview from "../CreatorPreview.jsx"'));
record("la tarjeta de UpdateMod muestra nombre y versión en vivo",
    updateModSource.includes("cardTitle = form.updateName.trim()"));
record("handleUpdateSubmit persiste hover music",
    creatorSource.includes("hoverMusic: formData.hoverMusic || existingAssets.hoverMusic || null"));
record("UpdateMod no ofrece radio de URL de descarga",
    !updateModSource.includes('value="url"')
    && !updateModSource.includes("update-download-url")
    && !updateModSource.includes("update-patch-url"));

const creatorCss = readFileSync(new URL("../src/components/Creator.module.css", import.meta.url), "utf8");
const emptyFormBlock = creatorSource.slice(
    creatorSource.indexOf("const EMPTY_FORM = {"),
    creatorSource.indexOf("const EMPTY_ASSETS")
);
const editFormBlock = creatorSource.slice(
    creatorSource.indexOf("function loadProjectForm(project) {"),
    creatorSource.indexOf("setCoverDataUrl(typeof project.cover")
);
const payloadStart = creatorSource.indexOf("const payload = {");
const createPayloadBlock = creatorSource.slice(
    payloadStart,
    creatorSource.indexOf("\n        };", payloadStart)
);
record("el formulario Creator no tiene campo Changelog en creación ni edición",
    !emptyFormBlock.includes("changelog")
    && !editFormBlock.includes("changelog")
    && !createPayloadBlock.includes("changelog")
    && !creatorSource.includes("Changelog / notas de versión")
    && !creatorSource.includes('name="changelog"'));
record("UpdateMod conserva su flujo propio de Changelogs",
    creatorSource.includes("const changelog = changelogBody")
    && updateModSource.includes('id="update-changelogs"'));
const requirementsBlock = creatorSource.slice(
    creatorSource.indexOf("Requisitos / dependencias") - 120,
    creatorSource.indexOf("Idioma(s)")
);
record("Requisitos queda como label directo, sin grid de un solo hijo",
    !requirementsBlock.includes("form-grid")
    && !creatorCss.includes(":only-child"));

if (failed) {
    process.exitCode = 1;
}
