import { readFileSync } from "node:fs";

// §6 de small_notes: la propiedad de los mods de catálogo se decide por la
// relación persistente productor↔usuario (producers.pcn_user_id), nunca
// asignándole todo al fundador ni comparando nombres.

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

const seed = source("../server/db/mysql/seedFromMock.mjs");
const migration = source("../server/db/mysql/migrations/020_project_catalog_ownership.sql");
const creatorApi = source("../src/utils/creatorApi.js");

record("los proyectos de catálogo se asignan al usuario real del productor",
    seed.includes("producerLegacy?.pcn_username")
    && seed.includes("userIds.get(producerLegacy.pcn_username)")
    && seed.includes("UPDATE projects SET creator_id = ? WHERE id = ?")
    && !seed.includes("`prj-cat-${mod.m_id}`, devId"));

record("sin usuario relacionado el proyecto de catálogo queda sin dueño",
    migration.includes("MODIFY creator_id BIGINT UNSIGNED NULL")
    && migration.includes("SET creator_id = NULL WHERE public_id LIKE 'prj-cat-%'")
    && migration.includes("JOIN producers pr ON pr.id = m.producer_id")
    && migration.includes("SET p.creator_id = pr.pcn_user_id"));

record("la sesión vencida se explica en el cliente en vez de mostrar Unauthorized",
    creatorApi.includes('unauthorized: "Tu sesión expiró: inicia sesión de nuevo."'));

if (failed) {
    process.exit(1);
}
console.log("catalog ownership ok");
