import { allowedOrigins, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS } from "../config.js";
import { tooMany } from "./errors.js";
import { readJson as readRequestBody } from "./validation.js";

const buckets = new Map();

export function corsHeaders(env, request) {
    const origin = String(request.headers.get("Origin") || "");
    const allowed = allowedOrigins(env);
    if (!origin || !allowed.includes(origin)) return {};
    return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "authorization,content-type,x-prisma-confirm",
        "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin"
    };
}

export function json(request, env, data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            ...corsHeaders(env, request)
        }
    });
}

export function redirect(request, env, location) {
    return new Response(null, {
        status: 302,
        headers: {
            Location: location,
            "Cache-Control": "no-store",
            ...corsHeaders(env, request)
        }
    });
}

export function noContent(request, env) {
    return new Response(null, {
        status: 204,
        headers: corsHeaders(env, request)
    });
}

export async function readJson(request) {
    return readRequestBody(request);
}

export function clientIp(request) {
    return String(
        request.headers.get("cf-connecting-ip") ||
        request.headers.get("x-forwarded-for") ||
        "unknown"
    ).split(",")[0].trim();
}

export function rateLimit(request, scope, max = RATE_LIMIT_MAX) {
    const now = Date.now();
    const key = `${scope}:${clientIp(request)}`;
    const current = buckets.get(key) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    if (now >= current.resetAt) {
        current.count = 0;
        current.resetAt = now + RATE_LIMIT_WINDOW_MS;
    }
    current.count += 1;
    buckets.set(key, current);
    if (current.count > max) throw tooMany();
    if (buckets.size > 10000) {
        for (const [entry, value] of buckets) {
            if (now >= value.resetAt) buckets.delete(entry);
        }
    }
}

export function bearerToken(request) {
    const header = String(request.headers.get("Authorization") || "");
    const match = /^Bearer\s+(.+)$/i.exec(header);
    return match ? match[1].trim() : null;
}
