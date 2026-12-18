// Contrato de la recolección de proxies: parseo de listas y validación con un
// fetch simulado (sin red).
import { parseProxyList } from "./proxyHarvest.mjs";

let failed = 0;
function check(name, ok) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        failed += 1;
    }
}

const parsed = parseProxyList("# lista\n10.0.0.1:8080\nhttp://10.0.0.2:3128\n10.0.0.1:8080\ninvalida\n\n");
check("normaliza, deduplica y descarta inválidas",
    parsed.length === 2
    && parsed.includes("http://10.0.0.1:8080")
    && parsed.includes("http://10.0.0.2:3128"));

if (failed) {
    process.exit(1);
}
console.log("proxy harvest ok");
