"use strict";
// Control del job de aprovisionamiento: detiene el actual o encola uno nuevo.
// Uso: node tools/tigris/ops/run-control.cjs stop|run [count]|cancel
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const agent = require(path.join(ROOT, "tools", "tigris", "provision-agent.cjs"));

(async () => {
    const action = process.argv[2] || "run";
    const count = Number(process.argv[3] || 1);
    const base = agent.workerBaseUrl();
    const token = await agent.workerLogin(base);
    if (action === "stop") {
        const result = await agent.workerRequest(base, "/api/admin/provision/stop", { method: "POST", token, body: {} });
        console.log("stop:", JSON.stringify(result).slice(0, 400));
    } else if (action === "cancel") {
        const result = await agent.workerRequest(base, "/api/admin/provision/cancel", { method: "POST", token, body: {} });
        console.log("cancel:", JSON.stringify(result).slice(0, 400));
    } else {
        const result = await agent.workerRequest(base, "/api/admin/provision/run", { method: "POST", token, body: { count } });
        console.log("run:", JSON.stringify(result).slice(0, 600));
    }
})().catch((error) => { console.error("ERR", error.message); process.exit(1); });
