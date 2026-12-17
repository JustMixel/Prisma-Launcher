// Formato de horas jugadas. El launcher guarda segundos y muestra horas con
// un decimal, o minutos cuando todavía no llega a la hora.

export function normalizePlaySeconds(value)
{
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return 0;
    }
    return Math.floor(seconds);
}

export function formatPlaytime(seconds)
{
    const total = normalizePlaySeconds(seconds);
    if (total === 0) {
        return "0 min";
    }
    if (total < 3600) {
        const minutes = Math.max(1, Math.round(total / 60));
        return `${minutes} min`;
    }
    const hours = total / 3600;
    const rounded = Math.round(hours * 10) / 10;
    return `${String(rounded).replace(".", ",")} h`;
}

export function formatPlaytimeStat(seconds)
{
    const total = normalizePlaySeconds(seconds);
    return total > 0 ? formatPlaytime(total) : "Sin registro";
}
