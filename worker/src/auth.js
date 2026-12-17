import { AUTH_ROLES, FEATURE_ROLE_COMBO_ENABLED, SESSION_TTL_SECONDS } from "../config.js";
import { signToken, verifyPassword, verifyToken } from "./crypto.js";
import { badRequest, forbidden, unauthorized } from "./errors.js";
import { bearerToken, json, rateLimit, readJson } from "./http.js";

function normalizeRole(role) {
    const text = String(role || "member").toLowerCase();
    if (text === "founder") return "Founder";
    if (text === "developer") return "developer";
    if (text === "tester") return "tester";
    if (text === "activated") return "activated";
    return "member";
}

function resolveSelectedRole(value) {
    const text = String(value || "").trim();
    return AUTH_ROLES.find((role) => role.toLowerCase() === text.toLowerCase()) || null;
}

function publicUser(user) {
    return {
        id: String(user.id),
        username: String(user.username),
        role: normalizeRole(user.role),
        active: true
    };
}

export async function authenticate(env, repository, username, password) {
    const user = await repository.getUserByUsername(username);
    if (user && Number(user.active) === 1 && await verifyPassword(password, user.password_hash)) {
        return publicUser(user);
    }
    const founderUsername = String(env.FOUNDER_USERNAME || "");
    const founderHash = String(env.FOUNDER_PASSWORD_HASH || "");
    if (founderUsername && founderHash && username === founderUsername) {
        if (await verifyPassword(password, founderHash)) {
            return { id: "founder", username: founderUsername, role: "Founder", active: true };
        }
    }
    throw unauthorized("Usuario o contraseña incorrectos.");
}

export async function verifyUserPassword(env, repository, user, password) {
    if (!password) throw badRequest("Se requiere confirmación de contraseña.");
    if (String(user.id) === "founder") {
        return verifyPassword(password, String(env.FOUNDER_PASSWORD_HASH || ""));
    }
    const stored = await repository.getUserById(user.id);
    if (!stored || Number(stored.active) !== 1) return false;
    return verifyPassword(password, stored.password_hash);
}

export async function requireUser(request, env, repository) {
    const token = bearerToken(request);
    if (!token) throw unauthorized();
    const payload = await verifyToken(env, token);
    if (!payload) throw unauthorized("La sesión no es válida o expiró.");
    return {
        id: String(payload.sub),
        username: String(payload.username || ""),
        role: normalizeRole(payload.role),
        active: true
    };
}

export function requireFounder(user) {
    if (normalizeRole(user.role) !== "Founder") throw forbidden();
}

export function requireRole(user, roles) {
    const role = normalizeRole(user?.role);
    const allowed = Array.isArray(roles) ? roles.map(normalizeRole) : [];
    if (!allowed.includes(role)) throw forbidden();
}

export async function handleAuth(request, env, repository, pathname) {
    if (FEATURE_ROLE_COMBO_ENABLED && pathname === "/api/auth/select-role" && request.method === "POST") {
        // Sólo un Fundador autenticado puede pedir un token con otro rol.
        const founderToken = bearerToken(request);
        const founderPayload = founderToken ? await verifyToken(env, founderToken) : null;
        if (!founderPayload || normalizeRole(founderPayload.role) !== "Founder") {
            throw forbidden();
        }
        rateLimit(request, "auth");
        const body = await readJson(request);
        const selected = resolveSelectedRole(body.role);
        if (!selected) throw badRequest("Rol no válido.");
        const user = {
            id: `role-${selected.toLowerCase()}`,
            username: `role-${selected.toLowerCase()}`,
            role: selected,
            active: true
        };
        const token = await signToken(env, user, SESSION_TTL_SECONDS);
        return json(request, env, { token, user }, 200);
    }

    if (pathname !== "/api/auth/login" || request.method !== "POST") return null;
    rateLimit(request, "auth");
    const body = await readJson(request);
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    if (!username || !password) throw badRequest("Se requieren usuario y contraseña.");
    const user = await authenticate(env, repository, username, password);
    const token = await signToken(env, user, SESSION_TTL_SECONDS);
    return json(request, env, { token, user }, 200);
}
