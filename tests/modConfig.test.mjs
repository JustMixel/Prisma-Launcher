import { readFileSync } from "node:fs";
import {
    LOCKED_MOD_ASSET,
    MOD_ASSET_KEYS,
    MOD_ASSET_SLOTS,
    clearModAsset,
    clearModAssets,
    getModAsset,
    isModAssetSlot,
    parseStoredModAssets,
    serializeModAssets,
    setModAsset
} from "../src/utils/modAssets.js";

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

const panel = source("../src/components/ModConfigPanel.jsx");
const panelCss = source("../src/components/ModConfigPanel.module.css");
const playView = source("../src/components/ModPlayView.jsx");
const playCss = source("../src/components/ModPlayView.module.css");
const library = source("../src/components/Library.jsx");
const store = source("../src/utils/modAssetsStore.js");
const hook = source("../src/hooks/useModAssets.js");
const resize = source("../src/utils/imageResize.js");
const home = source("../src/components/Home.jsx");
const card = source("../src/components/LibraryCard.jsx");
const settings = source("../src/utils/settings.js");

record("los slots cubren portada, LibraryCard, fondo y hover; el logo queda bloqueado",
    MOD_ASSET_KEYS.join(",") === "cover,libraryCardBackground,background,hoverImage"
    && MOD_ASSET_SLOTS.every((slot) => slot.key && slot.labelKey && slot.hintKey)
    && LOCKED_MOD_ASSET.key === "logo"
    && LOCKED_MOD_ASSET.reasonKey.length > 0
    && !isModAssetSlot("logo")
    && isModAssetSlot("cover"));

record("parsea el JSON persistido descartando slots desconocidos y valores vacíos",
    (() => {
        const parsed = parseStoredModAssets(JSON.stringify({
            "1": { cover: "data:image/png;base64,AAAA", logo: "x", background: "   " },
            "2": { hoverImage: "data:i" },
            "3": {},
            "4": "basura"
        }));
        return Object.keys(parsed).length === 2
            && parsed["1"].cover.startsWith("data:")
            && parsed["1"].logo === undefined
            && parsed["1"].background === undefined
            && parsed["2"].hoverImage === "data:i"
            && parsed["3"] === undefined;
    })()
    && Object.keys(parseStoredModAssets("no-json")).length === 0
    && Object.keys(parseStoredModAssets(null)).length === 0);

record("set/get/clear operan por mod y por slot sin mutar el original",
    (() => {
        const base = {};
        const withCover = setModAsset(base, 7, "cover", "data:cover");
        const withBoth = setModAsset(withCover, 7, "background", "data:bg");
        const cleared = clearModAsset(withBoth, 7, "cover");
        return Object.keys(base).length === 0
            && getModAsset(withBoth, 7, "cover") === "data:cover"
            && getModAsset(withBoth, "7", "background") === "data:bg"
            && getModAsset(cleared, 7, "cover") === ""
            && getModAsset(cleared, 7, "background") === "data:bg"
            && Object.keys(clearModAssets(withBoth, 7)).length === 0
            && getModAsset(withBoth, 99, "cover") === "";
    })());

record("rechaza slots desconocidos y valores vacíos al escribir",
    (() => {
        let badSlot = false;
        let emptyValue = false;
        try { setModAsset({}, 1, "logo", "x"); } catch { badSlot = true; }
        try { setModAsset({}, 1, "cover", "  "); } catch { emptyValue = true; }
        return badSlot && emptyValue;
    })());

record("serializa el mapa completo",
    serializeModAssets({ 1: { cover: "a" } }) === JSON.stringify({ 1: { cover: "a" } })
    && serializeModAssets(null) === "{}");

record("el store persiste, notifica y migra la clave de settings",
    store.includes("SETTINGS_KEYS.modAssets")
    && store.includes("listeners.forEach((listener) => listener())")
    && store.includes("setModAssetInStore")
    && store.includes("resetModAssetsInStore")
    && settings.includes("modAssets: \"prisma-mod-assets\"")
    && hook.includes("useSyncExternalStore"));

record("la reducción de imágenes es reutilizable y acota el lado",
    resize.includes("export function shrinkImageDataUrl")
    && resize.includes("max / largest")
    && resize.includes("canvas.toDataURL")
    && home.includes("shrinkImageDataUrl(source, { max: 256"));

record("el panel ofrece ruta, ejecutable, versión, updates y assets",
    panel.includes("useFloatingWindow({ initialWidth: 720, initialHeight: 600, minWidth: 520, minHeight: 420, storageKey: \"mod-config\" })")
    && panel.includes('t("modconfig.installPath")')
    && panel.includes('t("modconfig.executable")')
    && panel.includes('t("modconfig.installedVersion")')
    && panel.includes('t("modconfig.checkUpdates")')
    && panel.includes("fetchModDetail")
    && panel.includes("getAvailableUpdate")
    && panel.includes("save_installed_mod")
    && panel.includes("setModAssetInStore")
    && panel.includes("LOCKED_MOD_ASSET")
    && panel.includes("MOD_ASSET_MAX_PX = 512")
    && panelCss.includes(".assets")
    && panelCss.includes(".asset-locked"));

record("ModPlayView monta el panel, aplica el fondo y pasa el refresh",
    playView.includes("import ModConfigPanel")
    && playView.includes("useModAssets(mod.id)")
    && playView.includes("assets.background")
    && playView.includes("<ModConfigPanel")
    && playView.includes("onSaved={onSaved}")
    && !playView.includes("styles[\"config-panel\"]")
    && library.includes("loadInstalledMods")
    && library.includes("onSaved={loadInstalledMods}"));

record("los botones Actualizar/Jugar oscurecen el borde y cortan el fondo",
    /\.play-btn\s*\{[^}]*background-clip:\s*padding-box/s.test(playCss)
    && /\.play-btn\s*\{[^}]*border:\s*3px solid #050505/s.test(playCss)
    && /\.update-btn\s*\{[^}]*background-clip:\s*padding-box/s.test(playCss)
    && /\.update-btn\s*\{[^}]*border:\s*3px solid #050505/s.test(playCss));

record("LibraryCard y Home aplican los overrides del usuario",
    card.includes("useModAssets(item.id)")
    && card.includes("overrides.cover || item.cover")
    && card.includes("overrides.libraryCardBackground")
    && home.includes("useModAssetsMap")
    && home.includes("getModAsset(modAssets, item.id, \"hoverImage\")"));

if (failed) {
    process.exit(1);
}

console.log("mod config ok");
