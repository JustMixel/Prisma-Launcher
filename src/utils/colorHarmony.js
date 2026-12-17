// Utilidades de color para el rediseño de temas: contraste WCAG 2.2,
// variantes del color principal y evaluación de armonía. No escriben settings
// ni modifican los tokens: solo producen datos para la interfaz y las pruebas.

import { DEFAULT_THEME_COLOR, hexToHsl, hslToHex, normalizeThemeColor } from "./colors.js";

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const THEME_VARIANTS = [
    { id: "original", label: "Original", description: "Mantiene el color elegido." },
    { id: "suave", label: "Más suave", description: "Baja saturación y sube luminosidad." },
    { id: "intenso", label: "Más intenso", description: "Refuerza saturación sin quemar el matiz." },
    { id: "oscuro", label: "Más oscuro", description: "Baja luminosidad conservando el matiz." }
];

const HARMONY_SCHEMES = [
    {
        id: "monocromatico",
        label: "Monocromático",
        hues: [0, 0, 0],
        lightness: [0, -12, 12],
        description: "Un solo matiz con profundidad."
    },
    {
        id: "analogo",
        label: "Análogo",
        hues: [-28, 0, 28],
        lightness: [4, 0, -4],
        description: "Matices vecinos, transición natural."
    },
    {
        id: "complementario",
        label: "Complementario",
        hues: [0, 180],
        lightness: [0, -6],
        description: "Contraste de matiz para acentos puntuales."
    },
    {
        id: "triadico",
        label: "Triádico",
        hues: [0, 120, 240],
        lightness: [0, -8, 4],
        description: "Tres matices equilibrados."
    }
];

// Claves i18n de presentación (§248): la UI traduce con estas claves y los
// campos en español quedan como datos estables para tests y consumidores.
const VARIANT_I18N = {
    original: { label: "harmony.variantOriginal", description: "harmony.variantOriginalDesc" },
    suave: { label: "harmony.variantSuave", description: "harmony.variantSuaveDesc" },
    intenso: { label: "harmony.variantIntenso", description: "harmony.variantIntensoDesc" },
    oscuro: { label: "harmony.variantOscuro", description: "harmony.variantOscuroDesc" }
};

const SCHEME_I18N = {
    monocromatico: { label: "harmony.schemeMono", description: "harmony.schemeMonoDesc" },
    analogo: { label: "harmony.schemeAnalog", description: "harmony.schemeAnalogDesc" },
    complementario: { label: "harmony.schemeComplement", description: "harmony.schemeComplementDesc" },
    triadico: { label: "harmony.schemeTriad", description: "harmony.schemeTriadDesc" }
};

function clamp(value, min, max)
{
    return Math.min(max, Math.max(min, value));
}

function isValidHexColor(value)
{
    return HEX_RE.test(String(value || "").trim());
}

function normalizeHexColor(value)
{
    const raw = String(value || "").trim();
    const hex = raw.startsWith("#") ? raw : `#${raw}`;
    return HEX_RE.test(hex) ? hex.toLowerCase() : null;
}

function srgbChannelToLinear(channel)
{
    const normalized = channel / 255;
    return normalized <= 0.04045
        ? normalized / 12.92
        : ((normalized + 0.055) / 1.055) ** 2.4;
}

function linearRgb(hex)
{
    const color = normalizeHexColor(hex);
    if (!color) {
        return null;
    }
    const value = parseInt(color.slice(1), 16);
    return {
        r: srgbChannelToLinear((value >> 16) & 255),
        g: srgbChannelToLinear((value >> 8) & 255),
        b: srgbChannelToLinear(value & 255)
    };
}

function relativeLuminance(hex)
{
    const rgb = linearRgb(hex);
    if (!rgb) {
        return null;
    }
    return 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
}

function contrastRatio(foreground, background)
{
    const first = relativeLuminance(foreground);
    const second = relativeLuminance(background);
    if (first === null || second === null) {
        return null;
    }
    const light = Math.max(first, second);
    const dark = Math.min(first, second);
    return (light + 0.05) / (dark + 0.05);
}

function contrastLevel(ratio, minimum)
{
    if (ratio === null) {
        return "error";
    }
    if (ratio >= minimum) {
        return "correct";
    }
    if (ratio >= minimum - 0.5) {
        return "recommendation";
    }
    return "warning";
}

function suggestReadableColor(background, preferred, minimum)
{
    if (!normalizeHexColor(background) || !normalizeHexColor(preferred)) {
        return null;
    }
    const backgroundValue = normalizeHexColor(background);
    if ((contrastRatio(preferred, backgroundValue) ?? 0) >= minimum) {
        return normalizeHexColor(preferred);
    }

    const source = hexToHsl(preferred);
    const direction = relativeLuminance(backgroundValue) > 0.18 ? -1 : 1;
    for (let lightness = source.l; direction > 0 ? lightness <= 96 : lightness >= 4; lightness += direction * 4) {
        const candidate = hslToHex(source.h, source.s, clamp(lightness, 4, 96));
        if ((contrastRatio(candidate, backgroundValue) ?? 0) >= minimum) {
            return candidate;
        }
        if (lightness <= 4 || lightness >= 96) {
            break;
        }
    }

    const dark = "#111111";
    const light = "#f0f0f0";
    return (contrastRatio(dark, backgroundValue) ?? 0) >= (contrastRatio(light, backgroundValue) ?? 0)
        ? dark
        : light;
}

function evaluateContrast({ label, foreground, background, required = 4.5, token = null, surfaceToken = null })
{
    const ratio = contrastRatio(foreground, background);
    const level = contrastLevel(ratio, required);
    const suggestion = level === "correct" ? null : suggestReadableColor(background, foreground, required);

    return {
        label,
        foreground,
        background,
        token,
        surfaceToken,
        required,
        ratio,
        level,
        suggestion,
        message: level === "error"
            ? "Uno de los colores no es válido."
            : level === "correct"
                ? `Contraste ${ratio.toFixed(2)}:1. Cumple el objetivo de ${required}:1.`
                : `Contraste ${ratio.toFixed(2)}:1 por debajo del objetivo de ${required}:1.`,
        messageKey: level === "error"
            ? "harmony.contrastInvalid"
            : level === "correct" ? "harmony.contrastOk" : "harmony.contrastBelow",
        messageParams: { ratio: ratio.toFixed(2), required }
    };
}

function createThemeVariant(baseColor, variantId)
{
    const color = normalizeHexColor(baseColor) || DEFAULT_THEME_COLOR;
    const source = hexToHsl(color);

    if (variantId === "suave") {
        return hslToHex(
            source.h,
            clamp(source.s * 0.72, 0, 82),
            clamp(source.l + 10, 32, 84)
        );
    }
    if (variantId === "intenso") {
        const saturation = source.s < 6
            ? clamp(source.s + 14, 0, 40)
            : clamp(source.s * 1.22, 42, 94);
        return hslToHex(source.h, saturation, clamp(source.l - 4, 24, 72));
    }
    if (variantId === "oscuro") {
        return hslToHex(
            source.h,
            clamp(source.s * 1.06, 0, 88),
            clamp(source.l - 18, 10, 58)
        );
    }
    return color;
}

function getThemeVariants(baseColor)
{
    const color = normalizeHexColor(baseColor) || DEFAULT_THEME_COLOR;
    return THEME_VARIANTS.map((variant) => ({
        ...variant,
        labelKey: VARIANT_I18N[variant.id]?.label,
        descriptionKey: VARIANT_I18N[variant.id]?.description,
        value: createThemeVariant(color, variant.id)
    }));
}

function buildHarmonyPalette(baseColor)
{
    const color = normalizeHexColor(baseColor) || DEFAULT_THEME_COLOR;
    const source = hexToHsl(color);
    return HARMONY_SCHEMES.map((scheme) => ({
        id: scheme.id,
        label: scheme.label,
        description: scheme.description,
        labelKey: SCHEME_I18N[scheme.id]?.label,
        descriptionKey: SCHEME_I18N[scheme.id]?.description,
        colors: scheme.hues.map((hue, index) => hslToHex(
            source.h + hue,
            clamp(source.s * (scheme.id === "monocromatico" ? 0.86 : 1), 8, 88),
            clamp(source.l + scheme.lightness[index], 24, 78)
        ))
    }));
}

function assessThemeHarmony(baseColor)
{
    const color = normalizeHexColor(baseColor) || DEFAULT_THEME_COLOR;
    const { h, s, l } = hexToHsl(color);
    const notes = [];
    const noteKeys = [];
    let level = "correct";

    if (l < 22) {
        notes.push("El acento es muy oscuro: úsalo con fondos claros o sube su luminosidad.");
        noteKeys.push("harmony.noteDark");
        level = "warning";
    } else if (l < 30) {
        notes.push("El acento queda algo oscuro para superficies oscuras.");
        noteKeys.push("harmony.noteSomewhatDark");
        level = "recommendation";
    } else if (l > 86) {
        notes.push("El acento es muy claro: puede perderse sobre fondos claros.");
        noteKeys.push("harmony.noteVeryLight");
        level = "warning";
    }

    if (s > 92) {
        notes.push("Saturación extrema. Una variante más suave suele leer mejor.");
        noteKeys.push("harmony.noteSaturated");
        if (level !== "warning") {
            level = "recommendation";
        }
    } else if (s < 8) {
        notes.push("Palette casi monocromática: la jerarquía depende de la luminosidad.");
        noteKeys.push("harmony.noteMonochrome");
        if (level === "correct") {
            level = "recommendation";
        }
    }

    if (notes.length === 0) {
        notes.push("Matiz y luminosidad equilibrados para una interfaz oscura.");
        noteKeys.push("harmony.noteBalanced");
    }

    const temperature = s < 8
        ? "neutro"
        : h < 150 || h >= 330
            ? "cálido"
            : "frío";

    const temperatureKey = temperature === "neutro"
        ? "harmony.tempNeutral"
        : temperature === "cálido" ? "harmony.tempWarm" : "harmony.tempCool";
    return { level, temperature, temperatureKey, notes, noteKeys, suggestions: buildHarmonyPalette(color) };
}

export {
    HARMONY_SCHEMES,
    THEME_VARIANTS,
    assessThemeHarmony,
    buildHarmonyPalette,
    contrastLevel,
    contrastRatio,
    createThemeVariant,
    evaluateContrast,
    getThemeVariants,
    isValidHexColor,
    normalizeHexColor,
    relativeLuminance,
    suggestReadableColor
};
