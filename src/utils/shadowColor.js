export const DEFAULT_SHADOW_COLOR = "#d9cd00";

// El nombre y la descripción conservan sombra negra fija en ambas vistas.
export const DESKTOP_TEXT_SHADOW = "0 2px 14px rgba(0, 0, 0, 0.92), 0 1px 3px rgba(0, 0, 0, 0.65)";

export function normalizeShadowColor(value)
{
    const color = String(value || "").trim();
    return /^#[0-9a-f]{6}$/i.test(color) ? color : DEFAULT_SHADOW_COLOR;
}

export function desktopShadowGradient(value)
{
    const color = normalizeShadowColor(value).slice(1);
    const red = parseInt(color.slice(0, 2), 16);
    const green = parseInt(color.slice(2, 4), 16);
    const blue = parseInt(color.slice(4, 6), 16);
    // Curva suave y translúcida: arranca tenue abajo y se disuelve sin corte.
    return `linear-gradient(to top, rgba(${red}, ${green}, ${blue}, 0.72), rgba(${red}, ${green}, ${blue}, 0.32) 45%, rgba(${red}, ${green}, ${blue}, 0))`;
}
