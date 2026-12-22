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
})().catch((error) => {
    // Nunca imprimir 0 ante un error: el supervisor lo leería como pool vacío
    // y culparía a la identidad cuando el Worker sólo está sin responder.
    console.error("ERR", error.message);
    process.exit(1);
});
