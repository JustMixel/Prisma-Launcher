// Regresión del contrato privado del File Server.
// El launcher ya no firma SigV4 ni guarda credenciales del proveedor:
// calcula SHA-256, pide URLs de una hora al Worker y sube por partes.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as s3 from "../src/utils/fileserver/s3.js";
import * as storageManager from "../src/utils/fileserver/storageManager.js";
import * as tigrisClient from "../src/utils/fileserver/tigrisClient.js";
import { FEATURE_ROLE_COMBO_ENABLED, resolveEffectiveRole } from "../src/utils/roles.js";
import {
    buildHistory,
    filterBucketEntries,
    mergeEntries,
    sortBucketEntries
} from "../src/utils/fileserver/storageEntries.js";
import {
    detectSignupRateLimit,
    formatRateLimitRemaining
} from "../src/utils/fileserver/rateLimit.js";
import {
    detectProxyPoolStop,
    isProxyPoolExhausted
} from "../src/utils/fileserver/provisionErrors.js";
import { agentFile, agentPath } from "./agent-root.mjs";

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
record("límite distribuido por archivo", storageManager.MAX_FILE_BYTES === 100_000_000_000);
record("límite por cuenta o bucket", storageManager.MAX_SINGLE_FILE_BYTES === 5_000_000_000 &&
    storageManager.MAX_ACCOUNT_BYTES === 5_000_000_000);
record("límite total por defecto (compatibilidad)", storageManager.MAX_TOTAL_BYTES === 100_000_000_000);
record("tamaño de parte multipart", storageManager.PART_SIZE_BYTES === 64 * 1024 * 1024);

const SIZE_CASES = [
    { name: "5 GB exactos entran", fileBytes: 5_000_000_000, usedBytes: 0, expected: true },
    { name: "5 GB + 1 byte entra como distribuido", fileBytes: 5_000_000_001, usedBytes: 0, expected: true },
    { name: "20 GB entran como distribuido", fileBytes: 20_000_000_000, usedBytes: 0, expected: true },
    { name: "100 GB + 1 byte se rechaza", fileBytes: 100_000_000_001, usedBytes: 0, expectedReason: "file" },
    { name: "20 GB con 90 GB usados excede el total", fileBytes: 20_000_000_000, usedBytes: 90_000_000_000, expectedReason: "total" },
    { name: "3 GB + 2 GB usados = 5 GB exactos", fileBytes: 3_000_000_000, usedBytes: 2_000_000_000, expected: true },
    { name: "3 GB + 2 GB + 1 byte usado entran", fileBytes: 3_000_000_000, usedBytes: 2_000_000_001, expected: true },
    { name: "archivo vacío se rechaza", fileBytes: 0, usedBytes: 0, expectedReason: "empty" },
    { name: "tamaño no numérico se rechaza", fileBytes: Number.NaN, usedBytes: 0, expectedReason: "empty" }
];

for (const testCase of SIZE_CASES) {
    const result = storageManager.checkUploadSize(testCase.fileBytes, testCase.usedBytes);
    const ok = testCase.expected ? result.ok === true : result.reason === testCase.expectedReason;
    record(testCase.name, ok, ok ? null : JSON.stringify(result));
}

const DYNAMIC_LIMIT_CASES = [
    { name: "20 GB con 220 GB usados caben en 240 GB", fileBytes: 20_000_000_000, usedBytes: 220_000_000_000, limitBytes: 240_000_000_000, expected: true },
    { name: "20 GB con 230 GB usados exceden 240 GB", fileBytes: 20_000_000_000, usedBytes: 230_000_000_000, limitBytes: 240_000_000_000, expectedReason: "total" },
    { name: "sin capacidad, cualquier archivo se rechaza", fileBytes: 1, usedBytes: 0, limitBytes: 0, expectedReason: "total" }
];

for (const testCase of DYNAMIC_LIMIT_CASES) {
    const result = storageManager.checkUploadSize(
        testCase.fileBytes,
        testCase.usedBytes,
        testCase.limitBytes
    );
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
    "clearProvisionHistory",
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

const distributedWrappers = [
    "cancelDistributedUpload",
    "finalizeDistributedUpload",
    "initiateDistributedUpload"
];
record("wrappers distribuidos exportados", distributedWrappers.every((name) =>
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
record("contrato distribuido usa un solo enlace permanente",
    clientSource.includes("/api/uploads/distributed/initiate") &&
    clientSource.includes("/api/uploads/distributed/${encodeURIComponent(publicId)}/finalize") &&
    clientSource.includes("/api/uploads/distributed/${encodeURIComponent(publicId)}/cancel") &&
    clientSource.includes("/mods/${publicId}/download") &&
    managerSource.includes("finalizeDistributedUpload") &&
    !managerSource.includes("objectKeyToUrl") &&
    !managerSource.includes("presignObject"));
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
const workerAdminSource = readFileSync(
    new URL("../worker/src/admin.js", import.meta.url),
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
const workerTabSource = readFileSync(
    new URL("../src/components/dashboard/WorkerTab.jsx", import.meta.url),
    "utf8"
);
const bucketsTabSource = readFileSync(
    new URL("../src/components/dashboard/BucketsTab.jsx", import.meta.url),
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
const provisionAgentWrapperSource = readFileSync(
    new URL("../src/utils/fileserver/provisionAgent.js", import.meta.url),
    "utf8"
);
const packageSource = readFileSync(
    new URL("../package.json", import.meta.url),
    "utf8"
);
record("dashboard restringido a Founder y developer",
    rolesSource.includes('DASHBOARD_ROLES = ["Founder", "developer"]') &&
    dashboardSource.includes("if (!allowed) return null;"));
record("combobox de roles en Configuration · Dev",
    configSource.includes('<h2>{t("config.dev")}</h2>') &&
    configSource.includes('htmlFor="active-role"') &&
    configSource.includes("LAUNCHER_ROLES.map"));
record("Creator sin panel de File Server",
    !creatorSource.includes("File Server") &&
    !creatorSource.includes("fileserver-box") &&
    !creatorSource.includes('aria-label="Prisma Dashboard Manager"'));
record("flag único cubre UI y Worker",
    rolesSource.includes("FEATURE_ROLE_COMBO_ENABLED = true") &&
    configSource.includes("FEATURE_ROLE_COMBO_ENABLED ? (") &&
    workerConfigSource.includes("FEATURE_ROLE_COMBO_ENABLED = true") &&
    workerAuthSource.includes('FEATURE_ROLE_COMBO_ENABLED && pathname === "/api/auth/select-role"'));
record("combobox autoriza vía wrapper y token firmado",
    configSource.includes("selectStorageRole(role)") &&
    clientSource.includes('"/api/auth/select-role"') &&
    workerAuthSource.includes("signToken(env, user, SESSION_TTL_SECONDS)"));
record("gate del dashboard usa el rol del token del Worker",
    FEATURE_ROLE_COMBO_ENABLED &&
    resolveEffectiveRole("developer", null) === "developer" &&
    resolveEffectiveRole("member", "Founder") === "Founder" &&
    dashboardSource.includes("resolveEffectiveRole(role, fsUser?.role)") &&
    configSource.includes("selectStorageRole(role)"));
record("Nuevo proyecto vuelve al formulario sin overlay",
    creatorSource.includes('setView("form")') &&
    creatorSource.includes('t("creator.newProject")') &&
    !creatorSource.includes("dashboardOpen") &&
    !creatorSource.includes("PrismaDashboardManager"));
record("dashboard es vista principal con autorización real",
    configSource.includes('t("config.openDashboard")') &&
    configSource.includes('t("config.roleAccess"') &&
    appSource.includes('activeTab === "dashboard"') &&
    appSource.includes("<PrismaDashboardManager") &&
    appSource.includes("await selectStorageRole(activeRole)") &&
    appSource.includes("onOpenDashboard={openDashboard}") &&
    appSource.includes("canOpenDashboard(activeRole)") &&
    dashboardSource.includes('shell["dashboard"]') &&
    !dashboardSource.includes("aria-modal"));
record("dashboard contenido en el main y barra nativa intacta",
    appSource.includes('<div className="container"') &&
    appSource.includes('<aside className="sidebar"') &&
    appSource.indexOf('<main') < appSource.indexOf('<PrismaDashboardManager') &&
    !appSource.includes("app-shell") &&
    !appSource.includes("TitleBar") &&
    !appSource.includes("ResizeHandles") &&
    appCssSource.includes('width: 100vw;') &&
    appCssSource.includes('height: 100vh;') &&
    shellCssSource.includes('height: 100%;') &&
    !shellCssSource.includes(".titleBar") &&
    !shellCssSource.includes(".resizeLayer") &&
    !tauriConfigSource.slice(0, tauriConfigSource.indexOf('"label": "setup"')).includes('"decorations": false') &&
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
record("métricas del dashboard usan la capacidad real del pool",
    !dashboardSource.includes("MAX_TOTAL_BYTES") &&
    statsTabSource.includes('t("dashboard.freeCapacity")') &&
    statsTabSource.includes("capacityBytes - stats.usedBytes - stats.reservedBytes") &&
    statsTabSource.includes('t("dashboard.totalCapacity")') &&
    statsTabSource.includes('styles["statGridFive"]') &&
    statsTabSource.includes("formatBytes(stats.capacityBytes)") &&
    statsTabSource.indexOf('t("dashboard.freeCapacity")') <
        statsTabSource.indexOf('t("dashboard.totalCapacity")') &&
    !dashboardCssSource.includes(".capacityBox") &&
    !statsTabSource.includes("Capacidad por cuenta") &&
    !statsTabSource.includes("GB libres por cuenta"));

record("Stats refresca al volver a la pestaña sin peticiones solapadas",
    dashboardSource.includes("const loadRef = useRef(null);") &&
    dashboardSource.includes("if (loadRef.current) return loadRef.current;") &&
    dashboardSource.includes("loadRef.current = pending;") &&
    dashboardSource.includes("function handleTabChange(next)") &&
    dashboardSource.includes('if (next === "stats") refresh();') &&
    dashboardSource.includes("onChange={handleTabChange}") &&
    dashboardSource.includes("const refresh = useCallback(() => runLoad(), [runLoad]);"));
record("Stats refresca al recuperar foco o visibilidad del WebView",
    dashboardSource.includes('document.addEventListener("visibilitychange", onVisible)') &&
    dashboardSource.includes('window.addEventListener("focus", onVisible)') &&
    dashboardSource.includes('tab === "stats" && document.visibilityState !== "hidden"'));
record("Worker y Buckets notifican cambios al dashboard",
    dashboardSource.includes("<WorkerTab") &&
    dashboardSource.includes("onDataChanged={refresh}") &&
    dashboardSource.includes("<BucketsTab onDataChanged={refresh} />") &&
    workerTabSource.includes("<PrismaStorageManager") &&
    workerTabSource.includes("onDataChanged={onDataChanged}") &&
    bucketsTabSource.includes("<PrismaBucketsManager onDataChanged={onDataChanged} />") &&
    storageUiSource.includes("onDataChanged();") &&
    bucketsUiSource.includes("onDataChanged();") &&
    !dashboardSource.includes("onChange={setTab}"));

record("tab Buckets con cuentas paginadas y credenciales",
    dashboardSource.includes('{ id: "buckets", label: "Buckets" }') &&
    dashboardSource.includes("<BucketsTab onDataChanged={refresh} />") &&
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

record("historial en Worker con borde por resultado y reintento sin credenciales",
    storageUiSource.includes('t("storage.historyTitle")') &&
    storageUiSource.includes("buildHistory(status.items") &&
    storageUiSource.includes("styles[\"successCard\"]") &&
    storageUiSource.includes("styles[\"retryCard\"]") &&
    storageUiSource.includes("styles[\"failedCard\"]") &&
    storageUiSource.includes("entry.active") &&
    storageUiSource.includes("entry.labelKey") &&
    storageUiSource.includes("entry.nextRunAt") &&
    storageUiSource.includes("entry.reasonKeys.map(") &&
    !storageUiSource.includes("revealProvisionSecrets") &&
    !storageUiSource.includes("revealStorageCredentials") &&
    !storageUiSource.includes("Ver secretos") &&
    !storageUiSource.includes("SecretField") &&
    !storageUiSource.includes("Access Key ID") &&
    !storageUiSource.includes("secretAccessKey") &&
    entriesSource.includes('stepKeys.push({ key: "storage.stepAccountCreated" })') &&
    entriesSource.includes('stepKeys.push({ key: "storage.stepBucketCreated", bucket: item.bucket })') &&
    entriesSource.includes('stepKeys.push({ key: "storage.stepAccessKey" })') &&
    entriesSource.includes('reasonKeys.push({ key: "storage.reasonRawError", error: item.error })') &&
    entriesSource.includes('"storage.historyCreated"') &&
    entriesSource.includes('"storage.historyFailed"') &&
    entriesSource.includes('"storage.historyRetry"') &&
    entriesSource.includes('"storage.historyRunning"') &&
    dashboardCssSource.includes(".successCard") &&
    /border-color:\s*#4f8f63/i.test(dashboardCssSource) &&
    dashboardCssSource.includes(".retryCard") &&
    /border-color:\s*#c9a24a/i.test(dashboardCssSource) &&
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
    historyFixture.some((entry) => !entry.ok && entry.reasonKeys.some((reason) => String(reason.error || "").includes("sin campo"))) &&
    historyFixture.some((entry) => entry.ok && entry.stepKeys.length === 4));

const retryFixture = buildHistory([
    {
        id: "retry-1", accountId: null, poolIndex: 9, bucket: "prisma-mods-9",
        status: "pending", attempts: 1, error: "signup: Turnstile sin token",
        nextRunAt: "2026-11-26T03:56:42.984Z", createdAt: "2026-11-26T03:39:02.454Z"
    },
    {
        id: "running-1", accountId: null, poolIndex: 10, bucket: "prisma-mods-10",
        status: "running", attempts: 2, error: null,
        nextRunAt: null, createdAt: "2026-11-26T03:40:00.000Z"
    }
]);
record("historial marca reintento y ejecución sin llamar fallo",
    retryFixture.length === 2 &&
    retryFixture.every((entry) => entry.active && !entry.ok) &&
    retryFixture.find((entry) => entry.status === "pending")?.state === "retry" &&
    retryFixture.find((entry) => entry.status === "pending")?.labelKey === "storage.historyRetry" &&
    retryFixture.find((entry) => entry.status === "pending")?.nextRunAt === "2026-11-26T03:56:42.984Z" &&
    retryFixture.find((entry) => entry.status === "running")?.state === "running" &&
    retryFixture.find((entry) => entry.status === "running")?.labelKey === "storage.historyRunning" &&
    retryFixture.every((entry) => !entry.reasonKeys.some((reason) => reason.key === "storage.historyFailed")));

const orderedFixture = [
    {
        id: "acc-8", name: "Prisma Pool Bucket 1", bucket: "prisma-mods-8", status: "active",
        createdAt: "2026-11-20T10:00:00.000Z", usedBytes: 4_000_000_000, reservedBytes: 0,
        capacityBytes: 5_000_000_000, inventory: { objects: 9 }, credentials: { status: "active" }
    },
    {
        id: "acc-1", name: "Prisma Pool Bucket 2", bucket: "prisma-mods-1", status: "active",
        createdAt: "2026-11-01T10:00:00.000Z", usedBytes: 500_000_000, reservedBytes: 0,
        capacityBytes: 5_000_000_000, inventory: { objects: 2 }, credentials: { status: "active" }
    },
    {
        id: "acc-2", name: "Prisma Pool Bucket 3", bucket: "prisma-mods-2", status: "inactive",
        createdAt: "2026-11-10T10:00:00.000Z", usedBytes: 2_000_000_000, reservedBytes: 0,
        capacityBytes: 5_000_000_000, inventory: { objects: 0 }, credentials: null
    }
];
const orderedEntries = mergeEntries(orderedFixture, []);
const bucketsOf = (list) => list.map((entry) => entry.bucket).join(",");
record("Bucket #N enumera por posición sin saltar números",
    orderedEntries[0].bucket === "prisma-mods-1" && orderedEntries[0].name === "Bucket #1" &&
    orderedEntries[1].bucket === "prisma-mods-2" && orderedEntries[1].name === "Bucket #2" &&
    orderedEntries[2].bucket === "prisma-mods-8" && orderedEntries[2].name === "Bucket #3");
const gapFixture = [1, 2, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]
    .map((suffix) => ({
        id: `gap-${suffix}`,
        name: `Prisma Pool Bucket ${suffix}`,
        bucket: `prisma-mods-${suffix}`,
        status: "active",
        capacityBytes: 5_000_000_000,
        usedBytes: 0,
        reservedBytes: 0,
        inventory: { objects: 0 },
        credentials: null
    }));
const gapEntries = mergeEntries(gapFixture, []);
record("secuencia con huecos: Bucket #15 es prisma-mods-20",
    gapEntries.length === 15 &&
    gapEntries[2].bucket === "prisma-mods-8" && gapEntries[2].name === "Bucket #3" &&
    gapEntries[3].bucket === "prisma-mods-9" && gapEntries[3].name === "Bucket #4" &&
    gapEntries[14].bucket === "prisma-mods-20" && gapEntries[14].name === "Bucket #15");
const liveFixture = [
    { id: "live-1", name: "Tigris principal", bucket: "prisma-mods", status: "active" },
    { id: "live-2", name: "Tigris secundario", bucket: "prisma-mods-2", status: "active" },
    { id: "live-8", name: "Prisma Pool Bucket 8", bucket: "prisma-mods-8", status: "active" }
].map((account) => ({
    ...account,
    capacityBytes: 5_000_000_000,
    usedBytes: 0,
    reservedBytes: 0,
    inventory: { objects: 0 },
    credentials: { status: "active" }
}));
const liveEntries = mergeEntries(liveFixture, []);
record("bucket base sin sufijo es Bucket #1",
    bucketsOf(liveEntries) === "prisma-mods,prisma-mods-2,prisma-mods-8" &&
    liveEntries[0].name === "Bucket #1" &&
    liveEntries[1].name === "Bucket #2" &&
    liveEntries[2].name === "Bucket #3");
record("orden por número de bucket y reverso",
    bucketsOf(sortBucketEntries(orderedEntries, "bucket")) === "prisma-mods-1,prisma-mods-2,prisma-mods-8" &&
    bucketsOf(sortBucketEntries(orderedEntries, "bucket", true)) === "prisma-mods-8,prisma-mods-2,prisma-mods-1");
record("orden más antigua, más reciente y reverso",
    bucketsOf(sortBucketEntries(orderedEntries, "oldest")) === "prisma-mods-1,prisma-mods-2,prisma-mods-8" &&
    bucketsOf(sortBucketEntries(orderedEntries, "newest")) === "prisma-mods-8,prisma-mods-2,prisma-mods-1" &&
    bucketsOf(sortBucketEntries(orderedEntries, "oldest", true)) === "prisma-mods-8,prisma-mods-2,prisma-mods-1");
record("orden por ocupación y por objetos",
    sortBucketEntries(orderedEntries, "fullest")[0].bucket === "prisma-mods-8" &&
    sortBucketEntries(orderedEntries, "emptiest")[0].bucket === "prisma-mods-1" &&
    sortBucketEntries(orderedEntries, "most-objects")[0].bucket === "prisma-mods-8" &&
    sortBucketEntries(orderedEntries, "fewest-objects")[0].bucket === "prisma-mods-2");
record("filtros por texto, estado, credenciales y capacidad",
    bucketsOf(filterBucketEntries(orderedEntries, { query: "PRISMA-MODS-8" })) === "prisma-mods-8" &&
    filterBucketEntries(orderedEntries, { filter: "active" }).length === 2 &&
    filterBucketEntries(orderedEntries, { filter: "inactive" }).length === 1 &&
    filterBucketEntries(orderedEntries, { filter: "without-credentials" }).length === 1 &&
    filterBucketEntries(orderedEntries, { filter: "with-objects" }).length === 2 &&
    filterBucketEntries(orderedEntries, { filter: "available" }).length === 3 &&
    filterBucketEntries(orderedEntries, { filter: "full" }).length === 0);
record("barra de filtrado y orden en el tab Buckets",
    bucketsUiSource.includes('className={styles["filterBar"]}') &&
    bucketsUiSource.includes("BUCKET_SORT_OPTIONS.map(") &&
    bucketsUiSource.includes("BUCKET_FILTER_OPTIONS.map(") &&
    bucketsUiSource.includes('type="search"') &&
    bucketsUiSource.includes('useState("bucket")') &&
    bucketsUiSource.includes("setReverse((previous) => !previous)") &&
    bucketsUiSource.includes("sortBucketEntries(") &&
    bucketsUiSource.includes("filterBucketEntries(") &&
    dashboardCssSource.includes(".filterBar"));
record("Worker expone la fecha real de creación de cada cuenta",
    workerAdminSource.includes("createdAt: account.created_at") &&
    workerAdminSource.includes("updatedAt: account.updated_at"));


const provisionAgentHelperSource = readFileSync(
    new URL("../src/utils/fileserver/provisionAgent.js", import.meta.url),
    "utf8"
);
record("un solo botón alterna ejecutar y cancelar sin botón independiente",
    (storageUiSource.match(/storage\.cancelRuns/g) || []).length === 1 &&
    storageUiSource.includes("running ? handleCancel : handleRunNow") &&
    storageUiSource.includes("running ?") &&
    storageUiSource.includes("styles[\"runButton\"]") &&
    !storageUiSource.includes("onClick={handleCancel} disabled={busy}") &&
    provisionAgentHelperSource.includes("startProvisionAgent") &&
    provisionAgentHelperSource.includes("stopProvisionAgent"));
record("el botón vuelve a verde al cerrar el job, sin depender del agente",
    storageUiSource.includes("const syncRunning = useCallback") &&
    storageUiSource.includes("runningRef.current = active") &&
    storageUiSource.includes("setRunning(active)") &&
    storageUiSource.includes("syncRunning(status)") &&
    storageUiSource.includes("provisionAgentStatus().catch(() => false)"));
record("botón de ejecución verde suave y cancelación en rojo",
    dashboardCssSource.includes(".runButton") &&
    /background-color:\s*var\(--c-boton-8/i.test(dashboardCssSource) &&
    /background-color:\s*var\(--c-boton-7/i.test(dashboardCssSource) &&
    dashboardCssSource.includes(".danger") &&
    storageUiSource.includes("normalizeConfig(config)") &&
    !storageUiSource.includes("setConfig((previous) => ({ ...previous, ...(result.config"));
record("limpieza del historial con confirmación en dos clics",
    storageUiSource.includes("confirmClear") &&
    storageUiSource.includes('setConfirmClear(true)') &&
    storageUiSource.includes("await clearProvisionHistory()") &&
    storageUiSource.includes('t("storage.historyCleared", { removed })') &&
    storageUiSource.includes('{confirmClear ? t("storage.confirmClear") : t("storage.clearHistory")}') &&
    storageUiSource.includes("disabled={busy || actionBusy || running}") &&
    (storageUiSource.match(/storage\.cancelRuns/g) || []).length === 1);
record("Tauri inicia y detiene el agente local de aprovisionamiento",
    tauriLibSource.includes("fn start_provision_agent(") &&
    tauriLibSource.includes("fn stop_provision_agent(") &&
    tauriLibSource.includes("fn provision_agent_status(") &&
    tauriLibSource.includes("start_provision_agent,") &&
    tauriLibSource.includes("stop_provision_agent,") &&
    tauriLibSource.includes("provision-agent.cjs") &&
    tauriLibSource.includes("STORAGE_WORKER_URL"));
record("Tauri lanza el agente en loop con el entorno del operador",
    tauriLibSource.includes('unwrap_or_else(|| String::from("loop"))') &&
    tauriLibSource.includes('if run_mode == "once"') &&
    tauriLibSource.includes('("PROVISION_MAIL_PROVIDER", "gmail-plus")') &&
    tauriLibSource.includes('("PROVISION_ITEM_TIMEOUT_MS", "1500000")') &&
    tauriLibSource.includes('("PROVISION_AGENT_ID", "launcher-ui")') &&
    tauriLibSource.includes("std::env::var_os(key).is_none()") &&
    tauriLibSource.includes("provision-launcher.out.log") &&
    tauriLibSource.includes("provision-launcher.err.log"));

const agentSource = readFileSync(
    agentFile("provision-agent.cjs"),
    "utf8"
);
const harvestSource = readFileSync(
    agentFile("provision", "proxy-harvest.cjs"),
    "utf8"
);
const require = createRequire(import.meta.url);
// Lista sintética: la prueba de rotación no debe depender del archivo
// operativo provision-proxies.txt, que puede quedar con una sola salida.
process.env.PROVISION_PROXIES = [
    "http://proxy-1.test:8080",
    "http://proxy-2.test:8080",
    "http://proxy-3.test:8080",
    "http://proxy-4.test:8080"
].join(",");
const agent = require(agentPath("provision-agent.cjs"));
const noOpenBootstrapSource = readFileSync(
    agentFile("no-open-bootstrap.mjs"),
    "utf8"
);
const noOpenLoaderSource = readFileSync(
    agentFile("no-open-loader.mjs"),
    "utf8"
);
const workerProviderSource = readFileSync(
    new URL("../worker/src/provider.js", import.meta.url),
    "utf8"
);
const workerDownloadsSource = readFileSync(
    new URL("../worker/src/downloads.js", import.meta.url),
    "utf8"
);
const workerProvisionSource = readFileSync(
    new URL("../worker/src/provision.js", import.meta.url),
    "utf8"
);
const workerRepositorySource = readFileSync(
    new URL("../worker/src/repository.js", import.meta.url),
    "utf8"
);
const clearHistorySource = workerRepositorySource.slice(
    workerRepositorySource.indexOf("async clearProvisionHistory()")
);
record("limpieza del historial no toca jobs, cuentas ni buckets",
    workerProvisionSource.includes('pathname === "/api/admin/provision/history" && request.method === "DELETE"') &&
    workerProvisionSource.includes("await repository.clearProvisionHistory()") &&
    workerProvisionSource.includes('"provision.history.cleared"') &&
    clearHistorySource.includes("DELETE FROM provision_items WHERE status NOT IN ('pending', 'running')") &&
    !clearHistorySource.includes("storage_accounts") &&
    !clearHistorySource.includes("provision_jobs") &&
    !clearHistorySource.includes("storage_credentials"));
record("agente local usa Camoufox con observación opcional y no fuerza el widget",
    !agentSource.includes("--start-minimized") &&
    !agentSource.includes("--disable-background-timer-throttling") &&
    agentSource.includes("const CAMOUFOX_MODULE = process.env.PROVISION_CAMOUFOX_MODULE ||") &&
    agentSource.includes('path.resolve(LAUNCHER_ROOT, "tools/camoufox/node_modules/camoufox/dist/index.js");') &&
    agentSource.includes("const { Camoufox } = await camoufoxApi();") &&
    agentSource.includes('const SHOW_BROWSER = String(process.env.PROVISION_SHOW_BROWSER || "0") !== "0";') &&
    agentSource.includes("headless: !SHOW_BROWSER,") &&
    agentSource.includes("...(SHOW_BROWSER ? { window: [1280, 900] } : { viewport: { width: 1280, height: 900 } }),") &&
    agentSource.includes("visibilityState=visible") &&
    agentSource.includes("const context = await Camoufox(launchOptions);") &&
    agentSource.includes("turnstileTokenFromPage") &&
    agentSource.includes("tryResumeSignup") &&
    !agentSource.includes('page.locator(".cf-turnstile")') &&
    agentSource.includes('input[name*="turnstile"], .cf-turnstile') &&
    agentSource.includes("/tsec_[A-Za-z0-9_+\\/=:-]{20,}/") &&
    agentSource.includes("/api/admin/provision/next") &&
    agentSource.includes("/complete") &&
    agentSource.includes("/fail"));
record("respuestas de error de Auth0 se registran saneadas",
    agentSource.includes("function watchAuthErrors(page)") &&
    agentSource.includes('parsed.host !== "auth.storage.tigrisdata.io"') &&
    agentSource.includes("response.status() < 400") &&
    agentSource.includes("payload.error_description") &&
    agentSource.includes('log("auth", `${response.status()} ${parsed.pathname}: ${safe || "[sin cuerpo]"}`)') &&
    agentSource.includes("watchAuthErrors(page);") &&
    !agentSource.includes('log("auth", text'));
record("respuesta del alta se registra con estado y destino sin query",
    agentSource.includes("let lastSignupResponse = null;") &&
    agentSource.includes('parsed.pathname === "/u/signup" && response.request().method() === "POST"') &&
    agentSource.includes('log("auth", `POST /u/signup HTTP ${status} destino=${destino}${limit ? ` ${limit}` : ""}`)') &&
    agentSource.includes('accepted: status >= 200 && status < 400 && !/\\/u\\/(signup|login)/.test(destino)') &&
    agentSource.includes("navigationShape(new URL(location, parsed.href).href)") &&
    !agentSource.includes("log(\"auth\", `POST /u/signup ${location}`"));
record("respuestas del widget de Cloudflare se registran cuando el checkbox no renderiza",
    agentSource.includes('const challengeHost = /^challenges\\.cloudflare\\.com$/.test(parsed.host);') &&
    agentSource.includes('if (parsed.host !== "auth.storage.tigrisdata.io" && !challengeHost) return;') &&
    agentSource.includes('widget=${await turnstileWidgetSnapshot(page)}'));
record("cuerpo HTML de Auth0 se reduce a texto saneado antes de registrarse",
    agentSource.includes("function authErrorBody(raw)") &&
    agentSource.includes("message = authErrorBody(text);") &&
    agentSource.includes("/<title[^>]*>([\\s\\S]*?)<\\/title>/i") &&
    !agentSource.includes('message = text.replace(/\\s+/g, " ").slice(0, 160);'));
record("reanudación de login entra por la consola para preservar el state de Auth0",
    (agentSource.includes("async function openLoginWithState(page)") || agentSource.includes("async function openLoginWithState(page, item = null)")) &&
    agentSource.includes("gotoStable(page, CONSOLE_URL)") &&
    agentSource.includes("let route = await waitForAuthRoute(page, 30000)") &&
    !agentSource.includes("page.goto(LOGIN_URL") &&
    agentSource.includes("const resumed = await tryResumeSignup(page, state)") &&
    !agentSource.includes("Number(item.attempts) > 1") &&
    agentSource.includes("async function restartSignup(page, itemId, state, rebind = null, base = null, token = null)"));
record("esperas de ruta sondean page.url y registran destinos sin query",
    !agentSource.includes("page.waitForURL(") &&
    agentSource.includes("async function waitForRoute(page, pattern, timeoutMs, label)") &&
    agentSource.includes("if (pattern.test(page.url())) return true;") &&
    agentSource.includes("async function waitForAuthRoute(page, timeoutMs)") &&
    agentSource.includes('if (/\\/to_[A-Za-z0-9]+/.test(url)) return "console";') &&
    agentSource.includes('if (/\\/u\\/login/.test(url)) return "login";') &&
    agentSource.includes("function navigationShape(raw)") &&
    agentSource.includes("return `${url.host}${url.pathname}`;") &&
    agentSource.includes('log("nav", navigationShape(frame.url()))') &&
    !agentSource.includes("auth\\.storage\\.tigrisdata\\.io\\/u\\/login") &&
    agentSource.includes("await waitForRoute(page, /\\/u\\/signup/, 30000, \"signup\")"));
record("raíz de consola tras verificación renueva el state en vez de falso login",
    agentSource.includes('return "root";') &&
    agentSource.includes("rootSeenAt >= 20000") &&
    agentSource.includes('route === "root"') &&
    agentSource.includes("limpieza de sesión y recarga") &&
    agentSource.includes('const target = /\\/u\\/login|\\/to_[A-Za-z0-9]+/;') &&
    agentSource.includes('"login u organización tras verificación"') &&
    agentSource.includes("organizaci\\u00f3n tras login"));
record("clic de verificación no espera la navegación encadenada de la consola",
    agentSource.includes('await action.click({ timeout: 5000, noWaitAfter: true }).catch(() => {});') &&
    agentSource.includes("no esperar la navegación aquí deja que waitForRoute resuelva") &&
    agentSource.includes('const target = /\\/u\\/login|\\/to_[A-Za-z0-9]+/;'));
record("verificación en consola sin /to_<org> o en pantalla de verificación delega en loginConsole",
    agentSource.includes("consola sin organización tras verificación") &&
    agentSource.includes("verificación aún en pantalla; se fuerza login con state nuevo") &&
    agentSource.includes('/^https:\\/\\/console\\.storage\\.dev(?:\\/|$)/.test(url)') &&
    agentSource.includes('if (route === "verify") {'));
record("waitForAuthRoute trata cualquier path de consola sin /to_<org> como raíz funcional",
    agentSource.includes("Cualquier ruta de consola sin /to_<org> es \"raíz funcional\"") &&
    agentSource.includes("Mantener el temporizador aunque la") &&
    agentSource.includes("evita timeouts de 30 s"));
record("login usa #username y el alta mantiene #email",
    agentSource.includes('for (const selector of ["#username", "#email"])') &&
    agentSource.includes('await page.waitForSelector("#username, #email", { timeout: 20000 })') &&
    agentSource.includes("async function fillEmail(page, value, route = \"\")") &&
    agentSource.includes('}), emailSelectors, { timeoutMs: 20000, label: "campo de correo de alta" });') &&
    agentSource.includes('await fillEmail(page, email, "login");'));
record("loginConsole simple: espera org, hace login en /u/login y falla claro",
    agentSource.includes("async function loginConsole(page, email, password, item = null)") &&
    agentSource.includes("const deadline = Date.now() + 180000;") &&
    agentSource.includes("let brokenConsoleRecoveries = 0;") &&
    agentSource.includes("let consoleRootHits = 0;") &&
    agentSource.includes("if (/\\/u\\/(login|signup)/.test(url))") &&
    agentSource.includes('throw new StageError("verify", `rate limit login: ${feedback}`);') &&
    agentSource.includes('await fillEmail(page, email, "login");') &&
    agentSource.includes('await fillPassword(page, password, "login");') &&
    agentSource.includes("await gotoStable(page, CONSOLE_URL);") &&
    agentSource.includes("sin organizaci\\u00f3n tras login tras 180000ms"));
record("loginConsole capea console rota y bucle console-root sin /to_",
    agentSource.includes("const bodyError = /something went wrong|invalid request/i.test(bodyText)") &&
    agentSource.includes("const consoleError = bodyError || urlError;") &&
    agentSource.includes("/[?&](error=access_denied|error_description=[^&]*invalid)/i.test(currentUrl)") &&
    agentSource.includes("if (brokenConsoleRecoveries >= 2)") &&
    agentSource.includes('throw new StageError("browser", `console rota tras login: ${navigationShape(page.url())}`)') &&
    agentSource.includes("consoleRootHits += 1;") &&
    agentSource.includes("if (consoleRootHits >= 6)") &&
    agentSource.includes('throw new StageError("browser", `sin organización tras login: bucle console sin /to_ (${consoleRootHits} hits, ${navigationShape(page.url())})`)') &&
    agentSource.includes("await logoutAuth0Session(page).catch(() => {});") &&
    agentSource.includes("log(\"login\", `console sin /to_ (${consoleRootHits}/6, loginAttempts=${loginAttempts}); recargando`)"));
record("loginConsole no gasta 180 s cuando la cuenta espera verificación",
    agentSource.includes("let verifyPendingHits = 0;") &&
    agentSource.includes("verifyPendingHits += 1;") &&
    agentSource.includes('throw new StageError("verify", `verificación pendiente antes de login: ${navigationShape(url)}`);'));
record("access_denied tras login se clasifica como dominio rechazado",
    agentSource.includes("if (urlError || (bodyError && loginAttempts > 0)) {") &&
    agentSource.includes("{ loginDenied: true, emailDomain: deniedDomain, errorDescription: denyDescription }") &&
    agentSource.includes("login denegado por dominio${deniedDomain ? ` ${deniedDomain}` : \"\"}: access_denied${deniedDetail}") &&
    agentSource.includes("if (error?.loginDenied) {") &&
    agentSource.includes('reason: "login; access_denied Invalid Request"'));
record("cuenta existente en resume de alta limpia sesiA3n y reintenta login sin rotar buzA3n",
    agentSource.includes("let signupResumeRecoveries = 0;") &&
    agentSource.includes("const accountExists = /already exists|sign in instead/i.test(`${denyDescription} ${bodyText}`);") &&
    agentSource.includes("if (accountExists && signupResumeRecoveries < 2) {") &&
    agentSource.includes("await openLoginWithState(page, item);") &&
    agentSource.includes("loginAttempts = 0;") &&
    agentSource.includes("consoleRootHits = 0;"));
record("dominio denegado en login rota buzón y salida antes de repetir alta",
    agentSource.includes("const LOGIN_DOMAIN_ROTATIONS = (() => {") &&
    agentSource.includes("if (loginDenials > LOGIN_DOMAIN_ROTATIONS) throw error;") &&
    agentSource.includes('await rotateMailbox(item.id, state, "login denegado por dominio", page, state.mailboxProvider, knownMailboxes);') &&
    agentSource.includes('page = await rotateExit("login denegado por dominio; salida marcada por Auth0");') &&
    agentSource.includes("await completeVerification();") &&
    agentSource.includes("if (state.stage === \"verify\") await completeVerification();"));
record("otros errores de consola renuevan state y reintentan login antes de fallar",
    agentSource.includes("let renewedLogins = 0;") &&
    agentSource.includes('señal=${bodyError ? "cuerpo" : "url"}; renovando state') &&
    agentSource.includes("await openLoginWithState(page, item);") &&
    agentSource.includes("if (/\\/u\\/login/.test(page.url()) && renewedLogins < 3) {") &&
    agentSource.includes("renewedLogins += 1;") &&
    agentSource.includes("loginAttempts = 0;") &&
    agentSource.includes("consoleRootHits = 0;"));
record("login resuelve Turnstile y conserva rutas fuertes de alta",
    agentSource.includes("function loginFailureFeedback(value)") &&
    agentSource.includes("const captcha = await page.evaluate(() => Boolean(") &&
    agentSource.includes("if (captcha) {") &&
    agentSource.includes("await waitForTurnstile(page);") &&
    agentSource.includes("await triggerTurnstileCallback(page);") &&
    agentSource.includes('await safeClick(page, loginButton, "botón de login", { timeoutMs: 15000 });') &&
    agentSource.includes('throw new StageError("verify", `login rechazado: ${rejected}`);') &&
    agentSource.includes('const accepted = /verifyemail|check-your-inbox|\\/u\\/login|\\/to_[A-Za-z0-9]+/;') &&
    agentSource.includes("state.stage = /\\/u\\/login|\\/to_[A-Za-z0-9]+/.test(page.url()) ? \"console\" : \"verify\";") &&
    agentSource.includes('log("verify", "enlace de verificación abierto; sesión pendiente")') &&
    agentSource.includes('log("verify", "correo verificado y sesión iniciada")'));
record("alta acepta raíz de consola sólo con POST confirmado y sin rechazo",
    agentSource.includes("const signupAccepted = async () => {") &&
    agentSource.includes("if (accepted.test(url)) return true;") &&
    agentSource.includes('if (!/^https:\\/\\/console\\.storage\\.dev(?:\\/|$)/.test(url)) return false;') &&
    agentSource.includes("if (!response?.accepted || response.at < submitStartedAt || Date.now() - response.at < 3000) return false;") &&
    agentSource.includes("if (lastAuthRejection || rejection) return false;") &&
    agentSource.includes("submitStartedAt = Date.now();") &&
    agentSource.includes("lastSignupResponse = null;") &&
    agentSource.includes("rootAcceptLogged = false;") &&
    agentSource.includes("if (await signupAccepted()) return;"));
record("loginConsole crea org solo con señal fuerte y sin tocar auth/password",
    agentSource.includes("async function tryCreateOrgIfNeeded(page, item)") &&
    agentSource.includes("if (!/^https:\\/\\/console\\.storage\\.dev(?:\\/|$)/.test(url)) return null;") &&
    agentSource.includes("if (/\\/u\\/(login|signup|email-verification)/.test(url)) return null;") &&
    agentSource.includes('const hasPassword = snapshot.inputs.some((input) => input.type === "password" || input.name.includes("password"));') &&
    agentSource.includes("if (hasPassword) return null;") &&
    agentSource.includes("if (!orgInput || !strongBody || !createButton) return null;") &&
    agentSource.includes("const orgCreated = await tryCreateOrgIfNeeded(page, item).catch(() => null);") &&
    agentSource.includes("if (orgCreated) return orgCreated;"));
record("signup rellena y verifica password antes de submit con teclado real",
    agentSource.includes('await locator.fill("");') &&
    agentSource.includes("await page.keyboard.type(expected, { delay: 18 });") &&
    agentSource.includes("const actual = await locator.inputValue();") &&
    agentSource.includes("if (actual === expected) {") &&
    agentSource.includes('throw new StageError("form", `no se pudo rellenar ${selector}`);') &&
    agentSource.includes('if (!await signupFieldsFilled(form, state.email, state.password)) {') &&
    agentSource.includes('throw new StageError("form", "buzón no ingresado antes de Turnstile");') &&
    agentSource.includes('throw new StageError("form", "buzón no ingresado tras Turnstile");'));
record("signup instrumenta password post-fill sin exponer valor",
    agentSource.includes("const passDiag = await passLocator.evaluate((input) => ({") &&
    agentSource.includes('len: String(input.value || "").length,') &&
    agentSource.includes('valid: Boolean(input.validity?.valid),') &&
    agentSource.includes('validation: String(input.validationMessage || "").slice(0, 120),') &&
    agentSource.includes('log("signup", `password post-fill len=${passDiag.len} valid=${passDiag.valid}') &&
    agentSource.includes('log("signup", `password post-feedback len=${postFeedbackDiag.len} valid=${postFeedbackDiag.valid}') &&
    !agentSource.includes('password post-fill len=${passDiag.len} valid=${passDiag.valid} value='));
record("signup sanea el diagnóstico del formulario sin exponer secretos",
    agentSource.includes("async function signupPageSnapshot(page)") &&
    agentSource.includes('[class*="message"], [class*="notice"], [class*="toast"], [class*="banner"]') &&
    agentSource.includes("queryParams: [...new URLSearchParams(location.search).keys()].slice(0, 12)") &&
    agentSource.includes("headings: [...new Set(headings)]") &&
    agentSource.includes("const messages = raw.messages.map((message) => safeText(message))") &&
    agentSource.includes("filter((message) => !STATIC_SIGNUP_VALIDATION.test(message))") &&
    agentSource.includes("selector sin proveedor ni email: ${await signupPageSnapshot(page)}") &&
    agentSource.includes("token pre-submit len=${tokenLength}") &&
    agentSource.includes("diagnóstico del alta (${label}): ${await signupPageSnapshot(page)}") &&
    agentSource.includes("titulo=${safeText(raw.title)} params=[${raw.queryParams.join(\",\")}]") &&
    !agentSource.includes("cuerpo=${raw.body}"));
record("enlace de signup ausente cae a navegación directa /u/signup",
    agentSource.includes('a[href*="/u/signup"]') &&
    agentSource.includes('a[href*="screen_hint=signup"]') &&
    agentSource.includes('a:has-text("Sign up")') &&
    agentSource.includes('log("signup", "enlace de signup no visible; navegando directo a /u/signup")') &&
    agentSource.includes('current.replace(/\\/u\\/login([?#]|$)/, "/u/signup$1")') &&
    agentSource.includes('throw new StageError("signup", `enlace de signup no visible: ${navigationShape(page.url())}`)'));
record("selector de proveedor abre el alta por correo sin esperar detached",
    agentSource.includes("async function chooseEmailSignup(page)") &&
    agentSource.includes("const deadline = Date.now() + 20000;") &&
    agentSource.includes("while (Date.now() < deadline) {") &&
    agentSource.includes('button:has-text("Sign up with email")') &&
    agentSource.includes('const emailInput = page.locator("#email, input[name=\'email\']").first();') &&
    agentSource.includes("if (await provider.isVisible().catch(() => false)) {") &&
    agentSource.includes('await safeClick(page, provider, "Sign up with email", { timeoutMs: 10000 });') &&
    agentSource.includes("El proveedor se oculta, no se desmonta: esperar \"detached\"") &&
    agentSource.includes("await sleep(250);") &&
    agentSource.includes('if (await waitForLocatorState(emailInput, "editable", INTERACTION_VISIBLE_TIMEOUT_MS, "email · proveedor")) return true;') &&
    agentSource.includes('log("signup", "selector de proveedor; abriendo Sign up with email")') &&
    agentSource.includes('throw new StageError("signup", `selector de proveedor sin formulario de email: ${navigationShape(page.url())}`);') &&
    agentSource.includes("await waitForTurnstile(page);") &&
    agentSource.includes("async function waitForTurnstile(page, proxyEntry = activeProxyEntry)"));
const noSubmitBranch = agentSource.match(/if \(error\?\.signupNotSent\) \{[\s\S]*?\n            \}/)?.[0] || "";
record("login persistente ya no se reporta como alta enviada",
    agentSource.includes("error.signupNotSent = true;") &&
    agentSource.includes('const error = new StageError("signup", "formulario de login tras renovar state; alta no enviada y buzón conservado")') &&
    agentSource.includes("if (error?.signupNotSent) {") &&
    noSubmitBranch.includes("markDeadExit(itemId, state);") &&
    noSubmitBranch.includes("activePage = await rebind(") &&
    noSubmitBranch.includes("salida rotada sin cambiar buzón") &&
    !noSubmitBranch.includes("rotateMailbox("));
record("sondeo del proveedor no escribe valores de prueba en el correo",
    !agentSource.includes("__provider_ready__") &&
    agentSource.includes("Un valor de prueba aquí queda") &&
    agentSource.includes('if (await waitForLocatorState(emailInput, "editable"') &&
    agentSource.indexOf("if (await waitForLocatorState(emailInput, \"editable\"") <
    agentSource.indexOf("let form = await fillSignupForm(page, state.email, state.password);"));
record("esperas de Turnstile informan de progreso sin tocar el widget",
    agentSource.includes("esperando widget tras cambio de proveedor") &&
    agentSource.includes("widget sin renderizar tras") &&
    agentSource.includes("esperando token natural · techo") &&
    agentSource.includes("sin token aún ·") &&
    agentSource.includes("if (elapsed - lastBeat >= 20000)"));
record("formulario de login detectado renueva el state sin quemar buzón",
    agentSource.includes("async function signupFormKind(page)") &&
    agentSource.includes("async function clearAuthSession(page)") &&
    agentSource.includes("const formKind = await signupFormKind(page);") &&
    agentSource.includes("formulario de login detectado; state renovado sin tocar buzón") &&
    agentSource.includes("alta no enviada y buzón conservado") &&
    agentSource.includes("attempt -= 1;") &&
    agentSource.indexOf("const formKind = await signupFormKind(page);") <
    agentSource.indexOf("await fillSignupForm(page, state.email, state.password);"));
record("gate estricto de alta: sin formulario de signup no se escriben credenciales",
    agentSource.includes("async function signupFieldsFilled(form, email, password)") &&
    agentSource.includes("emailKey(emailValue) === emailKey(email)") &&
    agentSource.includes('String(passValue || "") === String(password || "")') &&
    agentSource.includes('if (formKind !== "signup") {') &&
    agentSource.includes("formulario de alta no confirmado (${formKind}); credenciales no escritas") &&
    agentSource.includes("await waitForDom(page, (selectors) => selectors.some(") &&
    agentSource.indexOf('if (formKind !== "signup") {') <
    agentSource.indexOf('let form = await fillSignupForm(page, state.email, state.password);'));
record("PAGE_CURRENT_VIEW separa login, proveedor y formulario de alta",
    agent.PAGE_CURRENT_VIEW_LOGIN === 0 &&
    agent.PAGE_CURRENT_VIEW_EMAIL_PROVIDER === 1 &&
    agent.PAGE_CURRENT_VIEW_SIGNUP === 2 &&
    agent.detectPageCurrentView({ loginFormVisible: true, loginButtonVisible: true }) === 0 &&
    agent.detectPageCurrentView({ emailProviderVisible: true, text: "Sign up with an account" }) === 1 &&
    agent.detectPageCurrentView({ emailVisible: true, passwordVisible: true, submitVisible: true }) === 2 &&
    agent.detectPageCurrentView(null) === -1);
record("PAGE_CURRENT_VIEW avanza 0→1→2 sin escribir credenciales en las vistas previas",
    agent.nextPageCurrentView(0, { emailProviderVisible: true }) === 1 &&
    agent.nextPageCurrentView(1, { emailVisible: true, passwordVisible: true, submitVisible: true }) === 2 &&
    agent.nextPageCurrentView(0, {}) === 1 &&
    agent.nextPageCurrentView(1, {}) === 2 &&
    agent.nextPageCurrentView(2, {}) === -1);
record("error de alta reinicia PAGE_CURRENT_VIEW a Login una sola vez",
    agent.shouldResetPageCurrentView(2, "Oops!, something went wrong", 0) === true &&
    agent.shouldResetPageCurrentView(2, "Invalid Request", 0) === true &&
    agent.shouldResetPageCurrentView(2, "something went wrong", 1) === false &&
    agent.shouldResetPageCurrentView(1, "something went wrong", 0) === false &&
    agent.shouldResetPageCurrentView(2, "email already exists", 0) === false);
record("agente aplica PAGE_CURRENT_VIEW antes de escribir credenciales",
    agentSource.includes("const PAGE_CURRENT_VIEW_LOGIN = 0;") &&
    agentSource.includes("const PAGE_CURRENT_VIEW_EMAIL_PROVIDER = 1;") &&
    agentSource.includes("const PAGE_CURRENT_VIEW_SIGNUP = 2;") &&
    agentSource.includes("let PAGE_CURRENT_VIEW = PAGE_CURRENT_VIEW_LOGIN;") &&
    agentSource.includes("async function pageCurrentView(page)") &&
    agentSource.includes("async function waitForPageCurrentView(page, expected, timeoutMs = 20000)") &&
    agentSource.includes("PAGE_CURRENT_VIEW = await waitForPageCurrentView(page, PAGE_CURRENT_VIEW_SIGNUP);") &&
    agentSource.includes("credenciales no escritas en vista ${PAGE_CURRENT_VIEW}") &&
    agentSource.indexOf("credenciales no escritas en vista ${PAGE_CURRENT_VIEW}") <
    agentSource.indexOf('let form = await fillSignupForm(page, state.email, state.password);') &&
    agentSource.includes("reiniciando PAGE_CURRENT_VIEW=0") &&
    agentSource.includes("pageViewResets += 1;") &&
    agentSource.includes("shouldResetPageCurrentView("));
record("interacción humana usa visible, stable y editable con ratón y teclado",
    agentSource.includes("const INTERACTION_VISIBLE_TIMEOUT_MS = 8000;") &&
    agentSource.includes("const INTERACTION_STABLE_TIMEOUT_MS = 3000;") &&
    agentSource.includes("async function waitForLocatorState(locator, state, timeoutMs, label)") &&
    agentSource.includes('log("wait", `${label} · ${state} · sin estado tras ${timeoutMs}ms') &&
    agentSource.includes("async function safeClick(page, locator, label, { noWaitAfter = true, timeoutMs = INTERACTION_VISIBLE_TIMEOUT_MS } = {})") &&
    agentSource.includes("const top = document.elementFromPoint(x, y);") &&
    agentSource.includes("covered: Boolean(top && !node.contains(top) && !top.contains(node)),") &&
    agentSource.includes("await page.mouse.click(point.x, point.y);") &&
    agentSource.includes("async function safeFill(page, locator, value, label)") &&
    agentSource.includes('await locator.fill("");') &&
    agentSource.includes("await page.keyboard.type(expected, { delay: 18 });") &&
    agentSource.includes("async function humanize(page)") &&
    agentSource.includes('log("human", `movimiento y scroll tras goto') &&
    agentSource.includes("await humanize(page);") &&
    !agentSource.includes("state: \"attached\"") &&
    !agentSource.includes("form.submit()"));
record("un reintento con sesión previa espera la ruta y limpia cookies y storage",
    agentSource.includes("let route = await waitForAuthRoute(page, 30000);") &&
    agentSource.includes("await page.context().clearCookies();") &&
    agentSource.includes("try { localStorage.clear(); sessionStorage.clear(); } catch {}") &&
    agentSource.includes('(route === "console" || route === "root")') &&
    agentSource.includes("consola sin login") &&
    agentSource.includes("limpieza de sesión") &&
    agentSource.includes("no se pudo abrir el formulario de alta tras limpiar sesión"));
record("agente local no imprime secretos",
    !/console\.(?:log|error)\([^)]*(?:secretAccessKey|password|accessKeyId|mailboxToken)/i.test(agentSource));
record("bucket privado y reintento sin duplicar access key",
    agentSource.includes("ensurePrivateBucket") &&
    !agentSource.includes("ensurePublicBucket") &&
    !agentSource.includes("makeExistingBucketPublic") &&
    agentSource.includes("const keyName = state.keyName ||") &&
    agentSource.includes("saveState(itemId, state);") &&
    agentSource.includes("state.roleGranted = true;") &&
    agentSource.includes("if (result.ok) created += 1;"));
record("agente distingue colisión global del namespace de un bucket no confirmado",
    agentSource.includes("bucket namespace is shared") &&
    agentSource.includes("nombre de bucket globalmente ocupado") &&
    agentSource.includes("feedback = await page.evaluate") &&
    agentSource.includes("[data-sonner-toast]") &&
    agentSource.includes("already exists/i.test(feedback)"));
record("lista de buckets espera estado, recarga una vez y diagnostica sin secretos",
    agentSource.includes("Number(process.env.PROVISION_BUCKET_LIST_TIMEOUT_MS || 60000) || 60000") &&
    agentSource.includes("const BUCKET_LIST_FIRST_WINDOW_MS = 20000;") &&
    agentSource.includes("async function bucketListReady(page, bucket)") &&
    agentSource.includes("async function bucketListSnapshot(page, bucket)") &&
    agentSource.includes("async function waitForBucketList(page, org, bucket)") &&
    agentSource.includes("if (navigationShape(page.url()) !== navigationShape(target)) {") &&
    agentSource.includes("lista de buckets ya abierta; sin navegación repetida") &&
    agentSource.includes("if (!reloaded && Date.now() >= reloadAt) {") &&
    agentSource.includes("await page.reload({ waitUntil: \"domcontentloaded\", timeout: 30000 })") &&
    agentSource.includes("sin lista de buckets tras ${BUCKET_LIST_TIMEOUT_MS}ms") &&
    agentSource.includes("readyState=${safeText(raw.readyState)}") &&
    agentSource.includes("await waitForBucketList(page, org, bucket);"));
record("salida con CONNECT rechazado se descarta y se rotan las restantes",
    agentSource.includes("function exitUnavailable(state, index, now = Date.now())") &&
    agentSource.includes("state?.deadExits?.[String(index)] === true") &&
    agentSource.includes("if (!exitUnavailable(state, index, now)) return rotation;") &&
    agentSource.includes("function proxyUnusableError(error)") &&
    agentSource.includes("/Failed to get IP address/i") &&
    agentSource.includes("/Proxy rejected the CONNECT tunnel/i") &&
    agentSource.includes("/NS_ERROR_(?:PROXY_)?CONNECTION_REFUSED|NS_ERROR_NET_RESET|NS_ERROR_UNKNOWN_HOST|NS_ERROR_NET_TIMEOUT/i") &&
    agentSource.includes("/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_NAME_NOT_RESOLVED/i") &&
    agentSource.includes("/Timeout \\d+ms exceeded[\\s\\S]*waiting until \"commit\"/i") &&
    agentSource.includes("function markDeadExit(itemId, state)") &&
    agentSource.includes("state.deadExits = {") &&
    agentSource.includes("const openWithUsableProxy = async (reuseWarm = false) => {") &&
    agentSource.includes("if (!proxyUnusableError(error) || attempt === PROXY_LIST.length) throw error;") &&
    agentSource.includes("const opened = await openWithUsableProxy(Boolean(warmed));") &&
    agentSource.includes("const next = await openWithUsableProxy(false);"));
const poolGeneration = agent.currentPoolGeneration();
record("claim de salida salta muertas y cooldown sin reordenar el pool",
    agent.PROXY_LIST.length > 3 &&
    agent.proxyForItem("claim-test", {
        poolIndex: 0,
        proxyRotation: 0,
        poolGeneration,
        deadExits: { 0: true }
    }).index === 1 &&
    agent.proxyForItem("claim-test", {
        poolIndex: 0,
        proxyRotation: 0,
        poolGeneration,
        deadExits: { 0: true, 1: true },
        rateLimitedExitUntil: { 2: Date.now() + 60000 }
    }).index === 3 &&
    agent.proxyForItem("claim-test", {
        poolIndex: 0,
        proxyRotation: 0,
        poolGeneration,
        deadExits: Object.fromEntries(agent.PROXY_LIST.map((_, index) => [String(index), true]))
    }) === null &&
    agentSource.includes("if (exitUnavailable(state, proxyIndexForRotation(itemId, rotation, state), now))") &&
    agentSource.includes("const usable = nextProxyRotation(itemId, state, now);") &&
    agentSource.includes("function nextProxyRotation(itemId, state, now = Date.now())"));
record("intento nuevo del Worker limpia las salidas descartadas del anterior",
    agentSource.includes("if (Number(state.workerAttempt || 0) !== workerAttempt) {") &&
    agentSource.includes("delete state.deadExits;") &&
    agentSource.includes("state.workerAttempt = workerAttempt;"));
record("render de Auth0 con proxy espera hidratación antes de descartar la salida",
    agentSource.includes("async function assertAuthPageRendered(page, label)") &&
    agentSource.includes("const deadline = Date.now() + 20000;") &&
    agentSource.includes("documento de carga sin render en ${label}"));
record("safe-check evita crear bucket ya registrado en otra instancia",
    agentSource.includes('await workerRequest(base, "/api/admin/storage-accounts", { token })') &&
    agentSource.includes("const alreadyProvisioned = (existingAccounts.accounts || []).find((account) => String(account.bucket || \"\") === String(item.bucket || \"\"))") &&
    agentSource.includes("if (alreadyProvisioned) {") &&
    agentSource.includes("async function bucketNameStatus(base, token, bucket)") &&
    agentSource.includes("/api/admin/bucket-name-status?bucket=${encodeURIComponent(bucket)}") &&
    agentSource.includes("if (bucketStatus === \"exists\")") &&
    agentSource.includes("if (state.email) {") &&
    agentSource.includes("state.stage = \"console\";") &&
    agentSource.includes("safe-check: ${item.bucket} existe; se intenta reanudar la cuenta guardada") &&
    agentSource.includes("safe-check: ${item.bucket} ya existe en el namespace global; se salta el índice") &&
    agentSource.includes("else if (bucketStatus === \"unknown\")") &&
    workerProviderSource.includes("HeadBucketCommand") &&
    workerProviderSource.includes("async headBucket(accountId, bucket)") &&
    workerProviderSource.includes("if (status === 404) return { status: \"free\", httpStatus: 404 };") &&
    workerProviderSource.includes("if (status === 403) return { status: \"exists\", httpStatus: 403 };") &&
    workerAdminSource.includes("/api/admin/bucket-name-status") &&
    workerAdminSource.includes("provider.headBucket(account.id, bucket)") &&
    workerAdminSource.includes("status: result.status") &&
    workerRepositorySource.includes("async getAccountByBucket(bucket)") &&
    workerRepositorySource.includes("WHERE bucket = ? LIMIT 1") &&
    workerRepositorySource.includes("El bucket ya tiene una cuenta registrada") &&
    workerProvisionSource.includes("await ensureBucketIsFree(repository, item.bucket);") &&
    workerProvisionSource.includes("await ensureEmailIsFree(repository, input.email, item.id);"));
record("el modal no confirma la creación y el error incluye el aviso saneado",
    agentSource.includes("// El texto del modal no es confirmación: estaba abierto antes del clic.") &&
    !agentSource.includes("dialog?.innerText || \"\"") &&
    agentSource.includes("[...document.querySelectorAll('[role=\"alert\"], [data-sonner-toast]')]") &&
    agentSource.includes("document.querySelector('[role=\"dialog\"]')") &&
    agentSource.includes("const detail = safeText([feedback, dialogText].filter(Boolean).join(\" | \")).slice(0, 140)") &&
    agentSource.includes("bucket no confirmado en la consola${detail ? `: ${detail}` : \"\"}"));
record("buzón expirado se detecta y se rota antes de verificar",
    agentSource.includes("async function mailboxAlive(token, provider = MAILBOX_PROVIDER, page = null)") &&
    agentSource.includes("if (!token) return false;") &&
    agentSource.includes("const selected = normalizeProvider(provider) || \"mail-tm\";") &&
    agentSource.includes("mailboxFetch(`/inboxes/${encodeURIComponent(token)}`, {") &&
    agentSource.includes("const inbox = data.inbox || data;") &&
    agentSource.includes("return !inbox.expired;") &&
    agentSource.includes("async function rotateMailbox(itemId, state, reason = \"\", page = null, after = null, known = null)") &&
    agentSource.includes('await rotateMailbox(itemId, state, "signup; reinicio", activePage, "primary", known);') &&
    agentSource.includes("if (!await mailboxAlive(state.mailboxToken, state.mailboxProvider, page))") &&
    agentSource.includes("alta reenviada con buzón nuevo") &&
    agentSource.includes("response.status === 404 || response.status === 410") &&
    agentSource.includes("buzón expirado"));record("gmail-plus espera la latencia real de entrega antes de rotar alias",
    agentSource.includes("const GMAIL_VERIFY_TIMEOUT_MS = Math.max(120000, Math.min(") &&
    agentSource.includes('Number(process.env.PROVISION_GMAIL_VERIFY_TIMEOUT_MS) || 300000') &&
    agentSource.includes("const window = Math.max(Number(timeoutMs) || 0, GMAIL_VERIFY_TIMEOUT_MS);") &&
    agentSource.includes("return await reader.waitForLink({ address, timeoutMs: window });"));
record("mail.tm sustituye a TempMail cuando la creación exige cuenta",
    agentSource.includes('const MAILTM_API = "https://api.mail.tm";') &&
    agentSource.includes("function gmailSecretsAvailable() {") &&
    agentSource.includes("const MAILBOX_PROVIDER = process.env.PROVISION_MAIL_PROVIDER") &&
    agentSource.includes('|| (API_SIGNUP || gmailSecretsAvailable() ? "gmail-plus" : "noximail");') &&
    agentSource.includes("const MAILBOX_PROVIDERS = (() => {") &&
    agentSource.includes('const preferred = ["noximail", "tempmail-org", "dropmail", "guerrilla", "mail-tm", "tempmail"];') &&
    agentSource.includes("process.env.PROVISION_MAIL_PROVIDERS") &&
    agentSource.includes('if (provider === "mail-tm") return createMailTmMailbox();') &&
    agentSource.includes("async function createMailTmMailbox()") &&
    agentSource.includes("body: { address, password },") &&
    agentSource.includes('headers.Authorization = `Bearer ${token}`') &&
    agentSource.includes("if (selected === \"mail-tm\") return mailTmAlive(token);") &&
    agentSource.includes("if (selected === \"mail-tm\") return waitMailTmVerificationLink(token, timeoutMs, page);") &&
    agentSource.includes("state.mailboxProvider = mailbox.provider || MAILBOX_PROVIDER;"));
record("buzón inicial respeta el proveedor principal sin rotar desde el estado anterior",
    agentSource.includes('await rotateMailbox(item.id, state, "inicial", page, "primary", knownMailboxes);') &&
    !agentSource.includes("await createMailbox(page, item.id, state.mailboxProvider || null);") &&
    agentSource.includes("providerOrder(after) rota desde el proveedor indicado"));
record("proveedor con cuota agotada entra en cooldown y se descarta en la rotación",
    agentSource.includes("const MAILBOX_COOLDOWN_MS = Math.max(60000, Math.min(21600000,") &&
    agentSource.includes("function markMailboxCooldown(provider, reason = \"\")") &&
    agentSource.includes("const order = configured.filter((provider) => {") &&
    agentSource.includes("proveedores de buzón en cooldown") &&
    agentSource.includes("quotaFatal: true") &&
    agentSource.includes('quotaExhausted: Number(result.status) === 429') &&
    agentSource.includes('markMailboxCooldown(provider, "HTTP 429/cuota")'));
record("buzón recién creado se espera legible antes de guardarlo",
    agentSource.includes("const MAILBOX_READY_TIMEOUT_MS = Math.max(5000, Math.min(60000,") &&
    agentSource.includes("async function mailboxReadable(token, provider, page)") &&
    agentSource.includes("async function waitForMailboxReadable(mailbox, page)") &&
    agentSource.includes("if (!await waitForMailboxReadable(mailbox, page))") &&
    agentSource.includes("buzón ${mailbox.provider} legible tras") &&
    agentSource.indexOf("if (!await waitForMailboxReadable(mailbox, page))") <
    agentSource.indexOf("`buzón ${provider} preparado"));
record("guerrilla y dropmail guardan la dirección real sin safeText",
    agentSource.includes("const address = String(data.email_addr || data.email || \"\").replace(/\\s+/g, \"\").slice(0, 320);") &&
    agentSource.includes("const address = String(session?.addresses?.[0]?.address || \"\").replace(/\\s+/g, \"\").slice(0, 320);") &&
    !agentSource.includes("const address = safeText(data.email_addr") &&
    !agentSource.includes("const address = safeText(session?.addresses"));
record("429 del buzón se reintenta con backoff y no descarta credenciales",
    agentSource.includes("async function mailboxFetch(pathname") &&
    agentSource.includes("function retryableMailStatus(status)") &&
    agentSource.includes("return status === 429 || status === 502 || status === 503 || status === 504;") &&
    agentSource.includes("retry-after") &&
    agentSource.includes("MAILBOX_RETRY_MAX_MS") &&
    agentSource.includes("return response.status !== 404 && response.status !== 410;"));
record("tempmail-org obtiene detalle por mensaje para extraer enlace de verificación",
    agentSource.includes("const list = tempMailOrgMessages(result.data).slice(0, 20);") &&
    agentSource.includes("const id = message?._id || message?.id || message?.mail_id || message?.mailboxId;") &&
    agentSource.includes("const full = await tempMailOrgFetch(mailboxPage, `/messages/${encodeURIComponent(String(id))}`, {") &&
    agentSource.includes("detail.bodyHtml,") &&
    agentSource.includes("detail.bodyText,") &&
    agentSource.includes("detail.html,") &&
    agentSource.includes("detail.text,") &&
    agentSource.includes("message.subject,"));
record("fetch transitorio de buzón se reintenta con respuesta sintética 503",
    agentSource.includes("function syntheticFetchResponse(status = 503)") &&
    agentSource.includes("response = syntheticFetchResponse(503);") &&
    agentSource.includes('log("mailbox", `fetch transitorio: ${safeText(error?.message || "fetch failed")}`)') &&
    agentSource.includes('log("mailbox", `mail.tm fetch transitorio: ${safeText(error?.message || "fetch failed")}`)') &&
    agentSource.includes('log("mailbox", `tempmail.org fetch transitorio: ${safeText(error?.message || "fetch failed")}`)'));
record("guerrilla y dropmail entran como proveedores de buzón con dispatch y fallback limpio",
    agentSource.includes('const GUERRILLA_API = "https://api.guerrillamail.com/ajax.php";') &&
    agentSource.includes('const DROPMAIL_API = "https://dropmail.me/api/graphql";') &&
    agentSource.includes('const DROPMAIL_TOKEN = String(process.env.PROVISION_DROPMAIL_TOKEN || "").trim();') &&
    agentSource.includes('if (["guerrilla", "guerrillamail", "guerrilla-mail", "guerrilla-mail.com", "guerrillamail.com"].includes(raw))') &&
    agentSource.includes('if (["dropmail", "dropmail-me", "dropmail.me", "drop-mail"].includes(raw)) return "dropmail";') &&
    agentSource.includes('async function createGuerrillaMailbox()') &&
    agentSource.includes('async function guerrillaAlive(token)') &&
    agentSource.includes('async function waitGuerrillaVerificationLink(token, timeoutMs = VERIFY_TIMEOUT_MS, page = null)') &&
    agentSource.includes('async function createDropMailMailbox()') &&
    agentSource.includes('async function dropMailAlive(token)') &&
    agentSource.includes('async function waitDropMailVerificationLink(token, timeoutMs = VERIFY_TIMEOUT_MS, page = null)') &&
    agentSource.includes('if (provider === "guerrilla") return createGuerrillaMailbox();') &&
    agentSource.includes('if (provider === "dropmail") return createDropMailMailbox();') &&
    agentSource.includes('if (selected === "guerrilla") return guerrillaAlive(token);') &&
    agentSource.includes('if (selected === "dropmail") return dropMailAlive(token);') &&
    agentSource.includes('if (selected === "guerrilla") return waitGuerrillaVerificationLink(token, timeoutMs, page);') &&
    agentSource.includes('if (selected === "dropmail") return waitDropMailVerificationLink(token, timeoutMs, page);') &&
    agentSource.includes('dropmail requiere PROVISION_DROPMAIL_TOKEN') &&
    agentSource.includes('log("mailbox", `guerrilla fetch transitorio: ${safeText(error?.message || "fetch failed")}`)') &&
    agentSource.includes('log("mailbox", `dropmail fetch transitorio: ${safeText(error?.message || "fetch failed")}`)'));
record("dropmail genera token af_ gratuito y lo persiste sin imprimirlo",
    agentSource.includes('const DROPMAIL_TOKEN_GENERATE = "https://dropmail.me/api/token/generate";') &&
    agentSource.includes('const DROPMAIL_TOKEN_PATH = path.join(STATE_DIR, "dropmail-token.json");') &&
    agentSource.includes('async function dropMailAuthToken()') &&
    agentSource.includes('body: JSON.stringify({ type: "af", lifetime: "1d" })') &&
    agentSource.includes('if (token.startsWith("af_") && expiresAt > Date.now() + 60_000)') &&
    agentSource.includes('writeJson(DROPMAIL_TOKEN_PATH, { token, expiresAt, generatedAt: new Date().toISOString() })') &&
    agentSource.includes('const token = await dropMailAuthToken();') &&
    agentSource.includes('const url = `${DROPMAIL_API}/${encodeURIComponent(token)}`;'));
record("noximail fija dominio con MX y entra como proveedor principal",
    agentSource.includes('const NOXIMAIL_API = "https://noximail.com";') &&
    agentSource.includes("const NOXIMAIL_MX_DOMAINS = [") &&
    agentSource.includes('const NOXIMAIL_DOMAIN = emailDomain(`x@${String(process.env.PROVISION_NOXIMAIL_DOMAIN || "").trim().toLowerCase()}`);') &&
    agentSource.includes('if (["noximail", "noxi-mail", "noximail.com"].includes(raw)) return "noximail";') &&
    agentSource.includes('function selectNoximailDomain(activeDomains, configured = "")') &&
    agentSource.includes('"/api/open/domains"') &&
    agentSource.includes('noximailUrl("/api/open/email", { domain })') &&
    agentSource.includes('noximailUrl("/api/open/inbox", { email: token })') &&
    agentSource.includes("async function createNoximailMailbox()") &&
    agentSource.includes("async function noximailAlive(token)") &&
    agentSource.includes("async function waitNoximailVerificationLink(token, timeoutMs, page)") &&
    agentSource.includes('if (provider === "noximail") return createNoximailMailbox();') &&
    agentSource.includes('if (selected === "noximail") return noximailAlive(token);') &&
    agentSource.includes('if (selected === "noximail") return waitNoximailVerificationLink(token, timeoutMs, page);') &&
    agentSource.includes('log("mailbox", `noximail fetch transitorio: ${safeText(error?.message || "fetch failed")}`)') &&
    agentSource.includes('token: address, password: newPassword(), provider: "noximail"'));
record("buzón v3 usa dominio no community y wait con long-poll",
    agentSource.includes('const MAILBOX_API = "https://api.tempmail.lol/v3";') &&
    agentSource.includes("const MAILBOX_WAIT_SECONDS = 60;") &&
    agentSource.includes("body: { community: false, domain: MAILBOX_DOMAIN },") &&
    agentSource.includes('const MAILBOX_DOMAIN = "gloatinggoat.com";') &&
    agentSource.includes("function verificationLinks(emails)") &&
    agentSource.includes("/inboxes/${encodeURIComponent(token)}/wait?timeout=${seconds}") &&
    agentSource.includes("const emails = Array.isArray(data.emails) ? data.emails : [];") &&
    agentSource.includes("const links = verificationLinks(emails);") &&
    !agentSource.includes("function extractMessages(raw)") &&
    !agentSource.includes("/inbox/create"));
const relaySpawnSource = agentSource.slice(
    agentSource.indexOf("function startLocalRelay("),
    agentSource.indexOf("async function waitForLocalExits(")
);
record("verificación con techo duro cierra el agente y deja el reinicio al watchdog",
    agentSource.includes('const { spawn } = require("node:child_process");') &&
    !agentSource.includes("function restartSelf()") &&
    !agentSource.replace(relaySpawnSource, "").includes("detached: true") &&
    agentSource.includes("const VERIFY_TIMEOUT_MS = Math.max(15000, Math.min(") &&
    agentSource.includes("120000,") &&
    agentSource.includes("Number(process.env.PROVISION_VERIFY_TIMEOUT_MS) || 90000") &&
    agentSource.includes("const VERIFY_TIMEOUT_SECONDS = Math.round(VERIFY_TIMEOUT_MS / 1000);") &&
    agentSource.includes("const VERIFY_RESEND_MS = Math.min(20000, Math.max(10000, Math.floor(VERIFY_TIMEOUT_MS / 4)));") &&
    agentSource.includes("Date.now() - started >= VERIFY_RESEND_MS") &&
    agentSource.includes("const VERIFY_TIMEOUT_MESSAGE = `verificación no completada en ${VERIFY_TIMEOUT_SECONDS}s`") &&
    agentSource.includes("async function waitVerificationLink(token, timeoutMs = VERIFY_TIMEOUT_MS") &&
    agentSource.includes("function verificationTimeout(error)") &&
    agentSource.includes('if (!kind) throw error;') &&
    agentSource.includes("tras agotar ventana de verificaci") &&
    agentSource.includes("const restart = verificationTimeout(error);") &&
    agentSource.includes("            restart,\n            stopRun: stopRun || reported?.stopped === true") &&
    agentSource.includes("if (result.restart) {") &&
    agentSource.includes("intento reportado; watchdog reiniciará el agente") &&
    !agentSource.includes("if (restartRequested) process.exit(0);") &&
    !agentSource.includes("waitVerificationLink(state.mailboxToken, 240000"));
record("expiración durante la espera rota el buzón y reenvía el alta",
    agentSource.includes("alta reenviada con buzón nuevo tras expiración") &&
    agentSource.includes("verificación inicial") &&
    agentSource.includes("const awaitVerification = async () => {") &&
    agentSource.includes("primeVerificationEmail(page, item.id, state)") &&
    agentSource.split("verificationUrl = await awaitVerification();").length - 1 === 3);record("sin correo de verificación rota el buzón y reenvía el alta",
    agentSource.includes("/no llegó el email de verificación/") &&
    agentSource.includes("sin correo de verificación") &&
    agentSource.includes('alta reenviada con buzón nuevo sin correo de verificación'));
record("timeout de verificación rota proveedor y reenvía el alta con buzón nuevo",
    agentSource.includes('if (!kind) throw error;') &&
    agentSource.includes("tras agotar ventana de verificaci") &&
    agentSource.includes("verificaci\u00f3n inicial") &&
    agentSource.includes("reintento de verificaci\u00f3n"));
record("alta devuelta al formulario se reintenta y captura el error saneado",
    agentSource.includes("async function signupFeedback(page)") &&
    agentSource.includes('[role="alert"], [data-sonner-toast], [class*="error"], [id*="error"]') &&
    agentSource.includes("const style = getComputedStyle(node);") &&
    agentSource.includes("if (style.display === \"none\" || style.visibility === \"hidden\" || Number(style.opacity) === 0) return false;") &&
    agentSource.includes("return rect.width > 0 && rect.height > 0;") &&
    agentSource.includes("const visible = messages.filter((message) => !STATIC_SIGNUP_VALIDATION.test(message));") &&
    agentSource.includes("for (let attempt = 0; attempt < 2; attempt += 1)") &&
    agentSource.includes("alta devuelta al formulario; reintentando con state y correo nuevos") &&
    agentSource.includes("feedback = await signupFeedback(page)") &&
    agentSource.includes("sin respuesta del alta tras 90000ms${feedback"));
record("submit scoped detecta campos vacíos y reenvía sobre el mismo formulario",
    agentSource.includes("async function resolveSignupForm(page)") &&
    agentSource.includes("return index >= 0 ? page.locator(\"form\").nth(index) : null;") &&
    agentSource.includes("async function fillSignupForm(page, email, password)") &&
    agentSource.includes("formulario de alta con email, password y submit no visible") &&
    agentSource.includes("async function signupEmptyFields(page)") &&
    agentSource.includes("/please enter an email address|password is required/i.test(text)") &&
    agentSource.includes("POST ${parsed.pathname} campos=[${fields.slice(0, 20).join(\",\")}]") &&
    agentSource.includes("await logFormShape(form, \"formulario pre-submit\")") &&
    agentSource.includes("form.locator('button[type=\"submit\"][name=\"action\"]').first()") &&
    agentSource.includes("const emptyFields = await signupEmptyFields(page);") &&
    agentSource.includes("campos vacíos tras submit; rellenando formulario y reenviando con correo nuevo") &&
    agentSource.includes("form = await fillSignupForm(page, state.email, state.password);") &&
    agentSource.includes("await logFormShape(form, \"formulario reenviado\")") &&
    agentSource.includes("token reenviado len=${retryTokenLength}") &&
    agentSource.includes("alta con campos vacíos tras reenvío"));
record("buzón verificado antes y después de Turnstile antes del submit",
    agentSource.includes("buzón no ingresado antes de Turnstile") &&
    agentSource.includes("buzón no ingresado tras Turnstile") &&
    agentSource.includes('log("signup", "buzón verificado antes de Turnstile")') &&
    agentSource.includes('log("signup", "buzón verificado tras Turnstile")') &&
    agentSource.indexOf("buzón verificado antes de Turnstile") <
    agentSource.indexOf("await waitForTurnstile(page);") &&
    agentSource.indexOf("await waitForTurnstile(page);") <
    agentSource.indexOf("buzón verificado tras Turnstile") &&
    agentSource.indexOf("buzón verificado tras Turnstile") <
    agentSource.indexOf("reserveSignupAttempt(state);"));
record("reglas de contraseña visibles no se confunden con error de alta",
    agentSource.includes("At least \\d+ characters.*") &&
    agentSource.includes("At least \\d+ of the following.*") &&
    agentSource.includes("Lower case letters \\(a-z\\).*") &&
    agentSource.includes("Upper case letters \\(A-Z\\).*") &&
    agentSource.includes("Numbers \\(0-9\\).*") &&
    agentSource.includes("Special characters.*") &&
    agentSource.includes("const visible = messages.filter((message) => !STATIC_SIGNUP_VALIDATION.test(message));"));
record("rate limit de signup rota el buzón, marca la salida y reenvía el alta antes de fallar",
    agentSource.includes("PROVISION_SIGNUP_RATE_LIMIT_WAIT_MS") &&
    agentSource.includes("120000") &&
    agentSource.includes("function signupRateLimited(value)") &&
    agentSource.includes("/too many signups from the same IP|rate.?limit/i.test(message)") &&
    agentSource.includes("function signupRejectionKind(value)") &&
    agentSource.includes('if (signupRateLimited(message)) return "rate-limit";') &&
    agentSource.includes("async function submitWithRateLimitRecovery(page, itemId, state, rebind = null, base = null, token = null)") &&
    agentSource.includes('const recoveryReason = rateLimited ? "signup; rate limit" : "signup; rechazo Auth0";') &&
    agentSource.includes("if (rebind) activePage = await rebind(recoveryReason);") &&
    agentSource.includes("await sleep(SIGNUP_RATE_LIMIT_WAIT_MS);") &&
    agentSource.includes("alta reenviada con buzón ${state.mailboxProvider} tras ${rateLimited ? \"rate limit\" : \"rechazo Auth0\"}; pausa") &&
    agentSource.includes("page = await submitWithRateLimitRecovery(page, item.id, state, rotateExit, base, token);") &&
    agentSource.includes("function markRateLimitedExit(itemId, state)") &&
    agentSource.includes("state.rateLimitedExitUntil = {") &&
    agentSource.includes('const rateLimitedReason = /rate limit/i.test(String(reason || ""));') &&
    agentSource.includes("const rateLimitUntil = rateLimitedReason ? markRateLimitedExit(item.id, state) : 0;"));
const rateLimitWindow = Date.now() + 60000;
const rateLimitNote = agent.noteSignupRateLimit("Too many signups from the same IP", { retryAfter: "60" });
const rateLimitError = agent.messageWithRateLimitDeadline(
    new Error("verify: rate limit: Too many signups from the same IP")
);
const rateLimitCoolNote = agent.noteSignupRateLimit("login: rate limit visible", null);
const rateLimitCoolError = agent.messageWithRateLimitDeadline(
    new Error("verify: rate limit login: Too many signups from the same IP")
);
record("el agente fecha el rate limit de Auth0 y lo reporta al Worker",
    rateLimitNote &&
    rateLimitNote.header === true &&
    rateLimitNote.until >= rateLimitWindow - 1000 &&
    rateLimitNote.until <= rateLimitWindow + 2000 &&
    agent.rateLimitDeadlineFromHeaders({ rateLimitReset: "1700000000" }) === 1700000000000 &&
    agent.rateLimitDeadlineFromHeaders({ retryAfter: "30" }) > Date.now() + 29000 &&
    agent.rateLimitDeadlineFromHeaders({ retryAfter: "Wed, 03 Dec 2026 23:05:27 GMT" }) === Date.parse("2026-12-03T23:05:27.000Z") &&
    rateLimitError.includes("rate-limited-until=") &&
    rateLimitError.includes("rate-limit-source=header") &&
    rateLimitError.length <= 200 &&
    rateLimitCoolNote?.header === false &&
    rateLimitCoolError.includes("rate-limit-source=cooldown") &&
    rateLimitCoolError.length <= 200 &&
    agentSource.includes("noteSignupRateLimit(feedback, lastSignupResponse);") &&
    agentSource.includes("function rateLimitSource()") &&
    agentSource.includes("messageWithRateLimitDeadline(error)"));
record("el Worker respeta la ventana de rate limit al reencolar",
    workerProvisionSource.includes("const match = /rate-limited-until=([0-9T:.Z-]+)/i.exec(errorText);") &&
    workerProvisionSource.includes("Math.max(retryAt, rateLimitUntil)"));
record("el pool sin salidas detiene la corrida en vez de revivir el agente",
    agent.proxyPoolExhausted({ message: "proxy: sin salidas sanas para el registro; se aborta el intento" }) === true &&
    agent.proxyPoolExhausted({ message: "proxy: sin salidas utilizables para el navegador" }) === true &&
    agent.proxyPoolExhausted({ message: "proxy: sin salidas sanas; Auth0 rate limit: Too many signups from the same IP" }) === false &&
    agent.proxyPoolExhausted({ message: "turnstile: rechazo" }) === false &&
    agentSource.includes("if (result.stopRun)") &&
    agentSource.includes("await stopProvisionRun(base, token);") &&
    agentSource.includes("stopRun: stopRun || reported?.stopped === true") &&
    agentSource.includes("return response && typeof response === \"object\" ? response : { ok: true };"));
record("el Worker cierra la corrida cuando el pool queda sin salidas",
    workerProvisionSource.includes("PROXY_POOL_EXHAUSTED_FAILURE") &&
    workerProvisionSource.includes('stopProvisionRun(repository, user, now, "proxy-pool-exhausted")') &&
    workerProvisionSource.includes("stopped: true"));
record("la UI separa el aborto del pool del rate limit y no ofrece revive",
    isProxyPoolExhausted("proxy: sin salidas sanas para el registro; se aborta el intento") &&
    !isProxyPoolExhausted("proxy: sin salidas sanas; Auth0 rate limit: x") &&
    detectSignupRateLimit([{
        error: "proxy: sin salidas sanas para el registro; se aborta el intento",
        status: "pending",
        updatedAt: new Date().toISOString()
    }]) === null &&
    detectProxyPoolStop([{
        id: "item-90",
        error: "proxy: sin salidas sanas para el registro; se aborta el intento",
        status: "failed",
        poolIndex: 90,
        bucket: "prisma-mods-90",
        updatedAt: new Date().toISOString()
    }], [])?.poolIndex === 90 &&
    detectProxyPoolStop([{
        id: "item-90",
        error: "proxy: sin salidas sanas para el registro; se aborta el intento",
        status: "failed",
        poolIndex: 90,
        updatedAt: new Date().toISOString()
    }], [{ status: "running", finishedAt: null, cancelRequested: false }]) === null &&
    storageUiSource.includes("if (actionable === 0)") &&
    storageUiSource.includes("if (detectProxyPoolStop(status.items || [], status.jobs || []))"));
record("el buscador de salidas valida con CONNECT real y rota por ledger",
    harvestSource.includes("new ProxyAgent(") &&
    harvestSource.includes("dispatcher.destroy();") &&
    harvestSource.includes("function selectCandidates") &&
    harvestSource.includes("function replenishProxyPool") &&
    harvestSource.includes("function isBlockedHost") &&
    harvestSource.includes("USED_COOLDOWN_MS") &&
    harvestSource.includes("function writeProxyFile") &&
    harvestSource.includes("function parseProxyPayload"));
record("el agente reabastece el pool al arrancar y lo recarga en caliente",
    agentSource.includes("replenishPoolOnStart") &&
    agentSource.includes("PROVISION_HARVEST_ON_START") &&
    agentSource.includes("PROVISION_HARVEST_MIN") &&
    agentSource.includes("reloadProxyPool(result.pool)") &&
    agentSource.includes("function reloadProxyPool") &&
    agentSource.includes("let poolGeneration = Date.now();") &&
    agentSource.includes("state.poolGeneration = poolGeneration;") &&
    agentSource.includes("Number(state?.poolGeneration || 0) !== poolGeneration"));
record("un claim nuevo descarta las marcas de salidas del ciclo anterior",
    agentSource.includes("state.claimLease !== claimLease") &&
    agentSource.includes("delete state.rateLimitedExitUntil;") &&
    agentSource.includes("if (claimLease) state.claimLease = claimLease;"));
record("la pausa entre altas espera a que vuelva el relay local",
    agentSource.includes("function waitForLocalExits") &&
    agentSource.includes("function startLocalRelay") &&
    agentSource.includes("PROVISION_LOCAL_RELAY") &&
    agentSource.includes("await waitForLocalExits();") &&
    agentSource.includes("PROVISION_LOCAL_EXIT_WAIT_MS") &&
    agentSource.includes("const PACE_STATE_FILE = path.join(STATE_DIR, \"pace.json\")") &&
    agentSource.includes("let lastSignupStartedAt = loadLastSignupStartedAt();") &&
    agentSource.includes("writeJson(PACE_STATE_FILE, { lastSignupStartedAt });"));
record("una salida local caída se recupera relanzando el relay",
    agentSource.includes("async function recoverLocalExit(entry)") &&
    agentSource.includes("if (localRecoveredExit !== proxy.entry && await recoverLocalExit(proxy.entry))") &&
    agentSource.includes("relay local recuperado; salidas descartadas se vuelven a probar") &&
    agentSource.includes("if (await probeLocalExit(entry)) return true;"));
record("la UI busca salidas nuevas y muestra la lista real del archivo",
    storageUiSource.includes('t("storage.searchNewExits")') &&
    storageUiSource.includes("handleHarvestProxies") &&
    storageUiSource.includes("readProvisionProxies") &&
    provisionAgentWrapperSource.includes("harvest_provision_proxies") &&
    provisionAgentWrapperSource.includes("read_provision_proxies") &&
    tauriLibSource.includes("fn harvest_provision_proxies") &&
    tauriLibSource.includes("fn read_provision_proxies") &&
    tauriLibSource.includes("proxy-harvest.cjs") &&
    tauriLibSource.includes("read_provision_proxies,"));
record("cada intento de registro usa un correo nuevo",
    agentSource.includes("const MAILBOX_UNIQUE_ATTEMPTS = 4;") &&
    agentSource.includes("state.usedEmails = [...new Set([...used.map(emailKey), emailKey(mailbox.address)])]") &&
    agentSource.includes(".slice(-USED_EMAIL_HISTORY_LIMIT);") &&
    agentSource.includes("if (rejected.has(emailKey(mailbox.address))) {") &&
    agentSource.includes("async function submitSignup(page, itemId, state, base = null, token = null)") &&
    agentSource.includes('await rotateMailbox(itemId, state, "signup; state nuevo", page, "primary", known);') &&
    agentSource.includes('await rotateMailbox(itemId, state, "signup; campos vacíos", page, "primary", known);') &&
    agentSource.includes('await rotateMailbox(itemId, state, `signup; ${reason}`, activePage, "primary", known);') &&
    agentSource.includes("state.workerAttempt = workerAttempt;") &&
    !agentSource.includes("await submitSignup(activePage, state.email, state.password);"));
record("verifica correo en uso antes del alta y rota a buzón nuevo",
    agentSource.includes("function emailKey(value)") &&
    agentSource.includes("async function knownEmails(base, token, excludeItemId = null)") &&
    agentSource.includes('workerRequest(base, "/api/admin/storage-accounts", { token })') &&
    agentSource.includes("if (excludeItemId && file === `${excludeItemId}.json`) continue;") &&
    agentSource.includes("async function ensureFreshMailbox(itemId, state, base, token, page, reason, known = null)") &&
    agentSource.includes("correo ya en uso; descartado antes del alta (${reason})") &&
    agentSource.includes('await ensureFreshMailbox(item.id, state, base, token, page, "inicial", knownMailboxes);') &&
    agentSource.includes('await ensureFreshMailbox(itemId, state, base, token, page, "alta nueva", known);') &&
    !agentSource.includes("seGuarda"));
record("perfil de navegación grabado se usa primero y conserva fallback",
    agentSource.includes('const { selectorsFor } = require("./provision/navigation-trace.cjs");') &&
    agentSource.includes("const NAV_PROFILE_PATH = process.env.PROVISION_NAV_PROFILE ||") &&
    agentSource.includes('path.join(STATE_DIR, "navigation.profile.json")') &&
    agentSource.includes("function loadNavProfile()") &&
    agentSource.includes("function navSelectors(route, role)") &&
    agentSource.includes("async function fillFromProfile(page, route, role, value)") &&
    agentSource.includes('button.locator("xpath=ancestor::form[1]").first()') &&
    agentSource.includes('if (route && await fillFromProfile(page, route, "email", value)) return;') &&
    agentSource.includes('await fillEmail(page, email, "login");') &&
    agentSource.includes('await fillPassword(page, password, "login");') &&
    agentSource.includes('if (!await fillFromProfile(page, "signup", "email", email)) {'));
record("flujo de alta gobernado por el plan grabado con fallback",
    agentSource.includes('const { signupPlan, providerSelectors, submitSelectors, planSummary } = require("./provision/navigation-driver.cjs");') &&
    agentSource.includes("log(\"nav\", `plan de alta grabado: ${planSummary(signupPlan(profile))}`)") &&
    agentSource.includes("const profileProvider = providerSelectors(loadNavProfile());") &&
    agentSource.includes("...profileProvider,") &&
    agentSource.includes("for (const selector of submitSelectors(loadNavProfile())) {") &&
    agentSource.includes("for (const selector of submitSelectors(loadNavProfile())) {\n                        const candidate = form.locator(selector).first();") &&
    agentSource.includes("form.locator('button[type=\"submit\"][name=\"action\"]').first()") &&
    agentSource.includes("submitButton = candidate;") &&
    agentSource.includes("retrySubmit = candidate;"));
record("historial de correos enviados conserva 500 entradas y evita reutilización",
    agentSource.includes("const USED_EMAIL_HISTORY_LIMIT = 500;") &&
    agentSource.includes("function markEmailSent(state)") &&
    agentSource.includes("state.sentEmails = [...new Set([...previous, key])].filter(Boolean).slice(-USED_EMAIL_HISTORY_LIMIT);") &&
    agentSource.includes("...(Array.isArray(saved.sentEmails) ? saved.sentEmails : [])") &&
    agentSource.includes("...sent.map(emailKey),") &&
    agentSource.includes("const localSent = new Set((Array.isArray(state.sentEmails) ? state.sentEmails : [])") &&
    agentSource.includes("if (key && (used.has(key) || localSent.has(key))) {") &&
    agentSource.indexOf("function markEmailSent(state)") <
    agentSource.indexOf("function reserveSignupAttempt(state)"));
record("verificación previa no imprime correos ni secretos",
    !/log\([^\n]*\$\{(?:mailbox\.address|state\.email|account\.email|mailbox\.token|state\.password|state\.mailboxToken)\}/.test(agentSource) &&
    agentSource.includes("for (const account of data?.accounts || []) {") &&
    agentSource.includes("const key = emailKey(account.email);") &&
    agentSource.includes("correo ya en uso; descartado antes del alta (${reason})"));
record("Invalid Request de Auth0 se detecta y reintenta con salida y buzón nuevos",
    agentSource.includes("let lastAuthRejection = \"\";") &&
    agentSource.includes("lastAuthRejection = safe;") &&
    agentSource.includes("async function signupAuthRejectionFromPage(page)") &&
    agentSource.includes('if (/error/.test(params) && /access_denied|invalid/.test(`${params} ${body}`)) return "invalid request";') &&
    agentSource.includes('throw new StageError("verify", `auth0: ${reason}`, metadata);') &&
    agentSource.includes("function signupNeedsRecovery(value)") &&
    agentSource.includes("const rejectionKind = signupRejectionKind(reason);") &&
    agentSource.includes('if (kind === "existing") {'));
record("login con formulario de alta o Something went wrong no recibe credenciales",
    agentSource.includes("async function loginLooksLikeSignup(page)") &&
    agentSource.includes("const password = [...document.querySelectorAll('input[type=\"password\"]')].find(visible);") &&
    agentSource.includes("/new-password/.test(raw.autocomplete)") &&
    agentSource.includes("/create (your )?account|sign[ -]?up|register/") &&
    agentSource.includes('const headings = [...document.querySelectorAll("h1, h2, h3")]') &&
    agentSource.includes("!/login/.test(raw.controls)") &&
    agentSource.includes("let signupGuardHits = 0;") &&
    agentSource.includes("const looksSignup = await loginLooksLikeSignup(page);") &&
    agentSource.includes("const brokenLogin = /something went wrong|invalid request/i.test(`${feedback} ${bodyText}`);") &&
    agentSource.includes("if ((looksSignup && !hasLoginButton) || (brokenLogin && !hasLoginButton)) {") &&
    agentSource.includes("formulario de alta o login roto; credenciales no escritas") &&
    agentSource.indexOf("const looksSignup = await loginLooksLikeSignup(page);") <
    agentSource.indexOf("await fillEmail(page, email, \"login\");"));
record("cada bucket usa su proxy en navegador/Tigris y Node fetch controlado por modo",
    agentSource.includes("const PROXY_LIST_PATH = process.env.PROVISION_PROXY_LIST_PATH ||") &&
    agentSource.includes("const PROXY_LIST = (() => {") &&
    agentSource.includes("String(process.env.PROVISION_PROXIES || \"\")") &&
    agentSource.includes("function proxyShape(entry)") &&
    agentSource.includes("function playwrightProxy(entry)") &&
    agentSource.includes("const proxy = { server: `${url.protocol}//${url.host}` };") &&
    agentSource.includes("function proxySeed(itemId, state = {})") &&
    agentSource.includes("const poolIndex = Number(state.poolIndex);") &&
    agentSource.includes("Number.isSafeInteger(poolIndex) && poolIndex >= 0") &&
    agentSource.includes("crypto.createHash(\"sha256\").update(String(itemId))") &&
    agentSource.includes("function proxyIndexForRotation(itemId, rotation, state = {})") &&
    agentSource.includes("function proxyForItem(itemId, state = {}, now = Date.now())") &&
    agentSource.includes("function nextProxyRotation(itemId, state, now = Date.now())") &&
    agentSource.includes("function markRateLimitedExit(itemId, state)") &&
    agentSource.includes("state.rateLimitedExitUntil = {") &&
    agentSource.includes("async function minimizedContext(profileDirPath, proxy = null)") &&
    agentSource.includes("...(proxy ? { proxy: playwrightProxy(proxy.entry), geoip: true } : {}),") &&
    agentSource.includes("user_data_dir: profileDirPath,") &&
    agentSource.includes("let warmProxyIndex = null;") &&
    agentSource.includes("async function takeWarmContext(itemId, proxy = null)") &&
    agentSource.includes("state.proxyRotation = proxy.rotation;") &&
    agentSource.includes("const nextRotation = nextProxyRotation(item.id, state);") &&
    agentSource.includes("if (nextRotation === null) {") &&
    agentSource.includes("sin salidas sanas para el registro; se aborta el intento") &&
    agentSource.includes("sin salidas utilizables para el navegador") &&
    agentSource.includes("const nativeFetch = globalThis.fetch;") &&
    agentSource.includes("let nodeProxyMode = \"proxy\"; // \"proxy\" | \"direct\"") &&
    agentSource.includes("async function proxiedFetch(input, init = {})") &&
    agentSource.includes("if (nodeProxyMode === \"direct\") return nativeFetch(input, init);") &&
    agentSource.includes("globalThis.fetch = proxiedFetch;") &&
    agentSource.includes("const dispatcher = proxyDispatcher(activeProxyEntry);") &&
    !agentSource.includes("CAPTCHA_API_URL") &&
    agentSource.includes("const response = await proxiedFetch(url, { method: \"GET\", signal: controller.signal });") &&
    agentSource.includes("const rotateExit = async (reason = \"salida inválida\") => {") &&
    agentSource.includes("activeProxyEntry = proxy.entry;") &&
    agentSource.includes("log(\"proxy\", `${safeText(reason)}; salida rotada a ${proxy.index + 1}/${PROXY_LIST.length} · ${proxy.shape}`);") &&
    agentSource.includes("bucket ${item.bucket} · salida ${proxy.index + 1}/${PROXY_LIST.length} · ${proxy.shape}") &&
    agentSource.includes('const rateLimitedReason = /rate limit/i.test(String(reason || ""));') &&
    agentSource.includes("const rateLimitUntil = rateLimitedReason ? markRateLimitedExit(item.id, state) : 0;") &&
    !agentSource.includes("state.proxy =") &&
    !agentSource.includes("const reopenAfterRateLimit"));
record("campo de contraseña con tres selectores y Turnstile rota salida",
    agentSource.includes('const selectors = ["#password", \'input[name="password"]\', \'input[type="password"]\'];') &&
    agentSource.includes('throw new StageError("form", "sin campo de contraseña (#password, name=password o type=password)");') &&
    agentSource.includes('throw new StageError("turnstile", "sin token natural ni solver local");') &&
    agentSource.includes('const kind = signupRejectionKind(error);') &&
    agentSource.includes('if (error?.stage === "turnstile" || kind === "captcha") {') &&
    agentSource.includes('activePage = await rebind(`turnstile: ${reason}`);') &&
    agentSource.includes("Turnstile sin token; salida y buzón rotados (${rotations}/${TURNSTILE_ROTATION_LIMIT - 1})") &&
    agentSource.includes("(localSolverEnabled() ? \"sin token natural ni solver local\" : \"sin token natural\")") &&
    agentSource.includes("solverErrorCode"));
record("preflight de Turnstile con cuatro estados y solver local en el estado 3",
    agentSource.includes("function classifyTurnstilePreflight(preflight, fresh = false)") &&
    agentSource.includes('if (Number(preflight.tokenLength || 0) > 20) return "continue";') &&
    agentSource.includes('if (!preflight.api && !preflight.iframes) return "discard";') &&
    agentSource.includes('return preflight.sitekey ? "solver" : "discard";') &&
    agentSource.includes("const pageSitekeys = new WeakMap();") &&
    agentSource.includes("async function turnstilePreflight(page, fresh = false)") &&
    agentSource.includes("const sitekey = String(raw.sitekey || pageSitekeys.get(page) || \"\");") &&
    agentSource.includes("needsSolver: status === \"solver\"") &&
    agentSource.includes('if (preflight.status === "discard") {') &&
    agentSource.includes('throw new StageError("turnstile", "salida descartada en preflight de Turnstile");') &&
    agentSource.includes("async function localSolverFetch(method, pathname, body = null)") &&
    agentSource.includes("async function solveCfastLocally(preflight, proxyEntry)") &&
    agentSource.includes("async function solveGeneric2CaptchaLocally(preflight, proxyEntry)") &&
    agentSource.includes("async function injectTurnstileToken(page, token)") &&
    agentSource.includes('const LOCAL_SOLVER = String(process.env.PROVISION_TURNSTILE_LOCAL_SOLVER || "").trim().toLowerCase();') &&
    agentSource.includes('const LOCAL_SOLVER_URL = String(process.env.PROVISION_TURNSTILE_LOCAL_SOLVER_URL || "").trim()') &&
    agentSource.includes('/^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/i.test(url.hostname)') &&
    agentSource.includes("withNodeProxyMode(\"direct\"") &&
    agentSource.includes('await localSolverFetch("POST", "/in.php", {') &&
    agentSource.includes('await localSolverFetch("GET", `/res.php${query}`)') &&
    agentSource.includes("const proxy = localSolverProxyUrl(proxyEntry);") &&
    agentSource.includes("cdata: \"\",\n        proxy\n    });") &&
    agentSource.includes('code === "CAPCHA_NOT_READY" || code === "CAPTCHA_NOT_READY"') &&
    agentSource.includes("return { token, userAgent: String(result.user_agent || \"\") };") &&
    agentSource.includes("Object.assign(task, localSolverProxyParams(proxyEntry) || {});") &&
    agentSource.includes('type: "TurnstileTask",') &&
    agentSource.includes("websiteKey: preflight.sitekey") &&
    agentSource.includes('await localSolverFetch("POST", "/createTask", { task })') &&
    agentSource.includes('await localSolverFetch("POST", "/getTaskResult", { taskId })') &&
    agentSource.includes("const deadline = started + TURNSTILE_WAIT_MS;") &&
    agentSource.includes("if (preflight.status === \"discard\") {") &&
    agentSource.includes("await injectTurnstileToken(page, solution.token);") &&
    agentSource.includes("if (verified !== solution.token) throw new StageError(\"turnstile\", \"token del solver no persistió en el campo\");") &&
    agentSource.includes("async function triggerTurnstileCallback(page)") &&
    agentSource.includes("UA del perfil ${uaState} respecto al navegador") &&
    agentSource.includes("field.dispatchEvent(new Event(\"input\", { bubbles: true }));") &&
    agentSource.includes('field.name = "captcha";') &&
    !agentSource.includes("PROVISION_TURNSTILE_SOLVER") &&
    !agentSource.includes("PROVISION_2CAPTCHA_API_KEY") &&
    !agentSource.includes("clientKey"));
record("espera corta del widget antes de descartar la salida en el alta",
    agentSource.includes('const TURNSTILE_WIDGET_WAIT_MS = Math.max(3000, Math.min(60000,') &&
    agentSource.includes('Number(process.env.PROVISION_TURNSTILE_WIDGET_WAIT_MS) || 45000') &&
    agentSource.includes("async function waitForTurnstileWidget(page, fresh = false)") &&
    agentSource.includes("if (preflight.status !== \"discard\") return Date.now() - started;") &&
    agentSource.includes('const emailSelectors = ["#email", "input[name=\'email\']", ...navSelectors("signup", "email")];') &&
    agentSource.includes('}), emailSelectors, { timeoutMs: 20000, label: "campo de correo de alta" });\n        if (await clearStaleCaptcha(page)) {') &&
    agentSource.includes("const widgetWaitMs = await waitForTurnstileWidget(page, true);") &&
    agentSource.includes("if (widgetWaitMs) log(\"signup\", `Turnstile widget listo tras ${widgetWaitMs}ms`);") &&
    agentSource.indexOf("waitForTurnstileWidget(page, true)") < agentSource.lastIndexOf("const preflight = await turnstilePreflight(page, true);") &&
    !agentSource.includes("turnstile.render"));
record("no reutiliza token precargado sin widget fresco",
    agentSource.includes("async function clearStaleCaptcha(page)") &&
    agentSource.includes('document.querySelector(`input[name="${name}"]`)') &&
    agentSource.includes("if (await clearStaleCaptcha(page)) {") &&
    agentSource.includes("campo captcha limpio; se exige token fresco de esta visita") &&
    agentSource.includes('if (fresh && Number(preflight.tokenLength || 0) > 20) return "continue";') &&
    agentSource.includes('if (!preflight.api && !preflight.iframes) return "discard";') &&
    agentSource.includes("salida sin token fresco ni widget de Turnstile") &&
    agentSource.indexOf("if (await clearStaleCaptcha(page)) {") <
    agentSource.indexOf("waitForTurnstileWidget(page, true)") &&
    agentSource.indexOf('if (fresh && Number(preflight.tokenLength || 0) > 20) return "continue";') <
    agentSource.indexOf('if (!preflight.api && !preflight.iframes) return "discard";'));
record("clasificador de rechazos separa existente, captcha, rate limit y Auth0",
    agentSource.includes("function signupRejectionKind(value)") &&
    agentSource.includes("if (value?.existingAccount ||") &&
    agentSource.includes('return "existing";') &&
    agentSource.includes("if (value?.captchaRejection ||") &&
    agentSource.includes('return "captcha";') &&
    agentSource.includes('if (signupRateLimited(message)) return "rate-limit";') &&
    agentSource.includes('|something went wrong/i.test(message)) {') &&
    agentSource.includes('if (/auth0:|invalid request|access denied/i.test(message)) return "auth0";') &&
    agentSource.includes("if (kind === \"existing\") {") &&
    agentSource.includes('await rotateMailbox(itemId, state, "signup; correo en uso", activePage, "primary", known);') &&
    agentSource.includes('if (rebind) activePage = await rebind("signup; correo en uso");') &&
    !agentSource.includes("await openLoginWithState(activePage);"));
record("tempmail-org sondea rápido seis veces antes de aplicar backoff",
    agentSource.includes("const TEMPM_ORG_POLL_MS = 5000;") &&
    agentSource.includes("const TEMPM_ORG_FAST_POLLS = 6;") &&
    agentSource.includes("const delay = polls < TEMPM_ORG_FAST_POLLS") &&
    agentSource.includes("? TEMPM_ORG_POLL_MS") &&
    agentSource.includes("if (selected === \"tempmail-org\") return tempMailOrgAlive(token, page);") &&
    agentSource.includes("if (selected === \"tempmail-org\") return waitTempMailOrgVerificationLink(token, timeoutMs, page);") &&
    agentSource.includes("provider: \"tempmail-org\""));
record("sonda privada confirma 403, rechaza 404 y exposición pública",
    agentSource.includes("const PRIVATE_BUCKET_BASE_URL = \"https://t3.tigrisbucket.io\";") &&
    agentSource.includes("async function verifyPrivateBucket(bucket)") &&
    agentSource.includes("const url = `https://${bucket}.${PRIVATE_BUCKET_BASE_URL.replace(/^https:\\/\\//, \"\")}`;") &&
    agentSource.includes("const response = await proxiedFetch(url, { method: \"GET\", signal: controller.signal });") &&
    agentSource.includes("if (response.status === 403) {") &&
    agentSource.includes('log("bucket", "sonda privada 403 confirmada");') &&
    agentSource.includes('throw new StageError("bucket", "bucket ausente en la sonda privada (404)");') &&
    agentSource.includes(`bucket accesible sin firma (HTTP ${"${response.status}"})`) &&
    agentSource.includes("await verifyPrivateBucket(item.bucket);"));
record("Turnstile espera widget y recarga una sola vez si el script no cargó",
    agentSource.includes("const TURNSTILE_WAIT_MS = Math.max(30000, Math.min(") &&
    agentSource.includes("await sleep(2000);") &&
    (agentSource.match(/page\.reload\(/g) || []).length === 3 &&
    agentSource.indexOf("page.reload(") < agentSource.indexOf("async function grantReadWrite(") &&
    agentSource.lastIndexOf("page.reload(") > agentSource.indexOf("async function grantReadWrite(") &&
    agentSource.includes("widget con sitekey y sin API/iframe; recarga única") &&
    !agentSource.includes("const cycles = 4;") &&
    !agentSource.includes("recargando formulario"));
record("locks del perfil Camoufox se limpian y el perfil se reabre una vez",
    agentSource.includes('const PROFILE_LOCK_FILES = ["lockfile", "parent.lock", ".parentlock", "SingletonLock", "SingletonCookie", "SingletonSocket"];') &&
    agentSource.includes("function clearProfileLocks(profileDirPath)") &&
    agentSource.includes("fs.rmSync(file, { force: true })") &&
    agentSource.includes("function isProfileLockError(error)") &&
    agentSource.includes("Opening in existing browser session|profile is already in use|profile already in use|parent\\.lock|SingletonLock|Failed to launch the browser process") &&
    agentSource.includes("for (let attempt = 0; attempt < 2; attempt += 1) {") &&
    agentSource.includes("perfil bloqueado, locks limpiados, reintentando") &&
    agentSource.includes("const opened = await stale.catch(() => null);") &&
    agentSource.includes("await closeContext(opened?.context);"));
record("perfil de Camoufox aislado de los perfiles Edge anteriores",
    agentSource.includes('return path.join(STATE_DIR, "camoufox-profiles", itemId);') &&
    !agentSource.includes('return path.join(STATE_DIR, "profiles", itemId);') &&
    !agentSource.includes("PLAYWRIGHT_PATH") &&
    !agentSource.includes("chromium.launchPersistentContext") &&
    !agentSource.includes("EDGE_PATH"));
record("proxy Node por modo: buzón directo por defecto, proxy en bloqueo IP, Worker directo",
    agentSource.includes("const { ProxyAgent, fetch: undiciFetch } = require(\"undici\");") &&
    agentSource.includes("const nativeFetch = globalThis.fetch;") &&
    agentSource.includes('let nodeProxyMode = "proxy"; // "proxy" | "direct"') &&
    agentSource.includes("async function withNodeProxyMode(mode, fn)") &&
    agentSource.includes('if (nodeProxyMode === "direct") return nativeFetch(input, init);') &&
    agentSource.includes("globalThis.fetch = proxiedFetch;") &&
    agentSource.includes("function isMailboxIpBlockError(error)") &&
    agentSource.includes("activeProxyEntry = proxy.entry;") &&
    agentSource.includes("const response = await nativeFetch(`${base}${pathname}`, {") &&
    agentSource.includes('mailbox = await withNodeProxyMode("direct", run);') &&
    agentSource.includes("if (activeProxyEntry && isMailboxIpBlockError(error))") &&
    agentSource.includes('log("mailbox", `proveedor ${provider} bloqueado por IP; reintentando vía proxy`);') &&
    agentSource.includes('mailbox = await withNodeProxyMode("proxy", run);'));
record("sin proxies el agente no reclama ni consulta el Worker",
    agentSource.includes("const REQUIRE_PROXY = String(process.env.PROVISION_REQUIRE_PROXY || \"1\") !== \"0\";") &&
    agentSource.includes("if (PROXY_LIST.length === 0 && REQUIRE_PROXY) {") &&
    agentSource.includes("sin salidas; agente en espera, no reclama items ni expone la IP del host") &&
    agentSource.includes("for (;;) await sleep(60000);") &&
    agentSource.includes("sin salidas; el bucket no se reclamará"));
record("navegación interrumpida por Auth0 se reintenta con goto estable",
    agentSource.includes("async function gotoStable(page, url, attempts = 3)") &&
    agentSource.includes("/interrupted by another navigation|NS_BINDING_ABORTED/i") &&
    agentSource.includes('await page.waitForLoadState("domcontentloaded").catch(() => {});') &&
    agentSource.includes('navegación interrumpida" : "goto sin domcontentloaded') &&
    agentSource.includes('reintentando ${attempt}/${attempts - 1}') &&
    agentSource.includes('const waitUntil = attempt === 1 ? "domcontentloaded" : "commit";') &&
    agentSource.includes("const timedOut = /Timeout \\d+ms exceeded|Navigation timeout/i.test(message);") &&
    agentSource.includes("await gotoStable(page, CONSOLE_URL);") &&
    agentSource.includes("await gotoStable(page, verificationUrl);") &&
    (agentSource.match(/await page\.goto\(/g) || []).length === 1);
record("contexto destruido durante el alta se reintenta sin perder el submit",
    agentSource.includes("function navigationRace(error)") &&
    agentSource.includes("Execution context was destroyed|Cannot find context with specified id") &&
    agentSource.includes("async function evaluateStable(page, fn, argument)") &&
    agentSource.includes("const token = await evaluateStable(page, turnstileTokenFromPage, CAPTCHA_INPUT_NAMES);") &&
    agentSource.includes("const visibility = await evaluateStable(page, () => document.visibilityState).catch(() => \"desconocido\");") &&
    agentSource.includes("const messages = await evaluateStable(page, () => [...document.querySelectorAll(") &&
    agentSource.includes("for (let clickAttempt = 0; clickAttempt < 3; clickAttempt += 1)") &&
    agentSource.includes("if (!navigationRace(error) || clickAttempt === 2) throw error;") &&
    agentSource.includes('button[type="submit"][name="action"]'));
record("turnstile sin token informa del widget sin exponer tokens",
    agentSource.includes("async function turnstileWidgetSnapshot(page)") &&
    agentSource.includes('iframe[src*="challenges.cloudflare.com"]') &&
    agentSource.includes('api: typeof window.turnstile?.render === "function"') &&
    agentSource.includes("host = new URL(el.getAttribute(\"src\") || \"\", location.href).host") &&
    agentSource.includes("sin token tras ${TURNSTILE_WAIT_MS}ms · estado=${preflight.status} api=${preflight.api} iframes=${preflight.iframes}") &&
    agentSource.includes("visibility=${visibility} · widget=${await turnstileWidgetSnapshot(page)}") &&
    !agentSource.includes('src=${el.getAttribute("src")}'));
record("rutas de signup y verificación se reconocen al reanudar",
    agentSource.includes('if (/\\/u\\/signup/.test(url)) return "signup";') &&
    agentSource.includes('if (/verifyemail|check-your-inbox/.test(url)) return "verify";') &&
    agentSource.includes('if (route === "verify") return;') &&
    agentSource.includes("alta devuelta al formulario: ${feedback}") &&
    agentSource.includes("sin ruta de autenticación tras ${timeoutMs}ms: ${navigationShape(page.url())}"));
const unrenderedBranch = agentSource.match(/if \(proxyUnusableError\(error\)\) \{\s*if \(!rebind\) throw error;[\s\S]*?\n            \}/)?.[0] || "";
record("salida sin render se descarta sin quemar el buzón",
    agentSource.includes("async function assertAuthPageRendered(page, label)") &&
    agentSource.includes("/^loading\\s+https?:\\/\\//i.test(snapshot.title)") &&
    agentSource.includes("error.proxyUnrendered = true;") &&
    agentSource.includes('await assertAuthPageRendered(page, "entrada a autenticación");') &&
    agentSource.includes('await assertAuthPageRendered(page, "state renovado");') &&
    agentSource.includes("error?.proxyUnrendered === true ||") &&
    agentSource.includes("/documento de carga sin render/i.test(message)") &&
    agentSource.includes("/sin signup tras/i.test(message)") &&
    agentSource.includes("/sin ruta de autenticación tras/i.test(message)") &&
    agentSource.includes("/enlace de signup no visible/i.test(message)") &&
    unrenderedBranch.includes("markDeadExit(itemId, state);") &&
    unrenderedBranch.includes("activePage = await rebind(") &&
    unrenderedBranch.includes("rotada sin cambiar buzón") &&
    !unrenderedBranch.includes("rotateMailbox("));
record("rol ReadWrite espera al selector vacío y usa la fila del bucket",
    agentSource.includes("async function waitForEnabled(locator, timeoutMs = 15000)") &&
    agentSource.includes('label: "selector de permisos por bucket"') &&
    agentSource.includes("option.value === \"\"") &&
    agentSource.includes("const rowIndex = await page.evaluate((bucketName) =>") &&
    agentSource.includes("hasEmpty: [...select.options].some((option) => option.value === \"\")") &&
    agentSource.includes("candidates.find((entry) => entry.index === rowIndex) ||") &&
    agentSource.includes("candidates.find((entry) => entry.hasEmpty) ||") &&
    agentSource.includes("mentionsBucket") &&
    agentSource.includes("await permission.dispatchEvent(\"change\")") &&
    agentSource.includes("waitForEnabled(update, 15000)") &&
    agentSource.includes("Update sigue deshabilitado"));
record("grantReadWrite reintenta abrir Bucket roles si el panel no renderiza selects",
    agentSource.includes("filter({ hasText: /bucket roles/i })") &&
    agentSource.includes("getByText(/bucket roles/i)") &&
    agentSource.includes("const retry = page.getByText(/bucket roles/i).first();") &&
    agentSource.includes("if (await retry.count()) await retry.click().catch(() => {});"));
record("grantReadWrite recarga la tabla antes de declarar fallida la fila de access key",
    agentSource.includes("for (let attempt = 0; attempt < 3 && !rowReady; attempt += 1)") &&
    agentSource.includes('await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 })') &&
    agentSource.includes(".catch(() => gotoStable(page, accessKeysUrl));") &&
    agentSource.includes("filas prisma-launcher visibles=") &&
    agentSource.includes("sin fila de access key ${keyName} tras 3 cargas"));
record("workerRequest reintenta fallos transitorios de red antes de tumbar el agente",
    agentSource.includes("function isTransientWorkerError(error)") &&
    agentSource.includes("fetch failed|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up") &&
    agentSource.includes("for (let attempt = 1; attempt <= 4; attempt += 1)") &&
    agentSource.includes("if (!isTransientWorkerError(error) || attempt === 4) throw error;") &&
    agentSource.includes('log("worker", `fetch transitorio ${method} ${pathname}; reintentando en ${Math.round(delayMs / 1000)}s`);'));
record("main loop reintenta /next ante fallo transitorio de Worker",
    agentSource.includes("let workerTransientStreak = 0;") &&
    agentSource.includes("if (!isTransientWorkerError(error)) throw error;") &&
    agentSource.includes("workerTransientStreak += 1;") &&
    agentSource.includes('log("worker", `next transitorio; reintentando en ${Math.round(delayMs / 1000)}s`);'));
record("item con stall recibe techo duro, un solo desenlace y el agente continúa",
    agentSource.includes("const ITEM_TIMEOUT_MS = Math.max(120000, Math.min(") &&
    agentSource.includes("Number(process.env.PROVISION_ITEM_TIMEOUT_MS) || 900000") &&
    agentSource.includes("const ITEM_TIMEOUT_SECONDS = Math.round(ITEM_TIMEOUT_MS / 1000);") &&
    agentSource.includes("const CLAIM_TERMINAL_GRACE_MS = 5000;") &&
    agentSource.includes("async function withItemTimeout(promise, ms, label, claim = null)") &&
    agentSource.includes("if (claim.finishing || claim.reportPromise) {") &&
    agentSource.includes("error.itemTimeout = true;") &&
    agentSource.includes("claim.aborted = true;") &&
    agentSource.includes("processItem(base, token, data.item, warmed, { leaseToken, agentId, claim })") &&
    agentSource.includes('log("stall", `item ${data.item.bucket} sin progreso tras ${ITEM_TIMEOUT_SECONDS}s; se reporta y se cierra contexto`);') &&
    agentSource.includes("await closeAllContexts().catch(() => {});") &&
    agentSource.includes("pendingWarm = null;") &&
    agentSource.includes("pendingNext = null;") &&
    agentSource.includes("await guardedReportFailure(claim, base, token, data.item.id, error, { leaseToken });") &&
    agentSource.includes("if (claim.aborted) continue;") &&
    agentSource.includes("result = { ok: false, cancelled: false, restart: false, aborted: true };") &&
    agentSource.includes("let heartbeatChain = Promise.resolve();") &&
    agentSource.includes("const stopHeartbeat = async () => {"));
record("claim único con presupuesto global de altas y heartbeat serializado",
    agentSource.includes("const SIGNUP_ATTEMPTS_PER_CLAIM = Math.max(1, Math.min(12,") &&
    agentSource.includes("Number(process.env.PROVISION_SIGNUP_ATTEMPTS_PER_CLAIM) || 3") &&
    agentSource.includes("function createClaimGuard()") &&
    agentSource.includes("reportPromise: null,") &&
    agentSource.includes("if (this.aborted || this.terminal || this.finishing) {") &&
    agentSource.includes("const error = new StageError(\"worker\", \"claim finalizado; se suprime el trabajo tardío\");") &&
    agentSource.includes("function bindClaimState(state, claim = null)") &&
    agentSource.includes("enumerable: false, configurable: true, writable: true") &&
    agentSource.includes("function reserveSignupAttempt(state)") &&
    agentSource.includes(`\`presupuesto de altas agotado (\${SIGNUP_ATTEMPTS_PER_CLAIM} por intento)\``) &&
    agentSource.includes("function assertClaimActive(state)") &&
    agentSource.includes("async function guardedReportFailure(guard, base, token, itemId, error, opts = {})") &&
    agentSource.includes("assertClaimActive(state);"));
record("conflicto terminal del Worker se confirma contra /status sin doble reporte",
    agentSource.includes("async function provisionItemCompleted(base, token, itemId)") &&
    agentSource.includes('workerRequest(base, "/api/admin/provision/status", { token })') &&
    agentSource.includes('item?.status === "completed" && Boolean(item?.accountId)') &&
    agentSource.includes("item ya completado; fail tardío omitido") &&
    agentSource.includes("bucket ${item.bucket} ya registrado; 409 tratado como éxito") &&
    agentSource.includes("if (guard?.aborted || guard?.terminal) {") &&
    agentSource.includes("opts.claim.beginComplete()") &&
    agentSource.includes("opts.claim.completeFailed()") &&
    agentSource.includes("opts.claim.completeDone()"));
record("heartbeat 409 durante /complete no invalida la cuenta creada",
    agentSource.includes("if (claim.finishing) return;") &&
    agentSource.includes("if (leaseLost && !result?.ok)") &&
    agentSource.includes("if (result?.ok) {") &&
    agentSource.includes("leaseLost = false;") &&
    agentSource.includes("claim.aborted = false;"));
record("salida sin widget de Turnstile se marca muerta y sin salida sana aborta",
    agentSource.includes("return null;\n}") &&
    agentSource.includes("markDeadExit(itemId, state);") &&
    agentSource.includes("/descartad|sin token fresco|sin widget|api=false/i.test(turnstileMessage)") &&
    agentSource.includes("sin salidas sanas para el registro; se aborta el intento") &&
    agentSource.includes("sin salidas utilizables para el navegador") &&
    agentSource.includes("state.deadExits = {") &&
    agentSource.includes("if (proxyUnusableError(error)) markDeadExit(item.id, state);") &&
    agentSource.includes("saveState(itemId, state);\n    return until;"));
record("/retry manual reabre un claim con lease vencido y limpia el lease",
    workerProvisionSource.includes("PROVISION_LEASE_GRACE_SECONDS,") &&
    workerProvisionSource.includes("const leaseBefore = new Date(") &&
    workerProvisionSource.includes("Date.now() - PROVISION_LEASE_GRACE_SECONDS * 1000") &&
    workerProvisionSource.includes("retryProvisionItem(item.id, { now, staleBefore, leaseBefore })") &&
    workerConfigSource.includes("export const PROVISION_LEASE_GRACE_SECONDS = 30;") &&
    workerRepositorySource.includes("async retryProvisionItem(itemId, { now, staleBefore, leaseBefore })") &&
    workerRepositorySource.includes("const leaseExpired = Number.isFinite(leaseExpiresAt) && leaseExpiresAt > 0 &&") &&
    workerRepositorySource.includes("(!leaseBefore || leaseExpiresAt <= Date.parse(leaseBefore))") &&
    workerRepositorySource.includes("const legacyClaimStale = !Number.isFinite(leaseExpiresAt) && Number.isFinite(claimedAt) &&") &&
    workerRepositorySource.includes("lease_token = NULL, agent_id = NULL,") &&
    workerRepositorySource.includes("heartbeat_at = NULL, lease_expires_at = NULL,") &&
    workerRepositorySource.includes("cancel_requested = 0"));
record("agente espera reintentos y para al cerrar la corrida",
    agentSource.includes("if (!data.job) {") &&
    agentSource.includes("tareas atendidas ${processed}") &&
    agentSource.includes("processed += 1"));
record("agente encadena cuentas sin sleep de 30 s y precalienta el siguiente contexto",
    agentSource.includes("pollMs: 1000") &&
    !/pollMs:\s*30000/.test(agentSource) &&
    agentSource.includes("function prewarmContext(itemId)") &&
    agentSource.includes("async function takeWarmContext(itemId, proxy = null)") &&
    (agentSource.includes("const nextData = await workerRequest(base, \"/api/admin/provision/next\", { token })") || (agentSource.includes("/api/admin/provision/next") && agentSource.includes("opts.agentId") && agentSource.includes("const nextData = await workerRequest(base, nextPath, { token })"))) &&
    agentSource.includes("const warm = nextData.item ? prewarmContext(nextData.item.id) : null") &&
    agentSource.includes("pendingNext = result.nextData") &&
    agentSource.includes("if (result.warm) pendingWarm = result.warm") &&
    !agentSource.includes("await new Promise((resolve) => setTimeout(resolve, options.pollMs));"));
record("esperas condicionales sustituyen sleeps fijos sin tocar Turnstile ni el backoff",
    !agentSource.includes("page.waitForTimeout(10000)") &&
    !agentSource.includes("page.waitForTimeout(8000)") &&
    !agentSource.includes("page.waitForTimeout(6000)") &&
    agentSource.includes("await sleep(2000);") &&
    agentSource.includes("async function waitForDom(") &&
    agentSource.includes("function keyPairOnPage()") &&
    agentSource.includes("function idleDelayMs(data, streak, pollMs)") &&
    workerProvisionSource.includes("provisionBackoffMs(attempts)"));
record("verificación agotada reencola el mismo bucket con cuenta nueva",
    agentSource.includes("body: { community: false, domain: MAILBOX_DOMAIN }") &&
    agentSource.includes("const workerAttempt = Number(item.attempts) || 1;") &&
    agentSource.includes("intento ${workerAttempt}; correo del intento anterior descartado") &&
    workerProvisionSource.includes("PROVISION_VERIFY_DISCARD_ERROR") &&
    workerProvisionSource.includes("repository.discardProvisionAccount(item.id") &&
    workerProvisionSource.includes('"provision.item.discarded"') &&
    workerRepositorySource.includes("async discardProvisionAccount(itemId") &&
    workerRepositorySource.includes("SET status = 'pending', attempts = 0, email = NULL") &&
    workerProvisionSource.includes("PROVISION_VERIFY_TIMEOUT_RETRY_MS") &&
    workerProvisionSource.includes("const timeoutFailure = VERIFY_TIMEOUT_FAILURE.test(") &&
    workerProvisionSource.includes("timeout: timeoutFailure"));
record("reintento con cuenta creada reanuda el mismo correo y no reenvía el alta",
    agentSource.includes('const BUCKET_ORPHANED_ERROR = "bucket creado sin credenciales";') &&
    agentSource.includes('const ACCOUNT_EXISTS_STAGES = ["console", "keys", "completed"];') &&
    agentSource.includes('if (ACCOUNT_EXISTS_STAGES.includes(String(state.stage || ""))) {') &&
    agentSource.includes("intento ${workerAttempt}; cuenta existente reutilizada") &&
    agentSource.includes('} else if (ACCOUNT_EXISTS_STAGES.includes(String(state.stage || ""))) {') &&
    agentSource.includes("${BUCKET_ORPHANED_ERROR}: ${item.bucket}; la cuenta original no se pudo reanudar") &&
    workerConfigSource.includes("PROVISION_BUCKET_ORPHANED_ERROR") &&
    workerConfigSource.includes('"bucket creado sin credenciales"') &&
    workerProvisionSource.includes("PROVISION_BUCKET_ORPHANED_ERROR") &&
    !workerProvisionSource.includes("const blockedBucketFailure = [PROVISION_BUCKET_NAME_UNAVAILABLE_ERROR, PROVISION_BUCKET_UNCONFIRMED_ERROR]"));
record("contextos del agente se cierran al terminar o al interrumpir",
    agentSource.includes("const contexts = new Set()") &&
    agentSource.includes("async function closeContext(context)") &&
    agentSource.includes("async function closeAllContexts()") &&
    agentSource.includes("contexts.delete(context)") &&
    agentSource.includes("await closeAllContexts();") &&
    agentSource.includes("for (const context of [...contexts]) context.close().catch(() => {});"));
record("Worker encola una cuenta a la vez y reutiliza buckets cerrados sin cuenta",
    workerProvisionSource.includes("appendNextItem") &&
    workerProvisionSource.includes("expireStaleProvisionItems") &&
    workerProvisionSource.includes("reopenProvisionJob") &&
    workerProvisionSource.includes("const reusableItems = existingItems") &&
    workerProvisionSource.includes("nextPoolIndex(accounts, existingItems)") &&
    workerProvisionSource.includes("const floorIndex = Number(config.nextPoolIndex || 1)") &&
    workerProvisionSource.includes("index >= floorIndex") &&
    workerProvisionSource.includes("reuseProvisionItem") &&
    workerProvisionSource.includes("PROVISION_BUCKET_NAME_UNAVAILABLE_ERROR") &&
    workerProvisionSource.includes("PROVISION_BUCKET_UNCONFIRMED_ERROR") &&
    !workerProvisionSource.includes("const candidates = bucketCandidates"));
record("error bloqueante de bucket marca final y sube nextPoolIndex",
    workerProvisionSource.includes("const blockedBucketFailure = [PROVISION_BUCKET_NAME_UNAVAILABLE_ERROR, PROVISION_BUCKET_UNCONFIRMED_ERROR, PROVISION_BUCKET_ORPHANED_ERROR]") &&
    workerProvisionSource.includes("const final = proxyPoolExhausted || blockedBucketFailure || attempts >= PROVISION_MAX_ATTEMPTS;") &&
    workerProvisionSource.includes("async function persistPoolIndexFloor(repository, config, poolIndex) {") &&
    workerProvisionSource.includes("const floor = Math.min(") &&
    workerProvisionSource.includes("PROVISION_MAX_NEXT_POOL_INDEX,") &&
    workerProvisionSource.includes("Math.max(current, Number(poolIndex || 0) + 1)") &&
    workerProvisionSource.includes("if (floor <= current) return config;") &&
    workerProvisionSource.includes("const updated = await repository.upsertProvisionConfig({ ...config, nextPoolIndex: floor });") &&
    workerProvisionSource.includes("const configForNextItem = await persistPoolIndexFloor(") &&
    workerProvisionSource.includes("await advanceProvisionJob(") &&
    workerProvisionSource.includes("configForNextItem,") &&
    workerProvisionSource.includes("await persistPoolIndexFloor(") &&
    !workerProvisionSource.includes("const floor = Math.max(Number(config.nextPoolIndex || 1), Number(item.pool_index || 0) + 1);"));
record("UI lanza el agente en loop y revive antes de arrancar",
    storageUiSource.includes('t("storage.runStartedLoop"') &&
    storageUiSource.includes('mode: "loop"') &&
    !storageUiSource.includes("modo once") &&
    storageUiSource.includes("let released = 0;") &&
    storageUiSource.includes('t("storage.releasedSuffix"'));
record("config del Worker sobrevive al cambio de tab",
    dashboardSource.includes("const [workerConfig, setWorkerConfig] = useState(null)") &&
    dashboardSource.includes("workerConfigTouched.current = true") &&
    dashboardSource.includes("onConfigHydrated={handleWorkerConfigHydrated}") &&
    workerTabSource.includes("config={config}") &&
    workerTabSource.includes("onConfigHydrated={onConfigHydrated}") &&
    storageUiSource.includes("if (syncConfig) callbacks.onConfigHydrated(status.config)") &&
    storageUiSource.includes("onConfigChange({ ...config, [field]: value })") &&
    !storageUiSource.includes("setConfig({ ...EMPTY_CONFIG"));
record("descarga proxy firmada en el Worker sin bucket público ni presign GET",
    workerProviderSource.includes("GetObjectCommand") &&
    workerProviderSource.includes("async verifyDownload(mod)") &&
    workerProviderSource.includes('Range: "bytes=0-0"') &&
    workerProviderSource.includes("async openDownload(mod") &&
    workerDownloadsSource.includes("provider.openDownload(mod, { range })") &&
    workerDownloadsSource.includes('"Cache-Control": "private, no-store"') &&
    !workerProviderSource.includes("publicDownloadUrl") &&
    !workerProviderSource.includes("publicBaseFor") &&
    !workerProviderSource.includes("presignDownload") &&
    !workerDownloadsSource.includes("presignDownload"));
record("agente muerto devuelve el bucket a la cola y reconcilia sin reactivar claim",
    workerProvisionSource.includes("async function closeDeadAgents") &&
    workerProvisionSource.includes('audit(repository, user, "provision.item.agent_lost"') &&
    workerProvisionSource.includes("async function reconcileUnresolvedBuckets") &&
    workerProvisionSource.includes("requeueUnresolvedProvisionItem") &&
    workerProvisionSource.includes("PROVISION_RESOLUTION_EXHAUSTED_ERROR") &&
    workerProvisionSource.includes("PROVISION_LEGACY_AGENT_LOST_ERROR") &&
    workerRepositorySource.includes("PROVISION_LEGACY_AGENT_LOST_ERROR") &&
    workerRepositorySource.includes("listUnresolvedProvisionItems") &&
    workerRepositorySource.includes("claimed_at = NULL, updated_at = ?") &&
    workerRepositorySource.includes("async releaseProvisionClaims(now, staleBefore") &&
    !workerProvisionSource.includes("se cancela el bucket asignado"));
record("watchdog no auto-revive; revive endpoint disponible para reconciliación controlada",
    workerProvisionSource.includes("PROVISION_REVIVE_CLAIM_GRACE_SECONDS") &&
    workerProvisionSource.includes("async function reviveDeadAgents") &&
    workerProvisionSource.includes('pathname === "/api/admin/provision/revive" && request.method === "POST"') &&
    workerProvisionSource.includes("repository.releaseProvisionClaims") &&
    !workerProvisionSource.includes('"agent-lost"') &&
    workerRepositorySource.includes("PROVISION_AGENT_LOST_DISCARD_ERROR") &&
    workerRepositorySource.includes("final ? PROVISION_AGENT_LOST_DISCARD_ERROR : PROVISION_AGENT_LOST_ERROR") &&
    workerRepositorySource.includes("SET status = 'pending', attempts = ?, email = ?") &&
    clientSource.includes("async function reviveProvisionAgent()") &&
    clientSource.includes('"/api/admin/provision/revive"') &&
    managerSource.includes("reviveProvisionAgent") &&
    storageUiSource.includes("const REVIVE_TICK_MS = 10000") &&
    storageUiSource.includes("provisionAgentAvailable()") &&
    !storageUiSource.slice(
        storageUiSource.indexOf("async function tick()"),
        storageUiSource.indexOf("const timer = setInterval(tick")
    ).includes("reviveProvisionAgent") &&
    !storageUiSource.includes("Agente de aprovisionamiento reiniciado.") &&
    storageUiSource.includes('t("storage.pendingNoAgent")'));
record("historial, buckets y stats se refrescan ante cambios del Worker",
    storageUiSource.includes("useStorageWatch(pollHistory") &&
    bucketsUiSource.includes("useStorageWatch(pollBuckets") &&
    dashboardSource.includes("useStorageWatch(pollStats") &&
    clientSource.includes("notifyStorageChange(path)"));

record("detector de claims vencidos y aviso con revive en la UI",
    storageUiSource.includes("export function detectStuckItems(status, nowMs = Date.now())") &&
    storageUiSource.includes('item.status !== "running" || item.accountId') &&
    storageUiSource.includes("nowMs - lease > STUCK_LEASE_GRACE_MS") &&
    storageUiSource.includes("export function claimIsLive(item, nowMs = Date.now())") &&
    storageUiSource.includes('t("storage.stuckTitle")') &&
    storageUiSource.includes('styles["stuckAlert"]') &&
    storageUiSource.includes('t("storage.reviveContinue")') &&
    dashboardCssSource.includes(".stuckAlert"));
const rateLimitAt = Date.parse("2026-12-03T23:00:00.000Z");
const rateLimitUntil = "2026-12-03T23:05:00.000Z";
const rateLimitSeen = detectSignupRateLimit([
    {
        poolIndex: 88,
        bucket: "prisma-mods-88",
        updatedAt: "2026-12-03T22:50:00.000Z",
        error: "proxy: sin salidas utilizables para el navegador"
    },
    {
        poolIndex: 89,
        bucket: "prisma-mods-89",
        updatedAt: "2026-12-03T22:58:00.000Z",
        nextRunAt: rateLimitUntil,
        error: `proxy: sin salidas sanas; Auth0 rate limit: Too many signups from the same IP; rate-limited-until=${rateLimitUntil}; rate-limit-source=header`
    }
], rateLimitAt);
record("UI muestra barra roja con el rate limit de Auth0 y su hora exacta",
    rateLimitSeen?.kind === "exact" &&
    rateLimitSeen.source === "header" &&
    rateLimitSeen.poolIndex === 89 &&
    rateLimitSeen.until === Date.parse(rateLimitUntil) &&
    formatRateLimitRemaining(rateLimitSeen.until, rateLimitAt) === "5 min" &&
    detectSignupRateLimit([{
        error: `verify: rate limit: Too many signups; rate-limited-until=${rateLimitUntil}; rate-limit-source=cooldown`,
        updatedAt: "2026-12-03T22:58:00.000Z"
    }], rateLimitAt)?.source === "cooldown" &&
    detectSignupRateLimit([{
        error: `verify: rate limit: Too many signups; rate-limited-until=${rateLimitUntil}`,
        updatedAt: "2026-12-03T22:58:00.000Z"
    }], rateLimitAt)?.source === "unknown" &&
    detectSignupRateLimit([{
        error: rateLimitSeen.message,
        updatedAt: "2026-12-03T22:58:00.000Z",
        nextRunAt: rateLimitUntil
    }], Date.parse("2026-12-03T23:05:01.000Z")) === null &&
    detectSignupRateLimit([{
        error: "proxy: sin salidas sanas para el registro; se aborta el intento",
        status: "pending",
        updatedAt: "2026-12-03T22:58:00.000Z",
        nextRunAt: "2026-12-03T22:51:43.586Z"
    }], rateLimitAt) === null &&
    detectSignupRateLimit([{
        error: "proxy: sin salidas sanas; Auth0 rate limit visible",
        status: "pending",
        updatedAt: "2026-12-03T22:58:00.000Z"
    }], rateLimitAt)?.kind === "legacy" &&
    detectSignupRateLimit([{
        error: "proxy: sin salidas sanas para el registro; se aborta el intento",
        status: "pending",
        updatedAt: "2026-12-01T22:58:00.000Z"
    }], rateLimitAt) === null &&
    storageUiSource.includes("setRateLimit(detectSignupRateLimit(status.items || []))") &&
    storageUiSource.includes('styles["rateLimitAlert"]') &&
    storageUiSource.includes('t("storage.rateLimitedTitle")') &&
    storageUiSource.includes('t("storage.rateExactHint")') &&
    storageUiSource.includes("rateLimit.source === \"header\"") &&
    storageUiSource.includes("rateLimit.source === \"cooldown\"") &&
    storageUiSource.includes('t("storage.rateRetryCooldown"') &&
    storageUiSource.includes("formatRateLimitDate(rateLimit.until, language)") &&
    storageUiSource.includes("formatRateLimitRemaining(rateLimit.until, rateLimitClock)") &&
    storageUiSource.includes("setInterval(() => setRateLimitClock(Date.now()), 1000)") &&
    dashboardCssSource.includes(".rateLimitAlert"));
record("watchdog no libera un claim abierto mientras el agente trabaja",
    storageUiSource.includes("export const REVIVE_CLAIM_ACTIVE_MS = 20 * 60 * 1000") &&
    storageUiSource.includes("const claimLive = (status.items || []).some(") &&
    storageUiSource.includes("claimIsLive(item, nowMs)") &&
    storageUiSource.includes("nowMs < lease + STUCK_LEASE_GRACE_MS") &&
    storageUiSource.includes("nowMs - claimed < REVIVE_CLAIM_ACTIVE_MS") &&
    storageUiSource.includes("if (claimLive) return;"));
record("botón manual revivia el agente sin auto-revivir",
    storageUiSource.includes("const [agentAlive, setAgentAlive] = useState(false)") &&
    storageUiSource.includes("async function handleReviveAgent()") &&
    storageUiSource.includes("const revived = await reviveProvisionAgent();") &&
    storageUiSource.includes("await stopProvisionAgent();") &&
    storageUiSource.includes("await startProvisionAgent({") &&
    storageUiSource.includes('mode: "loop"') &&
    storageUiSource.includes("setAgentAlive(agent.started)") &&
    storageUiSource.includes('t("storage.agentRevived"') &&
    storageUiSource.includes('t("storage.reviveAgent")') &&
    storageUiSource.includes("disabled={!agentAvailable || actionBusy || (agentAlive && stuckItems.length === 0)}"));

record("menú contextual reencola buckets fallidos y cancelados sin auto-arrancar agente",
    entriesSource.includes("retryable: !ok && !item.accountId") &&
    storageUiSource.includes("onContextMenu={(event) => handleItemContextMenu(event, entry)}") &&
    storageUiSource.includes("styles[\"contextMenu\"]") &&
    storageUiSource.includes("styles[\"contextMenuItem\"]") &&
    storageUiSource.includes("async function handleRetryItem(entry)") &&
    storageUiSource.includes("await retryProvisionItem(entry.itemId)") &&
    storageUiSource.includes("notifyStorageChange(\"provision-item-retried\")") &&
    storageUiSource.includes('t("storage.itemRequeued"') &&
    !storageUiSource.includes("if (!agentStarted)") &&
    managerSource.includes("retryProvisionItem") &&
    clientSource.includes('/retry`, {') &&
    dashboardCssSource.includes(".contextMenu") &&
    workerProvisionSource.includes('(complete|fail|reveal|retry)') &&
    workerProvisionSource.includes('action === "retry" && request.method === "POST"') &&
    workerProvisionSource.includes("provision.item.manual_retry") &&
    workerRepositorySource.includes("async retryProvisionItem(itemId") &&
    workerRepositorySource.includes("cancel_requested = 0"));

record("dependencia undici declarada para el proxy HTTP del agente",
    JSON.parse(packageSource).dependencies.undici === "^7.30.2");
record("wrappers Tauri leen y guardan salidas sin mostrarlas",
    provisionAgentWrapperSource.includes("export async function provisionProxyCount()") &&
    provisionAgentWrapperSource.includes('invoke("provision_proxy_count")') &&
    provisionAgentWrapperSource.includes("export async function saveProvisionProxies(contents)") &&
    provisionAgentWrapperSource.includes('invoke("save_provision_proxies", { contents: String(contents || "") })') &&
    provisionAgentWrapperSource.includes("if (!tauriReady()) return 0;") &&
    !/console\.|localStorage|sessionStorage/.test(provisionAgentWrapperSource));
record("comandos Tauri normalizan salidas y devuelven sólo el conteo",
    tauriLibSource.includes("fn provision_proxy_file() -> PathBuf") &&
    tauriLibSource.includes("fn normalize_proxy_entries(contents: &str) -> Vec<String>") &&
    tauriLibSource.includes("fn save_provision_proxies(contents: String) -> Result<usize, String>") &&
    tauriLibSource.includes("fn provision_proxy_count() -> Result<usize, String>") &&
    tauriLibSource.includes("fs::write(&path, text)") &&
    tauriLibSource.includes("Ok(entries.len())") &&
    tauriLibSource.includes("save_provision_proxies,") &&
    tauriLibSource.includes("provision_proxy_count") &&
    !/println!|eprintln!|dbg!/.test(tauriLibSource));
record("UI guarda salidas sin reiniciar ni auto-arrancar el agente",
    storageUiSource.includes("provisionProxyCount,") &&
    storageUiSource.includes("saveProvisionProxies,") &&
    storageUiSource.includes("const [proxyText, setProxyText] = useState(\"\");") &&
    storageUiSource.includes("const [proxyCount, setProxyCount] = useState(0);") &&
    storageUiSource.includes("provisionProxyCount()") &&
    storageUiSource.includes("async function handleSaveProxies()") &&
    storageUiSource.includes("const count = await saveProvisionProxies(proxyText);") &&
    !storageUiSource.includes("await stopProvisionAgent();\n            const result = await reviveProvisionAgent();") &&
    !storageUiSource.includes("retryProvisionItem(retryable.id)") &&
    storageUiSource.includes('t("storage.proxiesSaved", { count })') &&
    storageUiSource.includes('t("storage.proxyExitsLabel")') &&
    storageUiSource.includes("placeholder=\"http://host:port&#10;http://user:pass@host:port\"") &&
    storageUiSource.includes('t("storage.saveExits")') &&
    storageUiSource.includes('t("storage.proxyHint", { count: proxyCount })'));

record("libro de dominios registra aceptación, rechazo y preferencia sin direcciones",
    agentSource.includes("const DOMAIN_LEDGER_PATH = path.join(STATE_DIR, \"email-domains.json\")") &&
    agentSource.includes("function applyDomainOutcome(ledger, email, outcome") &&
    agentSource.includes("function preferredEmailDomains()") &&
    agentSource.includes("function backfillDomainLedger()") &&
    agentSource.includes("backfillDomainLedger();") &&
    agentSource.includes('recordDomainOutcome(state.email, "accepted"') &&
    agentSource.includes('recordDomainOutcome(state.email, "rejected"') &&
    agentSource.includes("function recordUsableEmailDomain(state, reason)") &&
    agentSource.includes('recordUsableEmailDomain(state, "alta aceptada; verificación pendiente")') &&
    agentSource.includes('recordUsableEmailDomain(state, "verificación completada")') &&
    agentSource.includes("const domainRejection = signupDomainRejection(error);") &&
    agentSource.includes('if (kind === "timeout" || kind === "missing")') &&
    agentSource.includes("if (preferred.has(domain)) break;") &&
    agentSource.includes("if (/invalid request|access denied/i.test(body)) return \"invalid request\";"));

record("lista de dominios por env para altas con fallo sin coincidencia",
    agentSource.includes("const ALLOWED_MAIL_DOMAINS = [...new Set(") &&
    agentSource.includes('String(process.env.PROVISION_MAIL_DOMAINS || process.env.PROVISION_MAIL_DOMAIN || "")') &&
    agentSource.includes('const ALLOWED_DOMAIN_LIST = ALLOWED_MAIL_DOMAINS.join(", ");') &&
    agentSource.includes("const attemptLimit = ALLOWED_MAIL_DOMAINS.length ? FORCED_DOMAIN_ATTEMPTS : DOMAIN_PREFER_ATTEMPTS;") &&
    agentSource.includes("if (!ALLOWED_MAIL_DOMAINS.includes(domain)) {") &&
    agentSource.includes("el proveedor no entregó ${ALLOWED_DOMAIN_LIST} tras ${attemptLimit} intentos") &&
    agentSource.includes("if (ALLOWED_MAIL_DOMAINS.length && !ALLOWED_MAIL_DOMAINS.includes(emailDomain(mailbox.address))) {"));

record("backend CLI usa device flow, salida fija y permisos por bucket",
    agentSource.includes('const BUCKET_BACKEND = ["cli", "console"].includes') &&
    agentSource.includes('const CLI_PROXY_INDEX = Math.max(0, Number(process.env.PROVISION_CLI_PROXY_INDEX || 12) || 12)') &&
    agentSource.includes('NODE_USE_ENV_PROXY: "1"') &&
    agentSource.includes("async function cliDeviceLogin(itemId, state, proxy = null)") &&
    agentSource.includes('confirmation code:\\s*([A-Z0-9-]{4,})') &&
    agentSource.includes('"--access", "private", "--format", "json"') &&
    agentSource.includes('"--default-permissions", "disable"') &&
    agentSource.includes("TIGRIS_STORAGE_SECRET_ACCESS_KEY"));

record("la CLI no abre el navegador del sistema: loader ESM de open en NODE_OPTIONS",
    agentSource.includes('pathToFileURL(path.resolve(__dirname, "no-open-bootstrap.mjs")).href') &&
    agentSource.includes("NODE_OPTIONS: priorOptions ? `${priorOptions} ${noOpenImport}` : noOpenImport,") &&
    noOpenBootstrapSource.includes('register(new URL("./no-open-loader.mjs", import.meta.url))') &&
    noOpenLoaderSource.includes('if (specifier === "open") return { url: STUB_URL, format: "module", shortCircuit: true };') &&
    noOpenLoaderSource.includes("openSuppressed"));

const cliDeviceLoginSource = agentSource.slice(
    agentSource.indexOf("async function cliDeviceLogin("),
    agentSource.indexOf("async function cliProvisionBucket(")
);
const cliProvisionSource = agentSource.slice(
    agentSource.indexOf("async function cliProvisionBucket("),
    agentSource.indexOf("async function processItem(")
);

record("device flow aprueba desde el form en perfil sin sesión de consola",
    cliDeviceLoginSource.includes("async function cliDeviceLogin(itemId, state, proxy = null)") &&
    cliDeviceLoginSource.includes("minimizedContext(deviceProfile, proxy)") &&
    cliDeviceLoginSource.includes("camoufox-profiles") &&
    cliDeviceLoginSource.includes("-device-") &&
    !cliDeviceLoginSource.includes("logoutAuth0Session(") &&
    !cliDeviceLoginSource.includes("clearAuthSession(") &&
    cliDeviceLoginSource.includes("await deviceConfirmFormShape(approvalPage)") &&
    cliDeviceLoginSource.includes("form.stateLength") &&
    cliDeviceLoginSource.includes('name: /^(Confirm|Approve|Authorize)$/i') &&
    cliDeviceLoginSource.includes("await waitForDeviceApprovalResult(approvalPage, child, 30000)") &&
    cliDeviceLoginSource.includes("device\\/confirmation|device\\/success|device\\/denied") &&
    cliDeviceLoginSource.includes("aprobación de dispositivo denegada; se requiere un device flow nuevo") &&
    !cliDeviceLoginSource.includes("aprobación denegada; reapertura") &&
    !cliDeviceLoginSource.includes("device/confirmation\"") &&
    agentSource.includes("await cliDeviceLogin(item.id, state, proxy);"));

record("backend CLI crea bucket y key sin sesión de consola en el browser",
    cliProvisionSource.includes('await cliRun(itemId, ["buckets", "create", bucket, "--access", "private", "--format", "json"]);') &&
    cliProvisionSource.includes('await cliRun(itemId, ["buckets", "get", bucket, "--format", "json"]);') &&
    cliProvisionSource.includes('"access-keys", "create"') &&
    !cliProvisionSource.includes("loginConsole(") &&
    !cliProvisionSource.includes("/to_"));

const cliOrgSource = agentSource.slice(
    agentSource.indexOf("async function cliOrgForItem("),
    agentSource.indexOf("async function cliProvisionBucket(")
);

record("modo organización por item crea, selecciona y renueva la sesión antes del bucket",
    agentSource.includes("PROVISION_ORG_PER_ITEM") &&
    agentSource.includes("PROVISION_CLI_SHARED_HOME") &&
    agentSource.includes("PROVISION_IDENTITY_EMAIL") &&
    cliOrgSource.includes('["organizations", "create", orgName]') &&
    cliOrgSource.includes('["organizations", "select", orgName]') &&
    cliOrgSource.indexOf('["organizations", "create", orgName]') < cliOrgSource.indexOf('["organizations", "select", orgName]') &&
    cliOrgSource.indexOf('["organizations", "select", orgName]') < cliOrgSource.lastIndexOf("await cliDeviceLogin(itemId, state, proxy);") &&
    // El token en caché puede pertenecer a otra organización: se renueva y se reintenta.
    (cliOrgSource.match(/await cliDeviceLogin\(itemId, state, proxy\);/g) || []).length >= 2 &&
    agentSource.includes("if (ORG_PER_ITEM) {") &&
    agentSource.includes('if (ORG_PER_ITEM || state.stage !== "verify") return;'));

if (failed) {
    process.exitCode = 1;
}
