// Resumen y detalle de changelogs para la pestaña Actualizaciones de Store.
// Modelo puro: la entrada colapsada muestra sólo la descripción breve; el
// texto completo queda detrás del despliegue.

const SUMMARY_LIMIT = 140;

function cleanText(value) {
    return String(value ?? "").trim();
}

// Descripción breve de una versión: el `summary` del creador si existe, si no
// la primera línea no vacía del changelog.
export function versionSummary(version) {
    const summary = cleanText(version?.summary).slice(0, SUMMARY_LIMIT);
    if (summary) {
        return summary;
    }

    const changelog = String(version?.changelog ?? "");
    const firstLine = changelog
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean) || "";
    return firstLine.slice(0, SUMMARY_LIMIT);
}

// Texto completo del changelog, tal cual lo escribió el creador.
export function versionDetails(version) {
    return String(version?.changelog ?? "");
}

export function hasFullChangelog(version) {
    const details = versionDetails(version).trim();
    const summary = versionSummary(version);
    return details !== "" && details !== summary;
}

export function versionHeading(version) {
    const name = cleanText(version?.name);
    const number = cleanText(version?.version);
    if (name && number) {
        return `${name} (${number})`;
    }
    return name || (number ? `v${number}` : "Actualización");
}
