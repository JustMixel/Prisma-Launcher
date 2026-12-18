// Recolección automática de proxies: baja listas públicas, valida cada uno con
// una petición real a través suyo y deja sólo los que responden y devuelven IP.
//
// ADVERTENCIA: un proxy público NO es "totalmente seguro": puede ver metadata,
// bloquear o alterar peticiones. El HTTPS protege el contenido en tránsito,
// no la disponibilidad ni la confianza del intermediario. Para seguridad real
// conviene un proxy propio o de pago (se cargan igual en proxies.txt).
import { writeFileSync } from "node:fs";

export const DEFAULT_PROXY_SOURCES = [
    "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
    "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt"
];

// Normaliza listas "host:puerto" (o URLs) a URLs http:// únicas y sin credenciales.
export function parseProxyList(text) {
    const found = new Set();
    for (const raw of String(text || "").split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) {
            continue;
        }
        const candidate = /^https?:\/\//i.test(line) ? line : `http://${line}`;
        try {
            const url = new URL(candidate);
            if (!url.hostname || !url.port) {
                continue;
            }
            found.add(`http://${url.host}`);
        } catch {
            // línea inválida
        }
    }
    return [...found];
}

// Valida el proxy con una petición real a través suyo y devuelve su IP de
// salida (evidencia de que es utilizable), o null.
export async function validateProxy(proxyUrl, { require, timeoutMs = 8000, target = "https://api.ipify.org?format=json" } = {}) {
    const { ProxyAgent } = require("undici");
    const agent = new ProxyAgent(proxyUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(target, { dispatcher: agent, signal: controller.signal });
        if (!response.ok) {
            return null;
        }
        const text = await response.text();
        return text ? { proxy: proxyUrl, exit: text.slice(0, 80) } : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
        // Cierra los sockets keep-alive del proxy para que el proceso termine.
        await agent.close().catch(() => {});
    }
}

// Junta candidatos de las fuentes, valida con concurrencia acotada y corta al
// llegar al límite de proxies útiles.
export async function harvestProxies({
    sources = DEFAULT_PROXY_SOURCES,
    require,
    limit = 15,
    sample = 150,
    concurrency = 8,
    timeoutMs = 8000,
    onFound = null
} = {}) {
    const candidates = new Set();
    for (const source of sources) {
        try {
            const response = await fetch(source);
            if (!response.ok) {
                continue;
            }
            for (const proxy of parseProxyList(await response.text())) {
                candidates.add(proxy);
            }
        } catch {
            // fuente caída: sigue con las demás
        }
        if (candidates.size >= sample) {
            break;
        }
    }

    const queue = [...candidates].slice(0, sample);
    const working = [];
    let cursor = 0;
    async function worker() {
        while (cursor < queue.length && working.length < limit) {
            const proxy = queue[cursor];
            cursor += 1;
            const result = await validateProxy(proxy, { require, timeoutMs });
            if (result) {
                working.push(result);
                onFound?.(result);
            }
        }
    }
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
    return working.slice(0, limit);
}

export function writeProxyFile(file, proxies) {
    const lines = [
        "# Proxies del agente Tigris (generado; una URL por línea).",
        "# Públicos: pueden ver metadata y bloquear. Para seguridad real, usa propios o de pago.",
        ...proxies
    ];
    writeFileSync(file, `${lines.join("\n")}\n`, "utf8");
}
