import { notFound } from "./errors.js";
import { json, rateLimit, redirect } from "./http.js";

const PUBLIC_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DOWNLOAD_PATH = /^\/mods\/([^/]+)\/download$/;
const VERIFY_PATH = /^\/api\/mods\/([^/]+)\/verify$/;

async function findAvailableMod(repository, publicId) {
    if (!PUBLIC_ID.test(publicId)) throw notFound("El mod no existe.");
    const mod = await repository.getModByPublicId(publicId);
    if (!mod) throw notFound("El mod no existe o no está disponible.");
    return mod;
}

export async function handleDownload(request, env, repository, provider, pathname) {
    const verify = VERIFY_PATH.exec(pathname);
    if (verify && request.method === "GET") {
        rateLimit(request, "verify");
        const mod = await findAvailableMod(repository, verify[1]);
        const result = await provider.verifyDownload(mod);
        return json(request, env, {
            available: Boolean(result.ok),
            status: Number(result.status || 0),
            bytesRead: Number(result.bytesRead || 0)
        });
    }

    const match = DOWNLOAD_PATH.exec(pathname);
    if (!match || request.method !== "GET") return null;
    rateLimit(request, "download");

    const mod = await findAvailableMod(repository, match[1]);
    const signedUrl = await provider.presignDownload(mod);
    return redirect(request, env, signedUrl);
}
