import { PROVISION_ROLES } from "./config.js";
import { handleAdmin } from "./src/admin.js";
import { handleAssets } from "./src/assets.js";
import { handleAuth, requireFounder, requireRole, requireUser } from "./src/auth.js";
import { HttpError } from "./src/errors.js";
import { handleDistributed } from "./src/distributed.js";
import { handleDownload } from "./src/downloads.js";
import { corsHeaders, json } from "./src/http.js";
import { TigrisStorageProvider } from "./src/provider.js";
import { handleProvision } from "./src/provision.js";
import { Repository } from "./src/repository.js";
import { handleUploads } from "./src/uploads.js";

function databaseBinding(env) {
    const configured = String(env.DATABASE_URL || "");
    const match = /^d1:([A-Za-z_][A-Za-z0-9_]*)$/.exec(configured);
    const binding = match ? match[1] : "DB";
    const database = env[binding] || env.DB;
    if (!database) throw new HttpError(500, "CONFIG", "Falta el binding D1 de la base de datos.");
    return database;
}

export default {
    async fetch(request, env) {
        try {
            const url = new URL(request.url);
            const pathname = url.pathname;

            if (request.method === "OPTIONS") {
                return new Response(null, { status: 204, headers: corsHeaders(env, request) });
            }

            if (pathname === "/health" && request.method === "GET") {
                return json(request, env, { ok: true, service: "prisma-storage" });
            }

            const repository = new Repository(databaseBinding(env));
            const provider = new TigrisStorageProvider(env, repository);

            const authResponse = await handleAuth(request, env, repository, pathname);
            if (authResponse) return authResponse;

            if (pathname === "/api/auth/me" && request.method === "GET") {
                const user = await requireUser(request, env, repository);
                return json(request, env, { user });
            }

            const downloadResponse = await handleDownload(request, env, repository, provider, pathname);
            if (downloadResponse) return downloadResponse;

            // Visuales públicos (avatares, banners): GET sin sesión.
            if (pathname.startsWith("/assets/")) {
                const assetResponse = await handleAssets(request, env, repository, provider, pathname, null);
                if (assetResponse) return assetResponse;
            }

            if (pathname === "/api/storage/capacity" && request.method === "GET") {
                const user = await requireUser(request, env, repository);
                const accounts = await repository.capacitySnapshot();
                const totals = accounts.reduce((accumulator, account) => {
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
                return json(request, env, { totals, accountCount: accounts.length, actor: user.role });
            }

            if (pathname === "/api/uploads" || pathname.startsWith("/api/uploads/")) {
                const user = await requireUser(request, env, repository);
                const distributedResponse = await handleDistributed(
                    request,
                    env,
                    repository,
                    provider,
                    pathname,
                    user
                );
                if (distributedResponse) return distributedResponse;
                const uploadResponse = await handleUploads(request, env, repository, provider, pathname, user);
                if (uploadResponse) return uploadResponse;
            }

            if (pathname === "/api/assets" || pathname.startsWith("/api/assets/")) {
                const user = await requireUser(request, env, repository);
                const assetResponse = await handleAssets(request, env, repository, provider, pathname, user);
                if (assetResponse) return assetResponse;
            }

            if (pathname.startsWith("/api/admin/provision/")) {
                const user = await requireUser(request, env, repository);
                requireRole(user, PROVISION_ROLES);
                const provisionResponse = await handleProvision(
                    request,
                    env,
                    repository,
                    provider,
                    pathname,
                    user
                );
                if (provisionResponse) return provisionResponse;
            }

            if (pathname.startsWith("/api/admin/")) {
                const user = await requireUser(request, env, repository);
                requireFounder(user);
                const adminResponse = await handleAdmin(request, env, repository, provider, pathname, user);
                if (adminResponse) return adminResponse;
            }

            return json(request, env, { error: "NOT_FOUND", message: "Ruta no encontrada." }, 404);
        } catch (error) {
            const known = error instanceof HttpError;
            const status = known ? error.status : 500;
            const body = {
                error: known ? error.code : "INTERNAL_ERROR",
                message: known ? error.message : "Error interno del Worker."
            };
            if (known && error.details) body.details = error.details;
            return json(request, env, body, status);
        }
    }
};
