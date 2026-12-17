import { useEffect, useState } from "react";
import { DURATION_PRESETS, presetToUntil } from "../utils/moderation.js";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./Moderation.module.css";

// Selección unificada de duración para todas las sanciones temporales.
// value: undefined = sin elegir · null = permanente · string = fecha ISO.
export default function DurationPicker({ label, value, onChange, compact = false }) {
    const { t } = useLanguage();
    const labelText = label ?? t("duration.label");
    const [customText, setCustomText] = useState("");

    useEffect(() => {
        if (!value) {
            setCustomText("");
            return;
        }
        const date = new Date(Date.parse(value) - new Date(value).getTimezoneOffset() * 60000);
        setCustomText(Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 16));
    }, [value]);

    function selectPreset(preset) {
        onChange(presetToUntil(preset));
    }

    function selectCustom(text) {
        setCustomText(text);
        if (!text) {
            onChange(undefined);
            return;
        }
        const time = Date.parse(text);
        onChange(Number.isFinite(time) ? new Date(time).toISOString() : undefined);
    }

    const presetActive = (preset) => {
        if (preset.days == null) {
            return value === null;
        }
        if (!value) {
            return false;
        }
        const approx = presetToUntil(preset, Date.now());
        return Math.abs(Date.parse(approx) - Date.parse(value)) < 60000;
    };

    return (
        <div className={styles.duration}>
            {labelText && <span className={styles.durationLabel}>{labelText}</span>}
            <div className={styles.durationPresets} role="group" aria-label={labelText}>
                {DURATION_PRESETS.map((preset) => (
                    <button
                        key={preset.key}
                        type="button"
                        className={`${styles.presetButton} ${presetActive(preset) ? styles["presetButton-active"] : ""}`}
                        aria-pressed={presetActive(preset)}
                        onClick={() => selectPreset(preset)}
                    >
                        {t(`duration.${preset.key}`)}
                    </button>
                ))}
                {!compact && (
                    <input
                        className={styles.durationInput}
                        type="datetime-local"
                        aria-label={t("duration.custom")}
                        value={customText}
                        onChange={(event) => selectCustom(event.target.value)}
                    />
                )}
            </div>
        </div>
    );
}
