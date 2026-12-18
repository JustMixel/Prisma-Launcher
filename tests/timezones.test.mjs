import { readFileSync } from "node:fs";
import {
    offsetLabel,
    WORLD_TIMEZONES,
    zoneCity,
    zoneCountryNames,
    zoneOffsetMinutes,
    zonedTimeToInstant
} from "../src/utils/timezones.js";

// §11 de small_notes: conversión real entre zonas IANA (DST y offsets raros
// incluidos), panel mundial sincronizado con el formulario y backend que
// guarda instante + zona de referencia.

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) {
            console.log(`   ${detail}`);
        }
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

record("el catálogo mundial sale de IANA y trae países",
    WORLD_TIMEZONES.length > 300
    && WORLD_TIMEZONES.includes("America/Santo_Domingo")
    && zoneCountryNames("America/Santo_Domingo", "es")[0]?.includes("Dominicana")
    && zoneCity("America/Santo_Domingo") === "Santo Domingo");

record("hora de pared -> instante con el offset real de la zona",
    zonedTimeToInstant("2026-12-18T19:00", "America/Santo_Domingo").instant === Date.UTC(2026, 11, 18, 23, 0)
    && zonedTimeToInstant("2026-12-18T19:00", "America/Santo_Domingo").reason === null);

record("detecta horas inexistentes y ambiguas por DST",
    zonedTimeToInstant("2026-03-08T02:30", "America/New_York").reason === "nonexistent"
    && zonedTimeToInstant("2026-11-01T01:30", "America/New_York").reason === "ambiguous"
    && zonedTimeToInstant("2026-11-01T01:30", "America/New_York").alternatives.length === 2);

record("los offsets respetan DST y medias/45 minutos",
    zoneOffsetMinutes("America/New_York", Date.UTC(2026, 0, 15)) === -300
    && zoneOffsetMinutes("America/New_York", Date.UTC(2026, 6, 15)) === -240
    && zoneOffsetMinutes("Asia/Kathmandu", Date.UTC(2026, 0, 15)) === 345
    && offsetLabel(345) === "UTC+05:45"
    && offsetLabel(-240) === "UTC−04:00");

record("el formulario comparte un solo instante con el panel y guarda la zona",
    source("../src/components/Creator.jsx").includes("zonedTimeToInstant(form.releaseDate, form.releaseTimezone)")
    && source("../src/components/Creator.jsx").includes("releaseTimezone: scheduled ? form.releaseTimezone : null")
    && source("../src/components/WorldTimesPanel.jsx").includes("zonedTimeToInstant(value.local, value.zone)")
    && source("../src/components/WorldTimesPanel.jsx").includes("onChange({ ...value, local:")
    && source("../src/components/TimezonePicker.jsx").includes("zoneCountryNames(zone, language)"));

record("el backend guarda el instante normalizado y la zona de referencia",
    source("../server/db/mysql/migrations/025_project_release_timezone.sql").includes("release_timezone VARCHAR(64) NULL")
    && source("../server/Routes/mysqlProjectsRoutes.js").includes("releaseTimezone: row.release_timezone || null")
    && source("../server/Routes/mysqlProjectsRoutes.js").includes("releaseTimezone: 'release_timezone'"));

if (failed) {
    process.exit(1);
}
console.log("timezones ok");
