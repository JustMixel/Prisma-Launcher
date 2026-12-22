// Rota las credenciales del Founder del Worker (el login del panel de storage).
//
// Uso:
//   $env:FOUNDER_NEW_PASSWORD="..."      # nunca por argv (queda en el historial)
//   node tools/tigris/ops/rotate-worker-founder.cjs [--user=nuevoNombre] [--apply]
//
// Sin --apply sólo calcula el hash y muestra los comandos que habría que correr.
// Con --apply ejecuta `wrangler secret put` (FOUNDER_PASSWORD_HASH y, si se pide,
// FOUNDER_USERNAME) y actualiza los archivos locales del Founder.
// DATABASE_AUTH_SECRET no se toca: cifra credenciales S3 y firmas de sesión.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"];
}));
const password = String(process.env.FOUNDER_NEW_PASSWORD || "");
const newUser = args.user ? String(args.user).trim() : "";
const apply = args.apply === "true";

if (password.length < 8) {
    console.error("Falta FOUNDER_NEW_PASSWORD (mínimo 8) en el entorno. No se imprime nunca.");
    process.exit(1);
}

// Mismo formato que hashPassword del Worker: pbkdf2$iteraciones$salt$derivado.
function hashPassword(plain) {
    const iterations = 100000;
    const salt = crypto.randomBytes(16);
    const derived = crypto.pbkdf2Sync(String(plain), salt, iterations, 32, "sha256");
    return `pbkdf2$${iterations}$${salt.toString("base64")}$${derived.toString("base64")}`;
}

const hash = hashPassword(password);
console.log("hash generado en el formato del Worker (pbkdf2$100000$...)");

function wranglerSecret(name, value) {
    const command = process.platform === "win32" ? "npx.cmd" : "npx";
    const result = spawnSync(command, ["wrangler", "secret", "put", name], {
        input: value,
        encoding: "utf8",
        shell: process.platform === "win32"
    });
    if (result.status !== 0) {
        console.error(`wrangler secret put ${name} falló`);
        console.error(String(result.stderr || result.stdout || "").slice(0, 300));
        process.exit(1);
    }
    console.log(`secret ${name} actualizado`);
}

if (!apply) {
    console.log("modo seco: no se cambió nada. Con --apply se ejecuta:");
    console.log("  npx wrangler secret put FOUNDER_PASSWORD_HASH   (se pega el hash por stdin)");
    if (newUser) console.log("  npx wrangler secret put FOUNDER_USERNAME");
    process.exit(0);
}

wranglerSecret("FOUNDER_PASSWORD_HASH", hash);
if (newUser) wranglerSecret("FOUNDER_USERNAME", newUser);

// Archivos locales: la clave en claro sólo vive acá, fuera del repo.
const appData = process.env.APPDATA || "";
const founderFile = path.join(appData, ".prisma", "storage-founder.txt");
try {
    const current = fs.existsSync(founderFile) ? fs.readFileSync(founderFile, "utf8").replace(/^\uFEFF/, "") : "";
    const user = newUser || /^\s*Usuario:\s*(.+)$/mi.exec(current)?.[1]?.trim() || "founder";
    fs.mkdirSync(path.dirname(founderFile), { recursive: true });
    fs.writeFileSync(founderFile, `Usuario: ${user}\nClave: ${password}\n`, { encoding: "utf8", mode: 0o600 });
    console.log(`actualizado ${founderFile}`);
} catch (error) {
    console.error("no se pudo actualizar storage-founder.txt:", error.message);
}

const secretsFile = path.join("F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode", "worker-secrets.json");
try {
    if (fs.existsSync(secretsFile)) {
        const data = JSON.parse(fs.readFileSync(secretsFile, "utf8").replace(/^\uFEFF/, ""));
        data.password = password;
        data.passwordHash = hash;
        data.updatedAt = new Date().toISOString();
        fs.writeFileSync(secretsFile, JSON.stringify(data, null, 2), "utf8");
        console.log(`actualizado ${secretsFile}`);
    }
} catch (error) {
    console.error("no se pudo actualizar worker-secrets.json:", error.message);
}
