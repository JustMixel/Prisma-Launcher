import { SETTINGS_KEYS } from "../utils/settings.js";
import styles from "./DesktopSettings.module.css";

const ICON_MIN = 40;
const ICON_MAX = 120;

function DesktopSettings({ settings, onSettingChange })
{
    function updateSize(key, value)
    {
        const number = Math.min(ICON_MAX, Math.max(ICON_MIN, Number(value) || ICON_MIN));
        onSettingChange(key, number);
    }

    return (
        <div className={styles["desktop"]}>
            <section className={styles["section"]}>
                <h3>Tamaño de iconos</h3>

                <label className={styles["slider"]}>
                    <span className={styles["slider-head"]}>
                        <span>Iconos de ejecutables y mods</span>
                        <strong>{settings.desktopModIconSize}px</strong>
                    </span>
                    <input
                        type="range"
                        min={ICON_MIN}
                        max={ICON_MAX}
                        step={2}
                        value={settings.desktopModIconSize}
                        onChange={(event) => updateSize(SETTINGS_KEYS.desktopModIconSize, event.target.value)}
                    />
                </label>

                <label className={styles["slider"]}>
                    <span className={styles["slider-head"]}>
                        <span>Iconos de carpetas</span>
                        <strong>{settings.desktopFolderIconSize}px</strong>
                    </span>
                    <input
                        type="range"
                        min={ICON_MIN}
                        max={ICON_MAX}
                        step={2}
                        value={settings.desktopFolderIconSize}
                        onChange={(event) => updateSize(SETTINGS_KEYS.desktopFolderIconSize, event.target.value)}
                    />
                </label>

                <div className={styles["preview"]}>
                    <div className={styles["preview-icon"]} style={{ width: settings.desktopModIconSize, height: settings.desktopModIconSize }}>
                        <span>EXE</span>
                    </div>
                    <div className={styles["preview-icon"]} style={{ width: settings.desktopFolderIconSize, height: settings.desktopFolderIconSize }}>
                        <span>DIR</span>
                    </div>
                </div>
                <p className={styles["hint"]}>La previsualización se actualiza en tiempo real.</p>
            </section>

            <section className={styles["section"]}>
                <h3>Efectos audiovisuales de hover</h3>
                <p className={styles["hint"]}>
                    Cada asset de hover tiene dos controles independientes. Desactiva los que no quieras
                    ver ni escuchar al pasar el cursor sobre un mod.
                </p>

                <label className={styles["switch-row"]}>
                    <span>
                        Imagen de hover
                        <small>Muestra la imagen del escritorio asociada al mod.</small>
                    </span>
                    <input
                        type="checkbox"
                        checked={settings.hoverImageEnabled}
                        onChange={(event) => onSettingChange(SETTINGS_KEYS.hoverImageEnabled, event.target.checked)}
                    />
                    <span className={styles["switch"]}></span>
                </label>

                <label className={styles["switch-row"]}>
                    <span>
                        Música de hover
                        <small>Reproduce el audio asociado al mod.</small>
                    </span>
                    <input
                        type="checkbox"
                        checked={settings.hoverMusicEnabled}
                        onChange={(event) => onSettingChange(SETTINGS_KEYS.hoverMusicEnabled, event.target.checked)}
                    />
                    <span className={styles["switch"]}></span>
                </label>
            </section>
        </div>
    );
}

export default DesktopSettings;
