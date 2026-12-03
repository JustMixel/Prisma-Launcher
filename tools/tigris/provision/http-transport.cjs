// language: Node.js (CommonJS), file: provision/http-transport.cjs, target: Windows, Node >= 20
// Transporte HTTP con la misma regla de proxies que provision-agent.cjs:
//   1. PROVISION_PROXIES (separadas por coma o espacio) manda.
//   2. Si no, PROVISION_PROXY_LIST_PATH o el archivo junto a los secretos.
//   3. Sin lista, sale directo.
// Existe para que las herramientas de preflight hablen desde la misma IP que el
// agente: Auth0 marca la IP del host con 401 requires_verification y el probe
// directo miente sobre el comportamiento real.
"use strict";

const fs = require("node:fs");

const DEFAULT_PROXY_LIST_PATH =
    "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-proxies.txt";

function loadProxyList(env = process.env) {
    const inline = String(env.PROVISION_PROXIES || "")
        .split(/[\s,]+/)
        .map((entry) => entry.trim())
        .filter(Boolean);
    if (inline.length > 0) return [...new Set(inline)];
    const file = env.PROVISION_PROXY_LIST_PATH || DEFAULT_PROXY_LIST_PATH;
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, "utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"));
}

function proxyToken(entry) {
    const url = new URL(entry);
    if (!url.username && !url.password) return "";
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

function stripCredentials(entry) {
    const url = new URL(entry);
    url.username = "";
    url.password = "";
    return url.toString();
}

class HttpTransport {
    constructor({ proxies = [], mode = "auto", logger = () => {} } = {}) {
        this.proxies = proxies;
        this.mode = mode === "direct" || proxies.length === 0 ? "direct" : "proxy";
        this.index = 0;
        this.logger = logger;
        this.undici = null;
        this.dispatchers = new Map();
        this.nativeFetch = globalThis.fetch;
    }

    get list() {
        return this.mode === "direct" ? [] : this.proxies;
    }

    get activeIndex() {
        return this.index;
    }

    get exhausted() {
        return this.mode === "direct" || this.index >= this.proxies.length - 1;
    }

    dispatcherFor(index = this.index) {
        if (this.mode === "direct") return undefined;
        const entry = this.proxies[index];
        if (!entry) return undefined;
        let dispatcher = this.dispatchers.get(index);
        if (!dispatcher) {
            if (!this.undici) {
                // undici es dependencia declarada; el require tardío evita pagar
                // su arranque cuando la corrida va directa.
                this.undici = require("undici");
            }
            const token = proxyToken(entry);
            dispatcher = new this.undici.ProxyAgent({
                uri: stripCredentials(entry),
                ...(token ? { token } : {})
            });
            this.dispatchers.set(index, dispatcher);
        }
        return dispatcher;
    }

    rotate() {
        if (this.mode === "direct") return false;
        if (this.index >= this.proxies.length - 1) return false;
        this.index += 1;
        this.logger(`transporte: rotando a proxy #${this.index + 1}/${this.proxies.length}`);
        return true;
    }

    async fetch(input, init = {}) {
        const dispatcher = this.dispatcherFor();
        if (!dispatcher) return this.nativeFetch(input, init);
        if (!this.undici) this.undici = require("undici");
        return this.undici.fetch(input, { ...init, dispatcher });
    }

    async close() {
        for (const dispatcher of this.dispatchers.values()) {
            await dispatcher.close?.().catch?.(() => {});
        }
        this.dispatchers.clear();
    }
}

function createTransport({ mode = "auto", env = process.env, logger = () => {} } = {}) {
    const proxies = loadProxyList(env);
    return new HttpTransport({ proxies, mode, logger });
}

module.exports = {
    DEFAULT_PROXY_LIST_PATH,
    loadProxyList,
    HttpTransport,
    createTransport
};
