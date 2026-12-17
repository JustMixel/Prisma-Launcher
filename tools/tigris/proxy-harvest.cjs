#!/usr/bin/env node
// language: JavaScript, file: proxy-harvest.cjs
// CLI del buscador de salidas. Uso:
//   node tools/tigris/proxy-harvest.cjs --limit=12 --probe=200
//   node tools/tigris/proxy-harvest.cjs --json --no-write
//
// Escribe provision-proxies.txt de forma atómica y mantiene el ledger de
// salidas usadas al lado del archivo. Sale con código 2 si no encontró
// ninguna salida viva, para que el llamador pueda distinguirlo de un error.
const path = require("node:path");
const {
    DEFAULT_LIMIT,
    DEFAULT_PROBE_LIMIT,
    DEFAULT_CONCURRENCY,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_SOURCE_TIMEOUT_MS,
    harvest,
    loadSources,
    loadLedger,
    saveLedger,
    ledgerPathFor,
    readProxyFile,
    writeProxyFile,
    markUsed,
    dedupe
} = require("./provision/proxy-harvest.cjs");

const DEFAULT_FILE = process.env.PROVISION_PROXY_LIST_PATH ||
    "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-proxies.txt";

function parseArgs(argv) {
    const options = {
        file: DEFAULT_FILE,
        limit: DEFAULT_LIMIT,
        probe: DEFAULT_PROBE_LIMIT,
        concurrency: DEFAULT_CONCURRENCY,
        timeout: DEFAULT_TIMEOUT_MS,
        sourceTimeout: DEFAULT_SOURCE_TIMEOUT_MS,
        target: undefined,
        sources: null,
        merge: false,
        write: true,
        json: false,
        quiet: false
    };
    for (const arg of argv) {
        const [flag, rawValue] = arg.split("=");
        const value = rawValue == null ? "" : rawValue;
        switch (flag) {
            case "--file": options.file = value; break;
            case "--limit": options.limit = Math.max(1, Number(value) || options.limit); break;
            case "--probe": options.probe = Math.max(1, Number(value) || options.probe); break;
            case "--concurrency": options.concurrency = Math.max(1, Number(value) || options.concurrency); break;
            case "--timeout": options.timeout = Math.max(1000, Number(value) || options.timeout); break;
            case "--source-timeout": options.sourceTimeout = Math.max(2000, Number(value) || options.sourceTimeout); break;
            case "--target": options.target = value; break;
            case "--sources": options.sources = value; break;
            case "--merge": options.merge = true; break;
            case "--no-write": options.write = false; break;
            case "--json": options.json = true; break;
            case "--quiet": options.quiet = true; break;
            default: break;
        }
    }
    return options;
}

function log(scope, message) {
    if (process.env.PROVISION_HARVEST_QUIET === "1") return;
    console.log(`[${scope}] ${message}`);
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const file = path.resolve(options.file);
    const ledgerFile = ledgerPathFor(file);
    const ledger = loadLedger(ledgerFile);
    const sources = options.sources === "none" ? [] : loadSources(options.sources);
    const started = Date.now();

    if (!options.quiet) {
        log("harvest", `fuentes=${sources.length} tope=${options.limit} probar=${options.probe} ` +
            `concurrencia=${options.concurrency} timeout=${options.timeout}ms`);
    }

    const result = await harvest({
        sources,
        ledger,
        limit: options.limit,
        probeLimit: options.probe,
        concurrency: options.concurrency,
        timeoutMs: options.timeout,
        sourceTimeoutMs: options.sourceTimeout,
        ...(options.target ? { target: options.target } : {}),
        seed: started,
        log
    });

    let written = 0;
    if (options.write && result.alive.length > 0) {
        const pool = options.merge
            ? dedupe([...result.alive, ...readProxyFile(file)]).slice(0, options.limit)
            : result.alive;
        written = writeProxyFile(file, pool);
        markUsed(ledger, pool);
    }
    saveLedger(ledgerFile, ledger);

    const summary = {
        ok: result.alive.length > 0,
        alive: result.alive.length,
        written,
        file,
        ledger: ledgerFile,
        stats: result.stats
    };
    if (options.json) {
        console.log(JSON.stringify(summary));
    } else {
        const seconds = Math.round((Date.now() - started) / 100) / 10;
        console.log(`salidas vivas: ${summary.alive}/${result.stats.probed} probadas ` +
            `(${result.stats.unique} únicas de ${result.stats.parsed} leídas en ${result.stats.sources} fuentes) en ${seconds}s`);
        if (written) console.log(`escritas: ${written} en ${file}`);
        const failed = Object.entries(result.stats.bySource)
            .filter(([, info]) => info.error)
            .map(([name, info]) => `${name}: ${info.error}`);
        if (failed.length) console.log(`fuentes con error: ${failed.join("; ")}`);
        if (!result.alive.length) console.log("sin salidas vivas; el archivo anterior no se tocó");
    }
    process.exitCode = result.alive.length > 0 ? 0 : 2;
}

main().catch((error) => {
    console.error(`[harvest] fatal ${String(error?.message || error).slice(0, 200)}`);
    process.exitCode = 1;
});
