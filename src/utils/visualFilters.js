// Filtros visuales declarativos. No se ejecuta código importado: cada filtro es
// un objeto con parámetros numéricos acotados, un overlay de una lista cerrada y
// un conjunto de destinos conocidos. El único consumidor es el generador de CSS.

// `label` se conserva como dato estable; la UI traduce `labelKey`.
export const FILTER_TARGETS = [
    { key: "sidebar", label: "Sidebar", labelKey: "filters.targetSidebar", selector: ".sidebar" },
    { key: "mainscreen", label: "Pantalla principal", labelKey: "filters.targetMainscreen", selector: ".main-content" },
    { key: "buttons", label: "Botones", labelKey: "filters.targetButtons", selector: ".container button" },
    { key: "home", label: "Escritorio", labelKey: "filters.targetHome", selector: "[data-prisma-view=\"home\"]" },
    { key: "library", label: "Library", labelKey: "filters.targetLibrary", selector: "[data-prisma-view=\"library\"]" },
    { key: "store", label: "Store", labelKey: "filters.targetStore", selector: "[data-prisma-view=\"store\"]" }
];

export const FILTER_TARGET_KEYS = FILTER_TARGETS.map((target) => target.key);

export const FILTER_PARAM_LIMITS = {
    blur: [0, 12],
    brightness: [0.2, 2],
    contrast: [0.2, 2],
    grayscale: [0, 1],
    sepia: [0, 1],
    saturate: [0, 3],
    hueRotate: [0, 360]
};

export const FILTER_OVERLAYS = ["none", "vignette", "scanlines"];

const PARAM_ORDER = ["blur", "brightness", "contrast", "grayscale", "sepia", "saturate", "hueRotate"];

// Valor neutro de cada parámetro: aplicarlo no cambia nada. Se usa como
// fallback al normalizar y para omitirlo del CSS generado.
const PARAM_NEUTRAL = {
    blur: 0,
    brightness: 1,
    contrast: 1,
    grayscale: 0,
    sepia: 0,
    saturate: 1,
    hueRotate: 0
};

export const FILTER_PRESETS = [
    {
        id: "preset-vignette",
        name: "Vignette",
        params: { brightness: 0.9, contrast: 1.05, saturate: 1, sepia: 0, grayscale: 0, hueRotate: 0, blur: 0 },
        overlay: "vignette",
        targets: ["mainscreen"]
    },
    {
        id: "preset-old-school",
        name: "Old School",
        params: { brightness: 1.02, contrast: 1.12, saturate: 0.72, sepia: 0.38, grayscale: 0, hueRotate: 0, blur: 0 },
        overlay: "scanlines",
        targets: ["mainscreen", "home"]
    },
    {
        id: "preset-cctv",
        name: "CCTV",
        params: { brightness: 0.95, contrast: 1.3, saturate: 0.2, sepia: 0, grayscale: 0.65, hueRotate: 0, blur: 0 },
        overlay: "scanlines",
        targets: ["mainscreen"]
    }
];

function clampNumber(value, [min, max], fallback)
{
    const number = Number(value);
    if (!Number.isFinite(number)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, number));
}

function cleanId(value, fallback)
{
    const text = String(value || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    return text || fallback;
}

export function createFilter(input = {}, fallbackId = `filter-${Date.now()}`)
{
    const params = {};
    PARAM_ORDER.forEach((key) => {
        params[key] = clampNumber(input.params?.[key], FILTER_PARAM_LIMITS[key], PARAM_NEUTRAL[key]);
    });

    const targets = Array.isArray(input.targets)
        ? input.targets.filter((key) => FILTER_TARGET_KEYS.includes(key))
        : [];

    return {
        id: cleanId(input.id, fallbackId),
        name: String(input.name || "Filtro").trim().slice(0, 40) || "Filtro",
        params,
        overlay: FILTER_OVERLAYS.includes(input.overlay) ? input.overlay : "none",
        targets: targets.length > 0 ? [...new Set(targets)] : ["mainscreen"]
    };
}

export function parseFilterList(raw)
{
    let parsed = [];
    try {
        parsed = JSON.parse(raw || "[]");
    } catch {
        parsed = [];
    }
    if (!Array.isArray(parsed)) {
        return [];
    }

    const seen = new Set();
    const filters = [];
    parsed.forEach((entry, index) => {
        const filter = createFilter(entry, `filter-${index}`);
        if (seen.has(filter.id)) {
            return;
        }
        seen.add(filter.id);
        filters.push(filter);
    });
    return filters;
}

export function serializeFilters(filters)
{
    return JSON.stringify((Array.isArray(filters) ? filters : []).map((filter) => createFilter(filter, filter.id)));
}

export function filterCssValue(params)
{
    const parts = [];
    PARAM_ORDER.forEach((key) => {
        const value = clampNumber(params?.[key], FILTER_PARAM_LIMITS[key], PARAM_NEUTRAL[key]);
        if (value === PARAM_NEUTRAL[key]) {
            return;
        }
        if (key === "hueRotate") {
            parts.push(`hue-rotate(${value}deg)`);
        } else if (key === "blur") {
            parts.push(`blur(${value}px)`);
        } else {
            parts.push(`${key}(${value})`);
        }
    });
    return parts.join(" ");
}

// Genera una hoja de estilos cerrada: sólo selectores conocidos y valores
// numéricos ya acotados. Nunca interpola texto libre del filtro.
export function buildFilterStylesheet(filters, activeId)
{
    const active = (Array.isArray(filters) ? filters : [])
        .map((filter) => createFilter(filter, filter.id))
        .find((filter) => filter.id === activeId);

    if (!active) {
        return "";
    }

    const filterValue = filterCssValue(active.params);
    const rules = [];

    active.targets.forEach((targetKey) => {
        const target = FILTER_TARGETS.find((entry) => entry.key === targetKey);
        if (!target) {
            return;
        }
        const declarations = [];
        if (filterValue) {
            declarations.push(`filter: ${filterValue};`);
        }
        if (active.overlay === "vignette") {
            declarations.push("box-shadow: inset 0 0 140px 48px rgba(0, 0, 0, 0.82);");
        }
        if (declarations.length > 0) {
            rules.push(`${target.selector} { ${declarations.join(" ")} }`);
        }
        if (active.overlay === "scanlines") {
            rules.push(`${target.selector} { position: relative; }`);
            rules.push(`${target.selector}::after { content: ""; position: absolute; inset: 0; pointer-events: none; z-index: 4; background: repeating-linear-gradient(0deg, rgba(0, 0, 0, 0.16) 0px, rgba(0, 0, 0, 0.16) 1px, transparent 1px, transparent 3px); }`);
        }
    });

    return rules.join("\n");
}
