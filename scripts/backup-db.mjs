// Backup de la base del reino a un .sql.gz local (§231).
// Usa mysqldump DENTRO del contenedor MySQL de desarrollo/despliegue
// (docker exec), gzip en streaming y poda por antigüedad.
//
// Uso:
//   $env:MYSQL_PASSWORD="..."   (la misma del server; va por MYSQL_PWD al contenedor)
//   node scripts/backup-db.mjs [--keep-days=14] [--container=prisma-mysql-dev] [--db=prisma_launcher]
// Salida: backups/prisma-YYYYMMDD-HHMMSS.sql.gz (gitignoreado).
// Restaurar (Docker): type backups\archivo.sql.gz | docker exec -i prisma-mysql-dev gunzip | docker exec -i prisma-mysql-dev mysql -uroot -p<pass> prisma_launcher
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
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

const dir = join(process.cwd(), "backups");
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "-").slice(0, 19);
const outFile = join(dir, `prisma-${stamp}.sql.gz`);

await new Promise((resolve, reject) => {
    const dump = spawn("docker", [
        "exec",
        "-e", `MYSQL_PWD=${password}`,
        container,
        "mysqldump", "-uroot", "--single-transaction", "--routines", "--triggers", "--events", database
    ], { stdio: ["ignore", "pipe", "pipe"] });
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
