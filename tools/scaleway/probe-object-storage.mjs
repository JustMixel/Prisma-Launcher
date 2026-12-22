// Sonda de Scaleway Object Storage (S3-compatible) para ver qué ofrece y qué
// nos tumba antes de comprometer nada.
//
// Uso:
//   $env:SCW_ACCESS_KEY="..."; $env:SCW_SECRET_KEY="..."; $env:SCW_REGION="fr-par"
//   node tools/scaleway/probe-object-storage.mjs [bucket]
//
// Sin bucket sólo lista lo que hay. Con bucket: escribe, lee, compara y borra
// un objeto de prueba, y reporta tiempos y errores por paso.
"use strict";
import crypto from "node:crypto";
import {
    S3Client,
    ListBucketsCommand,
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand,
    HeadBucketCommand
} from "@aws-sdk/client-s3";

const region = process.env.SCW_REGION || "fr-par";
const endpoint = `https://s3.${region}.scw.cloud`;
const bucket = process.argv[2] || "";

const client = new S3Client({
    region,
    endpoint,
    forcePathStyle: false,
    credentials: {
        accessKeyId: String(process.env.SCW_ACCESS_KEY || ""),
        secretAccessKey: String(process.env.SCW_SECRET_KEY || "")
    }
});

async function step(name, run) {
    const started = Date.now();
    try {
        const result = await run();
        console.log(`ok   ${name} · ${Date.now() - started} ms`);
        return result;
    } catch (error) {
        console.log(`FAIL ${name} · ${Date.now() - started} ms · ${error.name}: ${String(error.message).slice(0, 160)}`);
        return null;
    }
}

(async () => {
    if (!process.env.SCW_ACCESS_KEY || !process.env.SCW_SECRET_KEY) {
        console.error("faltan SCW_ACCESS_KEY / SCW_SECRET_KEY (API keys de la consola de Scaleway)");
        process.exit(1);
    }
    console.log(`endpoint ${endpoint}`);

    const buckets = await step("listBuckets", () => client.send(new ListBucketsCommand({})));
    if (buckets) {
        for (const entry of buckets.Buckets || []) {
            console.log(`  - ${entry.Name} (${entry.CreationDate?.toISOString?.() || "?"})`);
        }
    }
    if (!bucket) {
        console.log("sin bucket: sólo se listó. Pasá un bucket para probar escritura/lectura.");
        return;
    }

    await step(`headBucket ${bucket}`, () => client.send(new HeadBucketCommand({ Bucket: bucket })));

    const key = `probe/${Date.now()}.txt`;
    const body = Buffer.from(`prisma probe ${crypto.randomUUID()}`);
    const put = await step("putObject", () => client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: "text/plain"
    })));
    if (!put) return;

    const got = await step("getObject", () => client.send(new GetObjectCommand({ Bucket: bucket, Key: key })));
    if (got) {
        const received = Buffer.from(await got.Body.transformToByteArray());
        console.log(`  integridad: ${received.equals(body) ? "idéntica" : "DISTINTA"}`);
    }

    await step("deleteObject", () => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })));
})().catch((error) => {
    console.error("ERR", error.message);
    process.exit(1);
});
