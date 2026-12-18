import { readFileSync } from "node:fs";

// §4.2 de small_notes: «Ignorar actualización» por usuario, mod (con reino
// de origen) y versión; persistente, reversible y sin ocultar versiones nuevas.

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

const migration = source("../server/db/mysql/migrations/021_ignored_mod_updates.sql");
const routes = source("../server/Routes/mysqlPlatformRoutes.js");
const client = source("../src/utils/ignoredUpdates.js");
const library = source("../src/components/Library.jsx");

record("la preferencia se guarda por usuario, mod y versión ignorada",
    migration.includes("UNIQUE KEY uq_ignored_mod_update (server_id, user_id, mod_key, mod_version)")
    && migration.includes("fk_ignored_mod_user")
    && routes.includes("INSERT IGNORE INTO ignored_mod_updates")
    && routes.includes("WHERE server_id = ? AND user_id = ? AND mod_key = ? AND mod_version = ?"));

record("ignorar y dejar de ignorar son reversibles desde la API",
    routes.includes("router.get('/library/ignored-updates'")
    && routes.includes("router.post('/library/ignored-updates'")
    && routes.includes("router.delete('/library/ignored-updates'")
    && client.includes("export async function ignoreUpdate")
    && client.includes("export async function unignoreUpdate"));

record("la clave respeta el reino de origen y el badge vuelve con otra versión",
    library.includes("originKey(origin)")
    && library.includes("ignoredUpdateKey(modKeyFor(item, resolved.origin), identity)")
    && library.includes("update: null")
    && library.includes('t("library.unignoreUpdate")'));

if (failed) {
    process.exit(1);
}
console.log("ignored updates ok");
