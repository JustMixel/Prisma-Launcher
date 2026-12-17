import { badRequest, notFound } from "./errors.js";
import { corsHeaders, json, rateLimit } from "./http.js";

const PUBLIC_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DOWNLOAD_PATH = /^\/mods\/([^/]+)\/download$/;
const VERIFY_PATH = /^\/api\/mods\/([^/]+)\/verify$/;
const RANGE = /^bytes=(\d*)-(\d*)$/;
const MAX_RANGE_SPAN_BYTES = 64 * 1024 * 1024;

async function findAvailableMod(repository, publicId) {
    if (!PUBLIC_ID.test(publicId)) throw notFound("El mod no existe.");
    const mod = await repository.getModByPublicId(publicId);
    if (!mod) throw notFound("El mod no existe o no está disponible.");
    return mod;
}

function parseRange(header, total) {
    const match = RANGE.exec(String(header || "").trim().toLowerCase());
    if (!match || (!match[1] && !match[2])) {
        throw badRequest("El rango de descarga no es válido.");
    }
    let start;
    let end;
    if (match[1] && match[2]) {
        start = Number(match[1]);
        end = total > 0 ? Math.min(Number(match[2]), total - 1) : Number(match[2]);
    } else if (match[1]) {
        start = Number(match[1]);
        end = total > 0 ? total - 1 : undefined;
    } else {
        const suffix = Number(match[2]);
        if (!Number.isSafeInteger(suffix) || suffix <= 0) {
            throw badRequest("El rango de descarga no es válido.");
        }
        if (total > 0) {
            start = Math.max(0, total - suffix);
            end = total - 1;
        } else {
            start = 0;
            end = suffix;
        }
    }
    if (!Number.isSafeInteger(start) || start < 0) {
        throw badRequest("El rango de descarga no es válido.");
    }
    if (end !== undefined && (!Number.isSafeInteger(end) || end < start)) {
        throw badRequest("El rango de descarga no es válido.");
    }
    if (total > 0 && start >= total) {
        throw badRequest("El rango de descarga está fuera del archivo.");
    }
    if (end !== undefined && end - start + 1 > MAX_RANGE_SPAN_BYTES) {
        throw badRequest("El rango de descarga es demasiado grande.");
    }
    return { start, end };
}

function proxyRange(header, total = 0) {
    if (!header) return null;
    const parsed = parseRange(header, total);
    return parsed.end === undefined
        ? `bytes=${parsed.start}-`
        : `bytes=${parsed.start}-${parsed.end}`;
}

function disposition(fileName) {
    const clean = String(fileName || "mod")
        .replace(/[^A-Za-z0-9._-]+/g, "_")
        .slice(0, 120) || "mod";
    return `attachment; filename="${clean}"; filename*=UTF-8''${encodeURIComponent(fileName || "mod")}`;
}

function shardView(shard) {
    return {
        storage_account_id: shard.storage_account_id,
        object_key: shard.object_key,
        file_name: shard.file_name,
        content_type: shard.content_type,
        bucket: shard.bucket
    };
}

async function distributedOffsets(repository, mod) {
    const shards = await repository.listDistributedShards(mod.id);
    if (shards.length === 0) throw notFound("El objeto distribuido está incompleto.");
    const total = Number(mod.size_bytes);
    if (!Number.isSafeInteger(total) || total <= 0) {
        throw notFound("El objeto distribuido no tiene un tamaño válido.");
    }
    const offsets = [];
    let offset = 0;
    for (const shard of shards) {
        const size = Number(shard.size_bytes);
        if (!Number.isSafeInteger(size) || size <= 0) {
            throw notFound("El objeto distribuido tiene un fragmento inválido.");
        }
        offsets.push(offset);
        offset += size;
    }
    if (offset !== total) throw notFound("El objeto distribuido no coincide con su tamaño declarado.");
    return { shards, offsets, total };
}

async function* concatShardStreams(provider, shards, offsets, start, end) {
    for (let index = 0; index < shards.length; index += 1) {
        const shardStart = offsets[index];
        const shardEnd = shardStart + Number(shards[index].size_bytes) - 1;
        const from = Math.max(shardStart, start);
        const to = Math.min(shardEnd, end);
        if (from > to) continue;
        const result = await provider.openDownload(shardView(shards[index]), {
            range: `bytes=${from - shardStart}-${to - shardStart}`
        });
        if (!result?.body) continue;
        for await (const chunk of result.body) yield chunk;
    }
}

async function handleDistributedDownload(request, env, repository, provider, mod, pathname) {
    const header = request.headers.get("Range");
    const { shards, offsets, total } = await distributedOffsets(repository, mod);
    const parsed = header ? parseRange(header, total) : null;
    const start = parsed ? parsed.start : 0;
    const end = parsed ? (parsed.end ?? total - 1) : total - 1;
    const span = end - start + 1;
    const headers = {
        "Content-Type": mod.content_type || "application/octet-stream",
        "Content-Disposition": disposition(mod.file_name),
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Length": String(span),
        ...corsHeaders(env, request)
    };
    if (parsed) headers["Content-Range"] = `bytes ${start}-${end}/${total}`;
    return new Response(concatShardStreams(provider, shards, offsets, start, end), {
        status: parsed ? 206 : 200,
        headers
    });
}

export async function handleDownload(request, env, repository, provider, pathname) {
    const verify = VERIFY_PATH.exec(pathname);
    if (verify && request.method === "GET") {
        rateLimit(request, "verify");
        const mod = await findAvailableMod(repository, verify[1]);
        if (mod.distributed) {
            const { shards } = await distributedOffsets(repository, mod);
            const results = [];
            for (const shard of shards) {
                results.push(await provider.verifyDownload(shardView(shard)));
            }
            const available = results.every((result) => result.ok && result.bytesRead === 1);
            return json(request, env, {
                available,
                status: available ? 200 : 503,
                bytesRead: results.reduce((sum, result) => sum + Number(result.bytesRead || 0), 0),
                shardCount: shards.length,
                shards: results.map((result) => ({ ok: Boolean(result.ok), status: Number(result.status || 0) }))
            });
        }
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
    if (mod.distributed) {
        return handleDistributedDownload(request, env, repository, provider, mod, pathname);
    }
    const range = proxyRange(request.headers.get("Range"));
    const result = await provider.openDownload(mod, { range });
    const headers = {
        "Content-Type": result.contentType,
        "Content-Disposition": result.contentDisposition,
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        ...corsHeaders(env, request)
    };
    if (Number(result.contentLength) > 0) headers["Content-Length"] = String(result.contentLength);
    if (result.contentRange) headers["Content-Range"] = result.contentRange;
    if (result.etag) headers.ETag = result.etag;
    return new Response(result.body, { status: Number(result.status) || 200, headers });
}
