// Recolecta proxies reales y utilizables y los deja en proxies.txt.
// Uso: node harvestProxies.mjs [archivo] [límite]
import { createRequire } from "node:module";
import { harvestProxies, writeProxyFile } from "./proxyHarvest.mjs";

const require = createRequire(new URL("../../package.json", import.meta.url));
const file = process.argv[2] || "proxies.txt";
const limit = Number(process.argv[3] || 15);

console.log(`recolectando y validando proxies (objetivo: ${limit})...`);
const found = await harvestProxies({
    require,
    limit,
    sample: 150,
    concurrency: 8,
    onFound: (entry) => console.log(`ok ${entry.proxy} -> ${entry.exit}`)
});
writeProxyFile(file, found.map((entry) => entry.proxy));
console.log(`${found.length} proxies válidos guardados en ${file}`);
