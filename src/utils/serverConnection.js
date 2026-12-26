// Reinos/servidores de Prisma Launcher (small_notes §3).
//
// Contrato: cada instancia expone GET /api/server/info ->
// { id, name, subtitle, protocolVersion, launcherVersion }. El launcher
// nunca se conecta a una base de datos externa: la conexión es siempre una
// API HTTP identificable por su connection string (prisma://host[:puerto]
// o una URL http(s)). Las credenciales embebidas en la cadena se rechazan.

// Al conectar a otro reino la app recarga (para re-resolver la base de la
// API): estas marcas hacen que vuelva a Configuración → Conexión en vez de
// caer en la pestaña inicial, aunque el usuario clickee rápido entre reinos.
export const RETURN_TO_CONNECTION_KEY = "prisma-return-to-connection";
export const CONFIG_TAB_STORAGE_KEY = "prisma-config-tab";

export function markReturnToConnection() {
    try {
        sessionStorage.setItem(RETURN_TO_CONNECTION_KEY, "1");
        localStorage.setItem(CONFIG_TAB_STORAGE_KEY, "conexion");
    } catch {
        // sin almacenamiento: la recarga cae en la pestaña habitual
    }
}

export function consumeReturnToConnection() {
    try {
        const pending = sessionStorage.getItem(RETURN_TO_CONNECTION_KEY) === "1";
        if (pending) {
            sessionStorage.removeItem(RETURN_TO_CONNECTION_KEY);
        }
        return pending;
    } catch {
        return false;
    }
}

export const SERVERS_KEY = "prisma-servers";
export const ACTIVE_SERVER_KEY = "prisma-active-server";
export const SERVER_CHANGED_EVENT = "prisma-server-changed";
export const SUPPORTED_PROTOCOL_VERSIONS = [1];
export const DEFAULT_SERVER_BASE_URL = "https://bison-api.enzonic.dev";
export const SERVER_PROBE_TIMEOUT_MS = 4000;

export const OFFICIAL_SERVER = Object.freeze({
    id: "prisma-main",
    name: "Servidor Principal",
    subtitle: "Created by Prisma",
    baseUrl: DEFAULT_SERVER_BASE_URL,
    official: true,
    protocolVersion: 1
});

// Normaliza un connection string a su base URL (sin barra final). Acepta
// prisma://host[:puerto][/ruta], http(s)://... y host[:puerto]. Devuelve
// null si la cadena es inválida (vacía, con espacios, con credenciales
// embebidas o con un esquema no soportado).
export function parseConnectionString(input)
{
    const raw = String(input || "").trim();
    if (!raw || /\s/.test(raw)) {
        return null;
    }

    let candidate = raw;
    if (candidate.toLowerCase().startsWith("prisma://")) {
        candidate = `http://${candidate.slice("prisma://".length)}`;
    } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
        candidate = `http://${candidate}`;
    }

    let url;
    try {
        url = new URL(candidate);
    } catch {
        return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        return null;
    }
    if (url.username || url.password) {
        return null;
    }
    if (!url.hostname) {
        return null;
    }
    const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
    return `${url.origin}${path}`;
}

export function isCompatibleServer(info)
{
    return Boolean(info)
        && SUPPORTED_PROTOCOL_VERSIONS.includes(Number(info.protocolVersion));
}

function cleanText(value, maxLength)
{
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text ? text.slice(0, maxLength) : "";
}

// Sanea la metadata que devuelve /api/server/info. Sin nombre válido se
// usa la base URL como etiqueta provisional (nunca se inventa un nombre).
export function normalizeServerInfo(raw, baseUrl)
{
    const info = raw && typeof raw === "object" ? raw : {};
    const name = cleanText(info.name, 80);
    return {
        ...(typeof info.id === "string" && info.id.trim() ? { id: info.id.trim().slice(0, 80) } : {}),
        name: name || baseUrl,
        subtitle: cleanText(info.subtitle, 120),
        protocolVersion: Number(info.protocolVersion) || 0,
        launcherVersion: cleanText(info.launcherVersion, 40)
    };
}

// Sonda real de disponibilidad: GET {base}/api/server/info con timeout.
export async function probeServer(baseUrl, { timeoutMs = SERVER_PROBE_TIMEOUT_MS, fetchImpl = fetch } = {})
{
    const base = parseConnectionString(baseUrl);
    if (!base) {
        return { online: false, baseUrl: String(baseUrl || ""), info: null, compatible: false, error: "invalid" };
    }
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const response = await fetchImpl(`${base}/api/server/info`, {
            signal: controller?.signal,
            headers: { Accept: "application/json" }
        });
        if (!response.ok) {
            return { online: false, baseUrl: base, info: null, compatible: false, error: `http_${response.status}` };
        }
        const info = normalizeServerInfo(await response.json(), base);
        return { online: true, baseUrl: base, info, compatible: isCompatibleServer(info), error: null };
    } catch (error) {
        return { online: false, baseUrl: base, info: null, compatible: false, error: error?.name === "AbortError" ? "timeout" : "network" };
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

function memoryStorage()
{
    const data = new Map();
    return {
        getItem: (key) => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => data.set(key, String(value)),
        removeItem: (key) => data.delete(key)
    };
}

export function createMemoryStorage()
{
    return memoryStorage();
}

function storageOrDefault(storage)
{
    if (storage) {
        return storage;
    }
    try {
        return typeof localStorage !== "undefined" ? localStorage : memoryStorage();
    } catch {
        return memoryStorage();
    }
}

function parseStoredServers(text)
{
    try {
        const parsed = JSON.parse(text || "[]");
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed
            .map((entry) => {
                if (!entry || typeof entry !== "object") {
                    return null;
                }
                const baseUrl = parseConnectionString(entry.baseUrl);
                if (!baseUrl) {
                    return null;
                }
                return {
                    id: cleanText(entry.id, 80) || baseUrl,
                    name: cleanText(entry.name, 80) || baseUrl,
                    subtitle: cleanText(entry.subtitle, 120),
                    baseUrl,
                    official: entry.official === true,
                    protocolVersion: Number(entry.protocolVersion) || 0
                };
            })
            .filter(Boolean);
    } catch {
        return [];
    }
}

// La lista siempre incluye al Servidor Principal primero (preregistrado,
// nunca eliminable) y deduplica por base URL y por slug: ningún reino externo
// puede usar un identificador ya tomado (p. ej. prisma-main).
export function loadServers(storage)
{
    const saved = parseStoredServers(storageOrDefault(storage).getItem(SERVERS_KEY));
    const seen = new Set([OFFICIAL_SERVER.baseUrl]);
    const seenIds = new Set([OFFICIAL_SERVER.id]);
    const rest = saved.filter((server) => {
        if (server.baseUrl === OFFICIAL_SERVER.baseUrl || seen.has(server.baseUrl) || seenIds.has(server.id)) {
            return false;
        }
        seen.add(server.baseUrl);
        seenIds.add(server.id);
        return true;
    });
    return [OFFICIAL_SERVER, ...rest];
}

export function saveServers(servers, storage)
{
    const target = storageOrDefault(storage);
    const external = parseStoredServers(JSON.stringify(
        (servers || []).filter((server) => server && !server.official)
    ));
    const seen = new Set();
    const unique = external.filter((server) => {
        if (server.baseUrl === OFFICIAL_SERVER.baseUrl || seen.has(server.baseUrl)) {
            return false;
        }
        seen.add(server.baseUrl);
        return true;
    });
    target.setItem(SERVERS_KEY, JSON.stringify(unique));
    notifyServersChanged();
    return [OFFICIAL_SERVER, ...unique];
}

export function upsertServer(servers, server)
{
    const baseUrl = parseConnectionString(server?.baseUrl);
    if (!baseUrl) {
        return servers;
    }
    const list = servers || [];
    const entry = { ...server, baseUrl };
    const incomingId = cleanText(entry.id, 80) || baseUrl;
    // Ningún reino usa un slug ya tomado: el principal es prisma-main y un
    // externo no puede suplantarlo (mismo id, otra URL).
    if (list.some((item) => item.id === incomingId && item.baseUrl !== baseUrl)) {
        return servers;
    }
    const index = list.findIndex((item) => item.baseUrl === baseUrl);
    if (index === -1) {
        return [...list, { ...entry, id: incomingId }];
    }
    const next = [...list];
    next[index] = {
        ...next[index],
        ...entry,
        id: next[index].official ? next[index].id : incomingId,
        official: next[index].official === true
    };
    return next;
}

export function removeServer(servers, id)
{
    return servers.filter((server) => server.official || server.id !== id);
}

export function loadActiveServer(storage)
{
    try {
        const parsed = JSON.parse(storageOrDefault(storage).getItem(ACTIVE_SERVER_KEY) || "null");
        const baseUrl = parseConnectionString(parsed?.baseUrl);
        if (baseUrl) {
            return {
                id: cleanText(parsed.id, 80) || baseUrl,
                name: cleanText(parsed.name, 80) || baseUrl,
                subtitle: cleanText(parsed.subtitle, 120),
                baseUrl,
                official: parsed.official === true,
                protocolVersion: Number(parsed.protocolVersion) || 0
            };
        }
    } catch {
        // cae al oficial
    }
    return OFFICIAL_SERVER;
}

export function setActiveServer(server, storage)
{
    const target = storageOrDefault(storage);
    const baseUrl = parseConnectionString(server?.baseUrl) || OFFICIAL_SERVER.baseUrl;
    const active = baseUrl === OFFICIAL_SERVER.baseUrl
        ? OFFICIAL_SERVER
        : {
            id: cleanText(server.id, 80) || baseUrl,
            name: cleanText(server.name, 80) || baseUrl,
            subtitle: cleanText(server.subtitle, 120),
            baseUrl,
            official: false,
            protocolVersion: Number(server.protocolVersion) || 0
        };
    target.setItem(ACTIVE_SERVER_KEY, JSON.stringify(active));
    if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(SERVER_CHANGED_EVENT));
    }
    return active;
}

export function notifyServersChanged()
{
    if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(SERVER_CHANGED_EVENT));
    }
}
