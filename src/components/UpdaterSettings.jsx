import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useLanguage } from "../hooks/useLanguage.js";
import { readSetting, writeSetting, SETTINGS_KEYS } from "../utils/settings.js";
import styles from "./UpdaterSettings.module.css";

function SwitchRow({ label, hint, checked, disabled = false, onChange }) {
    return (
        <label className={styles["switch-row"]}>
            <span>
                {label}
                {hint && <span className={styles["switch-hint"]}>{hint}</span>}
            </span>
            <input
                type="checkbox"
                checked={checked}
                disabled={disabled}
                onChange={(event) => onChange(event.target.checked)}
            />
            <span className={styles["switch"]}></span>
        </label>
    );
}

function readBool(key) {
    return readSetting(key) === "true";
}

// Tab «Actualizaciones»: el launcher es portable (un solo exe, sin
// instalador) y se actualiza reemplazando ese ejecutable por uno nuevo
// verificado contra el manifiesto remoto.
export default function UpdaterSettings() {
    const { t } = useLanguage();
    const [enabled, setEnabled] = useState(() => readBool(SETTINGS_KEYS.updaterEnabled));
    const [autoCheck, setAutoCheck] = useState(() => readBool(SETTINGS_KEYS.updaterAutoCheck));
    const [autoDownload, setAutoDownload] = useState(() => readBool(SETTINGS_KEYS.updaterAutoDownload));
    const [channel, setChannel] = useState(() => readSetting(SETTINGS_KEYS.updaterChannel) || "stable");
    const [manifestUrl, setManifestUrl] = useState(() => readSetting(SETTINGS_KEYS.updaterManifestUrl) || "");
    const [currentVersion, setCurrentVersion] = useState("");
    const [result, setResult] = useState(null);
    const [staged, setStaged] = useState(null);
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [confirmApply, setConfirmApply] = useState(false);

    useEffect(() => {
        let cancelled = false;
        invoke("get_app_version")
            .then((version) => { if (!cancelled) setCurrentVersion(String(version || "")); })
            .catch(() => {});
        invoke("get_staged_update")
            .then((info) => { if (!cancelled) setStaged(info || null); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    function persist(key, value) {
        writeSetting(key, String(value));
    }

    async function runCheck() {
        setBusy("check");
        setError("");
        setNotice("");
        try {
            const info = await invoke("check_for_update", { manifestUrl });
            setResult(info);
            if (info?.stagedVersion) {
                setStaged({ version: info.stagedVersion });
            }
            return info;
        } catch (checkError) {
            setError(t("updater.checkError", { error: String(checkError?.message || checkError) }));
            return null;
        } finally {
            setBusy("");
        }
    }

    async function runDownload(info) {
        setBusy("download");
        setError("");
        setNotice("");
        try {
            const version = await invoke("download_update", {
                url: info.url,
                sha256: info.sha256,
                version: info.latestVersion
            });
            setStaged({ version: String(version) });
            setNotice(t("updater.downloaded", { version }));
        } catch (downloadError) {
            setError(t("updater.downloadError", { error: String(downloadError?.message || downloadError) }));
        } finally {
            setBusy("");
        }
    }

    async function runApply() {
        setBusy("apply");
        setError("");
        try {
            await invoke("apply_staged_update");
        } catch (applyError) {
            setError(t("updater.applyError", { error: String(applyError?.message || applyError) }));
            setBusy("");
        }
    }

    async function runDiscard() {
        setBusy("discard");
        setError("");
        try {
            await invoke("discard_staged_update");
            setStaged(null);
            setConfirmApply(false);
            setNotice(t("updater.discarded"));
        } catch (discardError) {
            setError(t("updater.discardError", { error: String(discardError?.message || discardError) }));
        } finally {
            setBusy("");
        }
    }

    const hasUpdate = Boolean(result?.hasUpdate);
    const stagedVersion = staged?.version || result?.stagedVersion || null;

    return (
        <div className={styles.updater}>
            <section className={styles.block}>
                <h3 className={styles.blockTitle}>{t("updater.general")}</h3>
                <SwitchRow
                    label={t("updater.enable")}
                    hint={t("updater.enableHint")}
                    checked={enabled}
                    onChange={(value) => { setEnabled(value); persist(SETTINGS_KEYS.updaterEnabled, value); }}
                />
                <SwitchRow
                    label={t("updater.autoCheck")}
                    hint={t("updater.autoCheckHint")}
                    checked={autoCheck}
                    disabled={!enabled}
                    onChange={(value) => { setAutoCheck(value); persist(SETTINGS_KEYS.updaterAutoCheck, value); }}
                />
                <SwitchRow
                    label={t("updater.autoDownload")}
                    hint={t("updater.autoDownloadHint")}
                    checked={autoDownload}
                    disabled={!enabled || !autoCheck}
                    onChange={(value) => { setAutoDownload(value); persist(SETTINGS_KEYS.updaterAutoDownload, value); }}
                />
                <div className={styles.row}>
                    <label className={styles.field}>
                        <span className={styles.label}>{t("updater.channel")}</span>
                        <select
                            className={styles.select}
                            value={channel}
                            disabled={!enabled}
                            onChange={(event) => {
                                setChannel(event.target.value);
                                persist(SETTINGS_KEYS.updaterChannel, event.target.value);
                            }}
                        >
                            <option value="stable">{t("updater.stable")}</option>
                            <option value="beta">{t("updater.beta")}</option>
                        </select>
                    </label>
                    <label className={styles.field}>
                        <span className={styles.label}>{t("updater.manifestUrl")}</span>
                        <input
                            className={styles.input}
                            type="url"
                            value={manifestUrl}
                            disabled={!enabled}
                            onChange={(event) => {
                                setManifestUrl(event.target.value);
                                persist(SETTINGS_KEYS.updaterManifestUrl, event.target.value);
                            }}
                            placeholder="https://…/latest.json"
                        />
                    </label>
                </div>
            </section>

            <section className={styles.block}>
                <h3 className={styles.blockTitle}>{t("updater.status")}</h3>
                <p className={styles.statusLine}>
                    {t("updater.currentVersion")} <strong>{currentVersion || "…"}</strong>
                    {result?.latestVersion ? <> · {t("updater.latestVersion")} <strong>{result.latestVersion}</strong></> : null}
                    {stagedVersion ? <> · {t("updater.stagedVersion")} <strong>{stagedVersion}</strong></> : null}
                </p>
                {result?.notes && <p className={styles.hint}>{result.notes}</p>}
                {error && <p className={styles.error} role="alert">{error}</p>}
                {notice && <p className={styles.notice} role="status">{notice}</p>}

                <div className={styles.actions}>
                    <button
                        type="button"
                        className={styles.secondaryButton}
                        disabled={!enabled || busy !== ""}
                        onClick={runCheck}
                    >
                        {busy === "check" ? t("updater.checking") : t("updater.checkNow")}
                    </button>
                    {hasUpdate && !stagedVersion && (
                        <button
                            type="button"
                            className={styles.primaryButton}
                            disabled={busy !== ""}
                            onClick={() => runDownload(result)}
                        >
                            {busy === "download" ? t("updater.downloading") : t("updater.downloadVersion", { version: result.latestVersion })}
                        </button>
                    )}
                    {stagedVersion && !confirmApply && (
                        <button
                            type="button"
                            className={styles.primaryButton}
                            disabled={busy !== ""}
                            onClick={() => setConfirmApply(true)}
                        >
                            {t("updater.applyRestart")}
                        </button>
                    )}
                    {stagedVersion && confirmApply && (
                        <>
                            <span className={styles.confirmText}>{t("updater.applyConfirm", { version: stagedVersion })}</span>
                            <button
                                type="button"
                                className={styles.dangerButton}
                                disabled={busy !== ""}
                                onClick={runApply}
                            >
                                {busy === "apply" ? t("updater.applying") : t("updater.applyYes")}
                            </button>
                            <button
                                type="button"
                                className={styles.secondaryButton}
                                disabled={busy !== ""}
                                onClick={() => setConfirmApply(false)}
                            >
                                {t("updater.no")}
                            </button>
                        </>
                    )}
                    {stagedVersion && (
                        <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={busy !== ""}
                            onClick={runDiscard}
                        >
                            {busy === "discard" ? t("updater.discarding") : t("updater.discard")}
                        </button>
                    )}
                </div>
                {result && !hasUpdate && !stagedVersion && (
                    <p className={styles.hint}>{t("updater.upToDate")}</p>
                )}
            </section>
        </div>
    );
}
