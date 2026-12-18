import { readFileSync } from "node:fs";
import {
    OFFICIAL_SERVER,
    SUPPORTED_PROTOCOL_VERSIONS,
    createMemoryStorage,
    isCompatibleServer,
    loadActiveServer,
    loadServers,
    normalizeServerInfo,
    parseConnectionString,
    probeServer,
    removeServer,
    saveServers,
    setActiveServer,
    upsertServer
} from "../src/utils/serverConnection.js";
import { GLOBAL_FOUNDER_SUBJECT, isGlobalFounder } from "../src/utils/roles.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

record("el Servidor Principal viene preregistrado con su subtítulo oficial",
    OFFICIAL_SERVER.name === "Servidor Principal"
    && OFFICIAL_SERVER.subtitle === "Created by Prisma"
    && OFFICIAL_SERVER.official === true
    && loadServers(createMemoryStorage())[0].baseUrl === OFFICIAL_SERVER.baseUrl);

record("parseConnectionString normaliza prisma://, URLs y host:puerto",
    parseConnectionString("prisma://localhost:3000") === "http://localhost:3000"
    && parseConnectionString("prisma://ejemplo.com:8443/reino/") === "http://ejemplo.com:8443/reino"
    && parseConnectionString("https://ejemplo.com/") === "https://ejemplo.com"
    && parseConnectionString("localhost:3100") === "http://localhost:3100"
    && parseConnectionString("  http://localhost:3000  ") === "http://localhost:3000");

record("parseConnectionString rechaza cadenas inválidas o con credenciales",
    parseConnectionString("") === null
    && parseConnectionString("   ") === null
    && parseConnectionString("no es una cadena") === null
    && parseConnectionString("ftp://ejemplo.com") === null
    && parseConnectionString("https://usuario:clave@ejemplo.com") === null
    && parseConnectionString(null) === null);

record("la sonda usa /api/server/info, respeta el timeout y clasifica errores",
    await (async () => {
        let seenUrl = null;
        const ok = await probeServer("prisma://localhost:3000", {
            fetchImpl: async (url) => {
                seenUrl = url;
                return { ok: true, status: 200, json: async () => ({ id: "x", name: "Reino X", subtitle: "Sub", protocolVersion: 1 }) };
            }
        });
        const notFound = await probeServer("http://localhost:9", {
            fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
        });
        const boom = await probeServer("http://localhost:9", {
            fetchImpl: async () => { throw new Error("ECONNREFUSED"); }
        });
        const badVersion = await probeServer("http://localhost:3000", {
            fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ name: "Viejo", protocolVersion: 99 }) })
        });
        return seenUrl === "http://localhost:3000/api/server/info"
            && ok.online === true
            && ok.info.name === "Reino X"
            && ok.compatible === true
            && notFound.online === false && notFound.error === "http_404"
            && boom.online === false && boom.error === "network"
            && badVersion.online === true && badVersion.compatible === false;
    })());

record("normalizeServerInfo e isCompatibleServer sanean la metadata",
    normalizeServerInfo({ name: "  Reino   Y ", subtitle: "a".repeat(200), protocolVersion: "1" }, "http://x").name === "Reino Y"
    && normalizeServerInfo({}, "http://x").name === "http://x"
    && isCompatibleServer({ protocolVersion: 1 }) === true
    && isCompatibleServer({ protocolVersion: 2 }) === false
    && SUPPORTED_PROTOCOL_VERSIONS.includes(1));

record("el registro persiste, deduplica por base URL y protege al oficial",
    (() => {
        const storage = createMemoryStorage();
        let servers = loadServers(storage);
        servers = upsertServer(servers, { id: "a", name: "A", subtitle: "", baseUrl: "prisma://localhost:3100" });
        servers = upsertServer(servers, { id: "a2", name: "A2", subtitle: "", baseUrl: "http://localhost:3100" });
        servers = saveServers(servers, storage);
        const reloaded = loadServers(storage);
        const afterRemove = removeServer(reloaded, "a2");
        return reloaded.length === 2
            && reloaded[1].name === "A2"
            && reloaded[0].official === true
            && afterRemove.length === 1
            && afterRemove[0].official === true
            && removeServer(reloaded, OFFICIAL_SERVER.id).length === 2;
    })());

record("ningún reino externo puede tomar un slug ya usado (prisma-main incluido)",
    (() => {
        const servers = loadServers(createMemoryStorage());
        const spoof = upsertServer(servers, { id: OFFICIAL_SERVER.id, name: "Falso", subtitle: "", baseUrl: "prisma://localhost:3100" });
        const withOne = upsertServer(servers, { id: "reino-a", name: "A", subtitle: "", baseUrl: "prisma://localhost:3100" });
        const duplicated = upsertServer(withOne, { id: "reino-a", name: "A bis", subtitle: "", baseUrl: "prisma://localhost:3200" });
        const official = upsertServer(servers, { ...OFFICIAL_SERVER, name: "Renombrado" });
        return spoof.length === 1
            && duplicated.length === 2
            && official.length === 1
            && official[0].official === true
            && official[0].id === OFFICIAL_SERVER.id;
    })());

record("la dirección del Servidor Principal no se muestra en Conexión",
    source("../src/components/ConnectionSettings.jsx").includes("{!server.official && <small className={styles.url}>{server.baseUrl}</small>}")
    && source("../src/components/ConnectionSettings.jsx").includes('t("conn.slugTaken")'));

record("el reino activo persiste entre sesiones y vuelve al oficial por defecto",
    (() => {
        const storage = createMemoryStorage();
        const initial = loadActiveServer(storage);
        const external = { id: "b", name: "B", subtitle: "s", baseUrl: "prisma://localhost:3100" };
        const active = setActiveServer(external, storage);
        const reloaded = loadActiveServer(storage);
        const back = setActiveServer(OFFICIAL_SERVER, storage);
        return initial.baseUrl === OFFICIAL_SERVER.baseUrl
            && active.baseUrl === "http://localhost:3100"
            && reloaded.baseUrl === "http://localhost:3100"
            && back.official === true;
    })());

const founderClaims = Buffer.from(JSON.stringify({
    iss: "prisma-official", sub: GLOBAL_FOUNDER_SUBJECT, scope: "global-founder",
    iat: Math.floor(Date.now() / 1000) - 10, exp: Math.floor(Date.now() / 1000) + 3600
})).toString("base64url");
const founderAssertion = `h.${founderClaims}.s`;

record("la identidad global de fundador exige aserción verificada, no el rol del reino",
    isGlobalFounder({ username: GLOBAL_FOUNDER_SUBJECT, globalFounderAssertion: founderAssertion, globalFounderVerified: true }) === true
    && isGlobalFounder({ username: GLOBAL_FOUNDER_SUBJECT, globalFounderAssertion: founderAssertion, globalFounderVerified: false }) === false
    && isGlobalFounder({ username: GLOBAL_FOUNDER_SUBJECT, globalFounder: true, role: "Founder" }) === false
    && isGlobalFounder({ username: GLOBAL_FOUNDER_SUBJECT, role: "member" }) === false
    && isGlobalFounder({ username: "otro", globalFounderAssertion: founderAssertion, globalFounderVerified: true }) === false
    && isGlobalFounder({ username: "otro", globalFounder: true, role: "Founder" }) === false
    && isGlobalFounder(null) === false);

record("el backend mock expone /api/server/info desde el almacén de la instancia",
    source("../server/mock/launcherRoutes.snapshot.js").includes("router.get('/server/info'")
    && source("../server/mock/launcherRoutes.snapshot.js").includes("getInstanceInfo()")
    && source("../server/mock/launcherRoutes.snapshot.js").includes("router.post('/server/info'")
    && source("../server/services/instanceInfo.js").includes("instance-info.json")
    && source("../server/data/instance-info.json").includes("Servidor Principal")
    && source("../server/mock/creatorRoutes.snapshot.js").includes("globalFounder: true")
    && source("../src/utils/session.js").includes("globalFounder: user.globalFounder === true"));

record("la pestaña Conexión está cableada y la base de la API sigue al reino activo",
    source("../src/components/Configuration.jsx").includes('{ key: "conexion", label: t("config.conexion") }')
    && source("../src/components/Configuration.jsx").includes("configTab === \"conexion\"")
    && source("../src/components/ConnectionSettings.jsx").includes("probeServer(server.baseUrl)")
    && !source("../src/components/ConnectionSettings.jsx").includes("styles.badge")
    && source("../src/components/ConnectionSettings.jsx").includes("onClick={() => handleItemClick(server, status)}")
    && source("../src/components/ConnectionSettings.jsx").includes("styles.itemActive")
    && source("../src/components/ConnectionSettings.module.css").includes(".itemActive")
    && source("../src/components/ConnectionSettings.jsx").includes("styles.itemOnline")
    && source("../src/components/ConnectionSettings.jsx").includes("styles.itemOffline")
    && !source("../src/components/ConnectionSettings.jsx").includes("onClick={() => handleConnect(server)}")
    && source("../src/components/ConnectionSettings.jsx").includes("window.location.reload()")
    && source("../src/components/ConnectionSettings.jsx").includes("markReturnToConnection()")
    && source("../src/components/ConnectionSettings.jsx").includes("connectingRef")
    && source("../src/components/Configuration.jsx").includes("CONFIG_TAB_STORAGE_KEY")
    && source("../src/App.jsx").includes("consumeReturnToConnection()")
    && source("../src/utils/creatorApi.js").includes("prisma-active-server")
    && source("../src/hooks/useServerConnection.js").includes("SERVER_CHANGED_EVENT"));

if (failed) {
    process.exit(1);
}

console.log("server connection ok");
