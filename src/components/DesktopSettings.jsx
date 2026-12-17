import { SETTINGS_KEYS } from "../utils/settings.js";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./DesktopSettings.module.css";

const ICON_MIN = 40;
const ICON_MAX = 120;

function DesktopSettings({ settings, onSettingChange })
{
    const { t } = useLanguage();
    function updateSize(key, value)
    {
        const number = Math.min(ICON_MAX, Math.max(ICON_MIN, Number(value) || ICON_MIN));
        onSettingChange(key, number);
    }

    return (
        <div className={styles["desktop"]}>
            <section className={styles["section"]}>
                <h3>{t("desktopSettings.iconSize")}</h3>

                <label className={styles["slider"]}>
                    <span className={styles["slider-head"]}>
                        <span>{t("desktopSettings.exeAndModIcons")}</span>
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
                        <span>{t("desktopSettings.folderIcons")}</span>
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
                <p className={styles["hint"]}>{t("desktopSettings.previewLive")}</p>
            </section>

            <section className={styles["section"]}>
                <h3>{t("desktopSettings.hoverEffects")}</h3>
                <p className={styles["hint"]}>
                    {t("desktopSettings.hoverEffectsHint")}
                </p>

                <label className={styles["switch-row"]}>
                    <span>
                        {t("desktopSettings.hoverImage")}
                        <small>{t("desktopSettings.hoverImageHint")}</small>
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
                        {t("desktopSettings.hoverMusic")}
                        <small>{t("desktopSettings.hoverMusicHint")}</small>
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
