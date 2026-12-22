// Backup de la base del reino a un .sql.gz local (§231).
// Modo docker (default): mysqldump DENTRO del contenedor MySQL de
// desarrollo/despliegue (docker exec). Modo tcp: mysqldump local contra un
// MySQL/TiDB remoto (host administrado), con TLS si MYSQL_SSL=1.
//
// Uso:
//   $env:MYSQL_PASSWORD="..."   (la misma del server; va por MYSQL_PWD)
//   node scripts/backup-db.mjs [--keep-days=14] [--container=prisma-mysql-dev] [--db=prisma_launcher]
//     [--dir=<carpeta>] [--remote-dir=<carpeta fuera del host>]
//     [--mode=tcp --host=<host> --port=<port> --user=<user> --ssl-ca=<ca.pem>]
// Salida: backups/prisma-YYYYMMDD-HHMMSS.sql.gz (gitignoreado).
// Copia fuera del host (§1): BACKUP_REMOTE_DIR (o --remote-dir) copia el
// dump verificado a esa carpeta (disco externo, recurso SMB/UNC, mount
// de red); si la copia falla el script sale con código 1, nunca en silencio.
// Restaurar (Docker): type backups\archivo.sql.gz | docker exec -i prisma-mysql-dev gunzip | docker exec -i prisma-mysql-dev mysql -uroot -p<pass> prisma_launcher
import { spawn } from "node:child_process";
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { createGunzip, createGzip } from "node:zlib";
import { join } from "node:path";

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"];
}));
const container = args.container || process.env.MYSQL_CONTAINER || "prisma-mysql-dev";
const database = args.db || process.env.MYSQL_DATABASE || "prisma_launcher";
const keepDays = Number(args["keep-days"] || 14);
const password = process.env.MYSQL_PASSWORD || "";
if (!password) {
    console.error("Falta MYSQL_PASSWORD (la misma del server). Nada se respaldó.");
    process.exit(1);
}

// Modo TCP: para BD administradas (TiDB Cloud, Azure, Railway…) donde no
// hay contenedor local. Requiere el cliente mysqldump instalado.
const mode = (args.mode || process.env.MYSQL_BACKUP_MODE || "docker").toLowerCase();
const host = args.host || process.env.MYSQL_HOST || "127.0.0.1";
const port = String(args.port || process.env.MYSQL_PORT || 3306);
const user = args.user || process.env.MYSQL_USER || "root";
const sslCa = args["ssl-ca"] || process.env.MYSQL_SSL_CA || "";
const useTls = process.env.MYSQL_SSL === "1" || Boolean(sslCa);
// Flags TLS portables entre clientes: el mysqldump de MariaDB no conoce
// --ssl-mode (es de MySQL 8), pero ambos aceptan --ssl-ca.
const tlsArgs = useTls
    ? (sslCa ? [`--ssl-ca=${sslCa}`] : ["--ssl-mode=REQUIRED"])
    : [];

const dir = args.dir || process.env.BACKUP_DIR || join(process.cwd(), "backups");
const remoteDir = args["remote-dir"] || process.env.BACKUP_REMOTE_DIR || "";
// Ruta explícita del cliente cuando no está en PATH (la tarea programada no
// hereda cambios de PATH hasta un nuevo inicio de sesión).
const dumpBinary = args.mysqldump || process.env.MYSQLDUMP_PATH || "mysqldump";
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "-").slice(0, 19);
const outFile = join(dir, `prisma-${stamp}.sql.gz`);

// TiDB no expone mysql.proc/mysql.event: con --routines/--events el dump
// aborta con "SAVEPOINT sp does not exist". Triggers sí se vuelcan.
// Tampoco soporta el ROLLBACK TO SAVEPOINT de --single-transaction: por
// defecto se vuelca sin transacción ni locks (consistencia best-effort);
// MYSQL_BACKUP_SNAPSHOT=1 fuerza el modo transaccional en servidores que sí
// lo soportan (MySQL).
const snapshot = process.env.MYSQL_BACKUP_SNAPSHOT === "1";
const dumpArgs = [
    ...(snapshot ? ["--single-transaction"] : ["--lock-tables=false", "--skip-lock-tables"]),
    "--triggers",
    "--no-tablespaces",
    database
];
const command = mode === "tcp"
    ? {
        file: dumpBinary,
        args: [`-h${host}`, `-P${port}`, `-u${user}`, ...tlsArgs, ...dumpArgs]
    }
    : {
        file: "docker",
        args: ["exec", "-e", `MYSQL_PWD=${password}`, container, "mysqldump", "-uroot", ...dumpArgs]
    };

await new Promise((resolve, reject) => {
    const dump = spawn(command.file, command.args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: mode === "tcp" ? { ...process.env, MYSQL_PWD: password } : process.env
    });
    let stderr = "";
    dump.stderr.on("data", (chunk) => { stderr += chunk; });
    const gzip = createGzip();
    const out = createWriteStream(outFile);
    dump.stdout.pipe(gzip).pipe(out);
    dump.on("error", reject);
    dump.on("close", (code) => {
        out.end();
        if (code !== 0) {
            reject(new Error(`mysqldump terminó con código ${code}: ${stderr.slice(0, 300)}`));
            return;
        }
        resolve();
    });
});

// Poda por antigüedad (solo nuestros dumps).
if (Number.isFinite(keepDays) && keepDays >= 0 && existsSync(dir)) {
    const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
    for (const name of readdirSync(dir)) {
        if (!name.startsWith("prisma-") || !name.endsWith(".sql.gz")) continue;
        const full = join(dir, name);
        if (statSync(full).mtimeMs < cutoff) unlinkSync(full);
    }
}

const size = statSync(outFile).size;
// Verificación rápida: el gzip se lee y trae el volcado.
const head = await new Promise((resolve, reject) => {
    const chunks = [];
    const gun = createGunzip();
    createReadStream(outFile).pipe(gun).on("data", (c) => {
        chunks.push(c);
        if (chunks.length >= 4) gun.destroy();
    }).on("close", () => resolve(Buffer.concat(chunks).toString("utf8").slice(0, 400)))
        .on("error", reject);
});
console.log(`backup ok: ${outFile} (${size} bytes, gzip)`);
console.log(`cabecera: ${head.split("\n").find((l) => l.includes("CREATE TABLE") || l.includes("MySQL dump")) || head.slice(0, 80)}`);

// Copia fuera del host (§1): si configuraron destino remoto, el dump
// verificado viaja también allí; fallar la copia es fallar el backup.
if (remoteDir) {
    try {
        mkdirSync(remoteDir, { recursive: true });
        const remoteFile = join(remoteDir, outFile.split(/[\\/]/).pop());
        copyFileSync(outFile, remoteFile);
        console.log(`copia externa ok: ${remoteFile}`);
    } catch (copyError) {
        console.error(`Fallo la copia externa a "${remoteDir}": ${copyError.message}. El backup local quedó en ${outFile}.`);
        process.exit(1);
    }
}
