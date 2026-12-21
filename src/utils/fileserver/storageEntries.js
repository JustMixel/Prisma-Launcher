// Utilidades compartidas entre el tab Worker (historial) y el tab Buckets
// (cuentas con credenciales). El renombrado a Bucket #N ocurre aquí.

export const PAGE_SIZE = 3;

export const BUCKET_SORT_OPTIONS = [
    { id: "bucket", labelKey: "dashboard.sort.bucket" },
    { id: "oldest", labelKey: "dashboard.sort.oldest" },
    { id: "newest", labelKey: "dashboard.sort.newest" },
    { id: "fullest", labelKey: "dashboard.sort.fullest" },
    { id: "emptiest", labelKey: "dashboard.sort.emptiest" },
    { id: "most-objects", labelKey: "dashboard.sort.most-objects" },
    { id: "fewest-objects", labelKey: "dashboard.sort.fewest-objects" },
    { id: "name", labelKey: "dashboard.sort.name" },
    { id: "status", labelKey: "dashboard.sort.status" }
];

export const BUCKET_FILTER_OPTIONS = [
    { id: "all", labelKey: "dashboard.filter.all" },
    { id: "active", labelKey: "dashboard.filter.active" },
    { id: "inactive", labelKey: "dashboard.filter.inactive" },
    { id: "with-credentials", labelKey: "dashboard.filter.with-credentials" },
    { id: "without-credentials", labelKey: "dashboard.filter.without-credentials" },
    { id: "with-objects", labelKey: "dashboard.filter.with-objects" },
    { id: "empty", labelKey: "dashboard.filter.empty" },
    { id: "available", labelKey: "dashboard.filter.available" },
    { id: "full", labelKey: "dashboard.filter.full" }
];

export function gb(bytes) {
    return (Number(bytes || 0) / 1_000_000_000).toFixed(2);
}

// Capacidad legible en la unidad que corresponde: 512.00 GB, 1.00 TB, 1.50 TB.
export function formatBytes(bytes) {
    const gigabytes = Number(bytes || 0) / 1_000_000_000;
    if (gigabytes >= 1000) return `${(gigabytes / 1000).toFixed(2)} TB`;
    return `${gigabytes.toFixed(2)} GB`;
}

export function poolIndex(name, fallback) {
    const match = /^Prisma Pool Bucket (\d+)$/.exec(String(name || ""));
    return match ? Number(match[1]) : Number(fallback || 0);
}

function timestamp(value) {
    const parsed = Date.parse(String(value || ""));
    return Number.isFinite(parsed) ? parsed : 0;
}

function createdOf(entry) {
    return entry.createdAt || entry.linked?.completedAt || entry.linked?.createdAt || null;
}

function bucketNumber(entry) {
    const bucket = String(entry.bucket || "");
    const match = /(\d+)$/.exec(bucket);
    if (match) return Number(match[1]);
    // El bucket inicial del pool se creó sin sufijo: `prisma-mods` es la #1.
    return bucket === "prisma-mods" ? 1 : null;
}

function bucketOrdinal(entry) {
    const number = bucketNumber(entry);
    return number === null ? Number.MAX_SAFE_INTEGER : number;
}

function usedRatio(entry) {
    const capacity = Number(entry.capacityBytes || 0);
    if (capacity <= 0) return 0;
    return (Number(entry.usedBytes || 0) + Number(entry.reservedBytes || 0)) / capacity;
}

function freeBytes(entry) {
    return Math.max(
        0,
        Number(entry.capacityBytes || 0) -
            Number(entry.usedBytes || 0) -
            Number(entry.reservedBytes || 0)
    );
}

// Buckets muestra sólo cuentas que existen en el pool. Los items sin cuenta
// (pendientes, fallidos o cancelados) viven únicamente en el historial.
// El número de Bucket es consecutivo según la posición en el pool: el sufijo
// de `prisma-mods-{X}` manda el orden, pero la etiqueta no salta números.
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
                createdAt: account.createdAt || createdOf({ linked }),
                usedBytes: account.usedBytes,
                reservedBytes: account.reservedBytes,
                capacityBytes: account.capacityBytes,
                objects: account.inventory?.objects || 0,
                credentialStatus: account.credentials?.status || "sin credenciales"
            };
        })
        .sort((a, b) =>
            bucketOrdinal(a) - bucketOrdinal(b) ||
            timestamp(createdOf(a)) - timestamp(createdOf(b)) ||
            a.index - b.index)
        .map((entry, position) => ({ ...entry, name: `Bucket #${position + 1}` }));
}

const BUCKET_COMPARATORS = {
    bucket: (a, b) =>
        bucketOrdinal(a) - bucketOrdinal(b) ||
        timestamp(createdOf(a)) - timestamp(createdOf(b)),
    oldest: (a, b) =>
        timestamp(createdOf(a)) - timestamp(createdOf(b)) ||
        bucketOrdinal(a) - bucketOrdinal(b),
    newest: (a, b) =>
        timestamp(createdOf(b)) - timestamp(createdOf(a)) ||
        bucketOrdinal(b) - bucketOrdinal(a),
    fullest: (a, b) => usedRatio(b) - usedRatio(a) || bucketOrdinal(a) - bucketOrdinal(b),
    emptiest: (a, b) => usedRatio(a) - usedRatio(b) || bucketOrdinal(a) - bucketOrdinal(b),
    "most-objects": (a, b) =>
        Number(b.objects || 0) - Number(a.objects || 0) || bucketOrdinal(a) - bucketOrdinal(b),
    "fewest-objects": (a, b) =>
        Number(a.objects || 0) - Number(b.objects || 0) || bucketOrdinal(a) - bucketOrdinal(b),
    name: (a, b) =>
        String(a.name || "").localeCompare(String(b.name || ""), "es") ||
        bucketOrdinal(a) - bucketOrdinal(b),
    status: (a, b) =>
        String(a.status || "").localeCompare(String(b.status || ""), "es") ||
        bucketOrdinal(a) - bucketOrdinal(b)
};

export function sortBucketEntries(entries, mode = "oldest", reverse = false) {
    const compare = BUCKET_COMPARATORS[mode] || BUCKET_COMPARATORS.oldest;
    return [...(entries || [])].sort((a, b) => (reverse ? -compare(a, b) : compare(a, b)));
}

export function filterBucketEntries(entries, { query = "", filter = "all" } = {}) {
    const needle = String(query || "").trim().toLowerCase();
    return (entries || []).filter((entry) => {
        if (needle && ![entry.name, entry.bucket, entry.email, entry.status]
            .some((value) => String(value || "").toLowerCase().includes(needle))) return false;
        switch (filter) {
            case "active": return entry.status === "active";
            case "inactive": return entry.status !== "active";
            case "with-credentials": return entry.credentialStatus !== "sin credenciales";
            case "without-credentials": return entry.credentialStatus === "sin credenciales";
            case "with-objects": return Number(entry.objects || 0) > 0;
            case "empty": return Number(entry.objects || 0) === 0;
            case "available": return freeBytes(entry) > 0;
            case "full": return freeBytes(entry) <= 0;
            default: return true;
        }
    });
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
            const active = item.status === "running" || item.status === "pending";
            const state = ok
                ? "success"
                : item.status === "running"
                    ? "running"
                    : active
                        ? "retry"
                        : item.status === "cancelled"
                            ? "cancelled"
                            : "failed";
            const labelKey = ok
                ? "storage.historyCreated"
                : item.status === "running"
                    ? "storage.historyRunning"
                    : active
                        ? "storage.historyRetry"
                        : "storage.historyFailed";
            const stepKeys = [];
            const reasonKeys = [];
            if (ok) {
                stepKeys.push({ key: "storage.stepAccountCreated" });
                stepKeys.push({ key: "storage.stepBucketCreated", bucket: item.bucket });
                stepKeys.push({ key: "storage.stepAccessKey" });
                stepKeys.push({ key: "storage.stepPoolAdded" });
            } else if (active) {
                if (item.error) reasonKeys.push({ key: "storage.reasonLastError", error: item.error });
                else if (item.status === "running") reasonKeys.push({ key: "storage.reasonWorking" });
                else reasonKeys.push({ key: "storage.reasonWaitingRetry" });
            } else {
                if (item.error) reasonKeys.push({ key: "storage.reasonRawError", error: item.error });
                if (Number(item.attempts) >= 5) {
                    reasonKeys.push({ key: "storage.reasonAttemptsExhausted" });
                } else if (item.status === "cancelled") {
                    reasonKeys.push({ key: "storage.reasonRunCancelled" });
                } else if (reasonKeys.length === 0) {
                    reasonKeys.push({ key: "storage.reasonIncomplete" });
                }
            }
            return {
                key: `history:${item.id}`,
                itemId: item.id,
                name: `Bucket #${Number(item.poolIndex) || position + 1}`,
                bucket: item.bucket,
                status: item.status,
                retryable: !ok && !item.accountId &&
                    ["failed", "cancelled", "pending", "running"].includes(item.status),
                attempts: Number(item.attempts || 0),
                createdAt: stampedAt(item),
                nextRunAt: item.nextRunAt || null,
                ok,
                active,
                state,
                labelKey,
                stepKeys,
                reasonKeys
            };
        });
}
