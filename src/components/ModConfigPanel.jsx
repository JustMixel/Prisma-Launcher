import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import CustomFileDialog, { IMAGE_FILTERS } from "./CustomFileDialog.jsx";
import ResizeHandles from "./ResizeHandles.jsx";
import useFloatingWindow from "../hooks/useFloatingWindow.js";
import { useModAssets } from "../hooks/useModAssets.js";
import { useLanguage } from "../hooks/useLanguage.js";
import { LOCKED_MOD_ASSET, MOD_ASSET_SLOTS } from "../utils/modAssets.js";
import {
    resetModAssetInStore,
    resetModAssetsInStore,
    setModAssetInStore
} from "../utils/modAssetsStore.js";
import { shrinkImageDataUrl } from "../utils/imageResize.js";
import { fetchModDetail } from "../utils/catalogApi.js";
import { getAvailableUpdate, getUpdateName } from "../utils/update.js";
import styles from "./ModConfigPanel.module.css";

// Lado máximo al que se reduce cualquier asset personalizado antes de guardarlo.
export const MOD_ASSET_MAX_PX = 512;

function UpdateStateLabel({ status, updateName, t })
{
    if (status === "checking") {
        return <strong className={styles["state-pending"]}>{t("modconfig.stateChecking")}</strong>;
    }
    if (status === "available") {
        return <strong className={styles["state-update"]}>{updateName || t("modconfig.stateAvailable")}</strong>;
    }
    if (status === "error") {
        return <strong className={styles["state-error"]}>{t("modconfig.stateError")}</strong>;
    }
    if (status === "current") {
        return <strong className={styles["state-idle"]}>{t("modconfig.stateCurrent")}</strong>;
    }
    return <strong className={styles["state-idle"]}>{t("modconfig.stateIdle")}</strong>;
}

function ModConfigPanel({ mod, update, onClose, onSaved, onDownloadUpdate, onUninstall })
{
    const floating = useFloatingWindow({ initialWidth: 720, initialHeight: 600, minWidth: 520, minHeight: 420, storageKey: "mod-config" });
    const { t } = useLanguage();
    const assets = useModAssets(mod.id);

    const [executablePath, setExecutablePath] = useState(mod.executablePath || "");
    const [executableDialog, setExecutableDialog] = useState(false);
    const [assetDialog, setAssetDialog] = useState("");
    const [saving, setSaving] = useState(false);
    const [confirmingUninstall, setConfirmingUninstall] = useState(false);
    const [uninstalling, setUninstalling] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [updateStatus, setUpdateStatus] = useState(update ? "available" : "idle");
    const [foundUpdate, setFoundUpdate] = useState(update || null);

    useEffect(() => {
        setExecutablePath(mod.executablePath || "");
    }, [mod.executablePath]);

    useEffect(() => {
        if (update) {
            setFoundUpdate(update);
            setUpdateStatus("available");
        }
    }, [update]);

    const dirty = (executablePath || "") !== (mod.executablePath || "");

    async function handleSave()
    {
        if (saving) {
            return;
        }
        setSaving(true);
        setError("");
        setNotice("");
        try {
            const saved = await invoke("save_installed_mod", {
                installedMod: { ...mod, executablePath: executablePath.trim() || null }
            });
            setNotice(t("modconfig.saved"));
            if (onSaved) {
                onSaved(saved);
            }
        } catch (saveError) {
            setError(String(saveError.message || saveError));
        }
        setSaving(false);
    }

    async function handleCheckUpdates()
    {
        setUpdateStatus("checking");
        setError("");
        setNotice("");
        try {
            const detail = await fetchModDetail(mod.id);
            const available = getAvailableUpdate(detail.item?.m_update, mod.version);
            setFoundUpdate(available || null);
            setUpdateStatus(available ? "available" : "current");
        } catch (checkError) {
            setFoundUpdate(null);
            setUpdateStatus("error");
            setError(String(checkError.message || checkError));
        }
    }

    async function handleOpenFolder()
    {
        setError("");
        if (!mod.folder) {
            setError(t("modconfig.folderMissing"));
            return;
        }
        try {
            await openPath(mod.folder);
        } catch (openError) {
            setError(String(openError.message || openError));
        }
    }

    async function handleAssetSelected(path)
    {
        const slot = assetDialog;
        setAssetDialog("");
        if (!path || !slot) {
            return;
        }
        setError("");
        setNotice("");
        try {
            const raw = await invoke("read_file_as_data_url", { path });
            const shrunk = await shrinkImageDataUrl(raw, { max: MOD_ASSET_MAX_PX, quality: 0.82 });
            setModAssetInStore(mod.id, slot, shrunk);
            setNotice(t("modconfig.imageSaved"));
        } catch (assetError) {
            setError(String(assetError.message || assetError));
        }
    }

    function handleResetAsset(slot)
    {
        resetModAssetInStore(mod.id, slot);
        setNotice(t("modconfig.imageReset"));
    }

    function handleResetAll()
    {
        resetModAssetsInStore(mod.id);
        setNotice(t("modconfig.resetAllDone"));
    }

    function handleDownloadUpdate()
    {
        if (foundUpdate && onDownloadUpdate) {
            onDownloadUpdate(foundUpdate);
        }
    }

    async function handleUninstall()
    {
        if (uninstalling || !onUninstall) {
            return;
        }
        setUninstalling(true);
        setError("");
        try {
            await onUninstall();
        } catch (uninstallError) {
            const message = String(uninstallError?.message || uninstallError);
            setError(message.includes("download_in_progress")
                ? t("modconfig.downloadInProgress")
                : message);
            setUninstalling(false);
        }
    }

    return (
        <div
            className={styles["overlay"]}
            onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
        >
            <div
                ref={floating.panelRef}
                className={styles["panel"]}
                role="dialog"
                aria-modal="true"
                aria-label={t("modconfig.title")}
                style={floating.style}
            >
                <ResizeHandles onResizeStart={floating.startResize} />

                <div className={styles["title-bar"]} onPointerDown={floating.startDrag}>
                    <div className={styles["title-left"]}>
                        <span className={styles["title-text"]}>{t("modconfig.title")}</span>
                        <span className={styles["title-sub"]}>{mod.name}</span>
                    </div>
                    <button className={styles["close-btn"]} type="button" onClick={onClose} aria-label={t("common.close")}>✕</button>
                </div>

                <div className={styles["body"]}>
                    <section className={styles["section"]}>
                        <h3>{t("modconfig.installation")}</h3>

                        <div className={styles["field"]}>
                            <span className={styles["field-label"]}>{t("modconfig.installPath")}</span>
                            <div className={styles["field-row"]}>
                                <input
                                    className={styles["input"]}
                                    type="text"
                                    value={mod.folder || t("modconfig.noFolder")}
                                    readOnly
                                    data-no-drag
                                />
                                <button
                                    className={styles["btn"]}
                                    type="button"
                                    onClick={handleOpenFolder}
                                    disabled={!mod.folder}
                                >
                                    {t("modconfig.open")}
                                </button>
                            </div>
                        </div>

                        <div className={styles["field"]}>
                            <span className={styles["field-label"]}>{t("modconfig.executable")}</span>
                            <div className={styles["field-row"]}>
                                <input
                                    className={styles["input"]}
                                    type="text"
                                    value={executablePath}
                                    placeholder={t("modconfig.executablePlaceholder")}
                                    onChange={(event) => setExecutablePath(event.target.value)}
                                    data-no-drag
                                />
                                <button
                                    className={styles["btn"]}
                                    type="button"
                                    onClick={() => setExecutableDialog(true)}
                                >
                                    {t("modconfig.explore")}
                                </button>
                            </div>
                        </div>

                        <div className={styles["field"]}>
                            <span className={styles["field-label"]}>{t("modconfig.installedVersion")}</span>
                            <strong className={styles["value"]}>{mod.version || "1.0.0"}</strong>
                        </div>

                        <div className={styles["section-actions"]}>
                            <button
                                className={styles["btn-primary"]}
                                type="button"
                                onClick={handleSave}
                                disabled={!dirty || saving}
                            >
                                {saving ? t("modconfig.saving") : t("modconfig.save")}
                            </button>
                            <button className={styles["btn"]} type="button" onClick={handleCheckUpdates}>
                                {t("modconfig.checkUpdates")}
                            </button>
                        </div>
                    </section>

                    <section className={styles["section"]}>
                        <h3>{t("modconfig.uninstall")}</h3>
                        <p>{t("modconfig.uninstallDesc")}</p>
                        <div className={styles["section-actions"]}>
                            {!confirmingUninstall ? (
                                <button
                                    className={styles["btn-danger"]}
                                    type="button"
                                    onClick={() => setConfirmingUninstall(true)}
                                    disabled={!onUninstall}
                                >
                                    {t("modconfig.uninstall")}
                                </button>
                            ) : (
                                <>
                                    <button
                                        className={styles["btn-danger"]}
                                        type="button"
                                        onClick={handleUninstall}
                                        disabled={uninstalling}
                                    >
                                        {uninstalling ? t("modconfig.uninstalling") : t("modconfig.uninstallConfirm")}
                                    </button>
                                    <button
                                        className={styles["btn"]}
                                        type="button"
                                        onClick={() => setConfirmingUninstall(false)}
                                        disabled={uninstalling}
                                    >
                                        {t("common.cancel")}
                                    </button>
                                </>
                            )}
                        </div>
                    </section>

                    <section className={styles["section"]}>
                        <h3>{t("modconfig.updates")}</h3>
                        <div className={styles["status-row"]}>
                            <span>{t("modconfig.status")}</span>
                            <UpdateStateLabel status={updateStatus} updateName={getUpdateName(foundUpdate)} t={t} />
                        </div>
                        {updateStatus === "available" && foundUpdate && (
                            <div className={styles["status-row"]}>
                                <span>{t("modconfig.newVersion")}</span>
                                <strong>{foundUpdate.version || getUpdateName(foundUpdate)}</strong>
                            </div>
                        )}
                        {updateStatus === "available" && (
                            <div className={styles["section-actions"]}>
                                <button className={styles["btn-primary"]} type="button" onClick={handleDownloadUpdate}>
                                    {t("modconfig.downloadUpdate")}
                                </button>
                            </div>
                        )}
                    </section>

                    <section className={styles["section"]}>
                        <div className={styles["section-head"]}>
                            <h3>{t("modconfig.images")}</h3>
                            <button className={styles["btn-ghost"]} type="button" onClick={handleResetAll}>
                                {t("modconfig.resetAll")}
                            </button>
                        </div>

                        <div className={styles["assets"]}>
                            {MOD_ASSET_SLOTS.map((slot) => {
                                const value = assets[slot.key];
                                return (
                                    <div key={slot.key} className={styles["asset-card"]}>
                                        <div className={styles["asset-preview"]}>
                                            {value ? (
                                                <img src={value} alt={t(`modconfig.slot.${slot.key}`)} />
                                            ) : (
                                                <span className={styles["asset-empty"]}>{t("modconfig.noImage")}</span>
                                            )}
                                        </div>
                                        <div className={styles["asset-info"]}>
                                            <strong>{t(`modconfig.slot.${slot.key}`)}</strong>
                                            <p>{t(`modconfig.slot.${slot.key}.hint`)}</p>
                                        </div>
                                        <div className={styles["asset-actions"]}>
                                            <button
                                                className={styles["btn"]}
                                                type="button"
                                                onClick={() => setAssetDialog(slot.key)}
                                            >
                                                {value ? t("modconfig.change") : t("modconfig.choose")}
                                            </button>
                                            {value && (
                                                <button
                                                    className={styles["btn-ghost"]}
                                                    type="button"
                                                    onClick={() => handleResetAsset(slot.key)}
                                                >
                                                    Restablecer
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}

                            <div className={`${styles["asset-card"]} ${styles["asset-locked"]}`}>
                                <div className={styles["asset-preview"]}>
                                    <span className={styles["asset-lock"]}>🔒</span>
                                </div>
                                <div className={styles["asset-info"]}>
                                    <strong>{t("modconfig.slot.logo")}</strong>
                                    <p>{t("modconfig.slot.logo.reason")}</p>
                                </div>
                                <div className={styles["asset-actions"]}>
                                    <span className={styles["badge-locked"]}>{t("modconfig.blocked")}</span>
                                </div>
                            </div>
                        </div>
                    </section>

                    {error && <p className={styles["error"]} role="alert">{error}</p>}
                    {notice && <p className={styles["notice"]} role="status">{notice}</p>}
                </div>

                {executableDialog && (
                    <CustomFileDialog
                        title={t("modconfig.selectExecutable")}
                        onSelect={(path) => {
                            setExecutablePath(path);
                            setExecutableDialog(false);
                        }}
                        onCancel={() => setExecutableDialog(false)}
                    />
                )}

                {assetDialog && (
                    <CustomFileDialog
                        title={t("modconfig.chooseImage", { slot: (() => { const foundSlot = MOD_ASSET_SLOTS.find((s) => s.key === assetDialog); return foundSlot ? t(`modconfig.slot.${foundSlot.key}`) : t("modconfig.images"); })() })}
                        filters={IMAGE_FILTERS}
                        onSelect={handleAssetSelected}
                        onCancel={() => setAssetDialog("")}
                    />
                )}
            </div>
        </div>
    );
}

export default ModConfigPanel;
