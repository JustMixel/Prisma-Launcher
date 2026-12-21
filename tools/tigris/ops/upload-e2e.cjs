// Prueba de subida real de punta a punta contra el Worker desplegado:
// initiate -> sign-parts -> PUT a Tigris -> complete -> descarga firmada.
// Verifica que el SHA-256 descargado coincide con el subido.
//
// Uso: node tools/tigris/ops/upload-e2e.cjs
//   UPLOAD_E2E_BYTES  tamaño de la prueba (default 300 KB, una sola parte)
"use strict";
const crypto = require("node:crypto");
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const agent = require(path.join(ROOT, "tools", "tigris", "provision-agent.cjs"));

const FILE_BYTES = Math.max(1, Number(process.env.UPLOAD_E2E_BYTES || 300 * 1024));

// El plan gratuito del Worker limita la CPU y `complete` (multipart + D1 +
// inventario) puede excederla con un 503. Se reintenta y, si el cierre ya se
// había procesado, se resuelve por /status en vez de fallar.
async function completeWithRetry(base, token, init, sha256, etag, checksum, sizeBytes) {
    for (let attempt = 1; attempt <= 4; attempt++) {
        try {
            return await agent.workerRequest(base, `/api/uploads/${init.uploadId}/complete`, {
                method: "POST",
                token,
                body: {
                    sha256,
                    parts: [{ partNumber: 1, etag, checksumSha256: checksum, sizeBytes }]
                }
            });
        } catch (error) {
            if (Number(error?.status) === 409) {
                const status = await agent.workerRequest(base, `/api/uploads/${init.uploadId}/status`, { token })
                    .catch(() => null);
                if (status?.status === "completed") {
                    return { publicId: status.publicId, downloadUrl: status.downloadUrl };
                }
            }
            if (Number(error?.status) !== 503 || attempt === 4) throw error;
            console.log(`complete 503 (intento ${attempt}/4); reintento`);
            await new Promise((resolve) => setTimeout(resolve, 3000 * attempt));
        }
    }
    throw new Error("complete no cerró la subida");
}

(async () => {
    const base = agent.workerBaseUrl();
    const token = await agent.workerLogin(base);

    const payload = crypto.randomBytes(FILE_BYTES);
    const sha256 = crypto.createHash("sha256").update(payload).digest("hex");
    const checksum = crypto.createHash("sha256").update(payload).digest("base64");
    const fileName = `e2e-${Date.now()}.bin`;

    const init = await agent.workerRequest(base, "/api/uploads/initiate", {
        method: "POST",
        token,
        body: {
            fileName,
            contentType: "application/octet-stream",
            sizeBytes: payload.length,
            sha256,
            title: "Prueba E2E"
        }
    });
    if (init.duplicate) {
        console.log(`duplicado: el objeto ya existía como ${init.publicId}`);
        return;
    }
    console.log(`initiate ok: subida ${init.uploadId} · ${init.totalParts} parte(s) · ${payload.length} bytes`);

    const signed = await agent.workerRequest(base, `/api/uploads/${init.uploadId}/sign-parts`, {
        method: "POST",
        token,
        body: { parts: [{ partNumber: 1, sizeBytes: payload.length, checksumSha256: checksum }] }
    });
    const partUrl = signed.parts[0].url;

    let put;
    try {
        put = await fetch(partUrl, {
            method: "PUT",
            headers: { "x-amz-checksum-sha256": checksum },
            body: payload
        });
    } catch (networkError) {
        console.error(`PUT sin respuesta · host ${new URL(partUrl).host} · causa ${networkError.cause?.code || networkError.cause?.message || networkError.message}`);
        await agent.workerRequest(base, `/api/uploads/${init.uploadId}/abort`, { method: "POST", token })
            .catch(() => {});
        throw networkError;
    }
    if (!put.ok) {
        const detail = (await put.text()).slice(0, 200);
        await agent.workerRequest(base, `/api/uploads/${init.uploadId}/abort`, { method: "POST", token })
            .catch(() => {});
        throw new Error(`PUT a Tigris falló: HTTP ${put.status} ${detail}`);
    }
    const etag = String(put.headers.get("etag") || "").replace(/"/g, "");
    console.log(`PUT ok: etag ${etag ? "recibido" : "ausente"}`);

    const done = await completeWithRetry(base, token, init, sha256, etag, checksum, payload.length);
    console.log(`complete ok: ${done.publicId} · integridad ${done.integrity || "por estado"}`);

    const downloadUrl = done.downloadUrl || init.downloadUrl;
    const download = await fetch(downloadUrl);
    if (!download.ok) throw new Error(`descarga falló: HTTP ${download.status}`);
    const received = Buffer.from(await download.arrayBuffer());
    const receivedSha = crypto.createHash("sha256").update(received).digest("hex");
    const same = receivedSha === sha256 && received.length === payload.length;
    console.log(`descarga: ${received.length} bytes · sha256 coincide: ${same}`);
    if (!same) process.exit(1);
})().catch((error) => {
    console.error("ERR", error.message);
    process.exit(1);
});
