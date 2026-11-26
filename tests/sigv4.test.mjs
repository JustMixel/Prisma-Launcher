// Regresión del contrato privado del File Server.
// El launcher ya no firma SigV4 ni guarda credenciales del proveedor:
// calcula SHA-256, pide URLs de una hora al Worker y sube por partes.

import { readFileSync } from "node:fs";
import * as s3 from "../src/utils/fileserver/s3.js";
import * as storageManager from "../src/utils/fileserver/storageManager.js";
import * as tigrisClient from "../src/utils/fileserver/tigrisClient.js";
import { FEATURE_ROLE_COMBO_ENABLED, resolveEffectiveRole } from "../src/utils/roles.js";
import { buildHistory, mergeEntries } from "../src/utils/fileserver/storageEntries.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "✅" : "❌"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function throws(fn) {
    try {
        fn();
        return false;
    } catch {
        return true;
    }
}

for (const vector of [
    { name: "SHA-256 de cadena vacía", value: "", expected: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
    { name: "SHA-256 de abc", value: "abc", expected: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
    { name: "SHA-256 por bloques", value: "a".repeat(1000), expected: "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3" }
]) {
    const hash = new s3.Sha256();
    hash.update(new TextEncoder().encode(vector.value));
    record(vector.name, hash.digestHex() === vector.expected, hash.digestHex());
}

const incremental = new s3.Sha256();
for (const value of ["ab", "c"]) {
    incremental.update(new TextEncoder().encode(value));
}
record("SHA-256 incremental", incremental.digestHex() === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
record("bytesToBase64 / base64ToBytes", s3.bytesToBase64(new Uint8Array(32)) === Buffer.alloc(32).toString("base64"));
record("base64ToBytes roundtrip", Buffer.from(s3.base64ToBytes(Buffer.from([0, 1, 2, 253, 254, 255]).toString("base64"))).equals(Buffer.from([0, 1, 2, 253, 254, 255])));

record("sin firma SigV4 en s3.js", !("signRequest" in s3) && !("presignUrl" in s3));
record("sin bucket público ni credenciales en storageManager", !("storageConfig" in storageManager) && !("loadCredentials" in storageManager) && !("saveManualCredentials" in storageManager));
record("sin presign local en tigrisClient", !("presignObject" in tigrisClient) && !("objectKeyToUrl" in tigrisClient) && !("getBucketUsage" in tigrisClient) && !("objectExists" in tigrisClient) && !("uploadBody" in tigrisClient));

record("MAX_PRESIGN_SECONDS = 3600 en los tres módulos",
    s3.MAX_PRESIGN_SECONDS === 3600 &&
    tigrisClient.MAX_PRESIGN_SECONDS === 3600 &&
    storageManager.MAX_PRESIGN_SECONDS === 3600);
record("límite decimal por archivo", storageManager.MAX_FILE_BYTES === 5_000_000_000);
record("límite decimal total", storageManager.MAX_TOTAL_BYTES === 5_000_000_000);
record("tamaño de parte multipart", storageManager.PART_SIZE_BYTES === 64 * 1024 * 1024);

const SIZE_CASES = [
    { name: "5 GB exactos entran", fileBytes: 5_000_000_000, usedBytes: 0, expected: true },
    { name: "5 GB + 1 byte se rechaza", fileBytes: 5_000_000_001, usedBytes: 0, expectedReason: "file" },
    { name: "5 GB con 1 byte usado excede el total", fileBytes: 5_000_000_000, usedBytes: 1, expectedReason: "total" },
    { name: "3 GB + 2 GB usados = 5 GB exactos", fileBytes: 3_000_000_000, usedBytes: 2_000_000_000, expected: true },
    { name: "3 GB + 2 GB + 1 byte usado se rechaza", fileBytes: 3_000_000_000, usedBytes: 2_000_000_001, expectedReason: "total" },
    { name: "archivo vacío se rechaza", fileBytes: 0, usedBytes: 0, expectedReason: "empty" },
    { name: "tamaño no numérico se rechaza", fileBytes: Number.NaN, usedBytes: 0, expectedReason: "empty" }
];

for (const testCase of SIZE_CASES) {
    const result = storageManager.checkUploadSize(testCase.fileBytes, testCase.usedBytes);
    const ok = testCase.expected ? result.ok === true : result.reason === testCase.expectedReason;
    record(testCase.name, ok, ok ? null : JSON.stringify(result));
}

tigrisClient.setStorageWorkerUrl("https://worker.test/");
record("link permanente sin object key ni firma",
    tigrisClient.permanentDownloadUrl("11111111-1111-4111-8111-111111111111") ===
    "https://worker.test/mods/11111111-1111-4111-8111-111111111111/download");
record("URL base del Worker sin barra final", tigrisClient.storageWorkerUrl() === "https://worker.test");
tigrisClient.setStorageWorkerUrl("");

const provisionWrappers = [
    "cancelProvision",
    "completeProvisionItem",
    "failProvisionItem",
    "nextProvisionItem",
    "patchProvisionConfig",
    "provisionConfig",
    "provisionStatus",
    "revealProvisionSecrets",
    "runProvision",
    "stopProvision"
];

record("wrappers de aprovisionamiento exportados", provisionWrappers.every((name) =>
    name in tigrisClient && name in storageManager));

const filesToInspect = [
    ["s3.js", "../src/utils/fileserver/s3.js"],
    ["tigrisClient.js", "../src/utils/fileserver/tigrisClient.js"],
    ["storageManager.js", "../src/utils/fileserver/storageManager.js"],
    ["Creator.jsx", "../src/components/Creator.jsx"],
    ["PrismaDashboardManager.jsx", "../src/components/PrismaDashboardManager.jsx"],
    ["PrismaStorageManager.jsx", "../src/components/PrismaStorageManager.jsx"],
    ["PrismaBucketsManager.jsx", "../src/components/PrismaBucketsManager.jsx"],
    ["storageEntries.js", "../src/utils/fileserver/storageEntries.js"]
];

for (const [name, relativePath] of filesToInspect) {
    const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
    const forbidden = /X-Amz-Signature|AWS4-HMAC-SHA256|getSignedUrl|@aws-sdk|t3\.tigrisbucket\.io|saveManualCredentials|loadCredentials|manualKey(?:Id|Secret)/i;
    record(`${name} sin firma local ni credenciales manuales`, !forbidden.test(source));
}

record("setStorageWorkerUrl rechaza base vacía", throws(() => tigrisClient.permanentDownloadUrl("id")));

const managerSource = readFileSync(new URL("../src/utils/fileserver/storageManager.js", import.meta.url), "utf8");
const clientSource = readFileSync(new URL("../src/utils/fileserver/tigrisClient.js", import.meta.url), "utf8");
record("verificación por Worker sin Range directo",
    managerSource.includes("verifyModDownload") &&
    !managerSource.includes("bytes=0-0") &&
    clientSource.includes("/api/mods/${encodeURIComponent(publicId)}/verify"));

const controlPlaneSource = clientSource.slice(clientSource.indexOf("Control plane del pool"));
record("secretos revelados no se persisten en el frontend",
    !/localStorage|sessionStorage|console\.|indexedDB/i.test(controlPlaneSource));

const dashboardSource = readFileSync(
    new URL("../src/components/PrismaDashboardManager.jsx", import.meta.url),
    "utf8"
);
const storageUiSource = readFileSync(
    new URL("../src/components/PrismaStorageManager.jsx", import.meta.url),
    "utf8"
);
const bucketsUiSource = readFileSync(
    new URL("../src/components/PrismaBucketsManager.jsx", import.meta.url),
    "utf8"
);
const entriesSource = readFileSync(
    new URL("../src/utils/fileserver/storageEntries.js", import.meta.url),
    "utf8"
);
const rolesSource = readFileSync(
    new URL("../src/utils/roles.js", import.meta.url),
    "utf8"
);
const configSource = readFileSync(
    new URL("../src/components/Configuration.jsx", import.meta.url),
    "utf8"
);
const creatorSource = readFileSync(
    new URL("../src/components/Creator.jsx", import.meta.url),
    "utf8"
);
const workerAuthSource = readFileSync(
    new URL("../worker/src/auth.js", import.meta.url),
    "utf8"
);
const workerConfigSource = readFileSync(
    new URL("../worker/config.js", import.meta.url),
    "utf8"
);
const appSource = readFileSync(
    new URL("../src/App.jsx", import.meta.url),
    "utf8"
);
const appCssSource = readFileSync(
    new URL("../src/App.css", import.meta.url),
    "utf8"
);
const shellCssSource = readFileSync(
    new URL("../src/components/dashboard/dashboardShell.module.css", import.meta.url),
    "utf8"
);
const pageHeaderSource = readFileSync(
    new URL("../src/components/dashboard/PageHeader.jsx", import.meta.url),
    "utf8"
);
const dashboardCssSource = readFileSync(
    new URL("../src/components/PrismaDashboard.module.css", import.meta.url),
    "utf8"
);
const tauriConfigSource = readFileSync(
    new URL("../src-tauri/tauri.conf.json", import.meta.url),
    "utf8"
);
const tauriCapabilitiesSource = readFileSync(
    new URL("../src-tauri/capabilities/default.json", import.meta.url),
    "utf8"
);
const tauriLibSource = readFileSync(
    new URL("../src-tauri/src/lib.rs", import.meta.url),
    "utf8"
);
record("dashboard restringido a Founder y developer",
    rolesSource.includes('DASHBOARD_ROLES = ["Founder", "developer"]') &&
    dashboardSource.includes("if (!allowed) return null;"));
record("combobox de roles en Configuration · Cuentas",
    configSource.includes("<h2>Cuentas</h2>") &&
    configSource.includes('htmlFor="active-role"') &&
    configSource.includes("LAUNCHER_ROLES.map"));
record("botón de dashboard oculto sin rol",
    creatorSource.includes("{canManageStorage && (") &&
    creatorSource.includes('aria-label="Prisma Dashboard Manager"') &&
    !creatorSource.includes("disabled={!canManageStorage}"));
record("flag único cubre UI y Worker",
    rolesSource.includes("FEATURE_ROLE_COMBO_ENABLED = true") &&
    configSource.includes("FEATURE_ROLE_COMBO_ENABLED && (") &&
    workerConfigSource.includes("FEATURE_ROLE_COMBO_ENABLED = true") &&
    workerAuthSource.includes('FEATURE_ROLE_COMBO_ENABLED && pathname === "/api/auth/select-role"'));
record("combobox autoriza vía wrapper y token firmado",
    configSource.includes("selectStorageRole(role)") &&
    creatorSource.includes("selectStorageRole(effectiveRole)") &&
    clientSource.includes('"/api/auth/select-role"') &&
    workerAuthSource.includes("signToken(env, user, SESSION_TTL_SECONDS)"));
record("gate del dashboard usa el rol del token del Worker",
    FEATURE_ROLE_COMBO_ENABLED &&
    resolveEffectiveRole("developer", null) === "developer" &&
    resolveEffectiveRole("member", "Founder") === "Founder" &&
    dashboardSource.includes("resolveEffectiveRole(role, fsUser?.role)") &&
    creatorSource.includes("resolveEffectiveRole(role, fsUser?.role)") &&
    creatorSource.includes("Se carga también en la vista de lista"));
record("Nuevo proyecto vuelve al formulario sin overlay",
    creatorSource.includes('setView("form")') &&
    creatorSource.includes("+ Nuevo proyecto") &&
    !creatorSource.includes("dashboardOpen") &&
    !creatorSource.includes("PrismaDashboardManager"));
record("dashboard es vista principal con autorización real",
    configSource.includes("Abrir dashboard") &&
    configSource.includes("acceso al dashboard") &&
    appSource.includes('activeTab === "dashboard"') &&
    appSource.includes("<PrismaDashboardManager") &&
    appSource.includes("await selectStorageRole(activeRole)") &&
    appSource.includes("onOpenDashboard={openDashboard}") &&
    appSource.includes("canOpenDashboard(activeRole)") &&
    creatorSource.includes("onOpenDashboard();") &&
    dashboardSource.includes('shell["dashboard"]') &&
    !dashboardSource.includes("aria-modal"));
record("dashboard contenido en el main y barra nativa intacta",
    appSource.includes('<div className="container"') &&
    appSource.includes('<aside className="sidebar">') &&
    appSource.indexOf('<main') < appSource.indexOf('<PrismaDashboardManager') &&
    !appSource.includes("app-shell") &&
    !appSource.includes("TitleBar") &&
    !appSource.includes("ResizeHandles") &&
    appCssSource.includes('width: 100vw;') &&
    appCssSource.includes('height: 100vh;') &&
    shellCssSource.includes('height: 100%;') &&
    !shellCssSource.includes(".titleBar") &&
    !shellCssSource.includes(".resizeLayer") &&
    !tauriConfigSource.includes('"decorations": false') &&
    !tauriCapabilitiesSource.includes("allow-start-resize-dragging") &&
    !tauriLibSource.includes("minimize_window") &&
    !tauriLibSource.includes("toggle_maximize_window") &&
    !tauriLibSource.includes("close_window"));
record("encabezado del dashboard sin botones de acción",
    pageHeaderSource.includes('styles["pageHeader"]') &&
    pageHeaderSource.includes('styles["pageTitle"]') &&
    pageHeaderSource.includes('styles["headerStrip"]') &&
    !pageHeaderSource.includes("<button") &&
    !pageHeaderSource.includes('styles["headerButtons"]') &&
    !pageHeaderSource.includes('styles["headerButton"]') &&
    !shellCssSource.includes(".headerButtons") &&
    !shellCssSource.includes(".headerButton") &&
    !dashboardSource.includes("onStats={() => setTab") &&
    !dashboardSource.includes("onWorker={() => setTab"));

const statsTabSource = readFileSync(
    new URL("../src/components/dashboard/StatsTab.jsx", import.meta.url),
    "utf8"
);
record("métricas del dashboard sincronizadas con el límite de 5 GB",
    dashboardSource.includes("MAX_TOTAL_BYTES") &&
    dashboardSource.includes("limitBytes: MAX_TOTAL_BYTES") &&
    statsTabSource.includes("Capacidad libre") &&
    statsTabSource.includes("limitBytes - stats.usedBytes - stats.reservedBytes") &&
    statsTabSource.includes("Capacidad total entre todas las cuentas") &&
    statsTabSource.includes('styles["statGridFive"]') &&
    statsTabSource.includes("gb(stats.capacityBytes)") &&
    statsTabSource.indexOf("Capacidad libre") <
        statsTabSource.indexOf("Capacidad total entre todas las cuentas") &&
    !dashboardCssSource.includes(".capacityBox") &&
    !statsTabSource.includes("Capacidad por cuenta") &&
    !statsTabSource.includes("GB libres por cuenta"));

record("tab Buckets con cuentas paginadas y credenciales",
    dashboardSource.includes('{ id: "buckets", label: "Buckets" }') &&
    dashboardSource.includes("{tab === \"buckets\" && <BucketsTab />}") &&
    entriesSource.includes("export const PAGE_SIZE = 3;") &&
    entriesSource.includes("Bucket #${position + 1}") &&
    bucketsUiSource.includes("pageEntries.map(") &&
    bucketsUiSource.includes('styles["pagination"]') &&
    bucketsUiSource.includes("Anterior") &&
    bucketsUiSource.includes("Siguiente") &&
    bucketsUiSource.includes('styles["accountScroller"]') &&
    bucketsUiSource.includes('styles["accountCard"]') &&
    bucketsUiSource.includes("<article") &&
    bucketsUiSource.includes("Ver secretos") &&
    bucketsUiSource.includes("Ocultar") &&
    !bucketsUiSource.includes("handleRunNow") &&
    !bucketsUiSource.includes("patchProvisionConfig") &&
    dashboardCssSource.includes("overflow-y: auto") &&
    dashboardCssSource.includes(".pagination") &&
    !/localStorage|sessionStorage|console\./i.test(bucketsUiSource));

record("historial en Worker con borde por resultado y sin credenciales",
    storageUiSource.includes("Historial de creación") &&
    storageUiSource.includes("buildHistory(status.items") &&
    storageUiSource.includes("entry.ok ? styles[\"successCard\"] : styles[\"failedCard\"]") &&
    storageUiSource.includes("Cuenta creada correctamente") &&
    storageUiSource.includes("No se pudo crear la cuenta") &&
    storageUiSource.includes("entry.reasons.map(") &&
    storageUiSource.includes("entry.steps.map(") &&
    !storageUiSource.includes("revealProvisionSecrets") &&
    !storageUiSource.includes("revealStorageCredentials") &&
    !storageUiSource.includes("Ver secretos") &&
    !storageUiSource.includes("SecretField") &&
    !storageUiSource.includes("Access Key ID") &&
    !storageUiSource.includes("secretAccessKey") &&
    entriesSource.includes("steps.push(\"Cuenta Tigris creada y correo verificado\")") &&
    entriesSource.includes("steps.push(\"Access key emitida con permiso ReadWrite\")") &&
    entriesSource.includes("reasons.push(item.error)") &&
    dashboardCssSource.includes(".successCard") &&
    /border-color:\s*#4f8f63/i.test(dashboardCssSource) &&
    dashboardCssSource.includes(".failedCard") &&
    /border-color:\s*#a34848/i.test(dashboardCssSource));

const accountFixture = [{
    id: "acc-1",
    name: "Prisma Pool Bucket 1",
    bucket: "prisma-mods-1",
    email: "",
    status: "active",
    usedBytes: 0,
    reservedBytes: 0,
    capacityBytes: 5_000_000_000,
    inventory: { objects: 0 },
    credentials: { status: "active" }
}];
const itemFixture = [
    {
        id: "ok-1", accountId: "acc-1", poolIndex: 1, bucket: "prisma-mods-1",
        status: "completed", email: "creada@example.test", attempts: 1,
        completedAt: "2026-11-26T01:00:00.000Z"
    },
    {
        id: "bad-1", accountId: null, poolIndex: 2, bucket: "prisma-mods-2",
        status: "failed", error: "form: sin campo #email", attempts: 5,
        createdAt: "2026-11-26T00:00:00.000Z"
    }
];
const mergedFixture = mergeEntries(accountFixture, itemFixture);
const historyFixture = buildHistory(itemFixture);
record("Buckets excluye items sin cuenta creada",
    mergedFixture.length === 1 &&
    mergedFixture[0].id === "acc-1" &&
    mergedFixture[0].name === "Bucket #1" &&
    mergedFixture[0].email === "creada@example.test" &&
    !mergedFixture.some((entry) => entry.bucket === "prisma-mods-2"));
record("historial conserva el fallo y los hitos del éxito",
    historyFixture.length === 2 &&
    historyFixture.some((entry) => !entry.ok && entry.reasons.some((reason) => reason.includes("sin campo"))) &&
    historyFixture.some((entry) => entry.ok && entry.steps.length === 4));


const provisionAgentHelperSource = readFileSync(
    new URL("../src/utils/fileserver/provisionAgent.js", import.meta.url),
    "utf8"
);
record("un solo botón alterna ejecutar y cancelar sin botón independiente",
    (storageUiSource.match(/Cancelar corridas/g) || []).length === 1 &&
    storageUiSource.includes("running ? handleCancel : handleRunNow") &&
    storageUiSource.includes("running ?") &&
    storageUiSource.includes("styles[\"runButton\"]") &&
    !storageUiSource.includes("onClick={handleCancel} disabled={busy}") &&
    provisionAgentHelperSource.includes("startProvisionAgent") &&
    provisionAgentHelperSource.includes("stopProvisionAgent"));
record("botón de ejecución verde suave y cancelación en rojo",
    dashboardCssSource.includes(".runButton") &&
    /background-color:\s*#7fae8b/i.test(dashboardCssSource) &&
    dashboardCssSource.includes(".danger") &&
    storageUiSource.includes("normalizeConfig(config)") &&
    !storageUiSource.includes("setConfig((previous) => ({ ...previous, ...(result.config"));
record("Tauri inicia y detiene el agente local de aprovisionamiento",
    tauriLibSource.includes("fn start_provision_agent(") &&
    tauriLibSource.includes("fn stop_provision_agent(") &&
    tauriLibSource.includes("fn provision_agent_status(") &&
    tauriLibSource.includes("start_provision_agent,") &&
    tauriLibSource.includes("stop_provision_agent,") &&
    tauriLibSource.includes("provision-agent.cjs") &&
    tauriLibSource.includes("STORAGE_WORKER_URL"));

const agentSource = readFileSync(
    new URL("../tools/tigris/provision-agent.cjs", import.meta.url),
    "utf8"
);
record("agente local minimiza el navegador y usa regex amplia de secretos",
    agentSource.includes("Browser.setWindowBounds") &&
    agentSource.includes("--start-minimized") &&
    agentSource.includes("/tsec_[A-Za-z0-9_+\\/=:-]{20,}/") &&
    agentSource.includes("/api/admin/provision/next") &&
    agentSource.includes("/complete") &&
    agentSource.includes("/fail"));
record("agente local no imprime secretos",
    !/console\.(?:log|error)\([^)]*(?:secretAccessKey|password|accessKeyId|mailboxToken)/i.test(agentSource));

if (failed) {
    process.exitCode = 1;
}
