// Inventario de colores del Launcher: cada color con su escala (sub-colores).
// Los valores por defecto viven en :root (App.css); los overrides del usuario
// se guardan en localStorage (prisma-color-overrides) como { "--c-x": "#hex" }.
// Las entradas con deriveFrom se calculan solas a partir de otra entrada
// (se aclaran con lightenHex) y no son editables.

const DEFAULT_THEME_COLOR = "#d9cd00";

// La escala del tema se recentra en la luminosidad del color elegido.
// source.l = 50 produce exactamente el color elegido; 0 y 100 llegan a los extremos.
const THEME_LIGHTNESS_SPREAD = 42;
const THEME_LIGHTNESS_FLOOR = 4;
const THEME_LIGHTNESS_CEILING = 96;

// Valores publicados en origin/dev:src/App.css. El launcher derivaba
// --c-accent-claro en el estilo inline con lightenHex(accent), así que el
// literal #f0e033 de :root quedaba sobrescrito en ejecución. Se conserva
// esa derivación; el preset replica los tokens publicados que sí son fijos.
const LEGACY_THEME_OVERRIDES = {
    "--c-gris-1": "#080807",
    "--c-gris-2": "#0f0f0e",
    "--c-gris-3": "#121211",
    "--c-gris-4": "#1e1e1e",
    "--c-gris-5": "#24221e",
    "--c-gris-6": "#2a2a2a",
    "--c-gris-7": "#2b2b3a",
    "--c-gris-8": "#33333f",
    "--c-gris-9": "#3a3a3a",
    "--c-gris-10": "#555555",
    "--c-gris-11": "#777777",
    "--c-negro-1": "#000000",
    "--c-gold-1": "#f5d000",
    "--c-gold-2": "#c99600",
    "--c-green-1": "#16a316",
    "--c-green-2": "#1dbd1d",
    "--c-green-3": "#8fc98f",
    "--c-green-5": "#3d9a44",
    "--c-green-6": "#2d5a2d",
    "--c-red-1": "#b32d2d",
    "--c-red-3": "#ff5a5a",
    "--c-red-4": "#8b0015",
    "--c-red-5": "#7a2020",
    "--c-encabezado-1": "#d9cd00",
    "--c-gris-12": "#9a9a9a",
    "--c-gris-13": "#b8b8b8",
    "--c-gris-14": "#d0d0d0",
    "--c-gris-15": "#e8e8e8",
    "--c-gris-16": "#f0f0f0",
    "--c-gris-17": "#ffffff",
    "--c-negro-2": "#111111",
    "--c-gold-3": "#d8cd7a",
    "--c-red-2": "#e07878",
    "--c-green-4": "#a8d08a"
};

const DEFAULT_THEME_PRESET = {
    id: "amarillo-original",
    label: "Amarillo original",
    value: DEFAULT_THEME_COLOR,
    overrides: LEGACY_THEME_OVERRIDES
};

const THEME_PRESETS = [
    DEFAULT_THEME_PRESET,
    { id: "rojo", label: "Rojo", value: "#d64242" },
    { id: "naranja", label: "Naranja", value: "#e2762f" },
    { id: "rosa", label: "Rosa", value: "#d94f8c" },
    { id: "violeta", label: "Violeta", value: "#9266e8" },
    { id: "azul", label: "Azul", value: "#4a90e2" },
    { id: "turquesa", label: "Turquesa", value: "#2fb6ad" },
    { id: "verde", label: "Verde", value: "#57a85c" },
    { id: "lima", label: "Lima", value: "#9fbe4b" },
    { id: "marfil", label: "Marfil", value: "#e8e2d4" }
];

const COLOR_GROUPS = [
    {
        id: "gris",
        label: "Color 1",
        subtitle: "Gris",
        entries: [
            { id: "gris-1", cssVar: "--c-gris-1", label: "Sub-color 1", value: "#080807", where: "Superficie base — sidebar, navegación y footer" },
            { id: "gris-2", cssVar: "--c-gris-2", label: "Sub-color 2", value: "#0f0f0e", where: "Superficie activa — pestaña y botón activo" },
            { id: "gris-3", cssVar: "--c-gris-3", label: "Sub-color 3", value: "#121211", where: "Tarjeta — tarjetas de la Store y barras de búsqueda" },
            { id: "gris-4", cssVar: "--c-gris-4", label: "Sub-color 4", value: "#1e1e1e", where: "Panel — fondo principal, paneles y modales" },
            { id: "gris-5", cssVar: "--c-gris-5", label: "Sub-color 5", value: "#24221e", where: "Caja de usuario — recuadro en la sidebar" },
            { id: "gris-6", cssVar: "--c-gris-6", label: "Sub-color 6", value: "#2a2a2a", where: "Superficie elevada — inputs, switches y cabeceras" },
            { id: "gris-7", cssVar: "--c-gris-7", label: "Sub-color 7", value: "#2b2b3a", where: "Botón secundario — gear, riel y secundarios" },
            { id: "gris-8", cssVar: "--c-gris-8", label: "Sub-color 8", value: "#33333f", where: "Botón secundario claro — hover" },
            { id: "gris-9", cssVar: "--c-gris-9", label: "Sub-color 9", value: "#3a3a3a", where: "Borde tenue — bordes sutiles y divisores" },
            { id: "gris-10", cssVar: "--c-gris-10", label: "Sub-color 10", value: "#555555", where: "Borde — paneles y controles" },
            { id: "gris-11", cssVar: "--c-gris-11", label: "Sub-color 11", value: "#777777", where: "Borde fuerte — inputs y selects" }
        ]
    },
    {
        id: "negro",
        label: "Color 2",
        subtitle: "Negro",
        entries: [
            { id: "negro-1", cssVar: "--c-negro-1", label: "Sub-color 1", value: "#000000", where: "Negro puro — botones, cabeceras y fondos de modal" }
        ]
    },
    {
        id: "amarillo",
        label: "Color 3",
        subtitle: "Amarillo",
        entries: [
            { id: "acento", cssVar: "--accent", label: "Sub-color 1", value: "#d9cd00", where: "Acento — color general de tabs, bordes y botones", accent: true },
            { id: "acento-claro", cssVar: "--c-accent-claro", label: "Sub-color 2", value: "#f0e033", where: "Acento claro — hover de botones con acento. Se genera automáticamente aclarando el Sub-color 1", deriveFrom: "acento" }
        ]
    },
    {
        id: "dorado",
        label: "Color 4",
        subtitle: "Dorado",
        entries: [
            { id: "gold-1", cssVar: "--c-gold-1", label: "Sub-color 1", value: "#f5d000", where: "Dorado brillante — badges de cuenta regresiva y estrellas" },
            { id: "gold-2", cssVar: "--c-gold-2", label: "Sub-color 2", value: "#c99600", where: "Dorado oscuro — final del gradiente de badges" }
        ]
    },
    {
        id: "verde",
        label: "Color 5",
        subtitle: "Verde",
        entries: [
            { id: "green-1", cssVar: "--c-green-1", label: "Sub-color 1", value: "#16a316", where: "Verde — botón JUGAR" },
            { id: "green-2", cssVar: "--c-green-2", label: "Sub-color 2", value: "#1dbd1d", where: "Verde claro — hover de JUGAR" },
            { id: "green-3", cssVar: "--c-green-3", label: "Sub-color 3", value: "#8fc98f", where: "Verde apagado — JUGAR deshabilitado" },
            { id: "green-5", cssVar: "--c-green-5", label: "Sub-color 4", value: "#3d9a44", where: "Verde badge — badges de estado positivo" },
            { id: "green-6", cssVar: "--c-green-6", label: "Sub-color 5", value: "#2d5a2d", where: "Verde oscuro — fondo de badges de lanzamiento" }
        ]
    },
    {
        id: "rojo",
        label: "Color 6",
        subtitle: "Rojo",
        entries: [
            { id: "red-1", cssVar: "--c-red-1", label: "Sub-color 1", value: "#b32d2d", where: "Rojo — badge de descargas y peligro" },
            { id: "red-3", cssVar: "--c-red-3", label: "Sub-color 2", value: "#ff5a5a", where: "Rojo brillante — acciones destructivas" },
            { id: "red-4", cssVar: "--c-red-4", label: "Sub-color 3", value: "#8b0015", where: "Rojo profundo — badge de instalado" },
            { id: "red-5", cssVar: "--c-red-5", label: "Sub-color 4", value: "#7a2020", where: "Rojo oscuro — fondo de badges rojos" }
        ]
    },
    {
        id: "recuadro",
        label: "Color 7",
        subtitle: "Recuadros",
        manual: true,
        entries: [
            { id: "recuadro-1", cssVar: "--c-recuadro-1", label: "Sub-color 1", value: "#3a3a3a", where: "Borde de recuadros — tarjetas de Configuración y secciones del inventario" },
            { id: "recuadro-2", cssVar: "--c-recuadro-2", label: "Sub-color 2", value: "#121211", where: "Fondo de recuadros — paneles del inventario de colores" },
            { id: "recuadro-3", cssVar: "--c-recuadro-3", label: "Sub-color 3", value: "#2a2a2a", where: "Divisores internos — separadores dentro de cada recuadro" }
        ]
    },
    {
        id: "texto",
        label: "Color 8",
        subtitle: "Textos",
        manual: true,
        entries: [
            { id: "encabezado-1", cssVar: "--c-encabezado-1", label: "Sub-color 1", value: "#d9cd00", where: "Encabezados de sección — Perfil, Cuentas, Apariencia, Launcher y Acerca de. Sigue el color elegido", followTheme: true },
            { id: "gris-12", cssVar: "--c-gris-12", label: "Sub-color 2", value: "#9a9a9a", where: "Texto terciario — etiquetas apagadas y detalles", followThemeScale: true },
            { id: "gris-13", cssVar: "--c-gris-13", label: "Sub-color 3", value: "#b8b8b8", where: "Texto secundario — subtítulos y descripciones", followThemeScale: true },
            { id: "gris-14", cssVar: "--c-gris-14", label: "Sub-color 4", value: "#d0d0d0", where: "Texto general — labels y contenido de tarjetas", followThemeScale: true },
            { id: "gris-15", cssVar: "--c-gris-15", label: "Sub-color 5", value: "#e8e8e8", where: "Texto claro — tarjetas y paneles", followThemeScale: true },
            { id: "gris-16", cssVar: "--c-gris-16", label: "Sub-color 6", value: "#f0f0f0", where: "Texto brillante — títulos y botones", followThemeScale: true },
            { id: "gris-17", cssVar: "--c-gris-17", label: "Sub-color 7", value: "#ffffff", where: "Texto destacado — títulos e iconos", followThemeScale: true },
            { id: "negro-2", cssVar: "--c-negro-2", label: "Sub-color 8", value: "#111111", where: "Texto sobre color — botones y fondos claros", followThemeScale: true },
            { id: "gold-3", cssVar: "--c-gold-3", label: "Sub-color 9", value: "#d8cd7a", where: "Texto de rating — estrellas y valores dorados", followThemeScale: true },
            { id: "red-2", cssVar: "--c-red-2", label: "Sub-color 10", value: "#e07878", where: "Texto de error — mensajes y avisos de validación", followThemeScale: true },
            { id: "green-4", cssVar: "--c-green-4", label: "Sub-color 11", value: "#a8d08a", where: "Texto de éxito — avisos positivos y chips", followThemeScale: true }
        ]
    },
    {
        id: "boton",
        label: "Color 9",
        subtitle: "Botones",
        manual: true,
        entries: [
            { id: "boton-1", cssVar: "--c-boton-1", label: "Sub-color 1", value: "#000000", where: "Fondo base — botones generales y action bar" },
            { id: "boton-2", cssVar: "--c-boton-2", label: "Sub-color 2", value: "#777777", where: "Borde — botones generales y controles" },
            { id: "boton-3", cssVar: "--c-boton-3", label: "Sub-color 3", value: "#f0f0f0", where: "Texto general — etiquetas de botones" },
            { id: "boton-4", cssVar: "--c-boton-4", label: "Sub-color 4", value: "#1e1e1e", where: "Fondo hover — botones generales" },
            { id: "boton-5", cssVar: "--c-boton-5", label: "Sub-color 5", value: "#2b2b3a", where: "Fondo secundario — botones de riel y herramientas" },
            { id: "boton-6", cssVar: "--c-boton-6", label: "Sub-color 6", value: "#33333f", where: "Fondo secundario hover — riel y herramientas" },
            { id: "boton-7", cssVar: "--c-boton-7", label: "Sub-color 7", value: "#ff5a5a", where: "Texto de cancelación — botones rojos de cancelar" },
            { id: "boton-8", cssVar: "--c-boton-8", label: "Sub-color 8", value: "#a8d08a", where: "Texto de confirmación — botones verdes de enviar o guardar" }
        ]
    },
    {
        id: "icono-boton",
        label: "Color 10",
        subtitle: "Iconos de botones",
        manual: true,
        entries: [
            { id: "icono-boton-1", cssVar: "--c-icono-boton-1", label: "Sub-color 1", value: "#ffffff", where: "Icono blanco — color por defecto dentro de botones" },
            { id: "icono-boton-2", cssVar: "--c-icono-boton-2", label: "Sub-color 2", value: "#111111", where: "Icono oscuro — instancias sobre fondos claros" },
            { id: "icono-boton-3", cssVar: "--c-icono-boton-3", label: "Sub-color 3", value: "#ff5a5a", where: "Icono de cancelación — instancias rojas explícitas" }
        ]
    },
    {
        id: "caja-texto",
        label: "Color 11",
        subtitle: "Cajas de texto",
        manual: true,
        entries: [
            { id: "caja-texto-1", cssVar: "--c-caja-texto-1", label: "Sub-color 1", value: "#111111", where: "Fondo base — inputs, textareas y selects" },
            { id: "caja-texto-2", cssVar: "--c-caja-texto-2", label: "Sub-color 2", value: "#3a3a3a", where: "Borde — contorno de cajas de texto" },
            { id: "caja-texto-3", cssVar: "--c-caja-texto-3", label: "Sub-color 3", value: "#f0f0f0", where: "Texto — contenido escrito en la caja" },
            { id: "caja-texto-4", cssVar: "--c-caja-texto-4", label: "Sub-color 4", value: "#777777", where: "Placeholder — texto de ayuda dentro de la caja" },
            { id: "caja-texto-5", cssVar: "--c-caja-texto-5", label: "Sub-color 5", value: "#1e1e1e", where: "Fondo enfocado — caja activa" },
            { id: "caja-texto-6", cssVar: "--c-caja-texto-6", label: "Sub-color 6", value: "#777777", where: "Borde enfocado — contorno de la caja activa" },
            { id: "caja-texto-7", cssVar: "--c-caja-texto-7", label: "Sub-color 7", value: "#f0f0f0", where: "Caret — cursor de escritura" }
        ]
    }
];

const COLOR_DEFAULTS = {};
for (const group of COLOR_GROUPS) {
    for (const entry of group.entries) {
        COLOR_DEFAULTS[entry.cssVar] = entry.value;
    }
}

// Claves i18n de presentación (§248). Los campos label/subtitle quedan como
// datos (identidad estable para tests y persistencia); la UI traduce con
// estas claves y cae al campo original si falta la traducción.
const GROUP_LABEL_KEYS = {
    gris: "colors.groupGris",
    negro: "colors.groupNegro",
    amarillo: "colors.groupAmarillo",
    dorado: "colors.groupDorado",
    verde: "colors.groupVerde",
    rojo: "colors.groupRojo",
    recuadro: "colors.groupRecuadro",
    texto: "colors.groupTexto",
    boton: "colors.groupBoton",
    "icono-boton": "colors.groupIconoBoton",
    "caja-texto": "colors.groupCajaTexto"
};

const GROUP_SUBTITLE_KEYS = {
    gris: "colors.subtitleGris",
    negro: "colors.subtitleNegro",
    amarillo: "colors.subtitleAmarillo",
    dorado: "colors.subtitleDorado",
    verde: "colors.subtitleVerde",
    rojo: "colors.subtitleRojo",
    recuadro: "colors.subtitleRecuadro",
    texto: "colors.subtitleTexto",
    boton: "colors.subtitleBoton",
    "icono-boton": "colors.subtitleIconoBoton",
    "caja-texto": "colors.subtitleCajaTexto"
};

const PRESET_LABEL_KEYS = {
    "amarillo-original": "colors.presetAmarillo",
    rojo: "colors.presetRojo",
    naranja: "colors.presetNaranja",
    rosa: "colors.presetRosa",
    violeta: "colors.presetVioleta",
    azul: "colors.presetAzul",
    turquesa: "colors.presetTurquesa",
    verde: "colors.presetVerde",
    lima: "colors.presetLima",
    marfil: "colors.presetMarfil"
};

// Mezcla el color con blanco: sirve para derivar Sub-colores claros
// a partir de su Sub-color base (ej: el acento claro sale del acento).
function lightenHex(hex, amount = 0.25)
{
    const clean = String(hex || "").replace("#", "");
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
        return hex;
    }
    const num = parseInt(clean, 16);
    const mix = (channel) => Math.round(channel + (255 - channel) * amount);
    const r = mix((num >> 16) & 255);
    const g = mix((num >> 8) & 255);
    const b = mix(num & 255);
    return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function clamp(value, min, max)
{
    return Math.min(max, Math.max(min, value));
}

function normalizeHue(hue)
{
    return ((hue % 360) + 360) % 360;
}

function hexToRgb(hex)
{
    const clean = String(hex || "").trim().replace("#", "");
    if (!/^[0-9a-f]{6}$/i.test(clean)) {
        return { r: 0, g: 0, b: 0 };
    }
    const value = parseInt(clean, 16);
    return {
        r: (value >> 16) & 255,
        g: (value >> 8) & 255,
        b: value & 255
    };
}

function rgbToHex({ r, g, b })
{
    return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function hexToHsl(hex)
{
    const { r, g, b } = hexToRgb(hex);
    const red = r / 255;
    const green = g / 255;
    const blue = b / 255;
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const delta = max - min;
    const lightness = ((max + min) / 2) * 100;
    let hue = 0;

    if (delta > 0) {
        if (max === red) {
            hue = ((green - blue) / delta) % 6;
        } else if (max === green) {
            hue = (blue - red) / delta + 2;
        } else {
            hue = (red - green) / delta + 4;
        }
        hue = normalizeHue(hue * 60);
    }

    const saturation = delta === 0
        ? 0
        : (delta / (1 - Math.abs((lightness / 100) * 2 - 1))) * 100;

    return { h: hue, s: saturation, l: lightness };
}

function hslToHex(hue, saturation, lightness)
{
    const h = normalizeHue(hue);
    const s = clamp(saturation, 0, 100) / 100;
    const l = clamp(lightness, 0, 100) / 100;
    const chroma = (1 - Math.abs(2 * l - 1)) * s;
    const secondary = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
    const match = l - chroma / 2;
    let channels;

    if (h < 60) {
        channels = [chroma, secondary, 0];
    } else if (h < 120) {
        channels = [secondary, chroma, 0];
    } else if (h < 180) {
        channels = [0, chroma, secondary];
    } else if (h < 240) {
        channels = [0, secondary, chroma];
    } else if (h < 300) {
        channels = [secondary, 0, chroma];
    } else {
        channels = [chroma, 0, secondary];
    }

    return rgbToHex({
        r: Math.round((channels[0] + match) * 255),
        g: Math.round((channels[1] + match) * 255),
        b: Math.round((channels[2] + match) * 255)
    });
}

function normalizeThemeColor(value)
{
    const raw = String(value || "").trim();
    const hex = raw.startsWith("#") ? raw : `#${raw}`;
    return /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : DEFAULT_THEME_COLOR;
}

function findThemePreset(value)
{
    const accent = normalizeThemeColor(value);
    return THEME_PRESETS.find((preset) => preset.value === accent && preset.overrides) || null;
}

function isManualGroup(group)
{
    return group.manual === true;
}

function isThemeDrivenEntry(group, entry)
{
    return !isManualGroup(group) || entry.followTheme === true || entry.followThemeScale === true;
}

function isManualEntry(group, entry)
{
    return !isThemeDrivenEntry(group, entry);
}

function scaleAnchor(entries)
{
    return entries.reduce((closest, entry) => {
        const distance = Math.abs(hexToHsl(entry.value).l - 50);
        return !closest || distance < closest.distance ? { entry, distance } : closest;
    }, null);
}

function scaledColor(entry, selected, anchor, accent)
{
    if (anchor && entry.id === anchor.entry.id) {
        return accent;
    }
    const source = hexToHsl(entry.value);
    const offset = ((source.l - 50) / 50) * THEME_LIGHTNESS_SPREAD;
    const lightness = clamp(selected.l + offset, THEME_LIGHTNESS_FLOOR, THEME_LIGHTNESS_CEILING);
    return hslToHex(selected.h, selected.s, lightness);
}

// Genera una familia a partir del color elegido. La luminosidad original de
// cada token decide su posición en la escala y el punto medio es siempre el
// color elegido. En grupos manuales solo entran las entradas marcadas con
// followTheme (color exacto) o followThemeScale (escala completa); el resto
// queda fuera del tema.
function buildGroupScale(group, value)
{
    const accent = normalizeThemeColor(value);
    const selected = hexToHsl(accent);
    const overrides = {};

    if (isManualGroup(group)) {
        const themed = group.entries.filter((entry) => !entry.accent && !entry.deriveFrom
            && (entry.followTheme || entry.followThemeScale));
        const anchor = scaleAnchor(themed.filter((entry) => entry.followThemeScale));
        for (const entry of themed) {
            overrides[entry.cssVar] = entry.followTheme
                ? accent
                : scaledColor(entry, selected, anchor, accent);
        }
        return overrides;
    }

    const editable = group.entries.filter((entry) => !entry.accent && !entry.deriveFrom);
    const anchor = scaleAnchor(editable.filter((entry) => !entry.followTheme));
    for (const entry of editable) {
        overrides[entry.cssVar] = entry.followTheme
            ? accent
            : scaledColor(entry, selected, anchor, accent);
    }

    return overrides;
}

function buildThemePalette(value)
{
    const accent = normalizeThemeColor(value);
    const overrides = {};

    for (const group of COLOR_GROUPS) {
        Object.assign(overrides, buildGroupScale(group, accent));
    }

    return { accent, overrides, accentClaro: lightenHex(accent) };
}

function manualOverridesFrom(overrides)
{
    const manualVars = new Set(
        COLOR_GROUPS
            .filter(isManualGroup)
            .flatMap((group) => group.entries
                .filter((entry) => isManualEntry(group, entry))
                .map((entry) => entry.cssVar))
    );
    const result = {};

    for (const [cssVar, value] of Object.entries(overrides || {})) {
        if (manualVars.has(cssVar)) {
            result[cssVar] = value;
        }
    }

    return result;
}

function parseColorOverrides(raw)
{
    try {
        const parsed = JSON.parse(raw || "{}");
        return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
        return {};
    }
}

const GRADIENT_DEFAULT = { from: "#080807", to: "#2b2b3a", angle: 135 };

function parseGradient(raw)
{
    const parsed = parseColorOverrides(raw);
    return {
        from: typeof parsed.from === "string" ? parsed.from : GRADIENT_DEFAULT.from,
        to: typeof parsed.to === "string" ? parsed.to : GRADIENT_DEFAULT.to,
        angle: Number.isFinite(Number(parsed.angle)) ? Number(parsed.angle) : GRADIENT_DEFAULT.angle
    };
}

export {
    COLOR_GROUPS,
    COLOR_DEFAULTS,
    GROUP_LABEL_KEYS,
    GROUP_SUBTITLE_KEYS,
    PRESET_LABEL_KEYS,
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
    hexToRgb,
    hslToHex,
    isManualEntry,
    isManualGroup,
    isThemeDrivenEntry,
    lightenHex,
    manualOverridesFrom,
    normalizeThemeColor,
    parseColorOverrides,
    parseGradient,
    rgbToHex,
    GRADIENT_DEFAULT
};
