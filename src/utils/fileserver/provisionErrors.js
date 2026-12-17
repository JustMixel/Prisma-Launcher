// Errores del agente que dejan la corrida sin forma de avanzar. El pool de
// proxies no se recupera solo: la corrida se detiene y el agente no se revive
// hasta que el operador cargue salidas nuevas.

export const PROXY_POOL_EXHAUSTED = /proxy:\s*sin salidas (?:sanas para el registro|utilizables para el navegador)\b/i;

export function isProxyPoolExhausted(message) {
    return PROXY_POOL_EXHAUSTED.test(String(message || ""));
}

/**
 * Item más reciente con error de pool agotado, sólo si la corrida ya no tiene
 * jobs activos y no hay una cuenta completada posterior. Devuelve la
 * explicación que muestra el dashboard, o null si el aviso ya no aplica.
 */
export function detectProxyPoolStop(items = [], jobs = []) {
    const active = (jobs || []).some((job) =>
        ["pending", "running"].includes(job?.status) &&
        !job?.finishedAt && !job?.cancelRequested
    );
    if (active) return null;
    let found = null;
    let newestCompleted = 0;
    for (const item of items || []) {
        if (item?.status === "completed") {
            newestCompleted = Math.max(
                newestCompleted,
                Date.parse(item.completedAt || item.updatedAt || "") || 0
            );
        }
        if (!isProxyPoolExhausted(item?.error)) continue;
        const updated = Date.parse(item?.updatedAt || item?.completedAt || item?.createdAt || "") || 0;
        if (found && updated < found.updated) continue;
        found = {
            itemId: item?.id || null,
            message: String(item?.error || ""),
            updated,
            status: item?.status || null,
            poolIndex: Number(item?.poolIndex) || null,
            bucket: item?.bucket || null
        };
    }
    if (!found || found.updated < newestCompleted) return null;
    return found;
}
