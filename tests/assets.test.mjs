import assert from "node:assert/strict";
import { handleAssets } from "../worker/src/assets.js";
import { MAX_ASSET_BYTES } from "../worker/config.js";
import { hashPassword, signToken } from "../worker/src/crypto.js";

let failures = 0;

async function record(name, fn) {
    try {
        await fn();
        console.log(`  ✅ ${name}`);
    } catch (error) {
        failures += 1;
        console.log(`  ❌ ${name}: ${error.message}`);
    }
}

function request(path, method = "GET", body = null, headers = {}) {
    const base = { ...headers };
    if (body !== null) {
        const ct = String(headers["content-type"] || "image/png").split(";")[0].trim().toLowerCase();
        base["content-type"] = ct;
    }
    return new Request(`https://worker.test${path}`, {
        method,
        headers: base,
        body: body === null ? undefined : body
    });
}

function makeAssetRepo() {
    const account = {
        id: "acc1",
        name: "Prisma Tigris",
        provider: "tigris",
        email: "ops@prisma.test",
        bucket: "prisma-mods",
        bucket_id: "prisma-mods",
        capacity_bytes: 5_000_000_000,
        committed_bytes: 0,
        reserved_bytes: 0,
        status: "active",
        notes: "",
        inventory_bytes: 0,
        inventory_objects: 0,
        inventory_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    };
    const assets = new Map();
    return {
        state: { accounts: [account], assets },
        async capacitySnapshot() {
            return [{
                accountId: account.id,
                name: account.name,
                provider: account.provider,
                status: account.status,
                capacityBytes: Number(account.capacity_bytes),
                usedBytes: Number(account.committed_bytes || 0),
                reservedBytes: Number(account.reserved_bytes || 0),
                availableBytes: Math.max(
                    0,
                    Number(account.capacity_bytes) - Number(account.committed_bytes || 0) - Number(account.reserved_bytes || 0)
                ),
                inventoryBytes: Number(account.inventory_bytes || 0),
                inventoryObjects: Number(account.inventory_objects || 0)
            }];
        },
        async getAsset(publicId) {
            return assets.get(publicId) || null;
        },
        async insertAsset(asset) {
            assets.set(asset.publicId, { ...asset });
            return assets.get(asset.publicId);
        },
        async deleteAsset(publicId) {
            const had = assets.has(publicId);
            assets.delete(publicId);
            return had;
        },
        async addCommitted(accountId, bytes) {
            if (account.id === accountId) {
                account.committed_bytes = Math.max(0, Number(account.committed_bytes || 0) + Number(bytes) || 0);
                account.updated_at = new Date().toISOString();
            }
        }
    };
}

function makeAssetProvider() {
    const objects = new Map();
    return {
        putObject: async (accountId, { key, body, contentType }) => {
            objects.set(key, { body, contentType, accountId });
        },
        deleteObject: async () => {},
        getObject: (key) => objects.get(key)
    };
}

const env = {
    DATABASE_AUTH_SECRET: "test-master-secret-at-least-16-chars",
    DATABASE_URL: "d1:DB",
    PUBLIC_BASE_URL: "https://worker.test",
    TIGRIS_BUCKET: "prisma-mods",
    FOUNDER_USERNAME: "founder",
    FOUNDER_PASSWORD_HASH: await hashPassword("secret-pass")
};

const founder = { id: "founder", username: "founder", role: "Founder" };
const token = await signToken(env, founder, 3600);
const authHeaders = { Authorization: `Bearer ${token}` };

console.log("\nassets contract");

await record("POST /api/assets sube imagen válida y devuelve 201 con URL permanente", async () => {
    const repo = makeAssetRepo();
    const provider = makeAssetProvider();
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    const response = await handleAssets(
        request("/api/assets", "POST", png, { "content-type": "image/png" }),
        env,
        repo,
        provider,
        "/api/assets",
        founder
    );
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.ok(body.publicId);
    assert.equal(body.url, `https://worker.test/assets/${body.publicId}`);
    assert.equal(body.contentType, "image/png");
    assert.equal(body.sizeBytes, png.length);
    const asset = await repo.getAsset(body.publicId);
    assert.ok(asset);
    assert.equal(asset.ownerId, founder.id);
    assert.equal(asset.contentType, "image/png");
    assert.equal(asset.sizeBytes, png.length);
    assert.equal(accountCommitted(repo), png.length);
});

await record("POST /api/assets con formato inválido devuelve 400", async () => {
    const repo = makeAssetRepo();
    const provider = makeAssetProvider();
    let error = null;
    try {
        await handleAssets(
            request("/api/assets", "POST", new TextEncoder().encode("no es imagen"), { "content-type": "text/plain" }),
            env,
            repo,
            provider,
            "/api/assets",
            founder
        );
    } catch (caught) {
        error = caught;
    }
    assert.equal(error.status, 400);
    assert.equal(await repo.getAsset("cualquier cosa"), null);
    assert.equal(repo.state.assets.size, 0);
});

await record("POST /api/assets sin sesión devuelve 401", async () => {
    const repo = makeAssetRepo();
    const provider = makeAssetProvider();
    let error = null;
    try {
        await handleAssets(
            request("/api/assets", "POST", new Uint8Array([1]), { "content-type": "image/png" }),
            env,
            repo,
            provider,
            "/api/assets",
            null
        );
    } catch (caught) {
        error = caught;
    }
    assert.equal(error.status, 401);
});

await record("POST /api/assets imagen vacía devuelve 400", async () => {
    const repo = makeAssetRepo();
    const provider = makeAssetProvider();
    let error = null;
    try {
        await handleAssets(
            request("/api/assets", "POST", new Uint8Array(0), { "content-type": "image/png" }),
            env,
            repo,
            provider,
            "/api/assets",
            founder
        );
    } catch (caught) {
        error = caught;
    }
    assert.equal(error.status, 400);
});

function accountCommitted(repo) {
    return Number(repo.state.accounts[0].committed_bytes || 0);
}

if (failures > 0) {
    console.error(`\n${failures} assets checks failed`);
    process.exit(1);
}

console.log("\nassets checks passed");
