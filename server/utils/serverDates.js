// Las columnas DATETIME de MySQL se guardan y leen en UTC sin sufijo
// ('2026-12-18 19:00:00.000'). La API las expone en ISO con 'Z' para que
// el frontend las parsee SIEMPRE en UTC y no en hora local del usuario.
export function toIsoDateTime(value) {
    if (value == null || value === '') return null;
    if (value instanceof Date) return value.toISOString();
    const text = String(value).trim();
    if (!text) return null;
    if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) return text;
    return `${text.replace(' ', 'T')}Z`;
}

export function toIsoOrEmpty(value) {
    return toIsoDateTime(value) || '';
}

// Inverso para escrituras: el frontend manda ISO con 'T'/'Z'; MySQL
// DATETIME quiere 'YYYY-MM-DD HH:mm:ss.SSS' en UTC.
export function toSqlDateTime(value) {
    if (value == null || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().replace('T', ' ').replace('Z', '');
}
