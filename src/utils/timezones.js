import { TIMEZONE_COUNTRIES } from "./timezoneCountries.js";

// Valor "YYYY-MM-DDTHH:mm" en hora local, para el `min` de datetime-local.
export function localDateTimeInput(date = new Date()) {
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 16);
}

// Zonas horarias IANA del sistema (Intl) con metadatos de país derivados de
// la base IANA. Todo se calcula con Intl: reglas reales, DST y desplazamientos
// de media hora o 45 minutos incluidos; nunca se guarda un offset fijo.

export const WORLD_TIMEZONES = (() => {
    try {
        const zones = Intl.supportedValuesOf("timeZone");
        if (Array.isArray(zones) && zones.length) {
            return zones;
        }
    } catch {
        // Entorno sin supportedValuesOf: catálogo de la tabla
    }
    return Object.keys(TIMEZONE_COUNTRIES);
})();

const partsFormatters = new Map();
const regionDisplays = new Map();
const countryNamesCache = new Map();
const timeFormatters = new Map();
const dateFormatters = new Map();

function partsFormatter(zone) {
    let formatter = partsFormatters.get(zone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            hour12: false,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        });
        partsFormatters.set(zone, formatter);
    }
    return formatter;
}

// Componentes de fecha/hora locales de una zona en un instante dado.
export function zoneParts(instant, zone) {
    const values = {};
    for (const part of partsFormatter(zone).formatToParts(new Date(instant))) {
        if (part.type !== "literal") {
            values[part.type] = Number(part.value);
        }
    }
    // Intl puede devolver hour 24 para la medianoche en algunos entornos.
    if (values.hour === 24) {
        values.hour = 0;
    }
    return {
        year: values.year,
        month: values.month,
        day: values.day,
        hour: values.hour,
        minute: values.minute,
        second: values.second
    };
}

// Desfase de la zona respecto de UTC en ese instante, en minutos.
export function zoneOffsetMinutes(zone, instant) {
    const parts = zoneParts(instant, zone);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    return Math.round((asUtc - Math.floor(instant / 1000) * 1000) / 60000);
}

export function offsetLabel(minutes) {
    const sign = minutes < 0 ? "−" : "+";
    const absolute = Math.abs(minutes);
    const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
    const mins = String(absolute % 60).padStart(2, "0");
    return `UTC${sign}${hours}:${mins}`;
}

// Hora de pared de una zona -> instante UTC. Informa si la hora local no
// existe (salto de DST) o es ambigua (repetida al atrasar el reloj).
export function zonedTimeToInstant(local, zone) {
    const match = String(local || "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!match) {
        return { instant: null, reason: "invalid", alternatives: [] };
    }
    const [year, month, day, hour, minute] = match.slice(1).map(Number);
    const utcGuess = Date.UTC(year, month - 1, day, hour, minute);
    if (!Number.isFinite(utcGuess)) {
        return { instant: null, reason: "invalid", alternatives: [] };
    }
    const offsets = new Set();
    for (const deltaHours of [-36, -12, 0, 12, 36]) {
        offsets.add(zoneOffsetMinutes(zone, utcGuess + deltaHours * 3600000));
    }
    const candidates = [];
    for (const offset of offsets) {
        const instant = utcGuess - offset * 60000;
        const parts = zoneParts(instant, zone);
        if (parts.year === year && parts.month === month && parts.day === day
            && parts.hour === hour && parts.minute === minute) {
            candidates.push(instant);
        }
    }
    const unique = [...new Set(candidates)].sort((a, b) => a - b);
    if (unique.length === 0) {
        return { instant: null, reason: "nonexistent", alternatives: [] };
    }
    if (unique.length > 1) {
        return { instant: unique[0], reason: "ambiguous", alternatives: unique };
    }
    return { instant: unique[0], reason: null, alternatives: [] };
}

function cached(map, locale, build) {
    let formatter = map.get(locale);
    if (!formatter) {
        formatter = build(locale);
        map.set(locale, formatter);
    }
    return formatter;
}

// Etiquetas localizadas a partir de componentes ya calculados (sin volver a
// recorrer la zona): se formatea una fecha UTC "falsa" con el locale.
export function localTimeLabel(parts, locale) {
    const formatter = cached(timeFormatters, locale, (value) => new Intl.DateTimeFormat(value, {
        timeZone: "UTC", hour: "2-digit", minute: "2-digit"
    }));
    return formatter.format(new Date(Date.UTC(2000, 0, 1, parts.hour, parts.minute)));
}

export function localDateLabel(parts, locale) {
    const formatter = cached(dateFormatters, locale, (value) => new Intl.DateTimeFormat(value, {
        timeZone: "UTC", day: "2-digit", month: "short", year: "numeric"
    }));
    return formatter.format(new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12)));
}

export function zoneCity(zone) {
    const segments = String(zone || "").split("/");
    const city = segments[segments.length - 1] || zone;
    return city.replace(/_/g, " ");
}

export function zoneCountryNames(zone, locale) {
    const cacheKey = `${locale}|${zone}`;
    if (countryNamesCache.has(cacheKey)) {
        return countryNamesCache.get(cacheKey);
    }
    const codes = TIMEZONE_COUNTRIES[zone] || [];
    let names = [];
    if (codes.length) {
        let display = regionDisplays.get(locale);
        if (!display) {
            try {
                display = new Intl.DisplayNames([locale], { type: "region" });
            } catch {
                display = null;
            }
            regionDisplays.set(locale, display);
        }
        names = codes.map((code) => {
            try {
                return display?.of(code) || code;
            } catch {
                return code;
            }
        });
    }
    countryNamesCache.set(cacheKey, names);
    return names;
}

export function zoneLabel(zone, locale) {
    const country = zoneCountryNames(zone, locale)[0];
    const city = zoneCity(zone);
    return country ? `${country} · ${city}` : city;
}

// Fila del panel mundial: zona, país principal, ciudad, offset y hora local.
// El offset se deriva de las mismas partes ya calculadas (una sola pasada por
// zona) y se memoiza por instante en quien llama.
export function buildZoneEntries(instant, locale) {
    const floored = Math.floor(instant / 1000) * 1000;
    return WORLD_TIMEZONES.map((zone) => {
        const parts = zoneParts(instant, zone);
        const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
        return {
            zone,
            country: zoneCountryNames(zone, locale)[0] || "",
            city: zoneCity(zone),
            offset: Math.round((asUtc - floored) / 60000),
            parts
        };
    }).sort((a, b) => a.offset - b.offset || a.country.localeCompare(b.country, locale) || a.zone.localeCompare(b.zone));
}
