import { useMemo, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import TimezonePicker from "./TimezonePicker.jsx";
import { buildZoneEntries, localDateLabel, localTimeLabel, offsetLabel, zonedTimeToInstant } from "../utils/timezones.js";
import styles from "./WorldTimesPanel.module.css";

// Panel de horarios mundiales de un lanzamiento (§11 small_notes): consulta,
// búsqueda y edición en tiempo real sobre el MISMO estado del formulario
// (`{ local, zone }`), así el panel y la vista principal nunca divergen.
export default function WorldTimesPanel({ value, onChange, onClose }) {
    const { t, language } = useLanguage();
    const [query, setQuery] = useState("");
    const resolution = zonedTimeToInstant(value.local, value.zone);
    const instant = resolution.instant;

    // Se recalcula sólo cuando cambia el instante (no en cada tecla de búsqueda).
    const entries = useMemo(
        () => (instant === null ? [] : buildZoneEntries(instant, language)),
        [instant, language]
    );
    const filtered = useMemo(() => {
        const term = query.trim().toLowerCase();
        if (!term) {
            return entries;
        }
        return entries.filter((entry) => `${entry.zone} ${entry.city} ${entry.country} ${offsetLabel(entry.offset)}`
            .toLowerCase().includes(term));
    }, [entries, query]);

    const date = String(value.local || "").slice(0, 10);
    const time = String(value.local || "").slice(11, 16);
    const updateDate = (nextDate) => onChange({ ...value, local: `${nextDate}T${time || "00:00"}` });
    const updateTime = (nextTime) => onChange({ ...value, local: `${date || new Date().toISOString().slice(0, 10)}T${nextTime}` });

    return (
        <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label={t("timezones.worldTimes")}>
            <div className={styles.panel}>
                <header className={styles.head}>
                    <h3 className={styles.title}>{t("timezones.worldTimes")}</h3>
                    <button type="button" className={styles.close} onClick={onClose} aria-label={t("timezones.close")}>
                        ✕
                    </button>
                </header>

                <div className={styles.editor}>
                    <label className={styles.field}>
                        <span>{t("timezones.date")}</span>
                        <input className={styles.input} type="date" value={date} onChange={(event) => updateDate(event.target.value)} />
                    </label>
                    <label className={styles.field}>
                        <span>{t("timezones.time")}</span>
                        <input className={styles.input} type="time" value={time} onChange={(event) => updateTime(event.target.value)} />
                    </label>
                    <div className={styles.field}>
                        <span>{t("timezones.zone")}</span>
                        <TimezonePicker
                            value={value.zone}
                            instant={instant ?? Date.now()}
                            onChange={(zone) => onChange({ ...value, zone })}
                        />
                    </div>
                </div>

                {resolution.reason === "nonexistent" && <p className={styles.warn}>{t("timezones.nonexistent")}</p>}
                {resolution.reason === "ambiguous" && <p className={styles.warn}>{t("timezones.ambiguous")}</p>}

                <input
                    className={styles.search}
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("timezones.search")}
                />

                <div className={styles.columns}>
                    {filtered.map((entry) => (
                        <article key={entry.zone} className={styles.entry}>
                            <div className={styles.entryHead}>
                                <strong>{entry.country || entry.city}</strong>
                                <span className={styles.offset}>{offsetLabel(entry.offset)}</span>
                            </div>
                            <span className={styles.city}>{entry.city} · {entry.zone}</span>
                            <div className={styles.when}>
                                <span className={styles.time}>{localTimeLabel(entry.parts, language)}</span>
                                <small>{localDateLabel(entry.parts, language)}</small>
                            </div>
                        </article>
                    ))}
                </div>
            </div>
        </div>
    );
}
