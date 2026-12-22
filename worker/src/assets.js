// Visuales públicos del launcher (avatares, banners, covers): se guardan una
// sola vez en el pool y se sirven por URL permanente desde el Worker. La BD de
// cada reino guarda sólo la URL, nunca el base64.
import { MAX_ASSET_BYTES } from "../config.js";
import { badRequest, conflict, forbidden, notFound, unauthorized } from "./errors.js";
import { corsHeaders, json, noContent, rateLimit } from "./http.js";
import { uuid } from "./ids.js";

const CONTENT_TYPES = new Map([
    ["image/png", "png"],
    ["image/jpeg", "jpg"],
    ["image/webp", "webp"],
    ["image/gif", "gif"]
]);

function assetUrl(request, env, publicId) {
    const configured = String(env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
    const base = configured || new URL(request.url).origin;
    return `${base}/assets/${publicId}`;
}

// GET /assets/:publicId es público a propósito: la imagen de perfil la ven
// todos los usuarios del reino. El resto exige sesión.
export async function handleAssets(request, env, repository, provider, pathname, user) {
    const publicMatch = /^\/assets\/([A-Za-z0-9-]+)$/.exec(pathname);
    if (publicMatch && request.method === "GET") {
        const asset = await repository.getAsset(publicMatch[1]);
        if (!asset) throw notFound("El recurso no existe.");
        const opened = await provider.openDownload({
            storage_account_id: asset.storage_account_id,
            object_key: asset.object_key,
            content_type: asset.content_type,
            file_name: `asset.${CONTENT_TYPES.get(asset.content_type) || "bin"}`
        });
        const headers = {
            "Content-Type": asset.content_type,
            "Content-Length": String(asset.size_bytes),
            // Inmutable: el id es único y nunca cambia de contenido.
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
            ...corsHeaders(env, request)
        };
        return new Response(opened.body, { status: 200, headers });
    }

    if (pathname === "/api/assets" && request.method === "POST") {
        rateLimit(request, "assets", 60);
        if (!user) throw unauthorized();
        const contentType = String(request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (!CONTENT_TYPES.has(contentType)) {
            throw badRequest("Formato no admitido: usá PNG, JPG, WEBP o GIF.");
        }
        const body = await request.arrayBuffer();
        if (body.byteLength === 0) throw badRequest("La imagen está vacía.");
        if (body.byteLength > MAX_ASSET_BYTES) {
            throw conflict(`La imagen supera el máximo de ${Math.round(MAX_ASSET_BYTES / 1_000_000)} MB.`);
        }
        const accounts = (await repository.capacitySnapshot())
            .filter((account) => account.status === "active")
            .sort((left, right) => right.availableBytes - left.availableBytes);
        if (accounts.length === 0) throw conflict("No hay capacidad disponible.");
        const account = accounts[0];
        const publicId = uuid();
        const objectKey = `assets/${publicId}.${CONTENT_TYPES.get(contentType)}`;
        await provider.putObject(account.accountId, { key: objectKey, body, contentType });
        try {
            await repository.insertAsset({
                id: uuid(),
                publicId,
                ownerId: String(user.id),
                contentType,
                sizeBytes: body.byteLength,
                accountId: account.accountId,
                objectKey,
                createdAt: new Date().toISOString()
            });
        } catch (error) {
            // Si la fila no entra, el objeto tampoco debe quedar huérfano.
            await provider.deleteObject(account.accountId, objectKey).catch(() => {});
            throw error;
        }
        await repository.addCommitted(account.accountId, body.byteLength);
        return json(request, env, {
            publicId,
            url: assetUrl(request, env, publicId),
            contentType,
            sizeBytes: body.byteLength
        }, 201);
    }

    const ownMatch = /^\/api\/assets\/([A-Za-z0-9-]+)$/.exec(pathname);
    if (ownMatch && request.method === "DELETE") {
        rateLimit(request, "assets", 60);
        if (!user) throw unauthorized();
        const asset = await repository.getAsset(ownMatch[1]);
        if (!asset) throw notFound("El recurso no existe.");
        if (String(asset.owner_id) !== String(user.id) && String(user.role) !== "Founder") {
            throw forbidden();
        }
        await provider.deleteObject(asset.storage_account_id, asset.object_key).catch(() => {});
        await repository.deleteAsset(asset.public_id);
        await repository.addCommitted(asset.storage_account_id, -Number(asset.size_bytes || 0));
        return noContent(request, env);
    }

    return null;
}
