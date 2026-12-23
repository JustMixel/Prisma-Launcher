import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ERROR_CATALOG, describeError } from "../server/utils/errorCatalog.js";
import { formatApiError, hasErrorCode } from "../src/utils/apiErrorText.js";

let failures = 0;

async function record(name, fn) {
    try {
        await fn();
        console.log(`  ✅ ${name}`);
    } catch (error) {
        failures += 1;
        console.log(`  ❌ ${name}: ${error.message}`);
    }
}

function serverSources() {
    const files = [];
    (function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (["node_modules", "mock", "data", "outbox", "certs"].includes(entry.name)) continue;
                walk(full);
            } else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
                files.push(full);
            }
        }
    })("server");
    return files;
}

const emittedCodes = new Set();
for (const file of serverSources()) {
    const text = fs.readFileSync(file, "utf8");
    for (const match of text.matchAll(/error:\s*['"`]([a-zA-Z0-9_-]+)['"`]/g)) {
        emittedCodes.add(match[1]);
    }
}

await record("todo error emitido por el server está en el catálogo", () => {
    const missing = [...emittedCodes].filter((name) => !ERROR_CATALOG[name]);
    assert.deepEqual(missing, [], `sin catalogar: ${missing.join(", ")}`);
});

await record("los códigos son únicos y tienen formato FAMILIA-NNN", () => {
    const seen = new Map();
    for (const [name, entry] of Object.entries(ERROR_CATALOG)) {
        assert.match(entry.code, /^[A-Z]{3,4}-\d{3}$/, `${name}: ${entry.code}`);
        assert.ok(!seen.has(entry.code), `${name} repite ${entry.code} con ${seen.get(entry.code)}`);
        seen.set(entry.code, name);
        assert.ok(entry.reason && entry.reason.length > 5, `${name} sin razón`);
    }
});

await record("describeError resuelve conocidos y marca los desconocidos", () => {
    assert.deepEqual(describeError("unauthorized"), {
        code: "SYS-006",
        name: "unauthorized",
        reason: ERROR_CATALOG.unauthorized.reason
    });
    const unknown = describeError("nuevo_error_raro");
    assert.equal(unknown.code, "GEN-000");
    assert.equal(unknown.name, "nuevo_error_raro");
    assert.match(unknown.reason, /no catalogado/);
    assert.equal(describeError("").code, "GEN-000");
});

await record("formatApiError arma [CÓDIGO] nombre: razón", () => {
    assert.equal(
        formatApiError({ error: "invalid", code: "AUTH-001", name: "invalid", reason: "El usuario o la contraseña no coinciden." }),
        "[AUTH-001] invalid: El usuario o la contraseña no coinciden."
    );
    assert.equal(
        formatApiError({ error: "forbidden", code: "SYS-005" }),
        "[SYS-005] forbidden"
    );
    assert.equal(formatApiError({ error: "unauthorized" }, { unauthorized: "Tu sesión expiró." }), "Tu sesión expiró.");
    assert.equal(formatApiError({ error: "raro" }), "raro");
    assert.equal(formatApiError({}), "");
    assert.equal(hasErrorCode("[AUTH-001] invalid: x"), true);
    assert.equal(hasErrorCode("invalid"), false);
});

await record("el server enriquece toda respuesta de error con código, nombre y razón", () => {
    const index = fs.readFileSync("server/index.js", "utf8");
    assert.match(index, /import \{ describeError \} from "\.\/utils\/errorCatalog\.js";/);
    assert.match(index, /\[api-error\][^`]*\$\{described\.code\} \$\{described\.name\}: \$\{described\.reason\}/);
    assert.match(index, /code: described\.code, name: described\.name, reason: described\.reason, \.\.\.body/);
});

await record("el cliente conserva código, nombre y razón en el error", () => {
    const api = fs.readFileSync("src/utils/creatorApi.js", "utf8");
    assert.match(api, /formatApiError\(data, API_ERRORS\)/);
    assert.match(api, /failure\.code = data\?\.code/);
    assert.match(api, /failure\.errorName = data\?\.name \|\| data\?\.error/);
    assert.match(api, /failure\.reason = data\?\.reason/);
    assert.match(api, /if \(hasErrorCode\(message\)\)/);
});

if (failures > 0) {
    console.log(`\n${failures} check(s) fallaron`);
    process.exitCode = 1;
} else {
    console.log("\nerror catalog ok");
}
