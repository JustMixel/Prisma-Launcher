// Exporta el pool de cuentas del Worker (metadatos + credenciales S3) a un
// JSON local, para que un reset de D1 no pierda el pool. Nunca imprime
// secretos: sólo conteos y la ruta del archivo.
//
// Uso: node tools/tigris/export-pool.cjs [--sin-credenciales]
//   --sin-credenciales  exporta sólo metadatos (no revela ni descifra nada)
//
// Salida: %APPDATA%\.prisma\pool-exports\pool-<fecha>.json y pool-latest.json
// La confirmación de identidad para revelar credenciales se lee de
// %APPDATA%\.prisma\storage-founder.txt (o WORKER_SECRETS_PATH).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const agent = require("./provision-agent.cjs");

function founderPassword() {
    const explicit = String(process.env.WORKER_SECRETS_PATH || "").trim();
    const appData = String(process.env.APPDATA || "").trim() ||
        path.join(String(process.env.USERPROFILE || ""), "AppData", "Roaming");
    if (!explicit) {
        try {
            const text = fs.readFileSync(path.join(appData, ".prisma", "storage-founder.txt"), "utf8")
                .replace(/^\uFEFF/, "");
            const password = /^\s*Clave:\s*(.+)$/mi.exec(text)?.[1]?.trim();
            if (password) return password;
        } catch {
            // Sin archivo canónico se prueba el respaldo.
        }
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(explicit || path.join("F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode", "worker-secrets.json"), "utf8"));
        return String(parsed.password || "");
    } catch {
        return "";
    }
}

function exportDir() {
    const appData = String(process.env.APPDATA || "").trim() ||
        path.join(String(process.env.USERPROFILE || ""), "AppData", "Roaming");
    return path.join(appData, ".prisma", "pool-exports");
}

(async () => {
    const withCredentials = !process.argv.includes("--sin-credenciales");
    const base = agent.workerBaseUrl();
    const token = await agent.workerLogin(base);
    const data = await agent.workerRequest(base, "/api/admin/storage-accounts", { token });
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    const password = withCredentials ? founderPassword() : "";
    if (withCredentials && !password) {
        throw new Error("sin confirmación de identidad: falta storage-founder.txt o WORKER_SECRETS_PATH");
    }
    const exported = [];
    for (const account of accounts) {
        const row = {
            id: account.id,
            name: account.name,
            provider: account.provider,
            bucket: account.bucket,
            status: account.status,
            capacityBytes: account.capacityBytes,
            usedBytes: account.usedBytes,
            reservedBytes: account.reservedBytes,
            email: account.email,
            createdAt: account.createdAt,
            credentials: null,
            error: null
        };
        if (withCredentials && account.status === "active") {
            try {
                const revealed = await agent.workerRequest(
                    base,
                    `/api/admin/storage-accounts/${account.id}/credentials/reveal`,
                    { method: "POST", token, body: { confirmPassword: password } }
                );
                row.credentials = {
                    accessKeyId: revealed.accessKeyId,
                    secretAccessKey: revealed.secretAccessKey
                };
            } catch (error) {
                row.error = String(error?.message || error).slice(0, 120);
            }
        }
        exported.push(row);
    }
    const dir = exportDir();
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(dir, `pool-${stamp}.json`);
    const payload = {
        exportedAt: new Date().toISOString(),
        worker: base,
        withCredentials,
        accounts: exported
    };
    const text = JSON.stringify(payload, null, 2);
    fs.writeFileSync(file, text, { encoding: "utf8", mode: 0o600 });
    fs.writeFileSync(path.join(dir, "pool-latest.json"), text, { encoding: "utf8", mode: 0o600 });
    const active = exported.filter((row) => row.status === "active").length;
    const withKeys = exported.filter((row) => row.credentials).length;
    const failed = exported.filter((row) => row.error);
    console.log(`export: ${exported.length} cuentas, ${active} activas, ${withKeys} con credenciales`);
    if (failed.length) {
        console.log(`sin credenciales: ${failed.length} (motivo más común: ${failed[0].error})`);
    }
    console.log(`archivo: ${file}`);
})().catch((error) => { console.error("ERR", error.message); process.exit(1); });
