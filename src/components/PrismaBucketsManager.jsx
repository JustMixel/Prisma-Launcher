import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import {
    getStorageToken,
    provisionStatus,
    revealProvisionSecrets,
    revealStorageCredentials,
    storageAccounts
} from "../utils/fileserver/storageManager.js";
import { useStorageWatch } from "../utils/fileserver/useStorageWatch.js";
import {
    BUCKET_FILTER_OPTIONS,
    BUCKET_SORT_OPTIONS,
    filterBucketEntries,
    gb,
    mergeEntries,
    PAGE_SIZE,
    sortBucketEntries
} from "../utils/fileserver/storageEntries.js";
import styles from "./PrismaDashboard.module.css";

function SecretField({ label, value, visible, onToggle }) {
    return (
        <div className={styles["secretField"]}>
            <span className={styles["field"]}>{label}</span>
            <div className={styles["secretLine"]}>
                <input
                    className={styles["input"]}
                    type={visible ? "text" : "password"}
                    value={value || ""}
                    readOnly
                    onFocus={(event) => event.target.select()}
                />
                <button
                    type="button"
                    className={styles["secretToggle"]}
                    onClick={onToggle}
                    disabled={!value}
                >
                    {visible ? "Ocultar" : "Mostrar"}
                </button>
            </div>
        </div>
    );
}

export default function PrismaBucketsManager({ onDataChanged = () => {} }) {

    const { t, language } = useLanguage();    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [entries, setEntries] = useState([]);
    const [page, setPage] = useState(1);
    const [confirm, setConfirm] = useState({});
    const [revealed, setRevealed] = useState({});
    const [visible, setVisible] = useState({});
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState("all");
    const [sort, setSort] = useState("bucket");
    const [reverse, setReverse] = useState(false);

    const load = useCallback(async ({ notify = true } = {}) => {
        const [status, accountData] = await Promise.all([
            provisionStatus(),
            storageAccounts()
        ]);
        const nextEntries = mergeEntries(accountData.accounts || [], status.items || []);
        setEntries(nextEntries);
        setPage((previous) => Math.min(previous, Math.max(1, Math.ceil(nextEntries.length / PAGE_SIZE))));
        if (notify) onDataChanged();
    }, [onDataChanged]);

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

    const pollBuckets = useCallback(
        () => load({ notify: false }),
        [load]
    );
    // Sin token de storage el sondeo sólo repetiría el 401 cada 4 s.
    useStorageWatch(pollBuckets, { intervalMs: 4000, immediate: false, enabled: Boolean(getStorageToken()) });

    async function refresh() {
        setBusy(true);
        setError("");
        try {
            await load();
        } catch (refreshError) {
            setError(refreshError.message);
        } finally {
            setBusy(false);
        }
    }

    async function handleReveal(entry) {
        // Las cuentas de almacenamiento se revelan por su id; los items de
        // aprovisionamiento, por su itemId.
        const targetId = entry.linked ? entry.itemId : entry.id;
        if (busy || !targetId || !confirm[entry.key]?.trim()) return;
        setBusy(true);
        setError("");
        try {
            const data = entry.linked
                ? await revealProvisionSecrets(entry.itemId, confirm[entry.key])
                : await revealStorageCredentials(entry.id, confirm[entry.key]);
            setRevealed((previous) => ({
                ...previous,
                [entry.key]: {
                    email: data.email || entry.email || "",
                    password: data.password || "",
                    accessKeyId: data.accessKeyId || "",
                    secretAccessKey: data.secretAccessKey || ""
                }
            }));
            setConfirm((previous) => ({ ...previous, [entry.key]: "" }));
        } catch (revealError) {
            setError(revealError.message);
        } finally {
            setBusy(false);
        }
    }

    function toggleVisible(key, field) {
        setVisible((previous) => ({
            ...previous,
            [key]: { ...(previous[key] || {}), [field]: !previous[key]?.[field] }
        }));
    }

    const visibleEntries = sortBucketEntries(
        filterBucketEntries(entries, { query, filter }),
        sort,
        reverse
    );
    const pageCount = Math.max(1, Math.ceil(visibleEntries.length / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);
    const pageEntries = visibleEntries.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

    return (
        <div className={styles["section"]}>
            <h3 className={styles["sectionTitle"]}>{t("dashboard.bucketsTitle")}</h3>
            <p className={styles["hint"]}>
                {t("dashboard.bucketsPrivateNote")}
                {t("dashboard.bucketsCredentialsNote")}
            </p>

            {error && <p className={styles["error"]}>{error}</p>}

            <div className={styles["filterBar"]}>
                <label className={styles["field"]}>
                    {t("dashboard.search")}
                    <input
                        className={styles["input"]}
                        type="search"
                        value={query}
                        onChange={(event) => { setQuery(event.target.value); setPage(1); }}
                        placeholder={t("dashboard.bucketSearchPlaceholder")}
                    />
                </label>
                <label className={styles["field"]}>
                    {t("dashboard.sortBy")}
                    <select
                        className={styles["input"]}
                        value={sort}
                        onChange={(event) => { setSort(event.target.value); setPage(1); }}
                    >
                        {BUCKET_SORT_OPTIONS.map((option) => (
                            <option key={option.id} value={option.id}>{t(option.labelKey)}</option>
                        ))}
                    </select>
                </label>
                <label className={styles["field"]}>
                    {t("dashboard.filterBy")}
                    <select
                        className={styles["input"]}
                        value={filter}
                        onChange={(event) => { setFilter(event.target.value); setPage(1); }}
                    >
                        {BUCKET_FILTER_OPTIONS.map((option) => (
                            <option key={option.id} value={option.id}>{t(option.labelKey)}</option>
                        ))}
                    </select>
                </label>
                <button
                    type="button"
                    className={`${styles["btn"]} ${styles["ghost"]}`}
                    onClick={() => setReverse((previous) => !previous)}
                >
                    {reverse ? t("dashboard.reverseOrder") : t("dashboard.normalOrder")}
                </button>
            </div>
            <p className={styles["hint"]}>
                {t("dashboard.accountsSummary", { visible: visibleEntries.length, total: entries.length, sort: t(BUCKET_SORT_OPTIONS.find((option) => option.id === sort)?.labelKey) })}
                {reverse ? t("dashboard.invertedSuffix") : ""}
            </p>

            <div className={styles["accountScroller"]}>
                {visibleEntries.length === 0 && (
                    <div className={styles["empty"]}>
                        {entries.length === 0
                            ? t("dashboard.noPoolAccounts")
                            : t("dashboard.noAccountsMatch")}
                    </div>
                )}
                {pageEntries.map((entry) => {
                    const secret = revealed[entry.key] || {};
                    const shown = visible[entry.key] || {};
                    return (
                        <article className={styles["accountCard"]} key={entry.key}>
                            <div className={styles["accountCardHead"]}>
                                <span className={styles["itemName"]}>{entry.name}</span>
                                <span className={styles["itemMeta"]}>{entry.bucket} · {entry.status}</span>
                            </div>
                            <div className={styles["itemBody"]}>
                                <p className={styles["hint"]}>
                                    {t("dashboard.bucketUsageLine", { used: gb(entry.usedBytes), reserved: gb(entry.reservedBytes), capacity: gb(entry.capacityBytes), objects: entry.objects, status: entry.credentialStatus })}
                                </p>
                                {entry.linked?.error && (
                                    <p className={styles["error"]}>{entry.linked.error}</p>
                                )}
                                {!secret.accessKeyId && (
                                    <div className={styles["revealBox"]}>
                                        <label className={styles["field"]}>
                                            {t("dashboard.confirmStoragePassword")}
                                            <input
                                                className={styles["input"]}
                                                type="password"
                                                value={confirm[entry.key] || ""}
                                                onChange={(event) => setConfirm((previous) => ({
                                                    ...previous,
                                                    [entry.key]: event.target.value
                                                }))}
                                                autoComplete="current-password"
                                            />
                                        </label>
                                        <button
                                            type="button"
                                            className={styles["btn"]}
                                            onClick={() => handleReveal(entry)}
                                            disabled={busy || !confirm[entry.key]?.trim()}
                                        >
                                            Ver secretos
                                        </button>
                                    </div>
                                )}
                                {secret.accessKeyId && (
                                    <div className={styles["secretGrid"]}>
                                        <SecretField
                                            label="Email"
                                            value={secret.email}
                                            visible={Boolean(shown.email)}
                                            onToggle={() => toggleVisible(entry.key, "email")}
                                        />
                                        <SecretField
                                            label="Password"
                                            value={secret.password}
                                            visible={Boolean(shown.password)}
                                            onToggle={() => toggleVisible(entry.key, "password")}
                                        />
                                        <SecretField
                                            label="Access Key ID"
                                            value={secret.accessKeyId}
                                            visible={Boolean(shown.accessKeyId)}
                                            onToggle={() => toggleVisible(entry.key, "accessKeyId")}
                                        />
                                        <SecretField
                                            label="Secret Access Key"
                                            value={secret.secretAccessKey}
                                            visible={Boolean(shown.secretAccessKey)}
                                            onToggle={() => toggleVisible(entry.key, "secretAccessKey")}
                                        />
                                    </div>
                                )}
                                <button
                                    type="button"
                                    className={`${styles["btn"]} ${styles["ghost"]}`}
                                    onClick={refresh}
                                    disabled={busy}
                                >
                                    Actualizar estado
                                </button>
                            </div>
                        </article>
                    );
                })}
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
                <span className={styles["pageLabel"]}>{t("dashboard.pageOf", { current: currentPage, total: pageCount })}</span>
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
