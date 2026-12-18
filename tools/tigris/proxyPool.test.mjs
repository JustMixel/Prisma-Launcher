// Contrato del pool de proxies: parseo con comentarios, rotación por cuenta
// y separación de credenciales para Playwright.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProxies, proxyFor, proxySettings } from "./proxyPool.mjs";

let failed = 0;
function check(name, ok) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        failed += 1;
    }
}

const dir = mkdtempSync(join(tmpdir(), "tigris-proxy-"));
const file = join(dir, "proxies.txt");
writeFileSync(file, "# comentario\nhttp://u1:p1@10.0.0.1:8080\nhttp://u2:p2@10.0.0.2:8080\n\n", "utf8");
const proxies = loadProxies(file);

check("lee sólo líneas válidas", proxies.length === 2);
check("rota por cuenta", proxyFor(proxies, 1).includes("10.0.0.1") && proxyFor(proxies, 2).includes("10.0.0.2") && proxyFor(proxies, 3).includes("10.0.0.1"));
check("separa server y credenciales", (() => {
    const settings = proxySettings(proxies[0]);
    return settings.server === "http://10.0.0.1:8080" && settings.username === "u1" && settings.password === "p1";
})());
check("sin proxies devuelve null", proxyFor([], 1) === null && proxySettings("") === null);

if (failed) {
    process.exit(1);
}
console.log("proxy pool ok");
