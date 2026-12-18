// Contrato del almacén de credenciales: merge por email, marcado y JSON
// legible. Se ejecuta con un archivo temporal, sin tocar el real.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAccounts, markAccount, saveAccount } from "./credentialsStore.mjs";

const dir = mkdtempSync(join(tmpdir(), "tigris-cred-"));
const file = join(dir, "accounts.json");
let failed = 0;

function check(name, ok) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        failed += 1;
    }
}

check("arranca vacío", loadAccounts(file).length === 0);
saveAccount({ email: "a@example.com", password: "x", bucket: "prisma-mods-1", accessKeyId: "tid_1", secretAccessKey: "tsec_1" }, file);
saveAccount({ email: "b@example.com", password: "y", bucket: "prisma-mods-2" }, file);
saveAccount({ email: "a@example.com", organization: "org-a" }, file);
const accounts = loadAccounts(file);
check("dos cuentas y merge por email",
    accounts.length === 2
    && accounts[0].organization === "org-a"
    && accounts[0].accessKeyId === "tid_1");
markAccount("b@example.com", { status: "failed" }, file);
check("marca por email", loadAccounts(file)[1].status === "failed");
const raw = readFileSync(file, "utf8");
check("JSON legible con sangría", raw.includes('\n  "accounts": [') && raw.includes('\n      "email"'));

if (failed) {
    process.exit(1);
}
console.log("credentials store ok");
