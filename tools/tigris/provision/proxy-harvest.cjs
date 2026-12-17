// language: JavaScript, file: proxy-harvest.cjs
// Buscador de salidas para el aprovisionamiento.
//
// Descarga listas públicas que rotan en cada recarga, normaliza y deduplica
// las entradas, descarta las que ya se usaron (ledger local) y valida cada
// candidata con un CONNECT real contra el host de la consola. Sólo las que
// responden 2xx/3xx se escriben en provision-proxies.txt.
//
// El ledger vive al lado de la lista y guarda la huella de cada salida
// (scheme://host:port), nunca credenciales: `usedAt` es lo que hace que la
// siguiente búsqueda traiga un set distinto.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { ProxyAgent, fetch: undiciFetch } = require("undici");

const LEDGER_VERSION = 1;
const LEDGER_FILE = "provision-proxy-ledger.json";
const DEFAULT_TARGET = "https://console.storage.dev/";
const DEFAULT_LIMIT = 12;
// Las listas públicas rinden ~4% de salidas vivas: 400 candidatas dejan un
// margen real para completar 12 sin agotar el tiempo del botón.
const DEFAULT_PROBE_LIMIT = 400;
const DEFAULT_CONCURRENCY = 48;
const DEFAULT_TIMEOUT_MS = 6000;
const DEFAULT_SOURCE_TIMEOUT_MS = 20000;
// Una salida recién puesta en uso no vuelve a salir hasta que pase la ventana:
// eso es la rotación entre corridas, no un simple shuffle.
const USED_COOLDOWN_MS = 6 * 60 * 60 * 1000;
// Un CONNECT rechazado no se reintenta de inmediato; el proxy puede revivir.
const DEAD_COOLDOWN_MS = 30 * 60 * 1000;
const LEDGER_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const LEDGER_MAX_ENTRIES = 20000;
const SUPPORTED_SCHEMES = new Set(["http", "https"]);
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Listas verificadas desde este equipo (diciembre 2026). Todas devuelven texto
// plano o JSON y rotan el set en cada petición. `PROVISION_PROXY_SOURCES` o
// `--sources=<archivo>` reemplazan este catálogo sin tocar código.
const DEFAULT_SOURCES = [
    {
        name: "proxyscrape-v4",
        url: "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=http&proxy_format=ipport&format=text&timeout=10000",
        scheme: "http"
    },
    {
        name: "thespeedx",
        url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
        scheme: "http"
    },
    {
        name: "monosans",
        url: "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
        scheme: "http"
    },
    {
        name: "proxifly",
        url: "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/http/data.txt",
        scheme: "http"
    },
    {
        name: "shiftytr",
        url: "https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/http.txt",
        scheme: "http"
    },
    {
        name: "proxy-list.download",
        url: "https://www.proxy-list.download/api/v1/get?type=http",
        scheme: "http"
    },
    {
        name: "proxyspace",
        url: "https://proxyspace.pro/http.txt",
        scheme: "http"
    },
    {
        name: "openproxylist",
        url: "https://api.openproxylist.xyz/http.txt",
        scheme: "http"
    }
];

function emptyLedger() {
    return { version: LEDGER_VERSION, updatedAt: null, entries: {} };
}

// Rango privado, loopback, link-local, CGNAT y multicast. Un relay local
// (127.0.0.1:8899) no sirve como salida: expone la IP del host.
function isBlockedHost(host) {
    const value = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
    if (!value) return true;
    if (value === "localhost" || value.endsWith(".local") || value.endsWith(".internal")) return true;
    if (value.includes(":")) {
        // IPv6: loopback, link-local, ULA y mapeadas de IPv4 privado.
        if (value === "::1" || value === "::") return true;
        if (/^fe80:/.test(value) || /^f[cd][0-9a-f]{2}:/.test(value)) return true;
        return false;
    }
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return false;
    const octets = value.split(".").map(Number);
    if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
}

// Acepta `host:port`, `scheme://host:port` y `scheme://user:pass@host:port`.
// Devuelve la forma canónica o null. Sólo http/https: el fetch del agente usa
// ProxyAgent de undici, que no habla SOCKS.
function normalizeEntry(raw, defaultScheme = "http") {
    let text = String(raw == null ? "" : raw).trim().replace(/^["'`]|["'`]$/g, "");
    if (!text || text.startsWith("#")) return null;
    text = text.replace(/\s+/g, "");
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
        const scheme = SUPPORTED_SCHEMES.has(String(defaultScheme).toLowerCase())
            ? String(defaultScheme).toLowerCase()
            : "http";
        text = `${scheme}://${text}`;
    }
    // El puerto se lee del texto: WHATWG URL borra el puerto por defecto
    // (:80 en http, :443 en https) y la lista quedaría sin salida.
    const authority = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[/?#]/)[0];
    const portMatch = authority.match(/:(\d{1,5})$/);
    if (!portMatch) return null;
    const port = Number(portMatch[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    let url;
    try {
        url = new URL(text);
    } catch {
        return null;
    }
    const scheme = url.protocol.replace(/:$/, "").toLowerCase();
    if (!SUPPORTED_SCHEMES.has(scheme)) return null;
    const host = url.hostname.toLowerCase();
    if (!host || isBlockedHost(host)) return null;
    if (url.username || url.password) {
        const user = encodeURIComponent(decodeURIComponent(url.username));
        const pass = encodeURIComponent(decodeURIComponent(url.password));
        if (!user || !pass) return null;
        return `${scheme}://${user}:${pass}@${host}:${port}`;
    }
    return `${scheme}://${host}:${port}`;
}

// Huella estable para el ledger y para deduplicar: sin credenciales.
function proxyKey(entry) {
    const normalized = normalizeEntry(entry);
    if (!normalized) return String(entry || "").trim().toLowerCase();
    return normalized.replace(/^([a-z]+:\/\/)[^@/]*@/, "$1");
}

function stripTags(value) {
    return String(value || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/\s+/g, " ")
        .trim();
}

// Tablas HTML (free-proxy-list y similares): busca una celda con IP y la
// siguiente celda numérica como puerto.
function parseHtmlTable(text) {
    const entries = [];
    const rows = String(text).match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (const row of rows) {
        const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)]
            .map((match) => stripTags(match[1]));
        if (cells.length < 2) continue;
        const ipIndex = cells.findIndex((cell) =>
            /^\d{1,3}(\.\d{1,3}){3}$/.test(cell) || /^[0-9a-f:]{6,}$/i.test(cell));
        if (ipIndex < 0) continue;
        const port = cells.slice(ipIndex + 1).find((cell) => /^\d{2,5}$/.test(cell));
        if (!port) continue;
        entries.push(`${cells[ipIndex]}:${port}`);
    }
    return entries;
}

function parseJsonPayload(value, out = []) {
    if (value == null) return out;
    if (typeof value === "string") {
        out.push(value);
        return out;
    }
    if (Array.isArray(value)) {
        for (const item of value) parseJsonPayload(item, out);
        return out;
    }
    if (typeof value !== "object") return out;
    if (typeof value.proxy === "string") out.push(value.proxy);
    else if (value.ip && value.port) out.push(`${value.ip}:${value.port}`);
    for (const key of ["data", "proxies", "list", "items", "results", "rows"]) {
        if (value[key] != null) parseJsonPayload(value[key], out);
    }
    return out;
}

// Devuelve la lista cruda de una fuente, sin normalizar todavía.
function parseProxyPayload(text, { scheme = "http" } = {}) {
    const raw = String(text || "").trim();
    if (!raw) return [];
    const out = [];
    if (raw.startsWith("{") || raw.startsWith("[")) {
        try {
            out.push(...parseJsonPayload(JSON.parse(raw)));
        } catch {
            // JSON truncado: se intenta igual línea por línea.
        }
    }
    if (out.length === 0 && /<tr[\s>]/i.test(raw)) {
        out.push(...parseHtmlTable(raw));
    }
    if (out.length === 0) {
        for (const line of raw.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) continue;
            // CSV/TSV con columnas: se prueban los dos primeros campos.
            const fields = trimmed.split(/[;,\t]/).map((field) => field.trim()).filter(Boolean);
            if (fields.length > 1 && /^\d{1,5}$/.test(fields[1])) {
                out.push(`${fields[0]}:${fields[1]}`);
                continue;
            }
            // Línea con varias entradas separadas por espacios.
            const tokens = trimmed.split(/\s+/).filter(Boolean);
            if (tokens.length > 1) out.push(...tokens);
            else out.push(trimmed);
        }
    }
    const entries = [];
    const seen = new Set();
    for (const item of out) {
        const entry = normalizeEntry(item, scheme);
        if (!entry) continue;
        const key = proxyKey(entry);
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push(entry);
    }
    return entries;
}

function dedupe(entries) {
    const out = [];
    const seen = new Set();
    for (const entry of entries || []) {
        const key = proxyKey(entry);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(entry);
    }
    return out;
}

function readProxyFile(file) {
    try {
        return dedupe(String(fs.readFileSync(file, "utf8"))
            .split(/\r?\n/)
            .map((line) => normalizeEntry(line))
            .filter(Boolean));
    } catch {
        return [];
    }
}

// Escritura atómica. Nunca deja el archivo vacío: si no hay salidas, el pool
// anterior se conserva intacto.
function writeProxyFile(file, entries) {
    const list = dedupe((entries || []).map((entry) => normalizeEntry(entry)).filter(Boolean));
    if (list.length === 0) return 0;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${list.join("\n")}\n`, "utf8");
    fs.renameSync(tmp, file);
    return list.length;
}

function ledgerPathFor(file) {
    return path.join(path.dirname(file), LEDGER_FILE);
}

function loadLedger(file) {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!parsed || typeof parsed !== "object" || typeof parsed.entries !== "object") {
            return emptyLedger();
        }
        return {
            version: LEDGER_VERSION,
            updatedAt: parsed.updatedAt || null,
            entries: parsed.entries
        };
    } catch {
        return emptyLedger();
    }
}

function pruneLedger(ledger, now = Date.now()) {
    const entries = Object.entries(ledger.entries || {});
    if (entries.length <= LEDGER_MAX_ENTRIES) {
        const fresh = {};
        for (const [key, record] of entries) {
            const stamp = Number(record?.lastSeen || record?.firstSeen || 0);
            if (stamp && now - stamp > LEDGER_MAX_AGE_MS) continue;
            fresh[key] = record;
        }
        ledger.entries = fresh;
        return ledger;
    }
    entries.sort((a, b) => Number(b[1]?.lastSeen || 0) - Number(a[1]?.lastSeen || 0));
    ledger.entries = Object.fromEntries(entries.slice(0, LEDGER_MAX_ENTRIES));
    return ledger;
}

function saveLedger(file, ledger) {
    try {
        ledger.updatedAt = new Date().toISOString();
        pruneLedger(ledger);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, `${JSON.stringify(ledger)}\n`, "utf8");
        fs.renameSync(tmp, file);
        return true;
    } catch {
        return false;
    }
}

function recordProbe(ledger, entry, result, now = Date.now()) {
    const key = proxyKey(entry);
    if (!key) return;
    const record = ledger.entries[key] || (ledger.entries[key] = { firstSeen: now });
    record.lastSeen = now;
    record.lastProbe = now;
    record.probes = (Number(record.probes) || 0) + 1;
    if (result?.ok) {
        record.lastAlive = now;
        record.failures = 0;
        record.lastStatus = Number(result.status) || 0;
    } else {
        record.failures = (Number(record.failures) || 0) + 1;
        record.lastError = String(result?.error || "sin respuesta").slice(0, 80);
    }
    return record;
}

function markUsed(ledger, entries, now = Date.now()) {
    for (const entry of entries || []) {
        const key = proxyKey(entry);
        if (!key) continue;
        const record = ledger.entries[key] || (ledger.entries[key] = { firstSeen: now });
        record.lastSeen = now;
        record.usedAt = now;
    }
    return ledger;
}

// Orden de preferencia: nunca probadas, luego las probadas hace más tiempo.
// El desempate por hash(seed + clave) rota el set entre búsquedas sin perder
// determinismo dentro de una misma corrida.
function selectCandidates(entries, ledger, {
    limit = DEFAULT_PROBE_LIMIT,
    now = Date.now(),
    seed = 0,
    cooldownMs = USED_COOLDOWN_MS,
    deadCooldownMs = DEAD_COOLDOWN_MS
} = {}) {
    const scored = [];
    const seen = new Set();
    for (const entry of entries || []) {
        const key = proxyKey(entry);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const record = ledger?.entries?.[key];
        if (record) {
            if (Number(record.usedAt) && now - Number(record.usedAt) < cooldownMs) continue;
            if (Number(record.failures) > 0 && Number(record.lastProbe) &&
                now - Number(record.lastProbe) < deadCooldownMs) continue;
        }
        scored.push({
            entry,
            key,
            lastProbe: Number(record?.lastProbe) || 0,
            tie: crypto.createHash("sha256").update(`${seed}:${key}`).digest("hex")
        });
    }
    scored.sort((a, b) => (a.lastProbe - b.lastProbe) || a.tie.localeCompare(b.tie));
    return scored.slice(0, Math.max(0, Number(limit) || 0));
}

// Un CONNECT real contra el host de la consola. 2xx/3xx = la salida enruta;
// 407/403 = el túnel responde pero la salida no sirve para el alta.
async function probeProxy(entry, {
    target = DEFAULT_TARGET,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = undiciFetch
} = {}) {
    const started = Date.now();
    let dispatcher = null;
    try {
        const url = new URL(entry);
        let token = null;
        if (url.username || url.password) {
            const user = decodeURIComponent(url.username);
            const pass = decodeURIComponent(url.password);
            token = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
        }
        dispatcher = new ProxyAgent({
            uri: `${url.protocol}//${url.host}`,
            ...(token ? { token } : {}),
            connect: { timeout: timeoutMs }
        });
        const response = await fetchImpl(target, {
            dispatcher,
            redirect: "manual",
            signal: AbortSignal.timeout(timeoutMs),
            headers: { "user-agent": USER_AGENT, accept: "text/html,*/*" }
        });
        const status = response.status;
        try {
            await response.body?.cancel();
        } catch {
            // El cuerpo puede venir ya consumido por el redirect.
        }
        return {
            ok: status >= 200 && status < 400,
            status,
            latencyMs: Date.now() - started
        };
    } catch (error) {
        return {
            ok: false,
            status: 0,
            latencyMs: Date.now() - started,
            error: String(error?.code || error?.message || error).slice(0, 120)
        };
    } finally {
        if (dispatcher) {
            try {
                // destroy() corta el socket del CONNECT colgado; close() espera
                // a que el socket termine y convierte una salida muerta en 60 s
                // de espera por sonda.
                dispatcher.destroy();
            } catch {
                // Cerrar un agente ya cerrado no es accionable.
            }
        }
    }
}

// Pool de promesas con tope de concurrencia y corte temprano.
async function mapPool(items, concurrency, worker, shouldStop = () => false) {
    const list = Array.isArray(items) ? items : [];
    const results = new Array(list.length);
    let cursor = 0;
    const size = Math.max(1, Math.min(Number(concurrency) || 1, list.length || 1));
    const runners = Array.from({ length: size }, async () => {
        for (;;) {
            if (shouldStop()) return;
            const index = cursor;
            cursor += 1;
            if (index >= list.length) return;
            results[index] = await worker(list[index], index);
        }
    });
    await Promise.all(runners);
    return results;
}

async function fetchSource(source, {
    timeoutMs = DEFAULT_SOURCE_TIMEOUT_MS,
    fetchImpl = undiciFetch
} = {}) {
    try {
        const response = await fetchImpl(source.url, {
            signal: AbortSignal.timeout(timeoutMs),
            redirect: "follow",
            headers: { "user-agent": USER_AGENT, accept: "text/plain,text/html,*/*" }
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const text = await response.text();
        return { source: source.name, entries: parseProxyPayload(text, { scheme: source.scheme }), error: null };
    } catch (error) {
        return {
            source: source.name,
            entries: [],
            error: String(error?.message || error).slice(0, 120)
        };
    }
}

function loadSources(file = null) {
    const configured = file || process.env.PROVISION_PROXY_SOURCES || "";
    if (!configured) return DEFAULT_SOURCES.map((source) => ({ ...source }));
    try {
        const parsed = JSON.parse(fs.readFileSync(configured, "utf8"));
        const list = Array.isArray(parsed) ? parsed : parsed?.sources;
        if (!Array.isArray(list) || list.length === 0) return DEFAULT_SOURCES.map((source) => ({ ...source }));
        return list
            .filter((source) => source && typeof source.url === "string")
            .map((source, index) => ({
                name: String(source.name || `fuente-${index + 1}`).slice(0, 60),
                url: source.url,
                scheme: SUPPORTED_SCHEMES.has(String(source.scheme || "http")) ? String(source.scheme) : "http"
            }));
    } catch {
        return DEFAULT_SOURCES.map((source) => ({ ...source }));
    }
}

// Núcleo: fuentes -> normalizar -> deduplicar -> seleccionar -> probar.
async function harvest({
    sources = DEFAULT_SOURCES,
    ledger = emptyLedger(),
    limit = DEFAULT_LIMIT,
    probeLimit = DEFAULT_PROBE_LIMIT,
    concurrency = DEFAULT_CONCURRENCY,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    sourceTimeoutMs = DEFAULT_SOURCE_TIMEOUT_MS,
    target = DEFAULT_TARGET,
    seed = Date.now(),
    now = Date.now(),
    fetchImpl = undiciFetch,
    sourceFetchImpl = undiciFetch,
    log = () => {}
} = {}) {
    const started = Date.now();
    const bySource = {};
    const collected = [];
    const sourceResults = await mapPool(
        sources,
        Math.min(6, Math.max(1, sources.length)),
        (source) => fetchSource(source, { timeoutMs: sourceTimeoutMs, fetchImpl: sourceFetchImpl })
    );
    for (const result of sourceResults) {
        if (!result) continue;
        bySource[result.source] = { found: result.entries.length, error: result.error };
        if (result.error) log("proxy", `fuente ${result.source}: ${result.error}`);
        collected.push(...result.entries);
    }
    const unique = dedupe(collected);

    const candidates = selectCandidates(unique, ledger, {
        limit: probeLimit,
        now,
        seed
    });
    const alive = [];
    let probed = 0;
    let dead = 0;
    await mapPool(candidates, concurrency, async (candidate) => {
        if (alive.length >= limit) return;
        probed += 1;
        const probe = await probeProxy(candidate.entry, { target, timeoutMs, fetchImpl });
        recordProbe(ledger, candidate.entry, probe, Date.now());
        if (probe.ok) {
            if (alive.length < limit) alive.push(candidate.entry);
        } else {
            dead += 1;
        }
    }, () => alive.length >= limit);

    return {
        alive,
        stats: {
            sources: sources.length,
            parsed: collected.length,
            unique: unique.length,
            candidates: candidates.length,
            probed,
            alive: alive.length,
            dead,
            durationMs: Date.now() - started,
            bySource
        },
        ledger
    };
}

// Abastecimiento para el agente: conserva las salidas vivas que ya estaban en
// el archivo, descarta las muertas y completa hasta `limit` con salidas nuevas.
async function replenishProxyPool({
    file,
    limit = DEFAULT_LIMIT,
    min = Math.min(DEFAULT_LIMIT, 6),
    probeLimit = DEFAULT_PROBE_LIMIT,
    concurrency = DEFAULT_CONCURRENCY,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    sources = null,
    log = () => {},
    fetchImpl = undiciFetch,
    sourceFetchImpl = undiciFetch,
    now = Date.now()
} = {}) {
    if (!file) throw new Error("replenishProxyPool necesita la ruta de la lista");
    const ledgerFile = ledgerPathFor(file);
    const ledger = loadLedger(ledgerFile);
    const existing = readProxyFile(file);
    const aliveExisting = [];
    await mapPool(existing, Math.min(DEFAULT_CONCURRENCY, Math.max(1, existing.length)), async (entry) => {
        const probe = await probeProxy(entry, { timeoutMs, fetchImpl });
        recordProbe(ledger, entry, probe, Date.now());
        if (probe.ok) aliveExisting.push(entry);
    });
    log("proxy", `salidas locales: ${aliveExisting.length}/${existing.length} responden`);

    let result = { alive: [], stats: { alive: 0, probed: 0 } };
    if (aliveExisting.length < min) {
        result = await harvest({
            sources: sources || loadSources(),
            ledger,
            limit: Math.max(1, limit - aliveExisting.length),
            probeLimit,
            concurrency,
            timeoutMs,
            now,
            fetchImpl,
            sourceFetchImpl,
            log
        });
    }
    const pool = dedupe([...aliveExisting, ...result.alive]).slice(0, limit);
    if (pool.length > 0) {
        writeProxyFile(file, pool);
        markUsed(ledger, pool, now);
    }
    saveLedger(ledgerFile, ledger);
    return {
        pool,
        existing: existing.length,
        aliveExisting: aliveExisting.length,
        harvested: result.alive.length,
        stats: result.stats
    };
}

module.exports = {
    DEFAULT_SOURCES,
    DEFAULT_TARGET,
    DEFAULT_LIMIT,
    DEFAULT_PROBE_LIMIT,
    DEFAULT_CONCURRENCY,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_SOURCE_TIMEOUT_MS,
    USED_COOLDOWN_MS,
    DEAD_COOLDOWN_MS,
    LEDGER_FILE,
    emptyLedger,
    isBlockedHost,
    normalizeEntry,
    proxyKey,
    parseHtmlTable,
    parseProxyPayload,
    dedupe,
    readProxyFile,
    writeProxyFile,
    ledgerPathFor,
    loadLedger,
    saveLedger,
    recordProbe,
    markUsed,
    selectCandidates,
    probeProxy,
    mapPool,
    fetchSource,
    loadSources,
    harvest,
    replenishProxyPool
};
