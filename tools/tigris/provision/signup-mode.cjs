// Resolución del modo de alta. Vive aquí para que el agente y las herramientas
// de preflight lean exactamente la misma regla:
//   1. PROVISION_SIGNUP_MODE ("api" | "browser") manda si está definida.
//   2. Si no, el archivo junto a los secretos: {"signupMode":"api"}.
//   3. Si no, "browser" (vía histórica con Turnstile).
// El Dashboard arranca el agente por PowerShell y no inyecta entorno: el
// archivo es la palanca de operación.
"use strict";

const fs = require("node:fs");

const DEFAULT_MODE_PATH = "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-signup-mode.json";

function modePath(env = process.env) {
    return env.PROVISION_SIGNUP_MODE_PATH || DEFAULT_MODE_PATH;
}

function normalizeMode(value) {
    const raw = String(value || "").trim().toLowerCase();
    return raw === "api" || raw === "browser" ? raw : "";
}

function resolveSignupMode(env = process.env, readFile = fs.readFileSync) {
    const fromEnv = normalizeMode(env.PROVISION_SIGNUP_MODE);
    if (fromEnv) return { mode: fromEnv, source: "env", path: modePath(env), error: "" };
    const file = modePath(env);
    let error = "";
    try {
        const raw = readFile(file, "utf8").replace(/^\uFEFF/, "");
        const parsed = JSON.parse(raw);
        const fromFile = normalizeMode(parsed?.signupMode || parsed?.mode);
        if (fromFile) return { mode: fromFile, source: "file", path: file, error: "" };
        error = "archivo sin signupMode válido (api|browser)";
    } catch (cause) {
        // Ausente es normal: significa "browser". Un JSON roto se reporta para
        // que el operador no crea que cambió de vía sin efecto.
        if (cause?.code !== "ENOENT") error = String(cause?.message || cause).slice(0, 120);
    }
    return { mode: "browser", source: "default", path: file, error };
}

// El mismo archivo lleva la selección de buzón porque el Dashboard arranca por
// PowerShell sin inyectar entorno. Mismo motivo que signupMode.
function readProvisionConfig(env = process.env, readFile = fs.readFileSync) {
    try {
        const raw = readFile(modePath(env), "utf8").replace(/^\uFEFF/, "");
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function mailProvidersFromConfig(env = process.env, readFile = fs.readFileSync) {
    const config = readProvisionConfig(env, readFile);
    const list = config.mailProviders ?? config.provisionMailProviders;
    if (!Array.isArray(list)) return [];
    return list
        .map((entry) => String(entry || "").trim().toLowerCase())
        .filter(Boolean);
}

module.exports = {
    DEFAULT_MODE_PATH,
    modePath,
    normalizeMode,
    resolveSignupMode,
    readProvisionConfig,
    mailProvidersFromConfig
};
