import { useState } from "react";
import { LANGUAGES, translate } from "../utils/i18n.js";
import { readSetting, writeSetting, SETTINGS_KEYS } from "../utils/settings.js";
import { LANGUAGE_CHANGED_EVENT, useLanguage } from "../hooks/useLanguage.js";
import styles from "./LanguageSettings.module.css";

// Selector de idioma de la interfaz: guarda la preferencia y avisa al resto
// de la app en vivo (sin reiniciar).
export default function LanguageSettings() {
    const { language, t } = useLanguage();
    const [saved, setSaved] = useState(false);

    function selectLanguage(value) {
        writeSetting(SETTINGS_KEYS.language, value);
        window.dispatchEvent(new Event(LANGUAGE_CHANGED_EVENT));
        setSaved(true);
    }

    return (
        <div className={styles.settings}>
            <section className={styles.block}>
                <h3 className={styles.blockTitle}>{t("lang.title")}</h3>
                <div className={styles.options} role="radiogroup" aria-label={t("lang.title")}>
                    {LANGUAGES.map((entry) => (
                        <label key={entry.value} className={styles.option}>
                            <input
                                type="radio"
                                name="interface-language"
                                value={entry.value}
                                checked={language === entry.value}
                                onChange={() => selectLanguage(entry.value)}
                            />
                            <span className={styles.optionText}>
                                <strong>{entry.label}</strong>
                                <small>{translate(entry.value, "lang.sample")}</small>
                            </span>
                        </label>
                    ))}
                </div>
                {saved && <p className={styles.notice} role="status">{t("lang.saved")}</p>}
                <p className={styles.hint}>
                    {t("lang.sample")} ({readSetting(SETTINGS_KEYS.language) || "es"})
                </p>
            </section>
        </div>
    );
}
