import { useMemo, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import { offsetLabel, WORLD_TIMEZONES, zoneCity, zoneCountryNames, zoneLabel, zoneOffsetMinutes } from "../utils/timezones.js";
import styles from "./TimezonePicker.module.css";

// Selector de zona IANA con búsqueda por país, ciudad, región o identificador
// (§11.2 de small_notes). La lista se filtra mientras se escribe y muestra el
// desplazamiento UTC vigente para el instante de referencia.
export default function TimezonePicker({ id, value, instant = Date.now(), onChange }) {
    const { t, language } = useLanguage();
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);

    const results = useMemo(() => {
        const term = query.trim().toLowerCase();
        const pool = term
            ? WORLD_TIMEZONES.filter((zone) => [
                zone,
                zoneCity(zone),
                ...zoneCountryNames(zone, language)
            ].join(" ").toLowerCase().includes(term))
            : WORLD_TIMEZONES;
        return pool.slice(0, 60);
    }, [query, language]);

    function select(zone) {
        onChange?.(zone);
        setQuery("");
        setOpen(false);
    }

    return (
        <div className={styles.picker}>
            <input
                id={id}
                className={styles.input}
                type="text"
                value={open ? query : zoneLabel(value || "UTC", language)}
                placeholder={t("timezones.search")}
                spellCheck={false}
                onFocus={() => { setOpen(true); setQuery(""); }}
                onChange={(event) => setQuery(event.target.value)}
                onBlur={() => setTimeout(() => setOpen(false), 150)}
                onKeyDown={(event) => {
                    if (event.key === "Enter" && open && results.length) {
                        event.preventDefault();
                        select(results[0]);
                    }
                }}
            />
            {open && (
                <ul className={styles.list} role="listbox" aria-label={t("timezones.search")}>
                    {results.map((zone) => (
                        <li key={zone}>
                            <button
                                type="button"
                                className={styles.option}
                                role="option"
                                aria-selected={zone === value}
                                onMouseDown={(event) => { event.preventDefault(); select(zone); }}
                            >
                                <span className={styles.optionName}>{zoneLabel(zone, language)}</span>
                                <span className={styles.optionMeta}>
                                    {zone} · {offsetLabel(zoneOffsetMinutes(zone, instant))}
                                </span>
                            </button>
                        </li>
                    ))}
                    {results.length === 0 && <li className={styles.empty}>{t("timezones.noResults")}</li>}
                </ul>
            )}
        </div>
    );
}
