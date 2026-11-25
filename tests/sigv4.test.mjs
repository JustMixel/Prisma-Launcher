// Regresión del contrato privado del File Server.
// El launcher ya no firma SigV4 ni guarda credenciales del proveedor:
// calcula SHA-256, pide URLs de una hora al Worker y sube por partes.

import { readFileSync } from "node:fs";
import * as s3 from "../src/utils/fileserver/s3.js";
import * as storageManager from "../src/utils/fileserver/storageManager.js";
import * as tigrisClient from "../src/utils/fileserver/tigrisClient.js";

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
record("límite decimal por archivo", storageManager.MAX_FILE_BYTES === 9_500_000_000);
record("límite decimal total", storageManager.MAX_TOTAL_BYTES === 10_000_000_000);
record("tamaño de parte multipart", storageManager.PART_SIZE_BYTES === 64 * 1024 * 1024);

const SIZE_CASES = [
    { name: "9.5 GB exactos entran", fileBytes: 9_500_000_000, usedBytes: 0, expected: true },
    { name: "9.5 GB + 1 byte se rechaza", fileBytes: 9_500_000_001, usedBytes: 0, expectedReason: "file" },
    { name: "9.5 GB con 0.5 GB + 1 usados excede el total", fileBytes: 9_500_000_000, usedBytes: 500_000_001, expectedReason: "total" },
    { name: "8 GB + 2 GB usados = 10 GB exactos", fileBytes: 8_000_000_000, usedBytes: 2_000_000_000, expected: true },
    { name: "8 GB + 2 GB + 1 byte usado se rechaza", fileBytes: 8_000_000_000, usedBytes: 2_000_000_001, expectedReason: "total" },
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

const filesToInspect = [
    ["s3.js", "../src/utils/fileserver/s3.js"],
    ["tigrisClient.js", "../src/utils/fileserver/tigrisClient.js"],
    ["storageManager.js", "../src/utils/fileserver/storageManager.js"],
    ["Creator.jsx", "../src/components/Creator.jsx"]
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

if (failed) {
    process.exitCode = 1;
}
