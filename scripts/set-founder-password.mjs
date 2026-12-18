// set-founder-password.mjs — fija la contraseña del fundador protegido de
// un reino y deja la cuenta activa. Dos usos:
//   1. Arranque del reino principal: es el emisor de las aserciones y no
//      puede recibir una suya antes de existir una sesión.
//   2. Recuperación: si se pierde la contraseña del fundador en cualquier
//      reino, quien opera el host (y por lo tanto la BD) la restablece.
//
// Uso:
//   node --env-file=server/.env scripts/set-founder-password.mjs [--slug=prisma-main] [--username=dev]
// La contraseña se pide de forma interactiva (no se muestra) o se toma de
// PRISMA_FOUNDER_PASSWORD. Nunca se imprime ni queda en el historial de la
// terminal. El reino debe estar sembrado antes (provision-realm.mjs).
import { query, getPool } from '../server/db/mysql/pool.js';
import { hashPassword } from '../server/services/authService.js';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"];
}));
const slug = (args.slug || process.env.PRISMA_SERVER_SLUG || "prisma-main").trim();
const username = (args.username || process.env.PRISMA_FOUNDER_USERNAME || "dev").trim();

function fail(message) {
    console.error(message);
    process.exit(1);
}

// Lectura sin eco en terminal (raw mode): no queda la contraseña visible.
function askHidden(question) {
    return new Promise((resolve) => {
        if (!process.stdin.isTTY) {
            console.error("No hay terminal para pedir la contraseña. Define PRISMA_FOUNDER_PASSWORD y reintenta.");
            process.exit(1);
        }
        process.stdout.write(question);
        process.stdin.setRawMode(true);
        process.stdin.resume();
        process.stdin.setEncoding("utf8");
        let value = "";
        function cleanup() {
            process.stdin.setRawMode(false);
            process.stdin.pause();
            process.stdin.removeListener("data", onData);
        }
        function onData(chunk) {
            for (const char of chunk) {
                if (char === "\r" || char === "\n" || char === "\u0004") {
                    cleanup();
                    process.stdout.write("\n");
                    resolve(value);
                    return;
                }
                if (char === "\u0003") {
                    cleanup();
                    process.stdout.write("\n");
                    process.exit(1);
                }
                if (char === "\u007f" || char === "\b") {
                    value = value.slice(0, -1);
                    continue;
                }
                value += char;
            }
        }
        process.stdin.on("data", onData);
    });
}

let password = process.env.PRISMA_FOUNDER_PASSWORD || "";
if (!password) {
    password = await askHidden(`Contraseña nueva para ${username} (mínimo 8, no se muestra): `);
}
if (password.length < 8) {
    fail("Contraseña demasiado corta (mínimo 8). Nada se cambió.");
}

const servers = await query("SELECT id, slug FROM servers WHERE slug = ? LIMIT 1", [slug]);
if (!servers.length) {
    fail(`El reino "${slug}" no existe en esta BD. Siémbralo primero: node --env-file=server/.env scripts/provision-realm.mjs --slug=${slug}`);
}
const rows = await query(
    `SELECT id, username FROM users
     WHERE server_id = ? AND username = ? AND is_protected_founder = 1 AND deleted_at IS NULL LIMIT 1`,
    [servers[0].id, username]
);
if (!rows.length) {
    fail(`No hay cuenta fundadora protegida "${username}" en el reino "${slug}".`);
}

const newHash = await hashPassword(password);
const conn = await getPool().getConnection();
try {
    // El trigger de MySQL exige la variable por conexión; este script corre
    // en el host con acceso directo a la BD (operador), por eso puede.
    await conn.query("SET @prisma_allow_protected_founder_change = 1");
    await conn.query(
        `UPDATE users SET password_hash = ?, status = 'active',
         activated_at = COALESCE(activated_at, UTC_TIMESTAMP(3)),
         email_verified_at = COALESCE(email_verified_at, UTC_TIMESTAMP(3))
         WHERE id = ?`,
        [newHash, rows[0].id]
    );
} finally {
    conn.release();
}
console.log(`[set-founder-password] contraseña actualizada para ${username} en ${slug} (cuenta activa).`);
await getPool().end();
