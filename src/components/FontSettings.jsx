import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import CustomFileDialog from "./CustomFileDialog.jsx";
import { SETTINGS_KEYS } from "../utils/settings.js";
import {
    buildFontStack,
    fontFamilyFromPath,
    isFontFile,
    parseStoredFont,
    serializeFont
} from "../utils/fonts.js";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./FontSettings.module.css";

const WINDOWS_FONTS_DIR = "C:\\Windows\\Fonts";

function FontSettings({ settings, onSettingChange })
{
    const { t } = useLanguage();
    // Los filtros se traducen en render: no pueden vivir en el scope del módulo.
    const fontFilters = [
        { label: t("fonts.fontsFilter"), extensions: ["ttf", "otf", "woff", "woff2"] },
        { label: t("dlcPublish.allFilesFilter"), extensions: [] }
    ];
    const current = parseStoredFont(settings.uiFont);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [installed, setInstalled] = useState([]);
    const [loadingInstalled, setLoadingInstalled] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    useEffect(() => {
        let cancelled = false;

        async function loadInstalled()
        {
            try {
                const entries = await invoke("list_directory", { path: WINDOWS_FONTS_DIR });
                if (cancelled) {
                    return;
                }
                const fonts = (Array.isArray(entries) ? entries : [])
                    .filter((entry) => !entry.is_dir && isFontFile(entry.name))
                    .map((entry) => ({
                        path: entry.path,
                        name: entry.name,
                        family: fontFamilyFromPath(entry.name)
                    }));
                setInstalled(fonts);
            } catch {
                if (!cancelled) {
                    setInstalled([]);
                }
            } finally {
                if (!cancelled) {
                    setLoadingInstalled(false);
                }
            }
        }

        loadInstalled();
        return () => { cancelled = true; };
    }, []);

    async function applyFont(path)
    {
        if (!path || busy) {
            return;
        }
        setBusy(true);
        setError("");
        setNotice("");
        try {
            const family = fontFamilyFromPath(path);
            const dataUrl = await invoke("read_file_as_data_url", { path });
            const face = new FontFace(family, `url(${dataUrl})`);
            await face.load();
            document.fonts.add(face);
            document.documentElement.style.setProperty("--font-ui", buildFontStack(family));
            onSettingChange(SETTINGS_KEYS.uiFont, serializeFont({ path, family }));
            setNotice(t("fonts.fontApplied", { family }));
        } catch (fontError) {
            setError(String(fontError?.message || fontError) || t("fonts.fontLoadFailed"));
        }
        setBusy(false);
    }

    function clearFont()
    {
        document.documentElement.style.removeProperty("--font-ui");
        onSettingChange(SETTINGS_KEYS.uiFont, "");
        setNotice(t("fonts.fontRestored"));
    }

    return (
        <div className={styles["fonts"]}>
            <div className={styles["current"]}>
                <div>
                    <span className={styles["label"]}>{t("fonts.interfaceFont")}</span>
                    <strong className={styles["family"]}>
                        {current ? current.family : t("fonts.defaultFamily")}
                    </strong>
                    {current && <p className={styles["path"]} title={current.path}>{current.path}</p>}
                </div>
                <div className={styles["actions"]}>
                    <button className={styles["btn"]} type="button" onClick={() => setDialogOpen(true)} disabled={busy}>
                        {busy ? t("fonts.fontLoading") : t("fonts.importFont")}
                    </button>
                    {current && (
                        <button className={styles["btn-ghost"]} type="button" onClick={clearFont}>
                            {t("fonts.useDefaultFont")}
                        </button>
                    )}
                </div>
            </div>

            <div className={styles["preview"]} style={{ fontFamily: current ? buildFontStack(current.family) : undefined }}>
                {t("fonts.fontPreview")}
            </div>

            <div className={styles["installed"]}>
                <span className={styles["label"]}>{t("fonts.windowsFonts")}</span>
                {loadingInstalled ? (
                    <p className={styles["hint"]}>{t("fonts.readingSystemFonts")}</p>
                ) : installed.length === 0 ? (
                    <p className={styles["hint"]}>{t("fonts.fontsListFailed")}</p>
                ) : (
                    <ul className={styles["list"]}>
                        {installed.map((font) => {
                            const active = current?.path === font.path;
                            return (
                                <li key={font.path}>
                                    <button
                                        type="button"
                                        className={`${styles["font-row"]} ${active ? styles["font-row-active"] : ""}`}
                                        onClick={() => applyFont(font.path)}
                                        disabled={busy}
                                        title={font.path}
                                    >
                                        <span className={styles["font-name"]}>{font.name}</span>
                                        {active && <span className={styles["badge"]}>{t("fonts.inUse")}</span>}
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>

            {error && <p className={styles["error"]} role="alert">{error}</p>}
            {notice && <p className={styles["notice"]} role="status">{notice}</p>}

            {dialogOpen && (
                <CustomFileDialog
                    title={t("fonts.fontDialogTitle")}
                    filters={fontFilters}
                    validateSelection={async (path) => (isFontFile(path) ? null : t("fonts.invalidFont"))}
                    onSelect={(path) => {
                        setDialogOpen(false);
                        applyFont(path);
                    }}
                    onCancel={() => setDialogOpen(false)}
                />
            )}
        </div>
    );
}

export default FontSettings;
