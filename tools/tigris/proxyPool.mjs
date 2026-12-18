// Pool de proxies del agente: una URL por línea (http://usuario:clave@host:puerto),
// con comentarios con #. Se rota una por cuenta para repartir los límites de IP.
import { existsSync, readFileSync } from "node:fs";

export function loadProxies(file) {
    if (!file || !existsSync(file)) {
        return [];
    }
    return readFileSync(file, "utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"));
}

export function proxyFor(proxies, index) {
    if (!Array.isArray(proxies) || proxies.length === 0) {
        return null;
    }
    const position = Math.max(1, Number(index) || 1) - 1;
    return proxies[position % proxies.length];
}

// Playwright espera server + credenciales separadas.
export function proxySettings(proxyUrl) {
    if (!proxyUrl) {
        return null;
    }
    try {
        const url = new URL(proxyUrl);
        const server = `${url.protocol}//${url.host}`;
        return {
            server,
            ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
            ...(url.password ? { password: decodeURIComponent(url.password) } : {})
        };
    } catch {
        return null;
    }
}
