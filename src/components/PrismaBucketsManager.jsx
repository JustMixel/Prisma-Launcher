import { useCallback, useEffect, useState } from "react";
import {
    provisionStatus,
    revealProvisionSecrets,
    revealStorageCredentials,
    storageAccounts
} from "../utils/fileserver/storageManager.js";
import { gb, mergeEntries, PAGE_SIZE } from "../utils/fileserver/storageEntries.js";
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

export default function PrismaBucketsManager() {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [entries, setEntries] = useState([]);
    const [page, setPage] = useState(1);
    const [confirm, setConfirm] = useState({});
    const [revealed, setRevealed] = useState({});
    const [visible, setVisible] = useState({});

    const load = useCallback(async () => {
        const [status, accountData] = await Promise.all([
            provisionStatus(),
            storageAccounts()
        ]);
        const nextEntries = mergeEntries(accountData.accounts || [], status.items || []);
        setEntries(nextEntries);
        setPage((previous) => Math.min(previous, Math.max(1, Math.ceil(nextEntries.length / PAGE_SIZE))));
    }, []);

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
        if (busy || !entry.itemId || !confirm[entry.key]?.trim()) return;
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

    const pageCount = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);
    const pageEntries = entries.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

    return (
        <div className={styles["section"]}>
            <h3 className={styles["sectionTitle"]}>Buckets · cuentas del pool</h3>
            <p className={styles["hint"]}>
                Cada bucket es privado y tiene 5 GB exactos. El inventario real manda sobre el contador interno.
                Las credenciales se descifran en el Worker y viven sólo en esta vista mientras esté abierta.
            </p>

            {error && <p className={styles["error"]}>{error}</p>}

            <div className={styles["accountScroller"]}>
                {entries.length === 0 && (
                    <div className={styles["empty"]}>Todavía no hay cuentas en el pool.</div>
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
                                    {gb(entry.usedBytes)} GB usados · {gb(entry.reservedBytes)} GB reservados ·
                                    {" "}{gb(entry.capacityBytes)} GB de capacidad · {entry.objects} objetos ·
                                    {" "}credenciales {entry.credentialStatus}
                                </p>
                                {entry.linked?.error && (
                                    <p className={styles["error"]}>{entry.linked.error}</p>
                                )}
                                {!secret.accessKeyId && (
                                    <div className={styles["revealBox"]}>
                                        <label className={styles["field"]}>
                                            Confirmar contraseña del storage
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
