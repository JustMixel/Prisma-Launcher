// Alta directa contra /dbconnections/signup de Auth0.
// Contrato verificado contra el tenant real el 30 Nov 2026:
//   200 -> { _id, email, email_verified }
//   400 -> { code: "user_exists" | "invalid_signup" | ... }
//   403 -> { code: "signup_disabled" }
//   404 -> { code: "connection not found" }
// El client_id es público: viaja en el bundle de console.storage.dev.
"use strict";

const AUTH0_BASE = String(process.env.TIGRIS_AUTH0_DOMAIN || "https://auth.storage.tigrisdata.io")
    .trim().replace(/\/+$/, "");
const AUTH0_CLIENT_ID = String(process.env.TIGRIS_AUTH0_CLIENT_ID || "9sFL7urUZ84s0517YVAWQhkb0mAK2KuW").trim();
const AUTH0_CONNECTION = String(process.env.TIGRIS_AUTH0_CONNECTION || "Username-Password-Authentication").trim();

function timeoutSignal(timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
    return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

function short(value, limit = 200) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
}

const CONSOLE_ORIGIN = "https://console.storage.dev";
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Nunca devuelve la dirección ni la contraseña: sólo el resultado clasificable.
async function signupViaApi({
    email,
    password,
    connection = AUTH0_CONNECTION,
    clientId = AUTH0_CLIENT_ID,
    baseUrl = AUTH0_BASE,
    timeoutMs = 45000,
    fetchImpl = globalThis.fetch
} = {}) {
    if (!email || !password) throw new Error("api-signup: falta email o password");
    const timer = timeoutSignal(timeoutMs);
    try {
        const response = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/dbconnections/signup`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                accept: "application/json",
                "user-agent": BROWSER_UA,
                // Mismo origen que el auth0.js de la consola. Auth0 lo ignora en
                // peticiones sin preflight, pero un cliente sin origen es ruido.
                origin: CONSOLE_ORIGIN,
                referer: `${CONSOLE_ORIGIN}/`
            },
            body: JSON.stringify({ client_id: clientId, email, password, connection }),
            signal: timer.signal
        });
        const text = await response.text().catch(() => "");
        let payload = null;
        try {
            payload = text ? JSON.parse(text) : null;
        } catch {
            payload = null;
        }
        const code = short(payload?.code || payload?.error || payload?.name || "", 80);
        const description = short(payload?.description || payload?.error_description || payload?.message || "", 200);
        const created = response.status >= 200 && response.status < 300 &&
            !code && Boolean(payload?._id || payload?.email || payload?.email_verified === false);
        return {
            ok: created,
            status: response.status,
            code,
            description,
            userIdPresent: Boolean(payload?._id),
            emailVerified: payload?.email_verified === true
        };
    } catch (error) {
        const aborted = error?.name === "AbortError";
        return {
            ok: false,
            status: 0,
            code: aborted ? "timeout" : "network",
            description: short(error?.message || error),
            userIdPresent: false,
            emailVerified: false
        };
    } finally {
        timer.clear();
    }
}

function signupFailureKind(result) {
    // Un resultado ausente no es un alta: sólo lo es un 2xx con cuerpo de
    // usuario. Clasificarlo como "created" haría esperar un correo que nunca
    // existe y gastaría el buzón.
    if (!result) return "network";
    if (result.ok) return "created";
    const text = `${result.code || ""} ${result.description || ""}`;
    if (/user_exists|already exists|already registered/i.test(text)) return "exists";
    if (/signup_disabled|signups? (?:are )?disabled|not allowed to sign up/i.test(text)) return "disabled";
    if (result.status === 429 || /too many|rate.?limit/i.test(text)) return "rate_limited";
    if (/connection not found/i.test(text)) return "connection";
    if (result.status === 0) return result.code === "timeout" ? "timeout" : "network";
    return "rejected";
}

// El enlace del correo de Auth0 verifica sin necesidad de navegador.
// Devuelve sólo estado y host final; nunca el ticket.
async function verifyEmailLink(link, { timeoutMs = 45000, fetchImpl = globalThis.fetch } = {}) {
    let target;
    try {
        target = new URL(String(link || ""));
    } catch {
        return { ok: false, status: 0, host: "", reason: "invalid_link" };
    }
    if (target.host !== "auth.storage.tigrisdata.io" || target.pathname !== "/u/email-verification") {
        return { ok: false, status: 0, host: target.host, reason: "unexpected_link" };
    }
    const timer = timeoutSignal(timeoutMs);
    try {
        const response = await fetchImpl(target.href, {
            method: "GET",
            redirect: "follow",
            headers: {
                accept: "text/html,application/xhtml+xml",
                "user-agent": BROWSER_UA
            },
            signal: timer.signal
        });
        let host = "";
        try { host = new URL(response.url).host; } catch {}
        return { ok: response.status >= 200 && response.status < 400, status: response.status, host, reason: "" };
    } catch (error) {
        return {
            ok: false,
            status: 0,
            host: "",
            reason: error?.name === "AbortError" ? "timeout" : short(error?.message || error, 120)
        };
    } finally {
        timer.clear();
    }
}

module.exports = {
    AUTH0_BASE,
    AUTH0_CLIENT_ID,
    AUTH0_CONNECTION,
    signupViaApi,
    signupFailureKind,
    verifyEmailLink
};
