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
import styles from "./FontSettings.module.css";

const FONT_FILTERS = [
    { label: "Fuentes (*.ttf, *.otf, *.woff, *.woff2)", extensions: ["ttf", "otf", "woff", "woff2"] },
    { label: "Todos los archivos (*.*)", extensions: [] }
];

const WINDOWS_FONTS_DIR = "C:\\Windows\\Fonts";

function FontSettings({ settings, onSettingChange })
{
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
            setNotice(`Fuente aplicada: ${family}`);
        } catch (fontError) {
            setError(String(fontError?.message || fontError) || "No se pudo cargar la fuente.");
        }
        setBusy(false);
    }

    function clearFont()
    {
        document.documentElement.style.removeProperty("--font-ui");
        onSettingChange(SETTINGS_KEYS.uiFont, "");
        setNotice("Se restauró la fuente predeterminada.");
    }

    return (
        <div className={styles["fonts"]}>
            <div className={styles["current"]}>
                <div>
                    <span className={styles["label"]}>Fuente de la interfaz</span>
                    <strong className={styles["family"]}>
                        {current ? current.family : "Bahnschrift (predeterminada)"}
                    </strong>
                    {current && <p className={styles["path"]} title={current.path}>{current.path}</p>}
                </div>
                <div className={styles["actions"]}>
                    <button className={styles["btn"]} type="button" onClick={() => setDialogOpen(true)} disabled={busy}>
                        {busy ? "Cargando…" : "Importar fuente"}
                    </button>
                    {current && (
                        <button className={styles["btn-ghost"]} type="button" onClick={clearFont}>
                            Usar predeterminada
                        </button>
                    )}
                </div>
            </div>

            <div className={styles["preview"]} style={{ fontFamily: current ? buildFontStack(current.family) : undefined }}>
                Prisma Launcher — La rápida zorra salta sobre el perro perezoso. 0123456789
            </div>

            <div className={styles["installed"]}>
                <span className={styles["label"]}>Fuentes instaladas en Windows</span>
                {loadingInstalled ? (
                    <p className={styles["hint"]}>Leyendo las fuentes del sistema…</p>
                ) : installed.length === 0 ? (
                    <p className={styles["hint"]}>No se pudieron listar las fuentes instaladas. Puedes importar un archivo.</p>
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
                                        {active && <span className={styles["badge"]}>En uso</span>}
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
                    title="Importar fuente"
                    filters={FONT_FILTERS}
                    validateSelection={async (path) => (isFontFile(path) ? null : "Elige un archivo de fuente válido.")}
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
