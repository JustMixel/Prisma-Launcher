import { useCallback, useEffect, useState } from "react";
import {
    patchProvisionConfig,
    provisionStatus,
    runProvision,
    stopProvision,
    storageWorkerUrl
} from "../utils/fileserver/storageManager.js";
import {
    provisionAgentStatus,
    startProvisionAgent,
    stopProvisionAgent
} from "../utils/fileserver/provisionAgent.js";
import { buildHistory, PAGE_SIZE } from "../utils/fileserver/storageEntries.js";
import styles from "./PrismaDashboard.module.css";

const EMPTY_CONFIG = {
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

export default function PrismaStorageManager({ onNotice = () => {} }) {
    const [busy, setBusy] = useState(false);
    const [actionBusy, setActionBusy] = useState(false);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [config, setConfig] = useState(EMPTY_CONFIG);
    const [jobs, setJobs] = useState([]);
    const [history, setHistory] = useState([]);
    const [page, setPage] = useState(1);

    const load = useCallback(async ({ syncConfig = true } = {}) => {
        const status = await provisionStatus();
        if (syncConfig) setConfig({ ...EMPTY_CONFIG, ...(status.config || {}) });
        setJobs(status.jobs || []);
        const nextHistory = buildHistory(status.items || []);
        setHistory(nextHistory);
        setPage((previous) => Math.min(previous, Math.max(1, Math.ceil(nextHistory.length / PAGE_SIZE))));
        return status;
    }, []);

    useEffect(() => {
        let cancelled = false;
        setBusy(true);
        load()
            .then(async (status) => {
                if (cancelled) return;
                const activeJob = (status.jobs || []).some((job) =>
                    ["pending", "running"].includes(job.status) &&
                    (status.items || []).some((item) =>
                        item.jobId === job.id && ["pending", "running"].includes(item.status)));
                setRunning(activeJob || await provisionAgentStatus());
            })
            .catch((loadError) => {
                if (!cancelled) setError(loadError.message);
            })
            .finally(() => {
                if (!cancelled) setBusy(false);
            });
        return () => { cancelled = true; };
    }, [load]);

    useEffect(() => {
        if (!running) return undefined;
        let cancelled = false;
        const timer = setInterval(async () => {
            try {
                const status = await load({ syncConfig: false });
                if (cancelled) return;
                const active = (status.jobs || []).some((job) =>
                    ["pending", "running"].includes(job.status));
                if (!active && !await provisionAgentStatus()) {
                    setRunning(false);
                    setNotice("Corrida finalizada.");
                }
            } catch (pollError) {
                if (!cancelled) setError(pollError.message);
            }
        }, 2500);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [running, load]);

    function patchConfig(field, value) {
        setConfig((previous) => ({ ...previous, [field]: value }));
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

    async function handleRunNow() {
        if (busy || actionBusy) return;
        setActionBusy(true);
        setError("");
        setNotice("");
        try {
            const parameters = normalizeConfig(config);
            await patchProvisionConfig(parameters);
            const result = await runProvision({ count: parameters.batchSize });
            const count = Number(result.job?.requestedCount) || parameters.batchSize;
            const agent = await startProvisionAgent({
                maxItems: count,
                workerUrl: storageWorkerUrl()
            });
            setRunning(true);
            setNotice(agent.started
                ? `Corrida iniciada: ${count} cuenta(s) en creación.`
                : `Lote encolado: ${count} cuenta(s). Falta el agente local para crearlas.`);
            if (!agent.started) {
                setError("El agente local no está disponible desde este navegador.");
            }
            await load({ syncConfig: false });
        } catch (runError) {
            setError(runError.message);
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

    const pageCount = Math.max(1, Math.ceil(history.length / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);
    const pageEntries = history.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

    return (
        <div className={styles["section"]}>
            <h3 className={styles["sectionTitle"]}>Worker · aprovisionamiento de Tigris</h3>
            <p className={styles["hint"]}>
                Los parámetros se guardan en el Worker y se usan tal cual en la siguiente corrida.
                Las cuentas y sus credenciales están en el tab Buckets.
            </p>

            {error && <p className={styles["error"]}>{error}</p>}
            {notice && <p className={styles["notice"]}>{notice}</p>}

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
                        disabled={actionBusy}
                    >
                        {running ? "Cancelar corridas" : "Ejecutar ahora"}
                    </button>
                </div>
            </form>

            <p className={styles["muted"]}>
                Próxima corrida: {config.nextRunAt ? new Date(config.nextRunAt).toLocaleString() : "sin programar"} ·
                {" "}tope diario: {config.maxPerDay} · trabajos: {jobs.length}
            </p>

            <h4 className={styles["sectionTitle"]}>Historial de creación</h4>
            <div className={styles["accountScroller"]}>
                {history.length === 0 && (
                    <div className={styles["empty"]}>Todavía no hay intentos de creación.</div>
                )}
                {pageEntries.map((entry) => (
                    <article
                        className={`${styles["accountCard"]} ${entry.ok ? styles["successCard"] : styles["failedCard"]}`}
                        key={entry.key}
                    >
                        <div className={styles["accountCardHead"]}>
                            <span className={styles["itemName"]}>{entry.name}</span>
                            <span className={styles["itemMeta"]}>{entry.bucket} · {entry.status}</span>
                        </div>
                        <div className={styles["itemBody"]}>
                            {entry.ok ? (
                                <>
                                    <p className={styles["successLabel"]}>Cuenta creada correctamente</p>
                                    <ul className={styles["stepList"]}>
                                        {entry.steps.map((step) => (
                                            <li className={styles["step"]} key={step}>{step}</li>
                                        ))}
                                    </ul>
                                </>
                            ) : (
                                <>
                                    <p className={styles["failedLabel"]}>No se pudo crear la cuenta</p>
                                    <ul className={styles["stepList"]}>
                                        {entry.reasons.map((reason, index) => (
                                            <li className={styles["reason"]} key={`${entry.key}-${index}`}>{reason}</li>
                                        ))}
                                    </ul>
                                </>
                            )}
                            <p className={styles["muted"]}>
                                {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : "sin fecha"} ·
                                {" "}{entry.attempts} intento(s)
                            </p>
                        </div>
                    </article>
                ))}
            </div>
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
