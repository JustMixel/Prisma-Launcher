import { DEFAULT_ACCOUNT_CAPACITY_BYTES, AUTHENTICATED_RATE_LIMIT_MAX } from "../config.js";
import { verifyUserPassword } from "./auth.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { badRequest, conflict, notFound } from "./errors.js";
import { json, noContent, rateLimit, readJson } from "./http.js";
import { uuid } from "./ids.js";
import { validateAccountInput } from "./validation.js";

const ACCOUNT_PATH = /^\/api\/admin\/storage-accounts(?:\/([^/]+))?(?:\/(credentials|credentials\/reveal|credentials\/rotate|credentials\/revoke|inventory|inventory\/refresh))?$/;
const MOD_PATH = /^\/api\/admin\/mods\/([^/]+)$/;

function audit(repository, user, action, targetType, targetId, metadata = {}) {
    return repository.insertAudit({
        id: uuid(),
        actorId: String(user.id),
        action,
        targetType,
        targetId: targetId || null,
        metadata,
        createdAt: new Date().toISOString()
    });
}

function publicAccount(account, credential) {
    const capacityBytes = Number(account.capacity_bytes);
    const usedBytes = Math.max(
        Number(account.committed_bytes || 0),
        Number(account.inventory_bytes || 0)
    );
    const reservedBytes = Number(account.reserved_bytes || 0);
    return {
        id: account.id,
        name: account.name,
        provider: account.provider,
        email: account.email,
        bucket: account.bucket,
        capacityBytes,
        usedBytes,
        reservedBytes,
        availableBytes: Math.max(0, capacityBytes - usedBytes - reservedBytes),
        status: account.status,
        notes: account.notes || "",
        createdAt: account.created_at,
        updatedAt: account.updated_at,
        inventory: {
            bytes: Number(account.inventory_bytes || 0),
            objects: Number(account.inventory_objects || 0),
            updatedAt: account.inventory_at || null
        },
        credentials: credential ? {
            accessKeyId: credential.access_key_id,
            secretAccessKey: "••••••••",
            status: credential.status,
            createdAt: credential.created_at,
            rotatedAt: credential.rotated_at
        } : null
    };
}

function credentialInput(body) {
    const accessKeyId = String(body?.accessKeyId || "").trim();
    const secretAccessKey = String(body?.secretAccessKey || "").trim();
    if (!accessKeyId.startsWith("tid_") || !secretAccessKey.startsWith("tsec_")) {
        throw badRequest("Las credenciales de Tigris deben empezar con tid_ y tsec_.");
    }
    return { accessKeyId, secretAccessKey };
}

async function getAccountOrThrow(repository, accountId) {
    const account = await repository.getAccount(accountId);
    if (!account) throw notFound("La cuenta de almacenamiento no existe.");
    return account;
}

export async function handleAdmin(request, env, repository, provider, pathname, user) {
    if (!pathname.startsWith("/api/admin/")) return null;
    rateLimit(request, "admin", AUTHENTICATED_RATE_LIMIT_MAX);

    // Borrado definitivo de un paquete publicado (§): elimina el objeto de
    // Tigris y libera la capacidad. El launcher sólo lo pide cuando ningún
    // otro mod referencia el mismo enlace (los objetos se deduplican).
    const modMatch = pathname.match(MOD_PATH);
    if (modMatch) {
        if (request.method !== "DELETE") {
            throw badRequest("Método no soportado para el mod.");
        }
        const publicId = decodeURIComponent(modMatch[1]);
        const mod = await repository.getModByPublicId(publicId);
        if (!mod) throw notFound("El mod no existe en el almacenamiento.");
        if (mod.distributed) throw conflict("Los objetos distribuidos no se borran desde acá.");
        await provider.deleteObject(mod.storage_account_id, mod.object_key);
        await repository.markModDeleted(publicId);
        await audit(repository, user, "mod.deleted", "mod", publicId, {
            sizeBytes: Number(mod.size_bytes || 0)
        });
        return noContent(request, env);
    }

    if (pathname === "/api/admin/storage/capacity" && request.method === "GET") {
        const snapshot = await repository.capacitySnapshot();
        const totals = snapshot.reduce((accumulator, account) => {
            accumulator.capacityBytes += account.capacityBytes;
            accumulator.usedBytes += account.usedBytes;
            accumulator.reservedBytes += account.reservedBytes;
            accumulator.availableBytes += account.availableBytes;
            accumulator.inventoryBytes += Number(account.inventoryBytes || 0);
            accumulator.inventoryObjects += Number(account.inventoryObjects || 0);
            return accumulator;
        }, {
            capacityBytes: 0,
            usedBytes: 0,
            reservedBytes: 0,
            availableBytes: 0,
            inventoryBytes: 0,
            inventoryObjects: 0
        });
        return json(request, env, { accounts: snapshot, totals });
    }

    // Safe-check del namespace global de Tigris antes de gastar un alta.
    // Usa una credencial activa del pool para firmar HeadBucket: 404 es libre,
    // 403/200 es ocupado (propio o ajeno). No expone credenciales.
    if (pathname === "/api/admin/bucket-name-status" && request.method === "GET") {
        const bucket = String(new URL(request.url).searchParams.get("bucket") || "").trim();
        if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
            throw badRequest("El nombre de bucket no es válido.");
        }
        const donors = (await repository.listAccounts())
            .filter((account) => String(account.status || "") === "active")
            .sort((left, right) =>
                String(right.created_at || "").localeCompare(String(left.created_at || "")))
            .slice(0, 5);
        let result = { status: "unknown", httpStatus: 0 };
        for (const account of donors) {
            const credential = await repository.getCredentials(account.id);
            if (!credential || credential.status !== "active") continue;
            try {
                result = await provider.headBucket(account.id, bucket);
            } catch {
                continue;
            }
            if (result.status !== "unknown") break;
        }
        return json(request, env, {
            bucket,
            status: result.status,
            httpStatus: Number(result.httpStatus || 0)
        });
    }

    if (pathname === "/api/admin/audit" && request.method === "GET") {
        const events = await repository.listAudit(200);
        return json(request, env, {
            events: events.map((event) => ({
                id: event.id,
                actorId: event.actor_id,
                action: event.action,
                targetType: event.target_type,
                targetId: event.target_id,
                metadata: (() => {
                    try { return JSON.parse(event.metadata_json || "{}"); } catch { return {}; }
                })(),
                createdAt: event.created_at
            }))
        });
    }

    const match = ACCOUNT_PATH.exec(pathname);
    if (!match) return null;
    const [, accountId, action] = match;

    if (!accountId) {
        if (request.method === "GET") {
            const accounts = await repository.listAccounts();
            const credentials = await Promise.all(
                accounts.map((account) => repository.getCredentials(account.id))
            );
            return json(request, env, {
                accounts: accounts.map((account, index) => publicAccount(account, credentials[index]))
            });
        }
        if (request.method === "POST") {
            const body = await readJson(request);
            const input = validateAccountInput(body);
            await provider.verifyCredentials(input.accessKeyId, input.secretAccessKey, input.bucket);
            const encrypted = await encryptSecret(env, input.secretAccessKey);
            const now = new Date().toISOString();
            const created = await repository.insertAccount({
                id: uuid(),
                name: input.name,
                provider: input.provider.toLowerCase(),
                email: input.email,
                bucket: input.bucket,
                bucketId: input.bucket,
                capacityBytes: input.capacityBytes || DEFAULT_ACCOUNT_CAPACITY_BYTES,
                status: "active",
                notes: input.notes || "",
                createdAt: now
            });
            try {
                await repository.upsertCredentials({
                    id: uuid(),
                    accountId: created.id,
                    accessKeyId: input.accessKeyId,
                    ciphertext: encrypted.ciphertext,
                    iv: encrypted.iv,
                    createdAt: now,
                    status: "active"
                });
            } catch (error) {
                await repository.deleteAccount(created.id);
                throw error;
            }
            await audit(repository, user, "storage-account.created", "storage-account", created.id);
            return json(
                request,
                env,
                publicAccount(created, await repository.getCredentials(created.id)),
                201
            );
        }
        return null;
    }

    const account = await getAccountOrThrow(repository, accountId);
    const credential = await repository.getCredentials(accountId);

    if (!action && request.method === "GET") {
        return json(request, env, publicAccount(account, credential));
    }

    if (!action && request.method === "PATCH") {
        const body = await readJson(request);
        const input = validateAccountInput(body, { partial: true });
        const patch = {};
        if (input.name) patch.name = input.name;
        if (input.email) patch.email = input.email;
        if (input.status) patch.status = input.status;
        if (input.notes !== undefined) patch.notes = input.notes;
        if (input.capacityBytes) patch.capacity_bytes = input.capacityBytes;
        if (input.bucket) {
            if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(input.bucket)) {
                throw badRequest("El campo bucket no es válido.");
            }
            patch.bucket = input.bucket;
        }
        const updated = await repository.updateAccount(accountId, patch);
        await audit(repository, user, "storage-account.updated", "storage-account", accountId, {
            fields: Object.keys(patch)
        });
        return json(request, env, publicAccount(updated, credential));
    }

    if (!action && request.method === "DELETE") {
        const mods = await repository.countModsForAccount(accountId);
        if (Number(account.committed_bytes || 0) > 0 || mods > 0) {
            throw conflict("La cuenta contiene archivos; desactívala en vez de eliminarla.");
        }
        await repository.deleteAccount(accountId);
        await audit(repository, user, "storage-account.deleted", "storage-account", accountId);
        return noContent(request, env);
    }

    if (action === "credentials/reveal" && request.method === "POST") {
        const body = await readJson(request);
        if (!await verifyUserPassword(env, repository, user, body.confirmPassword)) {
            throw badRequest("La confirmación de identidad no es válida.");
        }
        if (!credential || credential.status !== "active") {
            throw notFound("La cuenta no tiene credenciales activas.");
        }
        const secretAccessKey = await decryptSecret(env, credential);
        await audit(repository, user, "credentials.revealed", "storage-account", accountId);
        return json(request, env, {
            accessKeyId: credential.access_key_id,
            secretAccessKey
        });
    }

    if ((action === "credentials" || action === "credentials/rotate") &&
        ["PATCH", "POST"].includes(request.method)) {
        const body = await readJson(request);
        const input = credentialInput(body);
        await provider.verifyCredentials(input.accessKeyId, input.secretAccessKey, account.bucket);
        const encrypted = await encryptSecret(env, input.secretAccessKey);
        const now = new Date().toISOString();
        await repository.upsertCredentials({
            id: credential?.id || uuid(),
            accountId,
            accessKeyId: input.accessKeyId,
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            createdAt: credential?.created_at || now,
            rotatedAt: now,
            status: "active"
        });
        await audit(
            repository,
            user,
            action === "credentials/rotate" ? "credentials.rotated" : "credentials.updated",
            "storage-account",
            accountId
        );
        return json(request, env, publicAccount(account, await repository.getCredentials(accountId)));
    }

    if (action === "credentials/revoke" && request.method === "POST") {
        const body = await readJson(request);
        if (!await verifyUserPassword(env, repository, user, body.confirmPassword)) {
            throw badRequest("La confirmación de identidad no es válida.");
        }
        if (!credential) throw notFound("La cuenta no tiene credenciales.");
        await repository.setCredentialStatus(accountId, "revoked");
        await repository.updateAccount(accountId, { status: "disabled" });
        await audit(repository, user, "credentials.revoked", "storage-account", accountId, {
            accountStatus: "disabled"
        });
        return json(request, env, { ok: true, accountStatus: "disabled" });
    }

    if (action === "inventory" && request.method === "GET") {
        const inventory = await repository.getInventory(accountId);
        return json(request, env, inventory);
    }

    if (action === "inventory/refresh" && request.method === "POST") {
        const inventory = await provider.listObjects(accountId);
        await repository.updateInventory(accountId, inventory.bytes, inventory.objects);
        await audit(repository, user, "inventory.refreshed", "storage-account", accountId);
        return json(request, env, {
            ...inventory,
            updatedAt: new Date().toISOString()
        });
    }

    return null;
}
