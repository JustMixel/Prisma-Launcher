// Biblioteca de temas guardados. La clave nueva es aditiva: las configuraciones
// anteriores siguen leyéndose aunque no tengan esta entrada.

import { isValidHexColor, normalizeHexColor } from "./colorHarmony.js";
import { THEME_VARIANTS } from "./colorHarmony.js";

const MAX_SAVED_THEMES = 24;
const VALID_VARIANTS = new Set(THEME_VARIANTS.map((variant) => variant.id));

function normalizeOverrideMap(overrides)
{
    const result = {};
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
        return result;
    }
    for (const [cssVar, value] of Object.entries(overrides)) {
        if (cssVar.startsWith("--") && isValidHexColor(value)) {
            result[cssVar] = String(value).toLowerCase();
        }
    }
    return result;
}

function stableStringify(value)
{
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
        sorted[key] = value[key];
    }
    return JSON.stringify(sorted);
}

function makeThemeId()
{
    return `tema-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseSavedThemes(raw)
{
    let parsed;
    try {
        parsed = JSON.parse(raw || "[]");
    } catch {
        return [];
    }
    if (!Array.isArray(parsed)) {
        return [];
    }

    const seen = new Set();
    return parsed.slice(0, MAX_SAVED_THEMES).flatMap((entry) => {
        if (!entry || typeof entry !== "object") {
            return [];
        }
        const themeColor = normalizeHexColor(entry.themeColor);
        if (!themeColor || !entry.id || seen.has(entry.id)) {
            return [];
        }
        seen.add(entry.id);

        return [{
            id: String(entry.id),
            name: String(entry.name || "Tema guardado").slice(0, 40),
            themeColor,
            accentColor: normalizeHexColor(entry.accentColor) || themeColor,
            colorOverrides: normalizeOverrideMap(entry.colorOverrides),
            variant: VALID_VARIANTS.has(entry.variant) ? entry.variant : "original",
            createdAt: Number(entry.createdAt) || Date.now()
        }];
    });
}

function serializeSavedThemes(themes)
{
    const seen = new Set();
    return JSON.stringify((Array.isArray(themes) ? themes : []).slice(0, MAX_SAVED_THEMES).flatMap((entry) => {
        const themeColor = normalizeHexColor(entry?.themeColor);
        if (!themeColor || !entry.id || seen.has(entry.id)) {
            return [];
        }
        seen.add(entry.id);
        return [{
            id: String(entry.id),
            name: String(entry.name || "Tema guardado").slice(0, 40),
            themeColor,
            accentColor: normalizeHexColor(entry.accentColor) || themeColor,
            colorOverrides: normalizeOverrideMap(entry.colorOverrides),
            variant: VALID_VARIANTS.has(entry.variant) ? entry.variant : "original",
            createdAt: Number(entry.createdAt) || Date.now()
        }];
    }));
}

function createSavedTheme({ name, themeColor, accentColor, colorOverrides, variant = "original" })
{
    const resolvedTheme = normalizeHexColor(themeColor) || "#d9cd00";
    return {
        id: makeThemeId(),
        name: String(name || "Tema guardado").trim().slice(0, 40) || "Tema guardado",
        themeColor: resolvedTheme,
        accentColor: normalizeHexColor(accentColor) || resolvedTheme,
        colorOverrides: normalizeOverrideMap(colorOverrides),
        variant: VALID_VARIANTS.has(variant) ? variant : "original",
        createdAt: Date.now()
    };
}

function updateSavedTheme(themes, id, patch)
{
    return (themes || []).map((theme) => theme.id === id
        ? {
            ...theme,
            name: patch.name === undefined ? theme.name : String(patch.name).trim().slice(0, 40) || theme.name,
            themeColor: normalizeHexColor(patch.themeColor) || theme.themeColor,
            accentColor: normalizeHexColor(patch.accentColor) || theme.accentColor,
            colorOverrides: patch.colorOverrides === undefined
                ? theme.colorOverrides
                : normalizeOverrideMap(patch.colorOverrides),
            variant: VALID_VARIANTS.has(patch.variant) ? patch.variant : theme.variant
        }
        : theme);
}

function duplicateSavedTheme(themes, id)
{
    const source = (themes || []).find((theme) => theme.id === id);
    if (!source) {
        return themes || [];
    }
    const copy = createSavedTheme({
        name: `${source.name} (copia)`.slice(0, 40),
        themeColor: source.themeColor,
        accentColor: source.accentColor,
        colorOverrides: source.colorOverrides,
        variant: source.variant
    });
    return [copy, ...(themes || [])].slice(0, MAX_SAVED_THEMES);
}

function removeSavedTheme(themes, id)
{
    return (themes || []).filter((theme) => theme.id !== id);
}

function findSavedTheme(themes, id)
{
    return (themes || []).find((theme) => theme.id === id) || null;
}

function themeSnapshotMatches(saved, current)
{
    if (!saved) {
        return false;
    }
    const themeColor = normalizeHexColor(current?.themeColor);
    const accentColor = normalizeHexColor(current?.accentColor);
    return normalizeHexColor(saved.themeColor) === themeColor
        && normalizeHexColor(saved.accentColor) === accentColor
        && stableStringify(normalizeOverrideMap(saved.colorOverrides))
            === stableStringify(normalizeOverrideMap(current?.colorOverrides));
}

export {
    MAX_SAVED_THEMES,
    createSavedTheme,
    duplicateSavedTheme,
    findSavedTheme,
    normalizeOverrideMap,
    parseSavedThemes,
    removeSavedTheme,
    serializeSavedThemes,
    themeSnapshotMatches,
    updateSavedTheme
};
