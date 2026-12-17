// Contrato del buscador de salidas: parseo de listas, rotación por ledger y
// validación con CONNECT simulado. No toca la red ni el archivo real.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const harvest = require("../tools/tigris/provision/proxy-harvest.cjs");

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "proxy-harvest-"));
const proxyFile = path.join(tempDir, "provision-proxies.txt");

// --- normalización -------------------------------------------------------

record("normaliza host:puerto y aplica el esquema por defecto",
    harvest.normalizeEntry("1.2.3.4:8080") === "http://1.2.3.4:8080" &&
    harvest.normalizeEntry("https://5.6.7.8:443") === "https://5.6.7.8:443" &&
    harvest.normalizeEntry("  http://9.9.9.9:80  ") === "http://9.9.9.9:80");

record("conserva credenciales codificadas",
    harvest.normalizeEntry("http://user:p%40ss@1.2.3.4:8080") ===
    "http://user:p%40ss@1.2.3.4:8080");

record("descarta esquemas que el agente no puede usar",
    harvest.normalizeEntry("socks5://1.2.3.4:1080") === null &&
    harvest.normalizeEntry("ftp://1.2.3.4:21") === null &&
    harvest.normalizeEntry("http://1.2.3.4") === null &&
    harvest.normalizeEntry("http://1.2.3.4:99999") === null);

record("rechaza loopback y rangos privados",
    harvest.normalizeEntry("127.0.0.1:8899") === null &&
    harvest.normalizeEntry("http://localhost:8080") === null &&
    harvest.normalizeEntry("10.1.2.3:3128") === null &&
    harvest.normalizeEntry("192.168.0.10:8080") === null &&
    harvest.normalizeEntry("172.20.0.1:8080") === null &&
    harvest.normalizeEntry("169.254.1.1:80") === null &&
    harvest.normalizeEntry("100.64.0.1:80") === null);

record("acepta hostnames públicos",
    harvest.normalizeEntry("proxy.example.com:8080") === "http://proxy.example.com:8080");

// --- parseo de fuentes ---------------------------------------------------

record("parsea texto plano con comentarios y duplicados",
    harvest.parseProxyPayload([
        "# lista",
        "1.2.3.4:8080",
        "http://5.6.7.8:3128",
        "1.2.3.4:8080",
        ""
    ].join("\n")).length === 2);

record("parsea el JSON de proxyscrape v4",
    harvest.parseProxyPayload(JSON.stringify({
        proxies: [
            { proxy: "1.2.3.4:8080", protocol: "http" },
            { ip: "5.6.7.8", port: 3128 }
        ]
    })).length === 2);

record("parsea CSV con ip,puerto",
    harvest.parseProxyPayload("1.2.3.4,8080\n5.6.7.8, 3128").length === 2);

record("parsea tablas HTML",
    harvest.parseProxyPayload(
        "<table><tr><td>1.2.3.4</td><td>8080</td><td>US</td></tr>" +
        "<tr><td>5.6.7.8</td><td>3128</td><td>DE</td></tr></table>"
    ).length === 2);

record("una fuente rota no aporta entradas",
    harvest.parseProxyPayload("<<<>>>").length === 0);

// --- ledger y rotación ---------------------------------------------------

const now = Date.UTC(2026, 11, 3, 12, 0, 0);
const pool = ["http://1.2.3.4:8080", "http://5.6.7.8:3128", "http://9.9.9.9:80"];

const ledger = harvest.emptyLedger();
harvest.markUsed(ledger, ["http://1.2.3.4:8080"], now);

record("una salida recién usada no vuelve a salir",
    !harvest.selectCandidates(pool, ledger, { limit: 10, now }).some((item) => item.entry === "http://1.2.3.4:8080"));

record("pasada la ventana de uso vuelve a estar disponible",
    harvest.selectCandidates(pool, ledger, {
        limit: 10,
        now: now + harvest.USED_COOLDOWN_MS + 1000
    }).some((item) => item.entry === "http://1.2.3.4:8080"));

const deadLedger = harvest.emptyLedger();
harvest.recordProbe(deadLedger, "http://5.6.7.8:3128", { ok: false, status: 0, error: "timeout" }, now);

record("una salida que falló el CONNECT no se reintenta de inmediato",
    !harvest.selectCandidates(pool, deadLedger, { limit: 10, now }).some((item) => item.entry === "http://5.6.7.8:3128") &&
    harvest.selectCandidates(pool, deadLedger, {
        limit: 10,
        now: now + harvest.DEAD_COOLDOWN_MS + 1000
    }).some((item) => item.entry === "http://5.6.7.8:3128"));

record("prefiere las nunca probadas",
    harvest.selectCandidates(pool, deadLedger, { limit: 1, now }).length === 1 &&
    harvest.selectCandidates(pool, deadLedger, { limit: 1, now })[0].entry !== "http://5.6.7.8:3128");

record("el orden es determinista con la misma semilla",
    JSON.stringify(harvest.selectCandidates(pool, harvest.emptyLedger(), { limit: 3, now, seed: 7 })) ===
    JSON.stringify(harvest.selectCandidates(pool, harvest.emptyLedger(), { limit: 3, now, seed: 7 })));

// --- archivo -------------------------------------------------------------

record("no escribe un archivo vacío",
    harvest.writeProxyFile(proxyFile, []) === 0 && !fs.existsSync(proxyFile));

record("escribe la lista normalizada",
    harvest.writeProxyFile(proxyFile, ["http://1.2.3.4:8080", "1.2.3.4:8080", "http://5.6.7.8:3128"]) === 2 &&
    harvest.readProxyFile(proxyFile).length === 2);

// --- cosecha con red simulada -------------------------------------------

const sourcePayload = [
    "http://1.2.3.4:8080",
    "http://5.6.7.8:3128",
    "http://9.9.9.9:80",
    "http://8.8.4.4:3128",
    "http://7.7.7.7:8080"
].join("\n");

function fakeFetchFactory({ dead = new Set() } = {}) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        if (String(url).startsWith("https://lista.test/")) {
            return { ok: true, status: 200, text: async () => sourcePayload };
        }
        const target = String(url);
        const dispatcher = init.dispatcher;
        const key = dispatcher ? "probe" : "source";
        if (key === "source") return { ok: true, status: 200, text: async () => sourcePayload };
        return {
            ok: true,
            status: 200,
            body: { cancel: async () => {} }
        };
    };
    return { fetchImpl, calls, dead };
}

const harvestLedger = harvest.emptyLedger();
const fake = fakeFetchFactory();
const result = await harvest.harvest({
    sources: [{ name: "lista-test", url: "https://lista.test/http.txt", scheme: "http" }],
    ledger: harvestLedger,
    limit: 2,
    probeLimit: 5,
    concurrency: 2,
    timeoutMs: 1000,
    now,
    seed: 1,
    fetchImpl: fake.fetchImpl,
    sourceFetchImpl: fake.fetchImpl
});

record("la cosecha devuelve como máximo el tope pedido",
    result.alive.length === 2 &&
    result.stats.unique === 5 &&
    result.stats.sources === 1 &&
    result.stats.bySource["lista-test"].found === 5,
    JSON.stringify(result.stats));

record("el ledger guarda la sonda de cada candidata",
    Object.values(harvestLedger.entries).filter((entry) => entry.lastProbe).length === result.stats.probed &&
    result.stats.probed >= 2,
    JSON.stringify(harvestLedger.entries));

const errorResult = await harvest.harvest({
    sources: [{ name: "caida", url: "https://caida.test/http.txt", scheme: "http" }],
    ledger: harvest.emptyLedger(),
    limit: 2,
    probeLimit: 5,
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
    sourceFetchImpl: async () => { throw new Error("ECONNREFUSED"); },
    now
});

record("una fuente caída se reporta y no rompe la cosecha",
    errorResult.alive.length === 0 &&
    errorResult.stats.bySource.caida.error.includes("ECONNREFUSED"));

// --- reabastecimiento ----------------------------------------------------

fs.writeFileSync(proxyFile, "http://1.2.3.4:8080\nhttp://5.6.7.8:3128\n", "utf8");
const replenishFake = fakeFetchFactory();
const replenished = await harvest.replenishProxyPool({
    file: proxyFile,
    limit: 3,
    min: 3,
    probeLimit: 5,
    concurrency: 2,
    timeoutMs: 1000,
    sources: [{ name: "lista-test", url: "https://lista.test/http.txt", scheme: "http" }],
    fetchImpl: replenishFake.fetchImpl,
    sourceFetchImpl: replenishFake.fetchImpl,
    now
});

record("el reabastecimiento conserva las locales vivas y completa el tope",
    replenished.aliveExisting === 2 &&
    replenished.pool.length === 3 &&
    replenished.pool.includes("http://1.2.3.4:8080") &&
    fs.readFileSync(proxyFile, "utf8").trim().split(/\r?\n/).length === 3,
    JSON.stringify(replenished));

record("el ledger queda junto al archivo de salidas",
    harvest.ledgerPathFor(proxyFile) === path.join(tempDir, harvest.LEDGER_FILE) &&
    fs.existsSync(harvest.ledgerPathFor(proxyFile)));

fs.rmSync(tempDir, { recursive: true, force: true });

if (failed) {
    console.log("proxy-harvest: hay fallos");
    process.exitCode = 1;
} else {
    console.log("proxy-harvest: todo ok");
}
