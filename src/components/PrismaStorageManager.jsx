import { useCallback, useEffect, useRef, useState } from "react";
import {
    clearProvisionHistory,
    patchProvisionConfig,
    provisionStatus,
    reviveProvisionAgent,
    retryProvisionItem,
    runProvision,
    stopProvision,
    storageWorkerUrl
} from "../utils/fileserver/storageManager.js";
import {
    harvestProvisionProxies,
    provisionAgentAvailable,
    provisionAgentStatus,
    provisionProxyCount,
    readProvisionProxies,
    saveProvisionProxies,
    startProvisionAgent,
    stopProvisionAgent
} from "../utils/fileserver/provisionAgent.js";
import { buildHistory, PAGE_SIZE } from "../utils/fileserver/storageEntries.js";
import {
    detectSignupRateLimit,
    formatRateLimitDate,
    formatRateLimitRemaining
} from "../utils/fileserver/rateLimit.js";
import { detectProxyPoolStop } from "../utils/fileserver/provisionErrors.js";
import { notifyStorageChange } from "../utils/fileserver/storageEvents.js";
import { useStorageWatch } from "../utils/fileserver/useStorageWatch.js";
import styles from "./PrismaDashboard.module.css";

export const REVIVE_TICK_MS = 10000;
export const REVIVE_CLAIM_ACTIVE_MS = 20 * 60 * 1000;
export const STUCK_LEASE_GRACE_MS = 60000;
const REVIVE_COOLDOWN_MS = 30000;
const FALLBACK_LEASE_MS = 5 * 60 * 1000;

/**
 * Un item sigue "running" en el Worker, pero el lease que lo protegía ya
 * venció: el agente que lo reclamó murió o se cerró sin reportar. El Worker
 * no lo libera solo; hay que llamar /revive.
 */
export function detectStuckItems(status, nowMs = Date.now()) {
    const activeJobs = new Set((status?.jobs || []).filter((job) =>
        ["pending", "running"].includes(job.status) &&
        !job.finishedAt && !job.cancelRequested
    ).map((job) => job.id));
    return (status?.items || []).filter((item) => {
        if (!activeJobs.has(item.jobId) || item.status !== "running" || item.accountId) return false;
        const lease = Date.parse(item.leaseExpiresAt || "");
        if (Number.isFinite(lease)) return nowMs - lease > STUCK_LEASE_GRACE_MS;
        const claimed = Date.parse(item.claimedAt || "");
        if (Number.isFinite(claimed)) return nowMs - claimed > FALLBACK_LEASE_MS + STUCK_LEASE_GRACE_MS;
        return false;
    });
}

/** Un claim cuenta como vivo sólo mientras su lease no haya vencido. */
export function claimIsLive(item, nowMs = Date.now()) {
    if (!item || item.status !== "running") return false;
    const lease = Date.parse(item.leaseExpiresAt || "");
    if (Number.isFinite(lease)) return nowMs < lease + STUCK_LEASE_GRACE_MS;
    const claimed = Date.parse(item.claimedAt || "");
    return Number.isFinite(claimed) && nowMs - claimed < REVIVE_CLAIM_ACTIVE_MS;
}

export const EMPTY_CONFIG = {
    enabled: true,
    intervalHours: 24,
    batchSize: 20,
    maxPerDay: 100,
    bucketPrefix: "prisma-mods-",
    bucketSuffix: "",
    nextRunAt: null
};

function normalizeConfig(config) {
    const bounded = (value, min, max, fallback) => {
        const number = Math.trunc(Number(value));
        return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
    };
    return {
        enabled: Boolean(config.enabled),
        intervalHours: bounded(config.intervalHours, 1, 168, EMPTY_CONFIG.intervalHours),
        batchSize: bounded(config.batchSize, 1, 100, EMPTY_CONFIG.batchSize),
        maxPerDay: bounded(config.maxPerDay, 1, 1000, EMPTY_CONFIG.maxPerDay),
        bucketPrefix: String(config.bucketPrefix || "").trim(),
        bucketSuffix: String(config.bucketSuffix || "").trim()
    };
}

export default function PrismaStorageManager({
    onNotice = () => {},
    onDataChanged = () => {},
    config: configProp = null,
    onConfigChange = () => {},
    onConfigHydrated = () => {}
}) {
    const config = configProp || EMPTY_CONFIG;
    const [busy, setBusy] = useState(false);
    const [actionBusy, setActionBusy] = useState(false);
    const [confirmClear, setConfirmClear] = useState(false);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [jobs, setJobs] = useState([]);
    const [history, setHistory] = useState([]);
    const [page, setPage] = useState(1);
    const [contextMenu, setContextMenu] = useState(null);
    const [proxyText, setProxyText] = useState("");
    const [proxyCount, setProxyCount] = useState(0);
    const [harvestBusy, setHarvestBusy] = useState(false);
    const [agentAlive, setAgentAlive] = useState(false);
    const [stuckItems, setStuckItems] = useState([]);
    const [proxyStop, setProxyStop] = useState(null);
    const [rateLimit, setRateLimit] = useState(null);
    const [rateLimitClock, setRateLimitClock] = useState(() => Date.now());
    const [agentAvailable] = useState(() => provisionAgentAvailable());
    const runningRef = useRef(false);
    const reviveLockRef = useRef(false);
    const lastReviveRef = useRef(0);

    const syncRunning = useCallback((status) => {
        const active = (status.jobs || []).some((job) =>
            ["pending", "running"].includes(job.status) && !job.finishedAt);
        if (runningRef.current && !active) setNotice("Corrida finalizada.");
        runningRef.current = active;
        setRunning(active);
    }, []);

    const load = useCallback(async ({ syncConfig = true, notify = true } = {}) => {
        const status = await provisionStatus();
        if (syncConfig) onConfigHydrated(status.config);
        setJobs(status.jobs || []);
        setStuckItems(detectStuckItems(status));
        setProxyStop(detectProxyPoolStop(status.items || [], status.jobs || []));
        setRateLimit(detectSignupRateLimit(status.items || []));
        const nextHistory = buildHistory(status.items || []);
        setHistory(nextHistory);
        setPage((previous) => Math.min(previous, Math.max(1, Math.ceil(nextHistory.length / PAGE_SIZE))));
        syncRunning(status);
        if (notify) onDataChanged();
        return status;
    }, [onConfigHydrated, onDataChanged, syncRunning]);

    useEffect(() => {
        let cancelled = false;
        setBusy(true);
        load()
            .catch((loadError) => {
                if (!cancelled) setError(loadError.message);
            })
            .finally(() => {
                if (!cancelled) setBusy(false);
            });
        return () => { cancelled = true; };
    }, [load]);

    useEffect(() => {
        let cancelled = false;
        provisionProxyCount()
            .then((count) => { if (!cancelled) setProxyCount(count); })
            .catch(() => { if (!cancelled) setProxyCount(0); });
        // El textarea arranca con la lista real: guardar sin cargar la habría
        // vaciado, y el buscador necesita mostrar lo que dejó escrito.
        readProvisionProxies()
            .then((contents) => { if (!cancelled) setProxyText(String(contents || "").trim()); })
            .catch(() => { /* sin Tauri no hay archivo que leer */ });
        return () => { cancelled = true; };
    }, []);

    const pollHistory = useCallback(
        () => load({ syncConfig: false, notify: false }),
        [load]
    );
    useStorageWatch(pollHistory, { intervalMs: 2000, immediate: false });

    // La barra de rate limit muestra una cuenta regresiva: sin este tick sólo
    // se refrescaría con el sondeo del historial cada 2 s.
    useEffect(() => {
        if (!rateLimit?.until) return undefined;
        const timer = setInterval(() => setRateLimitClock(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [rateLimit?.until]);

    useEffect(() => {
        if (!provisionAgentAvailable()) return undefined;
        let cancelled = false;
        async function tick() {
            if (cancelled || reviveLockRef.current) return;
            if (Date.now() - lastReviveRef.current < REVIVE_COOLDOWN_MS) return;
            reviveLockRef.current = true;
            lastReviveRef.current = Date.now();
            try {
                const alive = await provisionAgentStatus().catch(() => false);
                if (!cancelled) setAgentAlive(alive);
                if (alive) return;
                const status = await provisionStatus();
                if (status.config?.enabled === false) return;
                if (detectProxyPoolStop(status.items || [], status.jobs || [])) {
                    // El pool quedó sin salidas y la corrida se detuvo: no hay
                    // tareas activas ni revive que ofrecer.
                    return;
                }
                const activeIds = new Set((status.jobs || []).filter((job) =>
                    ["pending", "running"].includes(job.status) &&
                    !job.finishedAt && !job.cancelRequested
                ).map((job) => job.id));
                const actionable = (status.items || []).some((item) =>
                    activeIds.has(item.jobId) &&
                    ["pending", "running"].includes(item.status) && !item.accountId
                );
                if (!actionable) return;
                const nowMs = Date.now();
                const claimLive = (status.items || []).some((item) =>
                    activeIds.has(item.jobId) && claimIsLive(item, nowMs)
                );
                if (claimLive) return;
                const stuck = detectStuckItems(status, nowMs);
                if (stuck.length > 0) {
                    setNotice(`El agente pudo haberse atorado: ${stuck.length} claim(s) vencido(s). Usa Revivir agente para liberarlos.`);
                    return;
                }
                // Modo seguro: no auto-spawnear loops; el operador decide.
                setNotice("Hay tareas pendientes y no hay agente activo. Usa Revivir agente o inicia el provision agent manualmente.");
            } catch (reviveError) {
                if (!cancelled) setError(reviveError.message);
            } finally {
                reviveLockRef.current = false;
            }
        }
        const timer = setInterval(tick, REVIVE_TICK_MS);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [load]);

    useEffect(() => {
        if (!contextMenu) return undefined;
        const close = () => setContextMenu(null);
        const onKeyDown = (event) => {
            if (event.key === "Escape") close();
        };
        window.addEventListener("pointerdown", close);
        window.addEventListener("keydown", onKeyDown);
        return () => {
            window.removeEventListener("pointerdown", close);
            window.removeEventListener("keydown", onKeyDown);
        };
    }, [contextMenu]);

    function patchConfig(field, value) {
        onConfigChange({ ...config, [field]: value });
    }

    async function handleSaveConfig(event) {
        event.preventDefault();
        if (busy || running || actionBusy) return;
        setBusy(true);
        setError("");
        setNotice("");
        try {
            await patchProvisionConfig(normalizeConfig(config));
            setNotice("Configuración del pool guardada.");
            onNotice("Configuración del pool guardada.");
        } catch (configError) {
            setError(configError.message);
        } finally {
            setBusy(false);
        }
    }

    async function handleSaveProxies() {
        if (busy || actionBusy || harvestBusy) return;
        setActionBusy(true);
        setError("");
        setNotice("");
        try {
            const count = await saveProvisionProxies(proxyText);
            setProxyCount(count);
            if (count === 0) {
                setError("Sin salidas: el agente no reclamar? buckets ni usar? la IP del host.");
                return;
            }
            setNotice(`${count} salida(s) guardada(s). El agente no se reinicia automáticamente; usa Ejecutar ahora cuando quieras.`);
        } catch (saveError) {
            setError(saveError.message);
        } finally {
            setActionBusy(false);
        }
    }

    async function handleHarvestProxies() {
        if (busy || actionBusy || harvestBusy) return;
        setHarvestBusy(true);
        setError("");
        setNotice("");
        try {
            // El CLI descarga las listas, prueba con CONNECT real y reescribe
            // el archivo. Aquí sólo se refleja el resultado en la UI.
            const result = await harvestProvisionProxies({ limit: 12, probe: 400, timeoutSecs: 6 });
            const alive = Number(result?.alive) || 0;
            const written = Number(result?.written) || 0;
            const probed = Number(result?.stats?.probed) || 0;
            const unique = Number(result?.stats?.unique) || 0;
            const contents = await readProvisionProxies();
            setProxyText(String(contents || "").trim());
            setProxyCount(await provisionProxyCount());
            if (alive > 0) {
                setNotice(`${alive} salida(s) viva(s) de ${probed} probadas (${unique} candidatas). Lista actualizada con ${written}.`);
            } else {
                setError(`Sin salidas vivas: ${probed} probadas de ${unique} candidatas. La lista anterior quedó intacta.`);
            }
        } catch (harvestError) {
            setError(harvestError.message);
        } finally {
            setHarvestBusy(false);
        }
    }

    async function handleRunNow() {
        if (busy || actionBusy || harvestBusy) return;
        setActionBusy(true);
        setError("");
        setNotice("");
        try {
            const parameters = normalizeConfig(config);
            await patchProvisionConfig(parameters);
            let released = 0;
            try {
                const revived = await reviveProvisionAgent();
                released = Array.isArray(revived.released) ? revived.released.length : 0;
            } catch {
                released = 0;
            }
            const result = await runProvision({ count: parameters.batchSize });
            const count = Number(result.job?.requestedCount) || parameters.batchSize;
            const agent = await startProvisionAgent({
                maxItems: count,
                workerUrl: storageWorkerUrl(),
                mode: "loop"
            });
            setRunning(true);
            setNotice(agent.started
                ? `Corrida iniciada en modo loop: objetivo de ${count} cuenta(s)${released ? `; ${released} claim(s) vencido(s) liberado(s)` : ""}.`
                : `Lote encolado: objetivo de ${count} cuenta(s). Falta el agente local para crearlas.`);
            if (!agent.started) {
                setError("El agente local no est? disponible desde este navegador.");
            }
            await load({ syncConfig: false });
        } catch (runError) {
            setError(runError.message);
        } finally {
            setActionBusy(false);
        }
    }

    async function handleReviveAgent() {
        if (busy || actionBusy || !agentAvailable) return;
        setActionBusy(true);
        setError("");
        setNotice("");
        try {
            const status = await provisionStatus();
            const activeIds = new Set((status.jobs || []).filter((job) =>
                ["pending", "running"].includes(job.status) &&
                !job.finishedAt && !job.cancelRequested
            ).map((job) => job.id));
            const actionable = (status.items || []).filter((item) =>
                activeIds.has(item.jobId) &&
                ["pending", "running"].includes(item.status) && !item.accountId
            ).length;
            if (actionable === 0) {
                setNotice("No hay tareas activas que revivir. Si la corrida se detuvo por falta de salidas, carga proxies nuevos y usa Ejecutar ahora.");
                return;
            }
            const nowMs = Date.now();
            const claimLive = (status.items || []).some((item) =>
                activeIds.has(item.jobId) && claimIsLive(item, nowMs)
            );
            if (claimLive) {
                setNotice("Hay un claim con lease vigente en curso; no se liberó para no duplicar la corrida.");
                return;
            }
            const revived = await reviveProvisionAgent();
            await stopProvisionAgent();
            const target = Math.max(1, Math.min(100, actionable || Number(config.batchSize) || 1));
            const agent = await startProvisionAgent({
                maxItems: target,
                workerUrl: storageWorkerUrl(),
                mode: "loop"
            });
            setAgentAlive(agent.started);
            const released = Array.isArray(revived.released) ? revived.released.length : 0;
            setNotice(agent.started
                ? `Agente revivido: ${released} claim(s) liberado(s); reanuda ${target} tarea(s) en modo loop.`
                : `${released} claim(s) liberados, pero el agente local no está disponible desde este navegador.`);
            await load({ syncConfig: false });
        } catch (reviveError) {
            setError(reviveError.message);
        } finally {
            setActionBusy(false);
        }
    }

    async function handleCancel() {
        if (actionBusy) return;
        setActionBusy(true);
        setError("");
        setNotice("");
        try {
            await stopProvisionAgent();
            const result = await stopProvision();
            setRunning(false);
            setNotice(`Corrida detenida: ${result.jobs || 0} trabajo(s) y ${result.items || 0} tarea(s) canceladas.`);
            await load({ syncConfig: false });
        } catch (cancelError) {
            setError(cancelError.message);
        } finally {
            setActionBusy(false);
        }
    }

    async function handleClearHistory() {
        if (busy || actionBusy || running) return;
        setError("");
        if (!confirmClear) {
            setConfirmClear(true);
            setNotice("Confirma la limpieza: se borrarán los intentos cerrados del historial.");
            return;
        }
        setActionBusy(true);
        setNotice("");
        try {
            const result = await clearProvisionHistory();
            const removed = Number(result.items) || 0;
            setConfirmClear(false);
            setNotice(removed
                ? `Historial limpiado: ${removed} tarea(s) eliminadas.`
                : "El historial ya estaba vacío.");
            await load({ syncConfig: false });
        } catch (clearError) {
            setConfirmClear(false);
            setError(clearError.message);
        } finally {
            setActionBusy(false);
        }
    }

    function handleItemContextMenu(event, entry) {
        event.preventDefault();
        event.stopPropagation();
        if (!entry.retryable || actionBusy) return;
        const width = 180;
        const height = 48;
        const viewportWidth = typeof window === "undefined" ? width : window.innerWidth;
        const viewportHeight = typeof window === "undefined" ? height : window.innerHeight;
        setContextMenu({
            itemId: entry.itemId,
            name: entry.name,
            x: Math.max(8, Math.min(event.clientX, viewportWidth - width)),
            y: Math.max(8, Math.min(event.clientY, viewportHeight - height))
        });
    }

    async function handleRetryItem(entry) {
        if (busy || actionBusy) return;
        setContextMenu(null);
        setActionBusy(true);
        setError("");
        setNotice("");
        try {
            await retryProvisionItem(entry.itemId);
            notifyStorageChange("provision-item-retried");
            await load({ syncConfig: false });
            const msg = `${entry.name} reencolado. Usa Ejecutar ahora para procesarlo.`;
            setNotice(msg);
            onNotice?.(msg);
        } catch (retryError) {
            setError(retryError.message);
            onError?.(retryError.message);
        } finally {
            setActionBusy(false);
        }
    }

    const pageCount = Math.max(1, Math.ceil(history.length / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);
    const pageEntries = history.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
    const rateLimitActive = Boolean(rateLimit) &&
        (!rateLimit.until || rateLimit.until > rateLimitClock);

    return (
        <div className={styles["section"]}>
            {proxyStop && (
                <div className={styles["rateLimitAlert"]} role="alert" title={proxyStop.message}>
                    <span>
                        <strong>Corrida detenida por falta de salidas.</strong>{" "}
                        El pool de proxies se quedó sin salidas sanas
                        {proxyStop.poolIndex
                            ? ` en el bucket #${proxyStop.poolIndex}${proxyStop.bucket ? ` (${proxyStop.bucket})` : ""}`
                            : ""}.
                        {" "}Carga proxies nuevos y usa Ejecutar ahora; el agente no se revive solo.
                    </span>
                </div>
            )}
            {rateLimitActive && (
                <div className={styles["rateLimitAlert"]} role="alert" title={rateLimit.message}>
                    <span>
                        <strong>
                            {rateLimit.kind === "legacy"
                                ? "El registro quedó sin salidas sanas."
                                : "Auth0/Tigris está limitando las altas desde esta IP."}
                        </strong>{" "}
                        {rateLimit.kind === "legacy"
                            ? "Puede ser el rate limit de Auth0 («Too many signups from the same IP») o una salida caída."
                            : "El proveedor respondió «Too many signups from the same IP»."}{" "}
                        {rateLimit.until ? (
                            rateLimit.source === "header" ? (
                                <>Se libera el <strong>{formatRateLimitDate(rateLimit.until)}</strong> (en {formatRateLimitRemaining(rateLimit.until, rateLimitClock)}).</>
                            ) : rateLimit.source === "cooldown" ? (
                                <>El agente reintenta a partir del <strong>{formatRateLimitDate(rateLimit.until)}</strong> (en {formatRateLimitRemaining(rateLimit.until, rateLimitClock)}); es una ventana local, no una fecha publicada por Auth0.</>
                            ) : (
                                <>El agente reintenta a partir del <strong>{formatRateLimitDate(rateLimit.until)}</strong> (en {formatRateLimitRemaining(rateLimit.until, rateLimitClock)}).</>
                            )
                        ) : "El agente no reportó una fecha de liberación."}
                        {rateLimit.poolIndex
                            ? ` Último intento: #${rateLimit.poolIndex} ${rateLimit.bucket}.`
                            : ""}
                    </span>
                </div>
            )}
            <h3 className={styles["sectionTitle"]}>Worker · aprovisionamiento de Tigris</h3>
            <p className={styles["hint"]}>
                Los parámetros se guardan en el Worker y se usan tal cual en la siguiente corrida.
                Las cuentas y sus credenciales están en el tab Buckets.
            </p>

            {error && <p className={styles["error"]}>{error}</p>}
            {notice && <p className={styles["notice"]}>{notice}</p>}

            {stuckItems.length > 0 && (
                <div className={styles["stuckAlert"]} role="alert">
                    <span>
                        <strong>El agente pudo haberse atorado.</strong>{" "}
                        {stuckItems.map((item) => `#${item.poolIndex} ${item.bucket}`).join(", ")}
                        {stuckItems[0]?.leaseExpiresAt
                            ? ` tiene(n) un claim vencido desde ${new Date(stuckItems[0].leaseExpiresAt).toLocaleTimeString()}.`
                            : " tiene(n) un claim sin latido."}
                        {" "}El Worker no lo libera solo: usá Revivir agente para devolverlo a la cola.
                    </span>
                    <button
                        type="button"
                        className={styles["runButton"]}
                        onClick={handleReviveAgent}
                        disabled={!agentAvailable || actionBusy}
                    >
                        Revivir y continuar
                    </button>
                </div>
            )}

            <form className={styles["formGrid"]} onSubmit={handleSaveConfig}>
                <label className={styles["field"]}>
                    Correr cada cuántas horas
                    <input
                        className={styles["input"]}
                        type="number"
                        min="1"
                        max="168"
                        value={config.intervalHours}
                        onChange={(event) => patchConfig("intervalHours", event.target.value)}
                    />
                </label>
                <label className={styles["field"]}>
                    Cuentas a crear por corrida
                    <input
                        className={styles["input"]}
                        type="number"
                        min="1"
                        max="100"
                        value={config.batchSize}
                        onChange={(event) => patchConfig("batchSize", event.target.value)}
                    />
                </label>
                <label className={styles["field"]}>
                    Tope de cuentas por día
                    <input
                        className={styles["input"]}
                        type="number"
                        min="1"
                        max="1000"
                        value={config.maxPerDay}
                        onChange={(event) => patchConfig("maxPerDay", event.target.value)}
                    />
                </label>
                <label className={styles["field"]}>
                    Prefijo del bucket
                    <input
                        className={styles["input"]}
                        value={config.bucketPrefix}
                        onChange={(event) => patchConfig("bucketPrefix", event.target.value)}
                    />
                </label>
                <label className={styles["field"]}>
                    Sufijo del bucket
                    <input
                        className={styles["input"]}
                        value={config.bucketSuffix}
                        onChange={(event) => patchConfig("bucketSuffix", event.target.value)}
                    />
                </label>
                <label className={styles["field"]}>
                    <span>
                        <input
                            type="checkbox"
                            checked={Boolean(config.enabled)}
                            onChange={(event) => patchConfig("enabled", event.target.checked)}
                        />
                        {" "}Programación automática activa
                    </span>
                </label>
                <div className={styles["buttonRow"]}>
                    <button type="submit" className={styles["btn"]} disabled={busy || running || actionBusy}>Guardar config</button>
                    <button
                        type="button"
                        className={running ? `${styles["btn"]} ${styles["danger"]}` : styles["runButton"]}
                        onClick={running ? handleCancel : handleRunNow}
                        disabled={actionBusy || harvestBusy}
                    >
                        {running ? "Cancelar corridas" : "Ejecutar ahora"}
                    </button>
                    <button
                        type="button"
                        className={stuckItems.length > 0 ? styles["runButton"] : styles["btn"]}
                        onClick={handleReviveAgent}
                        disabled={!agentAvailable || actionBusy || (agentAlive && stuckItems.length === 0)}
                    >
                        {stuckItems.length > 0 ? "Revivir claim vencido" : agentAlive ? "Agente activo" : "Revivir agente"}
                    </button>
                    <button
                        type="button"
                        className={confirmClear ? `${styles["btn"]} ${styles["danger"]}` : styles["btn"]}
                        onClick={handleClearHistory}
                        disabled={busy || actionBusy || running}
                    >
                        {confirmClear ? "Confirmar limpieza" : "Limpiar historial"}
                    </button>
                </div>
            </form>

            <div className={styles["formGrid"]}>
                <label className={styles["field"]}>
                    Salidas de red para el aprovisionamiento
                    <textarea
                        className={styles["input"]}
                        rows="4"
                        spellCheck="false"
                        value={proxyText}
                        placeholder="http://host:port&#10;http://user:pass@host:port"
                        onChange={(event) => setProxyText(event.target.value)}
                    />
                </label>
                <div className={styles["buttonRow"]}>
                    <button type="button" className={styles["btn"]} onClick={handleSaveProxies} disabled={busy || actionBusy || harvestBusy}>
                        Guardar salidas
                    </button>
                    <button
                        type="button"
                        className={styles["runButton"]}
                        onClick={handleHarvestProxies}
                        disabled={busy || actionBusy || harvestBusy || !agentAvailable}
                    >
                        {harvestBusy ? "Buscando salidas..." : "Buscar salidas nuevas"}
                    </button>
                    <button type="button" className={styles["btn"]} onClick={() => setProxyText("")} disabled={busy || actionBusy || harvestBusy}>
                        Vaciar texto
                    </button>
                </div>
                <p className={styles["muted"]}>
                    Salidas activas: {proxyCount} · una entrada por línea · sin salidas el agente no reclama buckets.
                    {" "}El buscador descarga listas públicas, prueba cada salida con un CONNECT real y reescribe el archivo.
                </p>
            </div>

            <p className={styles["muted"]}>
                Próxima corrida: {config.nextRunAt ? new Date(config.nextRunAt).toLocaleString() : "sin programar"} ·
                {" "}tope diario: {config.maxPerDay} · trabajos: {jobs.length}
            </p>

            <h4 className={styles["sectionTitle"]}>Historial de creación</h4>
            <p className={styles["hint"]}>
                Clic derecho en un intento fallido o cancelado para reintentarlo, aunque no haya agente activo.
            </p>
            <div className={styles["accountScroller"]}>
                {history.length === 0 && (
                    <div className={styles["empty"]}>Todavía no hay intentos de creación.</div>
                )}
                {pageEntries.map((entry) => (
                    <article
                        className={`${styles["accountCard"]} ${
                            entry.ok
                                ? styles["successCard"]
                                : entry.active
                                    ? styles["retryCard"]
                                    : styles["failedCard"]
                        }`}
                        key={entry.key}
                        title={entry.retryable ? "Clic derecho para reintentar" : undefined}
                        onContextMenu={(event) => handleItemContextMenu(event, entry)}
                    >
                        <div className={styles["accountCardHead"]}>
                            <span className={styles["itemName"]}>{entry.name}</span>
                            <span className={styles["itemMeta"]}>{entry.bucket} · {entry.status}</span>
                        </div>
                        <div className={styles["itemBody"]}>
                            <p className={
                                entry.ok
                                    ? styles["successLabel"]
                                    : entry.active
                                        ? styles["retryLabel"]
                                        : styles["failedLabel"]
                            }>{entry.label}</p>
                            <ul className={styles["stepList"]}>
                                {entry.ok ? entry.steps.map((step) => (
                                    <li className={styles["step"]} key={step}>{step}</li>
                                )) : entry.reasons.map((reason, index) => (
                                    <li className={entry.active ? styles["retryDetail"] : styles["reason"]} key={`${entry.key}-${index}`}>{reason}</li>
                                ))}
                            </ul>
                            {entry.nextRunAt && (
                                <p className={styles["retryAt"]}>
                                    Próximo intento: {new Date(entry.nextRunAt).toLocaleString()}
                                </p>
                            )}
                            <p className={styles["muted"]}>
                                {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : "sin fecha"} ·
                                {" "}{entry.attempts} intento(s)
                            </p>
                        </div>
                    </article>
                ))}
            </div>
            {contextMenu && (
                <div
                    className={styles["contextMenu"]}
                    style={{ left: contextMenu.x, top: contextMenu.y }}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <button
                        type="button"
                        className={styles["contextMenuItem"]}
                        onClick={() => handleRetryItem(contextMenu)}
                        disabled={actionBusy}
                    >
                        {actionBusy ? "Reintentando…" : "Reintentar"}
                    </button>
                </div>
            )}
            <div className={styles["pagination"]}>
                <button
                    type="button"
                    className={styles["pageButton"]}
                    onClick={() => setPage((previous) => Math.max(1, previous - 1))}
                    disabled={currentPage <= 1}
                >
                    Anterior
                </button>
                <span className={styles["pageLabel"]}>Página {currentPage} de {pageCount}</span>
                <button
                    type="button"
                    className={styles["pageButton"]}
                    onClick={() => setPage((previous) => Math.min(pageCount, previous + 1))}
                    disabled={currentPage >= pageCount}
                >
                    Siguiente
                </button>
            </div>
        </div>
    );
}
