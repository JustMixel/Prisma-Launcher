import { useEffect, useRef, useState } from "react";
import {
    markReturnToConnection,
    parseConnectionString,
    probeServer,
    OFFICIAL_SERVER
} from "../utils/serverConnection.js";
import { useLanguage } from "../hooks/useLanguage.js";
import { useServerConnection } from "../hooks/useServerConnection.js";
import styles from "./ConnectionSettings.module.css";

// Pestaña «Conexión» (small_notes §3): registro de reinos con sonda real
// de disponibilidad contra GET /api/server/info de cada instancia. Al
// conectar, el reino activo persiste y la app recarga contra su API.
export default function ConnectionSettings() {
    const { t } = useLanguage();
    const { servers, activeServer, addServer, deleteServer, connectTo } = useServerConnection();
    const [draft, setDraft] = useState("");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [statuses, setStatuses] = useState({});
    const connectingRef = useRef(false);
    const reloadTimerRef = useRef(null);

    async function probeAll(list) {
        const results = await Promise.all(list.map(async (server) => {
            const result = await probeServer(server.baseUrl);
            return [server.baseUrl, result];
        }));
        setStatuses(Object.fromEntries(results));
        // Los metadatos oficiales del servidor actualizan la lista guardada.
        for (const [baseUrl, result] of results) {
            if (result.online && result.info) {
                addServer({
                    id: result.info.id || baseUrl,
                    name: result.info.name,
                    subtitle: result.info.subtitle,
                    baseUrl,
                    protocolVersion: result.info.protocolVersion
                });
            }
        }
    }

    useEffect(() => {
        probeAll(servers);
        // Sólo al montar: las sondas posteriores corren tras guardar/conectar.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => () => {
        if (reloadTimerRef.current) {
            clearTimeout(reloadTimerRef.current);
        }
    }, []);

    async function resolveDraft() {
        const baseUrl = parseConnectionString(draft);
        if (!baseUrl) {
            setError(t("conn.invalid"));
            setNotice("");
            return null;
        }
        setError("");
        const result = await probeServer(baseUrl);
        const candidateId = result.info?.id || baseUrl;
        // Un slug ya usado (sobre todo prisma-main) no se acepta: un reino
        // externo no puede hacerse pasar por otro.
        if (servers.some((server) => server.id === candidateId && server.baseUrl !== baseUrl)) {
            setError(t("conn.slugTaken"));
            setNotice("");
            return null;
        }
        const server = {
            id: candidateId,
            name: result.info?.name || baseUrl,
            subtitle: result.info?.subtitle || "",
            baseUrl,
            official: baseUrl === OFFICIAL_SERVER.baseUrl,
            protocolVersion: result.info?.protocolVersion || 0
        };
        addServer(server);
        setStatuses((previous) => ({ ...previous, [baseUrl]: result }));
        return { server, result };
    }

    async function handleSave() {
        const resolved = await resolveDraft();
        if (!resolved) return;
        setNotice(t("conn.notice"));
        setDraft("");
    }

    async function handleConnect(server) {
        // Clics rápidos entre servidores: una sola conexión en curso; el
        // resto se ignora hasta que la recarga vuelve a Conexión.
        if (connectingRef.current) {
            return;
        }
        connectingRef.current = true;
        markReturnToConnection();
        const active = connectTo(server);
        setNotice(t("conn.connected"));
        setError("");
        if (active) {
            reloadTimerRef.current = setTimeout(() => window.location.reload(), 900);
        } else {
            connectingRef.current = false;
        }
    }

    async function handleConnectDraft() {
        const resolved = await resolveDraft();
        if (!resolved) return;
        await handleConnect(resolved.server);
    }

    function handleItemClick(server, status) {
        if (connectingRef.current || activeServer.baseUrl === server.baseUrl) {
            return;
        }
        if (status && !status.online) {
            setError(t("conn.offline"));
            setNotice("");
            return;
        }
        if (status && !status.compatible) {
            setError(t("conn.incompatible"));
            setNotice("");
            return;
        }
        handleConnect(server);
    }

    function handleRemove(server) {
        if (server.official || connectingRef.current) return;
        deleteServer(server.id);
        if (activeServer.baseUrl === server.baseUrl) {
            connectingRef.current = true;
            markReturnToConnection();
            connectTo(OFFICIAL_SERVER);
            reloadTimerRef.current = setTimeout(() => window.location.reload(), 300);
        }
    }

    return (
        <div className={styles.settings}>
            <section className={styles.block}>
                <h3 className={styles.blockTitle}>{t("conn.title")}</h3>

                <div className={styles.row}>
                    <input
                        className={styles.input}
                        type="text"
                        value={draft}
                        placeholder={t("conn.placeholder")}
                        aria-label={t("conn.title")}
                        spellCheck={false}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                handleConnectDraft();
                            }
                        }}
                    />
                    <button type="button" className={styles.button} onClick={handleSave}>
                        {t("conn.save")}
                    </button>
                    <button type="button" className={styles.button} onClick={handleConnectDraft}>
                        {t("conn.connect")}
                    </button>
                </div>

                {error && <p className={styles.error} role="alert">{error}</p>}
                {notice && <p className={styles.notice} role="status">{notice}</p>}

                <ul className={styles.list}>
                    {servers.map((server) => {
                        const status = statuses[server.baseUrl];
                        const isActive = activeServer.baseUrl === server.baseUrl;
                        const stateClass = !status
                            ? styles.checking
                            : status.online && status.compatible
                                ? styles.online
                                : styles.offline;
                        const borderClass = !status
                            ? styles.itemChecking
                            : status.online && status.compatible
                                ? styles.itemOnline
                                : styles.itemOffline;
                        return (
                            <li
                                key={server.baseUrl}
                                className={`${styles.item} ${borderClass}${isActive ? ` ${styles.itemActive}` : ` ${styles.itemClickable}`}`}
                                onClick={() => handleItemClick(server, status)}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter" || event.key === " ") {
                                        event.preventDefault();
                                        handleItemClick(server, status);
                                    }
                                }}
                                role={isActive ? undefined : "button"}
                                tabIndex={isActive ? -1 : 0}
                                title={isActive ? undefined : t("conn.connect")}
                            >
                                <span className={`${styles.dot} ${stateClass}`} aria-hidden="true" />
                                <span className={styles.meta}>
                                    <strong>{status?.info?.name || server.name}</strong>
                                    <small>{status?.info?.subtitle || server.subtitle}</small>
                                    {!server.official && <small className={styles.url}>{server.baseUrl}</small>}
                                </span>
                                <span className={styles.state}>
                                    {!status
                                        ? t("conn.checking")
                                        : status.online
                                            ? status.compatible
                                                ? t("conn.online")
                                                : t("conn.incompatible")
                                            : t("conn.offline")}
                                </span>
                                {!server.official && (
                                    <button
                                        type="button"
                                        className={styles.smallButtonDanger}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            handleRemove(server);
                                        }}
                                    >
                                        {t("conn.remove")}
                                    </button>
                                )}
                            </li>
                        );
                    })}
                </ul>
            </section>
        </div>
    );
}
