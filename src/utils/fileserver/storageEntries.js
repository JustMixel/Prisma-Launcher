// Utilidades compartidas entre el tab Worker (historial) y el tab Buckets
// (cuentas con credenciales). El renombrado a Bucket #N ocurre aquí.

export const PAGE_SIZE = 3;

export function gb(bytes) {
    return (Number(bytes || 0) / 1_000_000_000).toFixed(2);
}

export function poolIndex(name, fallback) {
    const match = /^Prisma Pool Bucket (\d+)$/.exec(String(name || ""));
    return match ? Number(match[1]) : Number(fallback || 0);
}

// Buckets muestra sólo cuentas que existen en el pool. Los items sin cuenta
// (pendientes, fallidos o cancelados) viven únicamente en el historial.
export function mergeEntries(accounts, items) {
    const byAccount = new Map();
    for (const item of items || []) {
        if (item.accountId) byAccount.set(item.accountId, item);
    }
    return (accounts || [])
        .map((account) => {
            const linked = byAccount.get(account.id) || null;
            const index = poolIndex(account.name, linked?.poolIndex);
            return {
                key: `account:${account.id}`,
                id: account.id,
                itemId: linked?.id || null,
                linked,
                index,
                bucket: account.bucket,
                email: account.email || linked?.email || "",
                status: account.status,
                usedBytes: account.usedBytes,
                reservedBytes: account.reservedBytes,
                capacityBytes: account.capacityBytes,
                objects: account.inventory?.objects || 0,
                credentialStatus: account.credentials?.status || "sin credenciales"
            };
        })
        .sort((a, b) => (a.index || 9999) - (b.index || 9999))
        .map((entry, position) => ({ ...entry, name: `Bucket #${position + 1}` }));
}

function stampedAt(item) {
    return item.completedAt || item.updatedAt || item.createdAt || null;
}

// El historial nunca recibe secretos: sólo hitos verificables y el error ya
// saneado que devuelve el Worker. Un item es exitoso si terminó y tiene cuenta.
export function buildHistory(items) {
    return [...(items || [])]
        .filter((item) => item && item.bucket)
        .sort((a, b) => Date.parse(stampedAt(b) || 0) - Date.parse(stampedAt(a) || 0))
        .map((item, position) => {
            const ok = item.status === "completed" && Boolean(item.accountId);
            const steps = [];
            const reasons = [];
            if (ok) {
                steps.push("Cuenta Tigris creada y correo verificado");
                steps.push(`Bucket privado ${item.bucket} creado`);
                steps.push("Access key emitida con permiso ReadWrite");
                steps.push("Cuenta agregada al pool");
            } else {
                if (item.error) reasons.push(item.error);
                if (Number(item.attempts) >= 5) {
                    reasons.push("Se agotaron los 5 intentos de creación.");
                } else if (item.status === "cancelled") {
                    reasons.push("La corrida fue cancelada antes de completarse.");
                } else if (reasons.length === 0) {
                    reasons.push("La creación no se completó.");
                }
            }
            return {
                key: `history:${item.id}`,
                name: `Bucket #${Number(item.poolIndex) || position + 1}`,
                bucket: item.bucket,
                status: item.status,
                attempts: Number(item.attempts || 0),
                createdAt: stampedAt(item),
                ok,
                steps,
                reasons
            };
        });
}
