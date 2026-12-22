import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import stelLogo from "../assets/stel3.png";
import ModConfigPanel from "./ModConfigPanel.jsx";
import { useModAssets } from "../hooks/useModAssets.js";
import { getUpdateName } from "../utils/update.js";
import { formatPlaytimeStat } from "../utils/playtime.js";
import { useNotifications } from "../context/NotificationsContext.jsx";
import { useDownloads } from "../context/DownloadsContext.jsx";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./ModPlayView.module.css";

function HomeIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 11 12 4l8 7v9a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" />
        </svg>
    );
}

function ChartIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="3 17 9 11 13 15 21 7" />
            <polyline points="15 7 21 7 21 13" />
        </svg>
    );
}

function TrophyIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 4h8v5a4 4 0 0 1-8 0z" />
            <path d="M8 6H5a3 3 0 0 0 3 3" />
            <path d="M16 6h3a3 3 0 0 1-3 3" />
            <path d="M12 13v4" />
            <path d="M9 21h6" />
            <path d="M10 17h4v4h-4z" />
        </svg>
    );
}

function GearIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path d="M19.14 12.94a7.5 7.5 0 0 0 .06-1.88l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.61-.22l-2.39.96a7.03 7.03 0 0 0-1.62-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.5.42l-.36 2.54c-.58.24-1.12.55-1.62.94l-2.39-.96a.5.5 0 0 0-.61.22L2.67 8.84a.5.5 0 0 0 .12.64l2.03 1.58a7.5 7.5 0 0 0 0 1.88l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.14.24.42.34.61.22l2.39-.96c.5.39 1.04.7 1.62.94l.36 2.54c.04.24.25.42.5.42h3.84c.25 0 .46-.18.5-.42l.36-2.54c.58-.24 1.12-.55 1.62-.94l2.39.96c.19.12.47.02.61-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z" />
        </svg>
    );
}

function DownloadIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3v12" />
            <polyline points="7 11 12 16 17 11" />
            <path d="M4 20h16" />
        </svg>
    );
}

function ModPlayView({ mod, update, updateState, origin, onSwitchServer, onBack, onSaved })
{
    const { t } = useLanguage();
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [launching, setLaunching] = useState(false);
    const [panel, setPanel] = useState(null);
    const [logoFailed, setLogoFailed] = useState(false);
    const { notify } = useNotifications();
    const { startDownloadUpdate, uninstallInstalledMod } = useDownloads();
    const assets = useModAssets(mod.id);

    const creator = mod.publisher || mod.producer || "Desconocido";
    const year = mod.installedAt ? new Date(mod.installedAt).getFullYear() : "";
    const hasUpdate = Boolean(update?.download_url);
    const updateName = getUpdateName(update);
    const viewStyle = assets.background
        ? {
            backgroundImage: `linear-gradient(rgba(8, 8, 16, 0.35), rgba(8, 8, 16, 0.6)), url(${assets.background})`
        }
        : undefined;

    async function handlePlay()
    {
        setError("");
        setNotice("");

        if (mod.executablePath) {
            setLaunching(true);
            try {
                await invoke("launch_mod", { path: mod.executablePath, modId: String(mod.id) });
                setNotice("Ejecutando el mod.");
            } catch (launchError) {
                setError(String(launchError));
            } finally {
                setLaunching(false);
            }
            return;
        }

        if (mod.link) {
            try {
                await openUrl(mod.link);
                setNotice("Abriendo el enlace del mod.");
            } catch (openError) {
                setError(String(openError));
            }
            return;
        }

        setError("Este mod no tiene un ejecutable registrado.");
    }

    // Actualización real (§2): el parche baja por el camino verificado
    // de descargas y Rust lo aplica sobre la carpeta instalada; la
    // versión guardada sólo cambia si todo el proceso completa.
    function startModUpdate(nextUpdate)
    {
        if (!nextUpdate?.download_url) {
            return false;
        }
        const started = startDownloadUpdate(mod, nextUpdate);
        if (started) {
            notify({
                type: "info",
                category: "updates",
                eventId: "update_started",
                title: t("modPlay.updateStarted"),
                description: `${mod.name} · v${nextUpdate.version}`
            });
        } else {
            notify({
                type: "error",
                category: "updates",
                title: t("modPlay.updateFailed"),
                description: mod.name
            });
        }
        return started;
    }

    function handleUpdate()
    {
        if (hasUpdate && startModUpdate(update)) {
            setNotice(`Actualizando a ${update.version} (solo archivos de la update).`);
        }
    }

    return (
        <div className={styles["play-view"]} style={viewStyle}>
            <div className={styles["center"]}>
                {logoFailed ? (
                    <h1 className={styles["logo"]}>{mod.name}</h1>
                ) : (
                    <img
                        className={styles["logo-img"]}
                        src={stelLogo}
                        alt={mod.name}
                        onError={() => setLogoFailed(true)}
                    />
                )}
            </div>

            <div className={styles["actions-wrap"]}>
                {updateState === "update-other-server" && origin && (
                    <div className={styles["origin-notice"]} role="status">
                        <p className={styles["origin-notice-title"]}>{t("lib.updateOtherTitle")}</p>
                        <p>{t("lib.originServer", { name: origin.serverName || origin.baseUrl })}</p>
                        {onSwitchServer && (
                            <button
                                type="button"
                                className={styles["origin-switch-btn"]}
                                onClick={onSwitchServer}
                            >
                                {t("lib.switchServer")}
                            </button>
                        )}
                    </div>
                )}
                <div className={styles["actions"]}>
                    <button
                        className={`${styles["gear-btn"]} ${panel === "config" ? styles["gear-btn-active"] : ""}`}
                        type="button"
                        title={t("modPlay.modConfig")}
                        onClick={() => setPanel(panel === "config" ? null : "config")}
                    >
                        <GearIcon />
                    </button>
                    {hasUpdate && updateState !== "update-other-server" && (
                        <button
                            className={styles["update-btn"]}
                            type="button"
                            title={`Descargar solo los archivos para actualizar a ${updateName}`}
                            onClick={handleUpdate}
                        >
                            {`ACTUALIZAR · ${updateName}`}
                        </button>
                    )}
                    <button
                        className={styles["play-btn"]}
                        type="button"
                        onClick={handlePlay}
                        disabled={launching}
                    >
                        {launching ? "INICIANDO..." : "JUGAR"}
                    </button>
                </div>

                {error && <p className={styles["error"]}>{error}</p>}
                {notice && <p className={styles["notice"]}>{notice}</p>}
            </div>

            <p className={styles["footer"]}>
                {creator}{year ? `, ${year}` : ""}
            </p>

            <aside className={styles["rail"]}>
                <button className={styles["rail-btn"]} type="button" title="Volver a la biblioteca" onClick={onBack}>
                    <HomeIcon />
                </button>
                <button
                    className={`${styles["rail-btn"]} ${panel === "stats" ? styles["rail-btn-active"] : ""}`}
                    type="button"
                    title={t("modPlay.stats")}
                    onClick={() => setPanel(panel === "stats" ? null : "stats")}
                >
                    <ChartIcon />
                </button>
                <button
                    className={`${styles["rail-btn"]} ${panel === "achievements" ? styles["rail-btn-active"] : ""}`}
                    type="button"
                    title="Logros"
                    onClick={() => setPanel(panel === "achievements" ? null : "achievements")}
                >
                    <TrophyIcon />
                </button>
            </aside>

            {panel === "stats" && (
                <div className={styles["panel"]}>
                    <h2>{t("modPlay.stats")}</h2>
                    <div><span>Descargas</span><strong>{mod.downloads ?? 0}</strong></div>
                    <div><span>Rating</span><strong>★ {mod.rating ?? 0}</strong></div>
                    <div><span>Tiempo jugado</span><strong>{formatPlaytimeStat(mod.playSeconds)}</strong></div>
                    <div><span>{t("modPlay.version")}</span><strong>{mod.version || "1.0.0"}</strong></div>
                    <div>
                        <span>Instalado</span>
                        <strong>{mod.installedAt ? new Date(mod.installedAt).toLocaleDateString() : "—"}</strong>
                    </div>
                </div>
            )}

            {panel === "achievements" && (
                <div className={styles["panel"]}>
                    <h2>Logros</h2>
                    <p className={styles["panel-text"]}>{t("modPlay.comingSoon")}</p>
                </div>
            )}

            {panel === "config" && (
                <ModConfigPanel
                    mod={mod}
                    update={update}
                    onClose={() => setPanel(null)}
                    onSaved={onSaved}
                    onDownloadUpdate={(nextUpdate) => {
                        if (startModUpdate(nextUpdate)) {
                            setPanel(null);
                        }
                    }}
                    onUninstall={async () => {
                        await uninstallInstalledMod(mod.id);
                        notify({
                            type: "success",
                            category: "downloads",
                            title: "Mod desinstalado",
                            description: mod.name
                        });
                        setPanel(null);
                        onBack();
                    }}
                />
            )}
        </div>
    );
}

export default ModPlayView;
