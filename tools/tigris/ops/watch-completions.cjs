"use strict";
// Avisa (toast de Windows) por cada bucket nuevo registrado en el pool.
// Uso: node tools/tigris/ops/watch-completions.cjs [jobId]
//   sin jobId queda como vigilante permanente;
//   con jobId termina cuando ese job cierra.
// El primer arranque toma la foto actual sin avisar; después cada cuenta nueva
// produce un aviso y una línea en completions.log.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const agent = require(path.join(ROOT, "tools", "tigris", "provision-agent.cjs"));
const DIR = process.env.PROVISION_STATE_DIR || "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-agent";
const SEEN = path.join(DIR, "seen-accounts.json");
const LOG = path.join(DIR, "completions.log");
const TOAST = path.join(__dirname, "notify-toast.ps1");
const POLL_MS = 20000;
const jobId = String(process.argv[2] || "");

const loadSeen = () => {
    try { return new Set(JSON.parse(fs.readFileSync(SEEN, "utf8"))); } catch { return null; }
};
const saveSeen = (set) => fs.writeFileSync(SEEN, JSON.stringify([...set]), "utf8");
const notify = (title, message) => {
    try { spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", TOAST, "-Title", title, "-Message", message], { windowsHide: true, timeout: 20000 }); } catch {}
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${message}\n`, "utf8");
};
const gb = (bytes) => (Number(bytes || 0) / 1e9).toFixed(0);

(async () => {
    const base = agent.workerBaseUrl();
    let token = await agent.workerLogin(base);
    let baseline = loadSeen() === null;
    let seen = baseline ? new Set() : loadSeen();
    let quiet = 0;
    for (;;) {
        try {
            const data = await agent.workerRequest(base, "/api/admin/storage-accounts", { token });
            for (const account of data.accounts || []) {
                const bucket = String(account.bucket || "");
                if (!bucket || seen.has(bucket)) continue;
                seen.add(bucket);
                if (baseline) continue;
                saveSeen(seen);
                if (String(account.status || "") === "active") {
                    notify("Bucket en el pool", `${bucket} · ${gb(account.capacityBytes)} GB · cuenta ${String(account.id || "").slice(0, 8)}`);
                }
            }
            if (baseline) { saveSeen(seen); baseline = false; }
            if (!jobId) {
                await new Promise((resolve) => setTimeout(resolve, POLL_MS));
                continue;
            }
            const status = await agent.workerRequest(base, "/api/admin/provision/status", { token }).catch(() => null);
            const job = jobId ? (status?.jobs || []).find((entry) => entry.id === jobId) : (status?.jobs || [])[0];
            const items = (status?.items || []).filter((entry) => !jobId || entry.jobId === jobId);
            const active = items.filter((entry) => ["pending", "running"].includes(entry.status)).length;
            if (!job || (!["pending", "running"].includes(job.status) && active === 0)) {
                quiet += 1;
                if (quiet >= 2) { notify("Aprovisionamiento", "La corrida terminó"); return; }
            } else {
                quiet = 0;
            }
        } catch (error) {
            if (error?.status === 401) token = await agent.workerLogin(base).catch(() => token);
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
})().catch((error) => { console.error("ERR", error.message); process.exit(1); });
