import { readFileSync } from "node:fs";
import {
    UPDATE_STATE_CURRENT,
    UPDATE_STATE_ORIGIN_OFFLINE,
    UPDATE_STATE_ORIGIN_REMOVED,
    UPDATE_STATE_OTHER_SERVER,
    UPDATE_STATE_UNKNOWN,
    UPDATE_STATE_UP_TO_DATE,
    buildModOrigin,
    fetchOriginUpdates,
    originKey,
    originOf,
    resolveUpdateState,
    sanitizeOrigin
} from "../src/utils/modOrigin.js";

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

const MAIN = { id: "prisma-main", name: "Servidor Principal", baseUrl: "http://localhost:3000" };
const OTHER = { id: "prisma-a", name: "Servidor A", baseUrl: "http://localhost:3100" };
const item = { id: 7, version: "1.2.0", origin: null };

record("buildModOrigin estampa reino, id original y versión instalada",
    (() => {
        const origin = buildModOrigin({ ID: 7, m_version: "1.2.0" }, OTHER, "1.2.0");
        return origin?.baseUrl === "http://localhost:3100"
            && origin?.modId === "7"
            && origin?.serverName === "Servidor A"
            && origin?.installedVersion === "1.2.0"
            && originKey(origin) === "http://localhost:3100#7"
            && buildModOrigin({ ID: 7 }, null) === null
            && sanitizeOrigin({ baseUrl: "https://user:pass@example.com", modId: "1" }) === null
            && originOf({}) === null;
    })());

record("sin origen o en el mismo reino, el update se resuelve contra el catálogo actual",
    (() => {
        const legacy = resolveUpdateState({
            item: { id: 7, version: "1.0.0" },
            currentBaseUrl: MAIN.baseUrl,
            currentUpdate: { version: "1.1.0", download_url: "http://x/u.zip" }
        });
        const sameRealm = resolveUpdateState({
            item: { ...item, origin: buildModOrigin({ ID: 7 }, MAIN) },
            currentBaseUrl: MAIN.baseUrl,
            currentUpdate: { version: "1.3.0", download_url: "http://x/u.zip" }
        });
        const upToDate = resolveUpdateState({
            item: { ...item, origin: buildModOrigin({ ID: 7 }, MAIN) },
            currentBaseUrl: MAIN.baseUrl,
            currentUpdate: { version: "1.2.0", download_url: "http://x/u.zip" }
        });
        return legacy.state === UPDATE_STATE_CURRENT
            && sameRealm.state === UPDATE_STATE_CURRENT
            && sameRealm.update.version === "1.3.0"
            && upToDate.state === UPDATE_STATE_UP_TO_DATE
            && upToDate.update === null;
    })());

record("en otro reino, el update se detecta contra el origen y conserva su nombre",
    (() => {
        const origin = buildModOrigin({ ID: 7, m_version: "1.2.0" }, OTHER, "1.2.0");
        const resolved = resolveUpdateState({
            item: { ...item, origin },
            currentBaseUrl: MAIN.baseUrl,
            registeredBaseUrls: [MAIN.baseUrl, OTHER.baseUrl],
            originUpdates: new Map([[originKey(origin), { version: "1.5.0", download_url: "http://a/u.zip" }]]),
            originStatuses: new Map([[OTHER.baseUrl, "online"]])
        });
        return resolved.state === UPDATE_STATE_OTHER_SERVER
            && resolved.update.version === "1.5.0"
            && resolved.origin.serverName === "Servidor A";
    })());

record("origen offline o eliminado: sin badge, sin inventar versiones",
    (() => {
        const origin = buildModOrigin({ ID: 7 }, OTHER, "1.2.0");
        const base = { item: { ...item, origin }, currentBaseUrl: MAIN.baseUrl };
        const offline = resolveUpdateState({
            ...base,
            registeredBaseUrls: [MAIN.baseUrl, OTHER.baseUrl],
            originStatuses: new Map([[OTHER.baseUrl, "offline"]]),
            originUpdates: new Map([[originKey(origin), { version: "9.9.9", download_url: "http://a/u.zip" }]])
        });
        const removed = resolveUpdateState({
            ...base,
            registeredBaseUrls: [MAIN.baseUrl],
            originStatuses: new Map([[OTHER.baseUrl, "online"]]),
            originUpdates: new Map([[originKey(origin), { version: "9.9.9", download_url: "http://a/u.zip" }]])
        });
        const unknown = resolveUpdateState({
            ...base,
            registeredBaseUrls: [MAIN.baseUrl, OTHER.baseUrl]
        });
        return offline.state === UPDATE_STATE_ORIGIN_OFFLINE && offline.update === null
            && removed.state === UPDATE_STATE_ORIGIN_REMOVED && removed.update === null
            && unknown.state === UPDATE_STATE_UNKNOWN && unknown.update === null;
    })());

record("fetchOriginUpdates separa por reino, aísla ids iguales y marca offline sin romper",
    await (async () => {
        const items = [
            { id: 7, origin: buildModOrigin({ ID: 7 }, OTHER) },
            { id: 7, origin: buildModOrigin({ ID: 7 }, { id: "b", name: "B", baseUrl: "http://localhost:3200" }) },
            { id: 9, origin: buildModOrigin({ ID: 9 }, MAIN) }
        ];
        const { updates, statuses } = await fetchOriginUpdates(items, {
            currentBaseUrl: MAIN.baseUrl,
            fetchImpl: async (url) => {
                if (url.startsWith("http://localhost:3100/")) {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => [
                            { ID: 7, m_update: { version: "2.0.0", download_url: "http://a/u.zip" } },
                            { ID: 8, m_update: { version: "3.0.0", download_url: "http://a/u8.zip" } }
                        ]
                    };
                }
                throw new Error("ECONNREFUSED");
            }
        });
        return statuses.get("http://localhost:3100") === "online"
            && statuses.get("http://localhost:3200") === "offline"
            && updates.get("http://localhost:3100#7")?.version === "2.0.0"
            && !updates.has("http://localhost:3100#8")
            && !updates.has("http://localhost:3200#7")
            && ![...statuses.keys()].includes(MAIN.baseUrl);
    })());

record("la descarga estampa la procedencia y Library/ModPlayView la consumen",
    source("../src/context/DownloadsContext.jsx").includes("origin: buildModOrigin(mod, loadActiveServer()")
    && source("../src/components/Library.jsx").includes("fetchOriginUpdates(mergedLibraryRef.current")
    && source("../src/components/Library.jsx").includes("resolveUpdateState({")
    && source("../src/components/Library.jsx").includes("updateState={resolved.state}")
    && source("../src/components/LibraryCard.jsx").includes("update-other-server")
    && source("../src/components/ModPlayView.jsx").includes('t("lib.updateOtherTitle")')
    && source("../src/components/ModPlayView.jsx").includes("onClick={onSwitchServer}"));

if (failed) {
    process.exit(1);
}

console.log("mod origin ok");
