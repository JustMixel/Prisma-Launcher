import { existsSync, readFileSync } from "node:fs";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const backup = source("../scripts/backup-db.mjs");
const task = source("../scripts/install-backup-task.ps1");
const cronPath = new URL("../deploy/backup.cron", import.meta.url);
const cron = existsSync(cronPath) ? readFileSync(cronPath, "utf8") : "";

record("backup-db soporta carpeta destino y copia fuera del host con fallo visible",
    backup.includes("BACKUP_REMOTE_DIR")
    && backup.includes('"remote-dir"')
    && backup.includes("copia externa ok")
    && backup.includes("process.exit(1)"));

record("backup-db tiene modo TCP con TLS para BD administradas",
    backup.includes("--mode=tcp")
    && backup.includes("MYSQL_BACKUP_MODE")
    && backup.includes('"mysqldump"')
    && backup.includes("--ssl-mode=REQUIRED")
    && backup.includes("MYSQL_PWD: password"));

record("el instalador de la tarea diaria no incrusta la contraseña",
    task.includes("Register-ScheduledTask")
    && task.includes("-Daily")
    && task.includes("DryRun")
    && !/\$env:MYSQL_PASSWORD\s*=\s*"/.test(task)
    && task.includes("MYSQL_PASSWORD no esta en el entorno"));

record("cron de Linux y runbook documentan la misma copia programada",
    cron.includes("backup-db.mjs")
    && cron.includes("BACKUP_REMOTE_DIR")
    && source("../deploy/README.md").includes("install-backup-task.ps1"));

if (failed) {
    process.exit(1);
}
console.log("backup schedule ok");
