import { useCallback, useEffect, useRef, useState } from "react";
import {
    clearProvisionHistory,
    getStorageToken,
    loginStorage,
    patchProvisionConfig,
    provisionStatus,
    reviveProvisionAgent,
    retryProvisionItem,
    runProvision,
    stopProvision,
    storageSession,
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
import { useLanguage } from "../hooks/useLanguage.js";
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

/** Un 401 significa sesión vencida: se vuelve a la vista de login. */
function isSessionExpired(error) {
    return Number(error?.status) === 401;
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
    const { t, language } = useLanguage();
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
    // Sesión del storage: sin token no se puede administrar el pool.
    const [storageUser, setStorageUser] = useState(null);
    const [loginForm, setLoginForm] = useState({ username: "founder", password: "" });
    const [loginBusy, setLoginBusy] = useState(false);
    const runningRef = useRef(false);
    const reviveLockRef = useRef(false);
    const lastReviveRef = useRef(0);

    const syncRunning = useCallback((status) => {
        const active = (status.jobs || []).some((job) =>
            ["pending", "running"].includes(job.status) && !job.finishedAt);
        if (runningRef.current && !active) setNotice(t("storage.runFinished"));
        runningRef.current = active;
        setRunning(active);
    }, [t]);

    // Callbacks en refs: la carga no debe cambiar de identidad en cada render
    // (si cambia, el efecto que la dispara se re-ejecuta en bucle y deja
    // `busy` siempre en true: el botón «Ejecutar ahora» quedaba mudo).
    const loadCallbacksRef = useRef({ onConfigHydrated, onDataChanged, syncRunning });
    loadCallbacksRef.current = { onConfigHydrated, onDataChanged, syncRunning };

    const load = useCallback(async ({ syncConfig = true, notify = true } = {}) => {
        const status = await provisionStatus();
        const callbacks = loadCallbacksRef.current;
        if (syncConfig) callbacks.onConfigHydrated(status.config);
        setJobs(status.jobs || []);
        setStuckItems(detectStuckItems(status));
        setProxyStop(detectProxyPoolStop(status.items || [], status.jobs || []));
        setRateLimit(detectSignupRateLimit(status.items || []));
        const nextHistory = buildHistory(status.items || []);
        setHistory(nextHistory);
        setPage((previous) => Math.min(previous, Math.max(1, Math.ceil(nextHistory.length / PAGE_SIZE))));
        callbacks.syncRunning(status);
        if (notify) callbacks.onDataChanged();
        return status;
    }, []);

    useEffect(() => {
        let cancelled = false;
        storageSession()
            .then((data) => {
                if (!cancelled) setStorageUser(data?.user || data || null);
            })
            .catch(() => {
                if (!cancelled) setStorageUser(null);
            });
        return () => { cancelled = true; };
    }, []);

    // Cualquier llamada al Worker que reciba 401 descarta el token y avisa acá:
    // sin esto el panel seguía mostrando la interfaz con la sesión muerta y el
    // login nunca reaparecía.
    useEffect(() => {
        const onExpired = () => setStorageUser(null);
        window.addEventListener("prisma-storage-session-expired", onExpired);
        return () => window.removeEventListener("prisma-storage-session-expired", onExpired);
    }, []);

    async function handleStorageLogin(event) {
        event.preventDefault();
        if (loginBusy || !loginForm.username.trim() || !loginForm.password) {
            return;
        }
        setLoginBusy(true);
        setError("");
        try {
            const user = await loginStorage({ username: loginForm.username.trim(), password: loginForm.password });
            setStorageUser(user || { username: loginForm.username.trim() });
            setLoginForm((previous) => ({ ...previous, password: "" }));
            await load();
        } catch (loginError) {
            setError(loginError.message);
        } finally {
            setLoginBusy(false);
        }
    }

    useEffect(() => {
        if (!storageUser) return undefined;
        let cancelled = false;
        setBusy(true);
        load()
            .catch((loadError) => {
                if (cancelled) return;
                setError(loadError.message);
                // La sesión venció: se limpia el usuario para que reaparezca el
                // formulario de login en vez de quedar atrapado en 401.
                if (isSessionExpired(loadError)) setStorageUser(null);
            })
            .finally(() => {
                if (!cancelled) setBusy(false);
            });
        return () => { cancelled = true; };
    }, [load, storageUser]);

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
    useStorageWatch(pollHistory, { intervalMs: 4000, immediate: false, enabled: Boolean(storageUser) });

    // La barra de rate limit muestra una cuenta regresiva: sin este tick sólo
    // se refrescaría con el sondeo del historial cada 2 s.
    useEffect(() => {
        if (!rateLimit?.until) return undefined;
        const timer = setInterval(() => setRateLimitClock(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [rateLimit?.until]);

    useEffect(() => {
        if (!provisionAgentAvailable() || !storageUser) return undefined;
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
                    setNotice(t("storage.agentStuckNotice", { count: stuck.length }));
                    return;
                }
                // Modo seguro: no auto-spawnear loops; el operador decide.
                setNotice(t("storage.pendingNoAgent"));
            } catch (reviveError) {
                if (cancelled) return;
                setError(reviveError.message);
                if (isSessionExpired(reviveError)) setStorageUser(null);
            } finally {
                reviveLockRef.current = false;
            }
        }
        const timer = setInterval(tick, REVIVE_TICK_MS);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [load, storageUser]);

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
            setNotice(t("storage.configSaved"));
            onNotice(t("storage.configSaved"));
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
                setError(t("storage.noExits"));
                return;
            }
            setNotice(t("storage.proxiesSaved", { count }));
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
                setNotice(t("storage.harvestAlive", { alive, probed, unique, written }));
            } else {
                setError(t("storage.harvestNone", { probed, unique }));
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
                ? t("storage.runStartedLoop", { count, released: released ? t("storage.releasedSuffix", { count: released }) : "" })
                : t("storage.runQueuedNoAgent", { count }));
            if (!agent.started) {
                setError(t("storage.localAgentUnavailable"));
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
                setNotice(t("storage.noActiveToRevive"));
                return;
            }
            const nowMs = Date.now();
            const claimLive = (status.items || []).some((item) =>
                activeIds.has(item.jobId) && claimIsLive(item, nowMs)
            );
            if (claimLive) {
                setNotice(t("storage.claimLeaseLive"));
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
                ? t("storage.agentRevived", { released, target })
                : t("storage.agentRevivedUnavailable", { released }));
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
            setNotice(t("storage.runStopped", { jobs: result.jobs || 0, items: result.items || 0 }));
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
            setNotice(t("storage.confirmClearNotice"));
            return;
        }
        setActionBusy(true);
        setNotice("");
        try {
            const result = await clearProvisionHistory();
            const removed = Number(result.items) || 0;
            setConfirmClear(false);
            setNotice(removed
                ? t("storage.historyCleared", { removed })
                : t("storage.historyAlreadyEmpty"));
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
            const msg = t("storage.itemRequeued", { name: entry.name });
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

    // Sin usuario y token vigentes sólo se ofrece el login: el resto del panel
    // necesita sesión y mostraría errores de API en cada sección.
    const signedIn = Boolean(storageUser) && Boolean(getStorageToken());
    if (!signedIn) {
        return (
            <div className={styles["section"]}>
                <h3 className={styles["sectionTitle"]}>{t("storage.title")}</h3>
                <p className={styles["hint"]}>{t("storage.hint")}</p>
                <form onSubmit={handleStorageLogin}>
                    <div className={styles["buttonRow"]}>
                        <label className={styles["field"]}>
                            {t("account.username")}
                            <input
                                className={styles["input"]}
                                value={loginForm.username}
                                onChange={(event) => setLoginForm((previous) => ({ ...previous, username: event.target.value }))}
                                autoComplete="username"
                            />
                        </label>
                        <label className={styles["field"]}>
                            {t("account.password")}
                            <input
                                className={styles["input"]}
                                type="password"
                                value={loginForm.password}
                                onChange={(event) => setLoginForm((previous) => ({ ...previous, password: event.target.value }))}
                                autoComplete="current-password"
                            />
                        </label>
                        <button type="submit" className={styles["btn"]} disabled={loginBusy || !loginForm.password}>
                            {loginBusy ? t("account.connecting") : t("account.signIn")}
                        </button>
                    </div>
                </form>
                {error && <p className={styles["error"]}>{error}</p>}
            </div>
        );
    }

    return (
        <div className={styles["section"]}>
            {proxyStop && (
                <div className={styles["rateLimitAlert"]} role="alert" title={proxyStop.message}>
                    <span>
                        <strong>{t("storage.proxyStopTitle")}</strong>{" "}
                        {t("storage.proxyStopBody", { where: proxyStop.poolIndex ? (proxyStop.bucket ? t("storage.proxyStopWhereBucket", { poolIndex: proxyStop.poolIndex, bucket: proxyStop.bucket }) : t("storage.proxyStopWhereIndex", { poolIndex: proxyStop.poolIndex })) : "" })}
                    </span>
                </div>
            )}
            {rateLimitActive && (
                <div className={styles["rateLimitAlert"]} role="alert" title={rateLimit.message}>
                    <span>
                        <strong>
                            {rateLimit.kind === "legacy"
                                ? t("storage.rateLegacyTitle")
                                : t("storage.rateLimitedTitle")}
                        </strong>{" "}
                        {rateLimit.kind === "legacy"
                            ? t("storage.rateLegacyHint")
                            : t("storage.rateExactHint")}{" "}
                        {rateLimit.until ? (
                            rateLimit.source === "header" ? (
                                t("storage.rateReleasesHeader", { date: formatRateLimitDate(rateLimit.until, language), remaining: formatRateLimitRemaining(rateLimit.until, rateLimitClock) })
                            ) : rateLimit.source === "cooldown" ? (
                                t("storage.rateRetryCooldown", { date: formatRateLimitDate(rateLimit.until, language), remaining: formatRateLimitRemaining(rateLimit.until, rateLimitClock) })
                            ) : (
                                t("storage.rateRetry", { date: formatRateLimitDate(rateLimit.until, language), remaining: formatRateLimitRemaining(rateLimit.until, rateLimitClock) })
                            )
                        ) : t("storage.rateNoDate")}
                        {rateLimit.poolIndex
                            ? ` ${t("storage.rateLastAttempt", { poolIndex: rateLimit.poolIndex, bucket: rateLimit.bucket })}`
                            : ""}
                    </span>
                </div>
            )}
            <h3 className={styles["sectionTitle"]}>{t("storage.title")}</h3>
            <p className={styles["hint"]}>
                {t("storage.hint")}
            </p>

            {error && <p className={styles["error"]}>{error}</p>}
            {notice && <p className={styles["notice"]}>{notice}</p>}

            {stuckItems.length > 0 && (
                <div className={styles["stuckAlert"]} role="alert">
                    <span>
                        <strong>{t("storage.stuckTitle")}</strong>{" "}
                        {stuckItems.map((item) => `#${item.poolIndex} ${item.bucket}`).join(", ")}
                        {stuckItems[0]?.leaseExpiresAt
                            ? ` ${t("storage.stuckLeaseExpired", { time: new Date(stuckItems[0].leaseExpiresAt).toLocaleTimeString(language) })}`
                            : ` ${t("storage.stuckNoLease")}`}
                        {" "}{t("storage.stuckHint")}
                    </span>
                    <button
                        type="button"
                        className={styles["runButton"]}
                        onClick={handleReviveAgent}
                        disabled={!agentAvailable || actionBusy}
                    >
                        {t("storage.reviveContinue")}
                    </button>
                </div>
            )}

            <form className={styles["formGrid"]} onSubmit={handleSaveConfig}>
                <label className={styles["field"]}>
                    {t("storage.intervalHours")}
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
                    {t("storage.accountsPerRun")}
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
                    {t("storage.dailyCap")}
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
                    {t("storage.bucketPrefix")}
                    <input
                        className={styles["input"]}
                        value={config.bucketPrefix}
                        onChange={(event) => patchConfig("bucketPrefix", event.target.value)}
                    />
                </label>
                <label className={styles["field"]}>
                    {t("storage.bucketSuffix")}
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
                        {" "}{t("storage.autoSchedule")}
                    </span>
                </label>
                <div className={styles["buttonRow"]}>
                    <button type="submit" className={styles["btn"]} disabled={busy || running || actionBusy}>{t("storage.saveConfig")}</button>
                    <button
                        type="button"
                        className={running ? `${styles["btn"]} ${styles["danger"]}` : styles["runButton"]}
                        onClick={running ? handleCancel : handleRunNow}
                        disabled={actionBusy || harvestBusy}
                    >
                        {running ? t("storage.cancelRuns") : t("storage.runNow")}
                    </button>
                    <button
                        type="button"
                        className={stuckItems.length > 0 ? styles["runButton"] : styles["btn"]}
                        onClick={handleReviveAgent}
                        disabled={!agentAvailable || actionBusy || (agentAlive && stuckItems.length === 0)}
                    >
                        {stuckItems.length > 0 ? t("storage.reviveStuckClaim") : agentAlive ? t("storage.agentActive") : t("storage.reviveAgent")}
                    </button>
                    <button
                        type="button"
                        className={confirmClear ? `${styles["btn"]} ${styles["danger"]}` : styles["btn"]}
                        onClick={handleClearHistory}
                        disabled={busy || actionBusy || running}
                    >
                        {confirmClear ? t("storage.confirmClear") : t("storage.clearHistory")}
                    </button>
                </div>
            </form>

            <div className={styles["formGrid"]}>
                <label className={styles["field"]}>
                    {t("storage.proxyExitsLabel")}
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
                        {t("storage.saveExits")}
                    </button>
                    <button
                        type="button"
                        className={styles["runButton"]}
                        onClick={handleHarvestProxies}
                        disabled={busy || actionBusy || harvestBusy || !agentAvailable}
                    >
                        {harvestBusy ? t("storage.searchingExits") : t("storage.searchNewExits")}
                    </button>
                    <button type="button" className={styles["btn"]} onClick={() => setProxyText("")} disabled={busy || actionBusy || harvestBusy}>
                        {t("storage.clearText")}
                    </button>
                </div>
                <p className={styles["muted"]}>
                    {t("storage.proxyHint", { count: proxyCount })}
                </p>
            </div>

            <p className={styles["muted"]}>
                {t("storage.nextRun", { next: config.nextRunAt ? new Date(config.nextRunAt).toLocaleString(language) : t("storage.notScheduled"), cap: config.maxPerDay, jobs: jobs.length })}
            </p>

            <h4 className={styles["sectionTitle"]}>{t("storage.historyTitle")}</h4>
            <p className={styles["hint"]}>
                {t("storage.historyHint")}
            </p>
            <div className={styles["accountScroller"]}>
                {history.length === 0 && (
                    <div className={styles["empty"]}>{t("storage.historyEmpty")}</div>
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
                        title={entry.retryable ? t("storage.rightClickRetry") : undefined}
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
                            }>{t(entry.labelKey)}</p>
                            <ul className={styles["stepList"]}>
                                {entry.ok ? entry.stepKeys.map((step) => (
                                    <li className={styles["step"]} key={step.key}>{t(step.key, { bucket: step.bucket || "" })}</li>
                                )) : entry.reasonKeys.map((reason, index) => (
                                    <li className={entry.active ? styles["retryDetail"] : styles["reason"]} key={`${entry.key}-${index}`}>{t(reason.key, { error: reason.error || "" })}</li>
                                ))}
                            </ul>
                            {entry.nextRunAt && (
                                <p className={styles["retryAt"]}>
                                    {t("storage.nextAttempt", { date: new Date(entry.nextRunAt).toLocaleString(language) })}
                                </p>
                            )}
                            <p className={styles["muted"]}>
                                {`${entry.createdAt ? new Date(entry.createdAt).toLocaleString(language) : t("storage.noDate")} · ${t("storage.attemptsCount", { count: entry.attempts })}`}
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
                        {actionBusy ? t("storage.retrying") : t("storage.retry")}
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
                    {t("storage.previous")}
                </button>
                <span className={styles["pageLabel"]}>{t("storage.pageOf", { current: currentPage, total: pageCount })}</span>
                <button
                    type="button"
                    className={styles["pageButton"]}
                    onClick={() => setPage((previous) => Math.min(pageCount, previous + 1))}
                    disabled={currentPage >= pageCount}
                >
                    {t("storage.next")}
                </button>
            </div>
        </div>
    );
}
