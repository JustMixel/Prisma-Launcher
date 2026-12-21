// Restaura el pool de cuentas Tigris desde un export local
// (%APPDATA%\.prisma\pool-exports\pool-latest.json) sobre una D1 limpia.
//
// Reconstruye storage_accounts + storage_credentials con el mismo cifrado que
// el Worker (AES-256-GCM, clave derivada de DATABASE_AUTH_SECRET). El Founder
// no se restaura: vive en variables de entorno del Worker.
//
// Uso: node tools/tigris/restore-pool.cjs [--file=<ruta>] [--emit=<ruta.sql>]
//        [--apply --local|--remote] [--db=<nombre>] [--persist-to=<dir>]
//   --file       export a restaurar (default pool-latest.json)
//   --emit       escribe el SQL a un archivo en vez de sólo contar
//   --apply      ejecuta el SQL contra D1 con wrangler d1 execute
//   --local      D1 local (para prueba, con --persist-to)
//   --remote     D1 de producción (operación irreversible: confirmar antes)
//   --db         nombre de D1 (default prisma-launcher)
//   --persist-to directorio de estado local de wrangler (sólo --local)
//
// Sin secretos en consola: sólo conteos y la ruta del SQL.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { webcrypto } = require("node:crypto");
const { spawnSync } = require("node:child_process");

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function argValue(name) {
    const hit = process.argv.find((arg) => arg.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : null;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

// --- cifrado idéntico al Worker (worker/src/crypto.js) -------------------
function toBase64(bytes) {
    return Buffer.from(bytes).toString("base64");
}
function fromBase64(value) {
    return new Uint8Array(Buffer.from(String(value), "base64"));
}
async function secretKey(masterSecret, usage) {
    const digest = await webcrypto.subtle.digest(
        "SHA-256",
        encoder.encode(`prisma.storage.credentials.v1\n${masterSecret}`)
    );
    return webcrypto.subtle.importKey(
        "raw",
        digest,
        { name: "AES-GCM" },
        false,
        [usage]
    );
}
async function encryptSecret(masterSecret, plaintext) {
    const key = await secretKey(masterSecret, "encrypt");
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const cipher = await webcrypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        encoder.encode(String(plaintext))
    );
    return { ciphertext: toBase64(new Uint8Array(cipher)), iv: toBase64(iv) };
}
async function decryptSecret(masterSecret, ciphertext, iv) {
    const key = await secretKey(masterSecret, "decrypt");
    const plain = await webcrypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64(iv) },
        key,
        fromBase64(ciphertext)
    );
    return decoder.decode(plain);
}

// --- localización del secreto maestro ------------------------------------
function masterSecret() {
    const explicit = String(process.env.WORKER_DATABASE_AUTH_SECRET || "").trim();
    if (explicit) return explicit;
    const candidates = [
        String(process.env.WORKER_SECRETS_PATH || "").trim(),
        path.join("F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode", "worker-secrets.json"),
        path.join(process.env.APPDATA || "", ".prisma", "worker-secrets.json"),
        path.join(process.env.USERPROFILE || "", ".prisma", "worker-secrets.json")
    ].filter(Boolean);
    for (const file of candidates) {
        try {
            const parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
            const value = String(parsed.databaseAuthSecret || parsed.DATABASE_AUTH_SECRET || "").trim();
            if (value) return value;
        } catch {
            // siguiente candidato
        }
    }
    throw new Error("sin DATABASE_AUTH_SECRET: exportar WORKER_DATABASE_AUTH_SECRET o WORKER_SECRETS_PATH");
}

function exportPath() {
    const explicit = argValue("file");
    if (explicit) return path.resolve(explicit);
    const appData = String(process.env.APPDATA || "").trim() ||
        path.join(String(process.env.USERPROFILE || ""), "AppData", "Roaming");
    return path.join(appData, ".prisma", "pool-exports", "pool-latest.json");
}

const sqlText = (value) => value === null || value === undefined
    ? "NULL"
    : `'${String(value).replace(/'/g, "''")}'`;
const sqlNumber = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? String(Math.trunc(parsed)) : "0";
};

async function buildSql(exported, master) {
    const lines = ["BEGIN TRANSACTION;"];
    let accounts = 0;
    let creds = 0;
    for (const row of exported.accounts || []) {
        if (!row.id || !row.bucket) continue;
        const createdAt = row.createdAt || exported.exportedAt || new Date().toISOString();
        const capacity = sqlNumber(row.capacityBytes);
        const used = sqlNumber(row.usedBytes);
        const reserved = sqlNumber(row.reservedBytes);
        // bucket_id se usa como identificador del bucket en Tigris: el nombre.
        lines.push(
            "INSERT OR REPLACE INTO storage_accounts " +
            "(id, name, provider, email, bucket, bucket_id, capacity_bytes, committed_bytes, " +
            "reserved_bytes, status, notes, inventory_bytes, inventory_objects, inventory_at, " +
            "created_at, updated_at) VALUES (" +
            [
                sqlText(row.id),
                sqlText(row.name || row.bucket),
                sqlText(row.provider || "tigris"),
                sqlText(row.email || ""),
                sqlText(row.bucket),
                sqlText(row.bucket),
                capacity,
                used,
                reserved,
                sqlText(row.status || "disabled"),
                sqlText(""),
                "0",
                "0",
                "NULL",
                sqlText(createdAt),
                sqlText(exported.exportedAt || createdAt)
            ].join(", ") +
            ");"
        );
        accounts += 1;
        const secret = row.credentials && row.credentials.secretAccessKey;
        const accessKeyId = row.credentials && row.credentials.accessKeyId;
        if (secret && accessKeyId) {
            const encrypted = await encryptSecret(master, secret);
            lines.push(
                "INSERT OR REPLACE INTO storage_credentials " +
                "(id, account_id, access_key_id, secret_ciphertext, secret_iv, created_at, rotated_at, status) VALUES (" +
                [
                    sqlText(`${row.id}-cred`),
                    sqlText(row.id),
                    sqlText(accessKeyId),
                    sqlText(encrypted.ciphertext),
                    sqlText(encrypted.iv),
                    sqlText(createdAt),
                    sqlText(exported.exportedAt || createdAt),
                    sqlText("active")
                ].join(", ") +
                ");"
            );
            creds += 1;
        }
    }
    lines.push("COMMIT;");
    return { sql: lines.join("\n") + "\n", accounts, creds };
}

function applySql(sqlFile, master) {
    const db = argValue("db") || "prisma-launcher";
    const local = hasFlag("local");
    if (!local && !hasFlag("remote")) {
        throw new Error("--apply requiere --local o --remote");
    }
    const args = ["wrangler", "d1", "execute", db];
    if (local) args.push("--local");
    else args.push("--remote");
    args.push("--yes", `--file=${sqlFile}`);
    const persist = argValue("persist-to");
    if (local && persist) args.push(`--persist-to=${path.resolve(persist)}`);
    const result = spawnSync("npx", args, {
        cwd: path.resolve(__dirname, "..", ".."),
        encoding: "utf8",
        shell: process.platform === "win32"
    });
    return result;
}

(async () => {
    const master = masterSecret();
    const source = exportPath();
    const exported = JSON.parse(fs.readFileSync(source, "utf8"));
    const { sql, accounts, creds } = await buildSql(exported, master);
    // Comprobación local: un secreto cifrado debe descifrar a su original.
    const sample = (exported.accounts || []).find((row) => row.credentials && row.credentials.secretAccessKey);
    let check = "sin muestra";
    if (sample) {
        const encrypted = await encryptSecret(master, sample.credentials.secretAccessKey);
        const back = await decryptSecret(master, encrypted.ciphertext, encrypted.iv);
        check = back === sample.credentials.secretAccessKey ? "cifrado verificado" : "CIFRADO ROTO";
        if (check === "CIFRADO ROTO") throw new Error("el cifrado no recupera el secreto");
    }
    console.log(`restore: ${accounts} cuentas, ${creds} credenciales (${check})`);
    console.log(`origen: ${source} (exportado ${exported.exportedAt || "?"})`);
    const emit = argValue("emit");
    if (emit) {
        const target = path.resolve(emit);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, sql, { encoding: "utf8", mode: 0o600 });
        console.log(`sql: ${target}`);
    }
    if (hasFlag("apply")) {
        const temp = emit ? path.resolve(emit) : path.join(process.env.TEMP || ".", `prisma-pool-restore-${Date.now()}.sql`);
        if (!emit) fs.writeFileSync(temp, sql, { encoding: "utf8", mode: 0o600 });
        const result = applySql(temp, master);
        if (result.status !== 0) {
            console.error("wrangler d1 execute falló");
            console.error((result.stderr || result.stdout || "").slice(0, 500));
            process.exit(1);
        }
        console.log("SQL aplicado a D1");
        if (!emit) fs.rmSync(temp, { force: true });
    }
})().catch((error) => {
    console.error("ERR", error.message);
    process.exit(1);
});
