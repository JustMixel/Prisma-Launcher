// Verificación real del File Server contra Tigris.
// Las credenciales se leen de un archivo local, nunca del chat ni del repo.
// Uso: TIGRIS_CREDS="C:\\ruta\\tigris-creds.json" node tools/tigris/verify-upload.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
    CreateBucketCommand,
    HeadObjectCommand,
    PutObjectCommand
} from "@aws-sdk/client-s3";
import {
    deleteObject,
    getBucketUsage,
    makeS3Client,
    objectKeyToUrl,
    presignObject
} from "../../src/utils/fileserver/tigrisClient.js";

const credsPath = process.env.TIGRIS_CREDS || path.join(os.homedir(), ".prisma", "tigris-creds.json");
if (!fs.existsSync(credsPath)) {
    throw new Error(`No existe el archivo local de credenciales: ${credsPath}`);
}
const stored = JSON.parse(fs.readFileSync(credsPath, "utf8"));
if (!stored.accessKeyId?.startsWith("tid_") || !stored.secretAccessKey?.startsWith("tsec_")) {
    throw new Error("El archivo local no contiene credenciales Tigris (tid_ / tsec_).");
}

const bucket = String(stored.bucket || "prisma-mods").toLowerCase().replace(/[^a-z0-9-]/g, "-");
const config = {
    endpoint: "https://t3.storage.dev",
    region: "auto",
    bucket,
    publicBase: stored.publicBase || `https://${bucket}.t3.tigrisbucket.io`,
    accessKeyId: stored.accessKeyId,
    secretAccessKey: stored.secretAccessKey
};
const client = makeS3Client(config);
const key = `verify/${Date.now()}.txt`;

async function ensurePublicBucket()
{
    try {
        await client.send(new CreateBucketCommand({ Bucket: bucket, ACL: "public-read" }));
        return "created";
    } catch (error) {
        const code = error?.name || error?.Code || "";
        if (code === "BucketAlreadyOwnedByYou" || code === "BucketAlreadyExists") {
            return "existing";
        }
        throw error;
    }
}

function step(name, ok, detail = "")
{
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` ${detail}` : ""}`);
    if (!ok) process.exitCode = 1;
}

const bucketState = await ensurePublicBucket();
step("bucket público", bucketState === "created" || bucketState === "existing", bucketState);

await client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: "prisma file server ok",
    ContentType: "text/plain"
}));
step("subida firmada", true);

const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
step("HEAD firmado", head.$metadata?.httpStatusCode === 200, `status=${head.$metadata?.httpStatusCode}`);

const publicResponse = await fetch(objectKeyToUrl(config, key), { method: "HEAD" });
step("HEAD público", publicResponse.ok, `status=${publicResponse.status}`);

const presigned = await presignObject(config, key, { expiresIn: 600 });
const presignedResponse = await fetch(presigned, { method: "GET" });
step("GET presignado", presignedResponse.ok, `status=${presignedResponse.status}`);
const body = await presignedResponse.text();
step("contenido presignado", body === "prisma file server ok");

const usage = await getBucketUsage(config);
step("ListObjectsV2", usage.objects >= 1, `objects=${usage.objects}`);

await deleteObject(config, key);
step("limpieza del objeto de prueba", true);
