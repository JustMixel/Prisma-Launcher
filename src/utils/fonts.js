// Modelo de fuente de interfaz. Se guarda la ruta del archivo (no su contenido)
// para no inflar localStorage; App la relee y registra con FontFace al arrancar.
export const FONT_EXTENSIONS = ["ttf", "otf", "woff", "woff2"];

export function isFontFile(name)
{
    const extension = String(name || "").split(".").pop().toLowerCase();
    return FONT_EXTENSIONS.includes(extension);
}

export function fontFamilyFromPath(path)
{
    const fileName = String(path || "").split(/[\\/]/).pop() || "";
    const base = fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    return base || "Prisma Font";
}

export function normalizeFont(raw)
{
    if (!raw || typeof raw !== "object") {
        return null;
    }
    const path = String(raw.path || "").trim();
    if (!path) {
        return null;
    }
    return {
        path,
        family: String(raw.family || "").trim() || fontFamilyFromPath(path)
    };
}

export function parseStoredFont(raw)
{
    if (!raw) {
        return null;
    }
    try {
        return normalizeFont(JSON.parse(raw));
    } catch {
        return null;
    }
}

export function serializeFont(font)
{
    const normalized = normalizeFont(font);
    return normalized ? JSON.stringify(normalized) : "";
}

// Stack seguro: la fuente elegida primero, siempre con la alternativa del
// launcher detrás para que una fuente rota no deje la interfaz sin texto.
export function buildFontStack(family)
{
    const clean = String(family || "").replace(/["\\]/g, "").trim();
    if (!clean) {
        return "\"Bahnschrift\", sans-serif";
    }
    return `"${clean}", "Bahnschrift", sans-serif`;
}
