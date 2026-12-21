"use strict";
// Cuenta las cuentas activas del pool (una cuenta = 5 GB) e imprime el total.
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const agent = require(path.join(ROOT, "tools", "tigris", "provision-agent.cjs"));

(async () => {
    const base = agent.workerBaseUrl();
    const token = await agent.workerLogin(base);
    const data = await agent.workerRequest(base, "/api/admin/storage-accounts", { token });
    const active = (data.accounts || []).filter((account) => account.status === "active");
    console.log(active.length);
})().catch(() => { console.log(0); process.exit(1); });
