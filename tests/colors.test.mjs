import { readFileSync } from "node:fs";
import { translate } from "../src/utils/i18n.js";
import {
    assessThemeHarmony,
    buildHarmonyPalette,
    contrastRatio,
    createThemeVariant,
    evaluateContrast,
    getThemeVariants,
    isValidHexColor,
    normalizeHexColor,
    relativeLuminance,
    suggestReadableColor
} from "../src/utils/colorHarmony.js";
import {
    MAX_SAVED_THEMES,
    createSavedTheme,
    duplicateSavedTheme,
    normalizeOverrideMap,
    parseSavedThemes,
    removeSavedTheme,
    serializeSavedThemes,
    themeSnapshotMatches,
    updateSavedTheme
} from "../src/utils/themeLibrary.js";
import {
    COLOR_GROUPS,
    COLOR_DEFAULTS,
    DEFAULT_THEME_COLOR,
    DEFAULT_THEME_PRESET,
    LEGACY_THEME_OVERRIDES,
    THEME_LIGHTNESS_CEILING,
    THEME_LIGHTNESS_FLOOR,
    THEME_LIGHTNESS_SPREAD,
    THEME_PRESETS,
    buildGroupScale,
    buildThemePalette,
    findThemePreset,
    hexToHsl,
    isManualEntry,
    isManualGroup,
    isThemeDrivenEntry,
    manualOverridesFrom,
    normalizeThemeColor
} from "../src/utils/colors.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "✅" : "❌"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function hueDistance(left, right) {
    const raw = Math.abs(left - right) % 360;
    return Math.min(raw, 360 - raw);
}

record("color de tema por defecto es #d9cd00", DEFAULT_THEME_COLOR === "#d9cd00");
record("selector trae temas por defecto", THEME_PRESETS.length >= 8);
record("color inválido cae al tema por defecto", normalizeThemeColor("naranja") === DEFAULT_THEME_COLOR);
record("color hexadecimal se normaliza a minúsculas", normalizeThemeColor("#4A90E2") === "#4a90e2");

const generatedLegacy = buildThemePalette(DEFAULT_THEME_COLOR).overrides;
const manualIndependentVars = new Set(COLOR_GROUPS
    .flatMap((group) => group.entries.filter((entry) => isManualEntry(group, entry)).map((entry) => entry.cssVar)));
record("el preset por defecto replica el tema publicado", THEME_PRESETS[0] === DEFAULT_THEME_PRESET
    && DEFAULT_THEME_PRESET.value === "#d9cd00"
    && DEFAULT_THEME_PRESET.overrides === LEGACY_THEME_OVERRIDES);
record("el preset publicado conserva los tokens exactos de :root", Object.keys(LEGACY_THEME_OVERRIDES).length === 34
    && Object.entries(LEGACY_THEME_OVERRIDES).every(([cssVar, value]) => COLOR_DEFAULTS[cssVar] === value));
record("el preset publicado no es una escala generada", Object.entries(LEGACY_THEME_OVERRIDES)
    .some(([cssVar, value]) => generatedLegacy[cssVar] !== value));
record("el preset publicado deja fuera los grupos manuales independientes", Object.keys(LEGACY_THEME_OVERRIDES)
    .every((cssVar) => !manualIndependentVars.has(cssVar)));
record("la búsqueda del preset publicado tolera mayúsculas", findThemePreset("#D9CD00") === DEFAULT_THEME_PRESET
    && findThemePreset("#4a90e2") === null);

const settingsSource = readFileSync(new URL("../src/utils/settings.js", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
record("el default de la app usa el preset publicado", settingsSource.includes("[SETTINGS_KEYS.accentColor]: DEFAULT_THEME_PRESET.value")
    && settingsSource.includes("[SETTINGS_KEYS.colorOverrides]: JSON.stringify(DEFAULT_THEME_PRESET.overrides)")
    && appSource.includes('"--c-accent-claro": lightenHex(settings.accentColor)'));

const selected = "#4a90e2";
const selectedHsl = hexToHsl(selected);
const palette = buildThemePalette(selected);
const themedGroups = COLOR_GROUPS.filter((group) => group.entries.some((entry) => isThemeDrivenEntry(group, entry)));
const manualGroups = COLOR_GROUPS.filter(isManualGroup);
const themedEntries = COLOR_GROUPS
    .flatMap((group) => group.entries.filter((entry) => isThemeDrivenEntry(group, entry)))
    .filter((entry) => !entry.accent && !entry.deriveFrom);
const manualEntries = COLOR_GROUPS
    .flatMap((group) => group.entries.filter((entry) => isManualEntry(group, entry)));

record("el acento toma el color elegido", palette.accent === selected);
record("el acento claro se deriva del acento", palette.accentClaro !== palette.accent);
record("todos los tokens temáticos se recalculan", themedEntries.every((entry) => Boolean(palette.overrides[entry.cssVar])));
record("los tokens manuales quedan fuera del tema", manualEntries.every((entry) => !(entry.cssVar in palette.overrides)));

const clampLocal = (value, min, max) => Math.min(max, Math.max(min, value));
const anchorIds = new Set(themedGroups.map((group) => group.entries
    .filter((entry) => isThemeDrivenEntry(group, entry) && !entry.accent && !entry.deriveFrom && !entry.followTheme)
    .reduce((closest, entry) => {
        const distance = Math.abs(hexToHsl(entry.value).l - 50);
        return !closest || distance < closest.distance ? { entry, distance } : closest;
    }, null)?.entry.id));
const recentered = themedEntries.every((entry) => {
    const generated = hexToHsl(palette.overrides[entry.cssVar]);
    if (entry.followTheme || anchorIds.has(entry.id)) {
        return palette.overrides[entry.cssVar] === selected;
    }
    const source = hexToHsl(entry.value);
    const expected = clampLocal(
        selectedHsl.l + ((source.l - 50) / 50) * THEME_LIGHTNESS_SPREAD,
        THEME_LIGHTNESS_FLOOR,
        THEME_LIGHTNESS_CEILING
    );
    return Math.abs(generated.l - expected) <= 1.5;
});
record("la escala se recentra en el color elegido", recentered);

const visibleEntries = themedEntries.filter((entry) => {
    const generated = hexToHsl(palette.overrides[entry.cssVar]);
    return generated.l > 3 && generated.l < 97;
});

// La conversión HSL -> RGB -> hexadecimal redondea canales de 8 bits; en escalas
// muy claras u oscuras eso desplaza el matiz hasta ~1.2° y la saturación hasta ~1.8%.
const sameHue = visibleEntries.every((entry) => hueDistance(hexToHsl(palette.overrides[entry.cssVar]).h, selectedHsl.h) <= 2);
record("todos los sub-colores usan el matiz elegido", sameHue);

const sameSaturation = visibleEntries.every((entry) => Math.abs(hexToHsl(palette.overrides[entry.cssVar]).s - selectedHsl.s) <= 2);
record("todos los sub-colores usan la saturación elegida", sameSaturation);

const midpointPresent = themedGroups.every((group) => {
    const values = group.entries
        .filter((entry) => Boolean(palette.overrides[entry.cssVar]))
        .map((entry) => hexToHsl(palette.overrides[entry.cssVar]).l);
    if (group.entries.some((entry) => entry.accent)) {
        values.push(selectedHsl.l);
    }
    return values.some((value) => Math.abs(value - selectedHsl.l) <= 12);
});
record("cada familia muestra un sub-color cercano al elegido", midpointPresent);

const gray = COLOR_GROUPS.find((group) => group.id === "gris");
const grayLightness = gray.entries
    .filter((entry) => Boolean(palette.overrides[entry.cssVar]))
    .map((entry) => hexToHsl(palette.overrides[entry.cssVar]).l);
const grayAscending = grayLightness.every((value, index) => index === 0 || value >= grayLightness[index - 1] - 0.5);
record("Color 1 mantiene su escala ascendente", grayAscending);

const black = COLOR_GROUPS.find((group) => group.id === "negro");
const blackUsesTheme = black.entries
    .filter((entry) => Boolean(palette.overrides[entry.cssVar]))
    .every((entry) => hueDistance(hexToHsl(palette.overrides[entry.cssVar]).h, selectedHsl.h) <= 1);
record("Color 2 usa el matiz elegido", blackUsesTheme);

const defaultPalette = buildThemePalette(DEFAULT_THEME_COLOR);
const defaultUsesTheme = visibleEntries.every((entry) => hueDistance(hexToHsl(defaultPalette.overrides[entry.cssVar]).h, selectedHsl.h) > 30);
record("el tema por defecto genera otra escala", defaultUsesTheme);

record("los tokens derivados no se guardan como override", !("--c-accent-claro" in palette.overrides));
record("el acento no se duplica en overrides", !("--accent" in palette.overrides));
record("todos los overrides son hexadecimales válidos", Object.values(palette.overrides).every((value) => /^#[0-9a-f]{6}$/.test(value)));

const textoGroup = manualGroups.find((group) => group.id === "texto");
const textVars = [
    "--c-encabezado-1",
    "--c-gris-12",
    "--c-gris-13",
    "--c-gris-14",
    "--c-gris-15",
    "--c-gris-16",
    "--c-gris-17",
    "--c-negro-2",
    "--c-gold-3",
    "--c-red-2",
    "--c-green-4"
];

const recuadroGroup = manualGroups.find((group) => group.id === "recuadro");
const botonGroup = manualGroups.find((group) => group.id === "boton");
const iconoBotonGroup = manualGroups.find((group) => group.id === "icono-boton");
const buttonVars = ["--c-boton-1", "--c-boton-2", "--c-boton-3", "--c-boton-4", "--c-boton-5", "--c-boton-6", "--c-boton-7", "--c-boton-8"];
const iconButtonVars = ["--c-icono-boton-1", "--c-icono-boton-2", "--c-icono-boton-3"];

record("Textos conserva su encabezado exacto", Boolean(textoGroup) && textoGroup.entries[0].followTheme === true);
record("Textos reúne todos los sub-colores de texto", Boolean(textoGroup)
    && textVars.every((cssVar) => textoGroup.entries.some((entry) => entry.cssVar === cssVar))
    && textoGroup.entries.length === textVars.length);
record("Textos numera sus sub-colores sin saltos", Boolean(textoGroup)
    && textoGroup.entries.every((entry, index) => entry.label === `Sub-color ${index + 1}`));
record("el sub-color 1 de Textos toma el color elegido", palette.overrides["--c-encabezado-1"] === selected);
record("Textos genera toda su escala", Boolean(textoGroup)
    && textVars.every((cssVar) => cssVar in buildGroupScale(textoGroup, selected)));
record("el resto de Textos adopta el matiz y la saturación del tema", textVars.slice(1).every((cssVar) => {
    const hsl = hexToHsl(palette.overrides[cssVar]);
    return hueDistance(hsl.h, selectedHsl.h) <= 2 && Math.abs(hsl.s - selectedHsl.s) <= 2;
}));
record("el texto más cercano al punto medio toma el acento", palette.overrides["--c-gris-12"] === selected);
record("Encabezados dejó de ser una sección independiente", !COLOR_GROUPS.some((group) => group.id === "encabezado"));
record("todas las secciones numeran sus sub-colores sin saltos", COLOR_GROUPS.every((group) => group.entries.every((entry, index) => entry.label === `Sub-color ${index + 1}`)));
record("existe el grupo manual de recuadros", Boolean(recuadroGroup)
    && ["--c-recuadro-1", "--c-recuadro-2", "--c-recuadro-3"].every((cssVar) => recuadroGroup.entries.some((entry) => entry.cssVar === cssVar)));
record("Recuadros es Color 7", recuadroGroup?.label === "Color 7");
record("Textos es Color 8", textoGroup?.label === "Color 8");
record("Recuadros no genera escala de tema", Boolean(recuadroGroup) && Object.keys(buildGroupScale(recuadroGroup, selected)).length === 0);
record("existe el grupo manual de botones", Boolean(botonGroup) && botonGroup.manual === true && botonGroup.label === "Color 9"
    && buttonVars.every((cssVar) => botonGroup.entries.some((entry) => entry.cssVar === cssVar)));
record("Botones numera sus sub-colores sin saltos", Boolean(botonGroup) && botonGroup.entries.every((entry, index) => entry.label === `Sub-color ${index + 1}`));
record("el texto de cancelar y confirmar vive en Botones", Boolean(botonGroup)
    && botonGroup.entries.some((entry) => entry.cssVar === "--c-boton-7" && /cancelar/i.test(entry.where))
    && botonGroup.entries.some((entry) => entry.cssVar === "--c-boton-8" && /confirmación/i.test(entry.where)));
record("existe el grupo manual de iconos de botones", Boolean(iconoBotonGroup) && iconoBotonGroup.manual === true && iconoBotonGroup.label === "Color 10"
    && iconButtonVars.every((cssVar) => iconoBotonGroup.entries.some((entry) => entry.cssVar === cssVar))
    && iconoBotonGroup.entries[0].value === "#ffffff");
record("Iconos de botones numera sus sub-colores sin saltos", Boolean(iconoBotonGroup)
    && iconoBotonGroup.entries.every((entry, index) => entry.label === `Sub-color ${index + 1}`));
record("Botones e iconos no generan escala de tema", [botonGroup, iconoBotonGroup]
    .every((group) => Boolean(group) && Object.keys(buildGroupScale(group, selected)).length === 0));
const cajaTextoGroup = manualGroups.find((group) => group.id === "caja-texto");
const textBoxVars = [
    "--c-caja-texto-1",
    "--c-caja-texto-2",
    "--c-caja-texto-3",
    "--c-caja-texto-4",
    "--c-caja-texto-5",
    "--c-caja-texto-6",
    "--c-caja-texto-7"
];
const textBoxDefaults = ["#111111", "#3a3a3a", "#f0f0f0", "#777777", "#1e1e1e", "#777777", "#f0f0f0"];
const buttonDefaults = ["#000000", "#777777", "#f0f0f0", "#1e1e1e", "#2b2b3a", "#33333f", "#ff5a5a", "#a8d08a"];
const iconButtonDefaults = ["#ffffff", "#111111", "#ff5a5a"];

record("existe el grupo manual de cajas de texto", Boolean(cajaTextoGroup)
    && cajaTextoGroup.manual === true
    && cajaTextoGroup.label === "Color 11"
    && textBoxVars.every((cssVar) => cajaTextoGroup.entries.some((entry) => entry.cssVar === cssVar)));
record("Cajas de texto numera sus sub-colores sin saltos", Boolean(cajaTextoGroup)
    && cajaTextoGroup.entries.every((entry, index) => entry.label === `Sub-color ${index + 1}`));
record("Cajas de texto usa los valores por defecto acordados", Boolean(cajaTextoGroup)
    && cajaTextoGroup.entries.every((entry, index) => entry.value === textBoxDefaults[index]));
record("Botones usa los valores por defecto acordados", Boolean(botonGroup)
    && botonGroup.entries.every((entry, index) => entry.value === buttonDefaults[index]));
record("Iconos de botones usa los valores por defecto acordados", Boolean(iconoBotonGroup)
    && iconoBotonGroup.entries.every((entry, index) => entry.value === iconButtonDefaults[index]));
record("Cajas de texto no genera escala de tema", Boolean(cajaTextoGroup)
    && Object.keys(buildGroupScale(cajaTextoGroup, selected)).length === 0
    && textBoxVars.every((cssVar) => !(cssVar in palette.overrides)));

const manualFiltered = manualOverridesFrom({
    "--c-gris-1": "#123456",
    "--c-encabezado-1": "#abcdef",
    "--c-gris-15": "#abcdef",
    "--c-recuadro-2": "#010203",
    "--c-boton-7": "#010101",
    "--c-icono-boton-1": "#020202",
    "--c-caja-texto-3": "#030303"
});
record("los overrides manuales se filtran por separado", Object.keys(manualFiltered).sort().join(",") === "--c-boton-7,--c-caja-texto-3,--c-icono-boton-1,--c-recuadro-2");

const config = readFileSync(new URL("../src/components/Configuration.jsx", import.meta.url), "utf8");
record("configuración expone scroll horizontal con controles", config.includes("theme-carousel") && config.includes("theme-viewport") && config.includes("scrollTheme"));
record("configuración tiene controles de izquierda y derecha", config.includes("config.prevThemes") && config.includes("config.nextThemes"));
record("configuración ya no usa el slider anterior", !config.includes("theme-slider"));
record("configuración expone selector de color personalizado", config.includes("config.chooseCustomTheme") && config.includes("HexColorInput"));

const inventedLabels = ["Prisma", "Sangre", "Fuego", "Cielo"];
record("los presets usan nombres reales de color", THEME_PRESETS.every((preset) => !inventedLabels.includes(preset.label)));
record("PERSONALIZADO es el primer elemento del slider", config.includes('{ id: "custom", label: t("config.customTheme"), value: activeThemeColor }'));
record("el índice activo compensa el desplazamiento del custom", config.includes("presetIndex >= 0 ? presetIndex + 1 : 0"));
record("el picker personalizado salió de debajo del slider", !config.includes("theme-picker-row") && !config.includes("Color personalizado"));

const css = readFileSync(new URL("../src/components/Configuration.module.css", import.meta.url), "utf8");
record("controles laterales achicados verticalmente", /\.theme-nav\s*\{[^}]*height: 64px/s.test(css));
record("tarjetas del slider achicadas verticalmente", /\.theme-card\s*\{[^}]*height: 64px/s.test(css));
record("el selector conserva los overrides manuales", config.includes("manualOverridesFrom(colorOverrides)"));
record("el reseteo por grupo respeta manuales y followTheme", config.includes("entry.deriveFrom || isManualEntry(group, entry)"));
record("el picker del sub-color 1 de Textos cambia el tema", config.includes("entry.accent || entry.followTheme"));
record("la UI distingue secciones mixtas", config.includes('? t("config.labelMixed")'));
record("cada sección tiene su botón de restablecer", config.includes('resetGroupButton", { label: groupLabel(group) }'));
record("el reseteo general usa el tema actual", config.includes("buildThemePalette(activeThemeColor)"));
record("seleccionar el preset publicado aplica sus overrides exactos", config.includes("const palette = paletteFor(color);")
    && config.includes("const preset = findThemePreset(color);")
    && config.includes("overrides: { ...preset.overrides }"));
record("restaurar el original vuelve al preset publicado", config.includes("handleThemeColorChange(DEFAULT_THEME_PRESET.value)")
    && config.includes('themeRestored", { label: DEFAULT_THEME_PRESET.label }'));
record("los encabezados usan su propio subcolor", /\.card h2\s*\{[^}]*color: var\(--c-encabezado-1/s.test(css));
record("el borde de las tarjetas usa el grupo manual", /\.card\s*\{[^}]*border: 1px solid var\(--c-recuadro-1/s.test(css));
record("los recuadros del inventario usan el grupo manual", /\.color-group\s*\{[^}]*border: 1px solid var\(--c-recuadro-1[^}]*background-color: var\(--c-recuadro-2/s.test(css));
record("los divisores internos usan el grupo manual", /\.color-group-head\s*\{[^}]*border-bottom: 1px solid var\(--c-recuadro-3/s.test(css));

const creatorCss = readFileSync(new URL("../src/components/Creator.module.css", import.meta.url), "utf8");
record("Rechazar usa el rojo de cancelación en texto y borde", /\.cancel-btn\s*\{[^}]*color: var\(--c-boton-7[^}]*border: 1px solid var\(--c-boton-7/s.test(creatorCss));
record("el hover de Rechazar conserva el borde rojo", /\.cancel-btn:hover\s*\{[^}]*border-color: var\(--c-boton-7/s.test(creatorCss));
record("Salir de PCN usa el rojo de cancelación en icono y borde", /\.icon-btn-danger\s*\{[^}]*border-color: var\(--c-boton-7[^}]*color: var\(--c-icono-boton-3/s.test(creatorCss));
record("el hover de Salir conserva el borde rojo", /\.icon-btn-danger:hover\s*\{[^}]*border-color: var\(--c-boton-7/s.test(creatorCss));

const appCss = readFileSync(new URL("../src/App.css", import.meta.url), "utf8");
record("los tokens manuales existen en :root", ["--c-recuadro-1", "--c-recuadro-2", "--c-recuadro-3", ...textVars, ...buttonVars, ...iconButtonVars, ...textBoxVars].every((cssVar) => appCss.includes(`${cssVar}:`)));
record("la base compartida de cajas de texto consume los tokens", [
    "color: var(--c-caja-texto-3, #f0f0f0)",
    "background-color: var(--c-caja-texto-1, #111111)",
    "border-color: var(--c-caja-texto-2, #3a3a3a)",
    "caret-color: var(--c-caja-texto-7, #f0f0f0)",
    "color: var(--c-caja-texto-4, #777777)",
    "background-color: var(--c-caja-texto-5, #1e1e1e)",
    "border-color: var(--c-caja-texto-6, #777777)"
].every((declaration) => appCss.includes(declaration)));
record("los iconos de botones de la raíz tienen regla SVG", [
    /\.nav-btn\.home-btn svg\s*\{[^}]*--c-icono-boton-1/s,
    /\.creator-btn svg\s*\{[^}]*--c-icono-boton-1/s
].every((re) => re.test(appCss)));
record("la sidebar conserva el look original publicado", [
    /\.nav-btn\s*\{[^}]*color: var\(--c-gris-17[^}]*background-color: var\(--c-gris-1[^}]*border: none/s,
    /\.nav-btn:hover\s*\{[^}]*background-color: var\(--c-gris-1[^}]*border-color: antiquewhite[^}]*border: 2px solid/s,
    /\.nav-btn\.active\s*\{[^}]*border-color: var\(--accent[^}]*background-color: var\(--c-gris-2/s,
    /\.creator-btn\s*\{[^}]*color: var\(--c-gris-17[^}]*background-color: var\(--c-gris-1[^}]*border: 1px solid rgba\(255, 255, 255, 0\.2\)/s,
    /\.creator-btn:hover\s*\{[^}]*border-color: antiquewhite/s,
    /\.creator-btn\.active\s*\{[^}]*border-color: var\(--accent[^}]*background-color: var\(--c-gris-2/s
].every((re) => re.test(appCss)));

const textBoxModules = [
    "AddLocalMod",
    "Configuration",
    "Creator",
    "CreatorPreview",
    "CustomFileDialog",
    "FirstRunSetup",
    "ModSearchBar",
    "PrismaDashboard",
    "RedeemProject",
    "Store"
];
record("todos los módulos con cajas de texto consumen Color 11", textBoxModules.every((name) => {
    const source = readFileSync(new URL(`../src/components/${name}.module.css`, import.meta.url), "utf8");
    return /--c-caja-texto-[1-7]/.test(source);
}));

const iconModules = {
    Creator: [".icon-btn svg", ".icon-btn-danger svg", ".back-btn svg"],
    CreatorPreview: [".desktop-icon-play svg"],
    AddLocalMod: [".back-btn svg"],
    CustomFileDialog: [".nav-btn svg", ".sidebar-item svg"],
    RedeemProject: [".back-btn svg"],
    Home: [".icon-play svg"],
    ModPlayView: [".gear-btn svg", ".rail-btn svg"],
    ModView: [".back-btn svg", ".sidebar-toggle svg"]
};
record("los iconos dentro de botones usan Color 10", Object.entries(iconModules).every(([name, selectors]) => {
    const source = readFileSync(new URL(`../src/components/${name}.module.css`, import.meta.url), "utf8");
    return selectors.every((selector) => {
        const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`${escaped}\\s*\\{[^}]*--c-icono-boton-[123]`, "s").test(source);
    });
}));

function classBlocks(css, selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return [...css.matchAll(new RegExp(`${escaped}(?![\\w-])[^{}]*\\{([^{}]*)\\}`, "g"))].map((match) => match[1]);
}

const protectedButtons = {
    ModView: [".download-btn"],
    ModPlayView: [".play-btn", ".update-btn"],
    LibraryItem: [".control-btn"],
    Downloads: [".clear-btn"]
};
record("los botones de descarga conservan sus colores originales", Object.entries(protectedButtons).every(([name, selectors]) => {
    const source = readFileSync(new URL(`../src/components/${name}.module.css`, import.meta.url), "utf8");
    return selectors.every((selector) => {
        const blocks = classBlocks(source, selector);
        return blocks.length > 0 && blocks.every((block) => !block.includes("--c-boton-"));
    });
}) && !classBlocks(appCss, ".download-badge").some((block) => block.includes("--c-boton-")));
const modViewCss = readFileSync(new URL("../src/components/ModView.module.css", import.meta.url), "utf8");
const dashboardCss = readFileSync(new URL("../src/components/PrismaDashboard.module.css", import.meta.url), "utf8");
record("los botones de cancelación confirmados usan Color 9",
    /\.cancel-btn\s*\{[^}]*--c-boton-7/s.test(creatorCss)
    && /\.download-cancel-btn\s*\{[^}]*--c-boton-7/s.test(modViewCss)
    && /\.danger\s*\{[^}]*--c-boton-7/s.test(dashboardCss));
record("la configuración menciona cajas de texto en el contrato de tema",
    config.includes('t("config.themeApplied"') && translate("es", "config.themeApplied", { hex: "#ABCDEF" }).includes("cajas de texto no cambian"));

record("la luminosidad sRGB sigue la curva WCAG", relativeLuminance("#ffffff") === 1
    && Math.abs(relativeLuminance("#000000")) < 1e-9
    && relativeLuminance("#nope") === null);
record("el contraste WCAG usa la relación 21:1 en blanco y negro", Math.abs(contrastRatio("#ffffff", "#000000") - 21) < 0.001
    && contrastRatio("#ffffff", "#nope") === null);
record("el nivel de contraste distingue umbrales 4.5 y 3", evaluateContrast({
    label: "normal", foreground: "#767676", background: "#ffffff", required: 4.5
}).level === "correct" && evaluateContrast({
    label: "grande", foreground: "#949494", background: "#ffffff", required: 3
}).level === "correct" && evaluateContrast({
    label: "recomendación", foreground: "#7a7a7a", background: "#ffffff", required: 4.5
}).level === "recommendation" && evaluateContrast({
    label: "insuficiente", foreground: "#cccccc", background: "#ffffff", required: 3
}).level === "warning");
record("la sugerencia de contraste respeta el color base cuando cumple", suggestReadableColor("#111111", "#f0f0f0", 4.5) === "#f0f0f0"
    && suggestReadableColor("#111111", "#nope", 4.5) === null);
record("la corrección de contraste alcanza el objetivo WCAG", (() => {
    const suggestion = suggestReadableColor("#ffffff", "#ffff00", 4.5);
    return suggestion !== null && (contrastRatio(suggestion, "#ffffff") ?? 0) >= 4.5;
})());
record("las variantes conservan el matiz y cambian luminosidad", (() => {
    const original = createThemeVariant("#4a90e2", "original");
    const soft = createThemeVariant("#4a90e2", "suave");
    const dark = createThemeVariant("#4a90e2", "oscuro");
    return original === "#4a90e2" && soft !== original && dark !== original
        && isValidHexColor(soft) && isValidHexColor(dark);
})());
record("el catálogo de variantes expone cuatro opciones", getThemeVariants("#4a90e2").length === 4);
record("la armonía devuelve temperatura, notas y esquemas", (() => {
    const harmony = assessThemeHarmony("#4a90e2");
    return ["cálido", "frío", "neutro"].includes(harmony.temperature)
        && harmony.notes.length > 0
        && ["correct", "recommendation", "warning"].includes(harmony.level)
        && buildHarmonyPalette("#4a90e2").length === 4;
})());
record("la biblioteca normaliza entradas inválidas sin perder válidas", (() => {
    const parsed = parseSavedThemes(JSON.stringify([
        { id: "a", name: "Válido", themeColor: "#4A90E2", colorOverrides: { "--c-boton-1": "#000000", "x": "#fff" } },
        { id: "b", themeColor: "rojo" },
        { id: "a", themeColor: "#ffffff" }
    ]));
    return parsed.length === 1 && parsed[0].themeColor === "#4a90e2"
        && Object.keys(parsed[0].colorOverrides).length === 1;
})());
record("guardar, duplicar, renombrar y borrar temas mantiene la jerarquía", (() => {
    const base = createSavedTheme({ name: "Azul", themeColor: "#4a90e2", accentColor: "#4a90e2", colorOverrides: {} });
    const renamed = updateSavedTheme([base], base.id, { name: "Azul profundo" });
    const duplicated = duplicateSavedTheme(renamed, base.id);
    const removed = removeSavedTheme(duplicated, base.id);
    return renamed[0].name === "Azul profundo"
        && duplicated.length === 2
        && duplicated[0].id !== base.id
        && removed.length === 1
        && removed[0].id !== base.id;
})());
record("la serialización respeta el máximo y detecta cambios pendientes", (() => {
    const base = createSavedTheme({ name: "Azul", themeColor: "#4a90e2", accentColor: "#4a90e2", colorOverrides: {} });
    const serialized = serializeSavedThemes([base]);
    const matches = themeSnapshotMatches(base, {
        themeColor: "#4A90E2", accentColor: "#4a90e2", colorOverrides: {}
    });
    return MAX_SAVED_THEMES === 24 && JSON.parse(serialized).length === 1 && matches
        && !themeSnapshotMatches(base, { themeColor: "#ff0000", accentColor: "#ff0000", colorOverrides: {} });
})());
record("la normalización de overrides ignora claves y valores inválidos", Object.keys(normalizeOverrideMap({
    "--c-boton-1": "#000000",
    "--c-boton-2": "rojo",
    "c-boton-3": "#ffffff"
})).length === 1 && normalizeHexColor("#ABCDEF") === "#abcdef" && isValidHexColor("naranja") === false);
record("el rediseño conserva carrusel, acordeones y biblioteca", [
    "config.prevThemes",
    "config.nextThemes",
    "config.themesGallery",
    "config.colorsInventory",
    "color-group-toggle",
    "token-card",
    "ThemeManager"
].every((fragment) => config.includes(fragment)) && css.includes(".color-group-toggle")
    && css.includes(".token-card") && css.includes(".harmony-grid"));

if (failed) {
    process.exitCode = 1;
}
