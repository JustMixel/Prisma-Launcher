// Agente local del pool automático de Tigris.
// El Worker coordina jobs; este proceso hace el alta por navegador, crea el
// bucket privado y la access key, y reporta el resultado por /complete o /fail.
// El par de keys se guarda antes de asignar permisos: un reintento reutiliza
// la misma key y nunca emite otra.
// Los secretos viven en archivos locales y en el Worker; nunca se imprimen.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { ProxyAgent, fetch: undiciFetch } = require("undici");
const { selectorsFor } = require("./provision/navigation-trace.cjs");
const { signupPlan, providerSelectors, submitSelectors, planSummary } = require("./provision/navigation-driver.cjs");

// El agente vive en `tools/tigris/`, dentro del Launcher. Estas dos raíces
// apuntan a la raíz del repo: el .env del panel y el módulo Camoufox. Ambas se
// pueden sobrescribir por entorno cuando la carpeta se mueva de sitio.
const LAUNCHER_ROOT = process.env.PROVISION_LAUNCHER_ROOT ||
    path.resolve(__dirname, "../..");
const ROOT = LAUNCHER_ROOT;
// Camoufox es ESM: el agente sigue siendo CJS y lo carga con import() dinámico.
const CAMOUFOX_MODULE = process.env.PROVISION_CAMOUFOX_MODULE ||
    path.resolve(LAUNCHER_ROOT, "tools/camoufox/node_modules/camoufox/dist/index.js");
let camoufoxImport = null;
function camoufoxApi() {
    if (!camoufoxImport) {
        camoufoxImport = import(pathToFileURL(CAMOUFOX_MODULE).href).catch((error) => {
            camoufoxImport = null;
            throw error;
        });
    }
    return camoufoxImport;
}

const SIGNUP_URL = "https://auth.storage.tigrisdata.io/u/signup";
const CONSOLE_URL = "https://console.storage.dev";
const MAILBOX_API = "https://api.tempmail.lol/v3";
const MAILTM_API = "https://api.mail.tm";
const TEMPM_ORG_URL = "https://temp-mail.org/en/";
const TEMPM_ORG_API = "https://web2.temp-mail.org";
const GUERRILLA_API = "https://api.guerrillamail.com/ajax.php";
const DROPMAIL_API = "https://dropmail.me/api/graphql";
const DROPMAIL_TOKEN_GENERATE = "https://dropmail.me/api/token/generate";
// Override opcional. Sin él el agente genera un token af_ gratuito y lo guarda
// en STATE_DIR; nunca se imprime ni se persiste fuera del archivo local.
const DROPMAIL_TOKEN = String(process.env.PROVISION_DROPMAIL_TOKEN || "").trim();
const NOXIMAIL_API = "https://noximail.com";
// Sólo dominios con MX comprobado el 29/11/2026. kenhgenz.com aparece en el
// listado de Noximail pero no responde MX y queda fuera de la selección.
const NOXIMAIL_MX_DOMAINS = [
    "noximail.com",
    "reviewphim24h.online",
    "noximail.pics",
    "noximail.makeup",
    "noximail.beauty"
];
const NOXIMAIL_DOMAIN = emailDomain(`x@${String(process.env.PROVISION_NOXIMAIL_DOMAIN || "").trim().toLowerCase()}`);
// mail.tm crea buzones por API sin sesión. tempmail.org exige su página para
// pasar Cloudflare y firmar las llamadas del buzón. guerrilla/dropmail son
// alternativas por API. tempmail.lol queda de último recurso: desde el 28 de
// noviembre pide cuenta (403 account_required).
// El alta por API contra /dbconnections/signup quita Turnstile del camino de
// creación de cuenta. El buzón deja de ser desechable: una sola cuenta Gmail
// con plus-addressing entrega el enlace por IMAP. "browser" conserva la vía
// actual como respaldo explícito.
// El Dashboard arranca el agente por PowerShell y no inyecta variables de
// proceso. La regla de resolución vive en provision/signup-mode.cjs y la
// comparten el agente y las herramientas de preflight.
const SIGNUP_MODE_RESOLVED = require("./provision/signup-mode.cjs").resolveSignupMode(process.env);
const SIGNUP_MODE_PATH = SIGNUP_MODE_RESOLVED.path;
const SIGNUP_MODE = SIGNUP_MODE_RESOLVED.mode;
const API_SIGNUP = SIGNUP_MODE === "api";
// El archivo de modo también elige buzón: el Dashboard no inyecta entorno.
const CONFIG_MAIL_PROVIDERS = require("./provision/signup-mode.cjs").mailProvidersFromConfig(process.env);
// Gmail con plus-addressing es el único buzón que hoy llega al final del
// login: Auth0 acepta el alta con dominios desechables pero deniega la
// reanudación de la organización. Si hay credenciales, es el proveedor por
// defecto aunque falten el archivo de modo y las variables de proceso.
function gmailSecretsAvailable() {
    try {
        const api = require("./provision/gmail-mailbox.cjs");
        const config = api.gmailConfig();
        return Boolean(config.user && config.pass);
    } catch {
        return false;
    }
}
const MAILBOX_PROVIDER = process.env.PROVISION_MAIL_PROVIDER
    || (API_SIGNUP || gmailSecretsAvailable() ? "gmail-plus" : "noximail");
const MAILBOX_PROVIDERS = (() => {
    const configured = String(process.env.PROVISION_MAIL_PROVIDERS || "")
        .split(",")
        .map(normalizeProvider)
        .filter(Boolean);
    if (configured.length > 0) return [...new Set(configured)];
    const fromFile = CONFIG_MAIL_PROVIDERS
        .map(normalizeProvider)
        .filter(Boolean);
    if (fromFile.length > 0) return [...new Set(fromFile)];
    const primary = normalizeProvider(MAILBOX_PROVIDER) || (API_SIGNUP ? "gmail-plus" : "tempmail-org");
    // La vía API no cae a dominios desechables: si el buzón real falla, el item
    // debe detenerse con causa en vez de quemar direcciones temporales.
    if (API_SIGNUP) return [primary];
    // mail.tm va al final: el dominio euploading.com está siendo rechazado en
    // el alta. Guerrilla también fue rechazado en esta corrida, así que DropMail
    // pasa delante: usa token af_ propio y dominios que no dependen de euploading.
    const preferred = ["noximail", "tempmail-org", "dropmail", "guerrilla", "mail-tm", "tempmail"];
    return [primary, ...preferred.filter((entry) => entry !== primary)];
})();
const MAILTM_DOMAIN_FALLBACK = "euploading.com";
// Dominio verificado en las nueve cuentas creadas antes del bloqueo de buzones.
// Los dominios aleatorios nuevos no reciben el correo de Auth0.
const MAILBOX_DOMAIN = "gloatinggoat.com";
const MAILBOX_WAIT_SECONDS = 60;
const MAILBOX_RETRY_BASE_MS = 3000;
const MAILBOX_RETRY_MAX_MS = 60000;
const MAILBOX_UNIQUE_ATTEMPTS = 4;
// Un proveedor que agota la cuota de buzones queda fuera de la corrida. El
// cooldown se guarda sin secretos para que un reinicio no vuelva a quemar salidas.
const MAILBOX_COOLDOWN_MS = Math.max(60000, Math.min(21600000,
    Number(process.env.PROVISION_MAIL_COOLDOWN_MS || 1800000) || 1800000));
const MAILBOX_READY_TIMEOUT_MS = Math.max(5000, Math.min(60000,
    Number(process.env.PROVISION_MAIL_READY_TIMEOUT_MS || 30000) || 30000));
const MAILBOX_READY_POLL_MS = 2000;
// La salida puede ser única: un rechazo por IP necesita más tiempo que un 400
// normal. El override permite alargar la pausa sin tocar el código.
const SIGNUP_RATE_LIMIT_WAIT_MS = Math.min(600000, Math.max(20000,
    Number(process.env.PROVISION_SIGNUP_RATE_LIMIT_WAIT_MS || 120000) || 120000));
// Con una sola salida, tras un rate limit todas quedan en cooldown. Esperar
// dentro del mismo intento evita reclamar y fallar el item en cada backoff.
const MAX_RATE_LIMIT_HOLD_MS = Math.max(30000, Math.min(600000,
    Number(process.env.PROVISION_RATE_LIMIT_HOLD_MS || 300000) || 300000));
// Pausa proactiva entre altas exitosas. Auth0 limita los signups por IP y el
// relay WARP es una sola salida: sin pausa, las altas 12+ queman intentos.
// Default 0 conserva el comportamiento previo.
const SIGNUP_INTERVAL_MS = Math.max(0, Math.min(3600000,
    Number(process.env.PROVISION_SIGNUP_INTERVAL_MS) || 0));
// La consola puede tardar en renderizar la tabla después del login. Esperar
// estado antes de recargar evita confundir loading lento con bucket ocupado.
const BUCKET_LIST_TIMEOUT_MS = Math.min(180000, Math.max(20000,
    Number(process.env.PROVISION_BUCKET_LIST_TIMEOUT_MS || 60000) || 60000));
const BUCKET_LIST_FIRST_WINDOW_MS = 20000;
// Sin salidas explícitas el agente no toca el Worker ni Tigris: la IP del host
// no debe aparecer en ninguna petición de aprovisionamiento.
const REQUIRE_PROXY = String(process.env.PROVISION_REQUIRE_PROXY || "1") !== "0";
// Buscador de salidas: al arrancar comprueba las locales y, si quedan menos de
// HARVEST_MIN vivas, trae nuevas de las listas públicas. Nunca reemplaza una
// lista puesta a mano por `PROVISION_PROXIES`.
const HARVEST_ON_START = String(process.env.PROVISION_HARVEST_ON_START || "1") !== "0";
const HARVEST_MIN = Math.max(1, Math.min(40, Number(process.env.PROVISION_HARVEST_MIN) || 6));
const HARVEST_LIMIT = Math.max(HARVEST_MIN, Math.min(40, Number(process.env.PROVISION_HARVEST_LIMIT) || 12));
// La verificación tiene techo duro: pasado ese tiempo se cuenta como intento
// fallido y se reinicia el proceso. Rango 15-120 s; default 90 s para absorber
// rate-limit/latencia transitoria de buzones.
const VERIFY_TIMEOUT_MS = Math.max(15000, Math.min(
    120000,
    Number(process.env.PROVISION_VERIFY_TIMEOUT_MS) || 90000
));
const VERIFY_TIMEOUT_SECONDS = Math.round(VERIFY_TIMEOUT_MS / 1000);
const VERIFY_TIMEOUT_MESSAGE = `verificación no completada en ${VERIFY_TIMEOUT_SECONDS}s`;
const VERIFY_RESEND_MS = Math.min(20000, Math.max(10000, Math.floor(VERIFY_TIMEOUT_MS / 4)));
// Gmail no entrega el correo de Auth0 al instante: medido en ~3 min en la
// corrida fix-domain-74c. Un techo corto rota el alias justo cuando el correo
// ya venía en camino. Rango 2-10 min; default 5 min, igual que el E2E.
const GMAIL_VERIFY_TIMEOUT_MS = Math.max(120000, Math.min(
    600000,
    Number(process.env.PROVISION_GMAIL_VERIFY_TIMEOUT_MS) || 300000
));
// Techo duro por item: evita stalls E-09/E-11/E-15 (promesa colgada sin progreso).
const ITEM_TIMEOUT_MS = Math.max(120000, Math.min(
    1800000,
    Number(process.env.PROVISION_ITEM_TIMEOUT_MS) || 900000
));
const ITEM_TIMEOUT_SECONDS = Math.round(ITEM_TIMEOUT_MS / 1000);
// Un claim del Worker puede recibir varias altas reales si cada capa reintenta
// por su cuenta. El presupuesto es global por claim, no por función.
const SIGNUP_ATTEMPTS_PER_CLAIM = Math.max(1, Math.min(12,
    Number(process.env.PROVISION_SIGNUP_ATTEMPTS_PER_CLAIM) || 3
));
// Un dominio bloqueado por Auth0 sólo se descubre tras el login, cuando la
// cuenta ya está verificada. Cada rotación emite un alta nueva; el tope evita
// quemar el claim si el buzón real también estuviera vetado.
const LOGIN_DOMAIN_ROTATIONS = (() => {
    const raw = Number(process.env.PROVISION_LOGIN_DOMAIN_ROTATIONS);
    if (!Number.isFinite(raw)) return 2;
    return Math.max(0, Math.min(4, Math.floor(raw)));
})();
// Un correo enviado en cualquier item del pool queda marcado aunque el archivo
// se podara a usedEmails corto. Los rechazos por "cuenta existente" se deciden
// con este historial, nunca con la dirección impresa en el log.
const USED_EMAIL_HISTORY_LIMIT = 500;
// Margen para que un /complete o /fail ya en vuelo termine antes de declarar
// timeout y reportar un segundo desenlace para el mismo claim.
const CLAIM_TERMINAL_GRACE_MS = 5000;
const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const CAPTCHA_INPUT_NAMES = [
    "captcha",
    "cf-turnstile-response",
    "cf_captcha_response",
    "turnstile",
    "g-recaptcha-response",
    "h-captcha-response"
];
// Interacción con ratón y teclado: nunca attached, siempre visible/stable/editable.
const INTERACTION_VISIBLE_TIMEOUT_MS = 8000;
const INTERACTION_STABLE_TIMEOUT_MS = 3000;
const TURNSTILE_WAIT_MS = Math.max(30000, Math.min(
    180000,
    Number(process.env.PROVISION_TURNSTILE_WAIT_MS) || 120000
));
// El widget puede tardar en renderizar tras el cambio de proveedor. Esperar
// este margen evita descartar una salida sana y cerrar el navegador antes de
// que Turnstile emita token; no toca el widget ni inyecta nada. Una salida con
// proxy tarda ~8 s sólo en hidratar la SPA, así que 12 s dejaba fuera salidas
// que sí renderizan (corrida fix-domain-74b).
const TURNSTILE_WIDGET_WAIT_MS = Math.max(3000, Math.min(60000,
    Number(process.env.PROVISION_TURNSTILE_WIDGET_WAIT_MS) || 45000
));
// Solver local opcional, sin clave ni servicio remoto. Sólo se usa en el
// estado 3 del preflight: API/iframe válidos, sitekey capturada y sin token
// natural tras la espera. `cfast` expone endpoints compatibles con API v2 en
// localhost. La proxy es la misma del perfil; nunca se envían credenciales a
// un host externo ni se registran secretos.
const LOCAL_SOLVER = String(process.env.PROVISION_TURNSTILE_LOCAL_SOLVER || "").trim().toLowerCase();
const LOCAL_SOLVER_URL = String(process.env.PROVISION_TURNSTILE_LOCAL_SOLVER_URL || "").trim()
    .replace(/\/+$/, "");
const LOCAL_SOLVER_TIMEOUT_MS = Math.max(10000, Math.min(180000,
    Number(process.env.PROVISION_TURNSTILE_LOCAL_SOLVER_TIMEOUT_MS) || 120000));
const LOCAL_SOLVER_POLL_MS = 2000;
const TURNSTILE_ROTATION_LIMIT = 3;
const TEMPM_ORG_POLL_MS = 5000;
const TEMPM_ORG_FAST_POLLS = 6;
const PRIVATE_BUCKET_BASE_URL = "https://t3.tigrisbucket.io";

const STATE_DIR = process.env.PROVISION_STATE_DIR ||
    "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-agent";
const NAV_PROFILE_PATH = process.env.PROVISION_NAV_PROFILE ||
    path.join(STATE_DIR, "navigation.profile.json");
let navProfileCache = null;
let navProfileLoaded = false;
const LOG_FILE = path.join(STATE_DIR, "agent.log");
const MAILBOX_COOLDOWNS_PATH = path.join(STATE_DIR, "mailbox-cooldowns.json");
const DROPMAIL_TOKEN_PATH = path.join(STATE_DIR, "dropmail-token.json");
// Libro de dominios: sólo dominio, bucket, motivo y conteo. Nunca direcciones.
const DOMAIN_LEDGER_PATH = path.join(STATE_DIR, "email-domains.json");
const DOMAIN_HISTORY_LIMIT = 300;
const DOMAIN_PREFER_ATTEMPTS = Math.max(1, Math.min(MAILBOX_UNIQUE_ATTEMPTS,
    Number(process.env.PROVISION_DOMAIN_PREFER_ATTEMPTS || MAILBOX_UNIQUE_ATTEMPTS) || MAILBOX_UNIQUE_ATTEMPTS));
// Dominios permitidos para altas. Acepta lista por env (coma, espacio o ;) y
// conserva PROVISION_MAIL_DOMAIN como alias de un solo dominio. DropMail entrega
// la dirección al azar: se descartan sesiones fuera de la lista. Sin coincidencia,
// el item falla antes de guardar un buzón ajeno.
const ALLOWED_MAIL_DOMAINS = [...new Set(
    String(process.env.PROVISION_MAIL_DOMAINS || process.env.PROVISION_MAIL_DOMAIN || "")
        .split(/[\s,;]+/)
        .map((entry) => entry.trim().toLowerCase().replace(/^@/, ""))
        .filter((domain) => /^[a-z0-9.-]{1,253}$/.test(domain) && !domain.includes(".."))
)];
const ALLOWED_DOMAIN_LIST = ALLOWED_MAIL_DOMAINS.join(", ");
const FORCED_DOMAIN_ATTEMPTS = Math.max(1, Math.min(48,
    Number(process.env.PROVISION_FORCED_DOMAIN_ATTEMPTS || 24) || 24));
// La CLI habla con mgmt/iam/storage, hosts distintos del t3.storageapi.dev de
// la consola. Es una ruta explícita: la consola sigue siendo el default.
const BUCKET_BACKEND = ["cli", "console"].includes(String(process.env.PROVISION_BUCKET_BACKEND || ""))
    ? String(process.env.PROVISION_BUCKET_BACKEND) : "console";
const CLI_ENTRY = String(process.env.PROVISION_CLI_ENTRY || "").trim();
const CLI_PROXY_INDEX = Math.max(0, Number(process.env.PROVISION_CLI_PROXY_INDEX || 12) || 12);
// Modo organización por item: una identidad ya válida de Tigris (sesión OAuth de
// la CLI en un HOME compartido) crea una organización nueva por bucket. Cada
// organización es un cliente de facturación propio con su free tier, así que no
// se necesitan cuentas Auth0 nuevas cuando el alta está bloqueada.
const ORG_PER_ITEM = String(process.env.PROVISION_ORG_PER_ITEM || "0") === "1";
// HOME compartido con la sesión de la CLI ya iniciada (una sola vez por corrida).
const CLI_SHARED_HOME = String(process.env.PROVISION_CLI_SHARED_HOME || "").trim();
// Cuenta dueña de la identidad; se guarda en el pool junto al bucket.
const IDENTITY_EMAIL = String(process.env.PROVISION_IDENTITY_EMAIL || "").trim().toLowerCase();
const IDENTITY_PASSWORD = String(process.env.PROVISION_IDENTITY_PASSWORD || "");
const CLI_HOME_ROOT = path.join(STATE_DIR, "cli-home");
const SECRETS_PATH = process.env.WORKER_SECRETS_PATH ||
    "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\worker-secrets.json";
const PROXY_LIST_PATH = process.env.PROVISION_PROXY_LIST_PATH ||
    "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-proxies.txt";
// PROVISION_SHOW_BROWSER=1 abre Camoufox con ventana real para observación.
const SHOW_BROWSER = String(process.env.PROVISION_SHOW_BROWSER || "0") !== "0";
// Una entrada por línea o en PROVISION_PROXIES separadas por coma/espacio.
// Las credenciales viven aquí y en el entorno; nunca se escriben en logs.
const PROXY_LIST = (() => {
    const inline = String(process.env.PROVISION_PROXIES || "")
        .split(/[\s,]+/)
        .map((entry) => entry.trim())
        .filter(Boolean);
    if (inline.length > 0) return [...new Set(inline)];
    if (!fs.existsSync(PROXY_LIST_PATH)) return [];
    return fs.readFileSync(PROXY_LIST_PATH, "utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"));
})();

const nativeFetch = globalThis.fetch;
const proxyDispatchers = new Map();
let activeProxyEntry = PROXY_LIST[0] || null;
let lastAuthRejection = "";
let lastSignupResponse = null;
// Última ventana de rate limit de Auth0 observada. El deadline viaja dentro
// del error que se reporta al Worker para que la UI muestre cuándo se libera.
let lastSignupRateLimit = null;
let nodeProxyMode = "proxy"; // "proxy" | "direct"
const mailboxCooldowns = new Map();
for (const [provider, until] of loadMailboxCooldowns()) {
    mailboxCooldowns.set(provider, until);
}

function proxyDispatcher(entry) {
    if (!entry) return undefined;
    let dispatcher = proxyDispatchers.get(entry);
    if (!dispatcher) {
        const url = new URL(entry);
        let token = null;
        if (url.username || url.password) {
            const user = decodeURIComponent(url.username);
            const password = decodeURIComponent(url.password);
            token = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
        }
        url.username = "";
        url.password = "";
        dispatcher = new ProxyAgent({
            uri: url.toString(),
            ...(token ? { token } : {})
        });
        proxyDispatchers.set(entry, dispatcher);
    }
    return dispatcher;
}

async function proxiedFetch(input, init = {}) {
    if (nodeProxyMode === "direct") return nativeFetch(input, init);
    const dispatcher = proxyDispatcher(activeProxyEntry);
    if (!dispatcher) return nativeFetch(input, init);
    return undiciFetch(input, { ...init, dispatcher });
}

globalThis.fetch = proxiedFetch;

async function withNodeProxyMode(mode, fn) {
    const prev = nodeProxyMode;
    nodeProxyMode = mode;
    try {
        return await fn();
    } finally {
        nodeProxyMode = prev;
    }
}

function isMailboxIpBlockError(error) {
    const message = safeText(error?.message || error);
    const status = Number(error?.status || error?.response?.status || 0);
    return status === 403 || status === 429 || status === 451
        || /HTTP (403|429|451)\b|ip block|blocked|forbidden|access denied|too many requests/i.test(message);
}

function isMailboxRateExhausted(error) {
    if (error?.quotaExhausted || Number(error?.status) === 429) return true;
    const message = safeText(error?.message || error);
    return /HTTP 429\b|too many new mailboxes created|upgrade to premium|cuota de buzones agotada/i.test(message);
}

class StageError extends Error {
    constructor(stage, message, metadata = {}) {
        super(`${stage}: ${message}`);
        this.stage = stage;
        Object.assign(this, metadata);
    }
}

function safeText(value) {
    return String(value || "")
        .replace(/\btsec_[A-Za-z0-9_+\/=:-]{20,}/g, "[secret]")
        .replace(/\btid_[A-Za-z0-9_-]{20,}/g, "[key-id]")
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
        .replace(/https?:\/\/\S+/g, "[url]")
        .replace(/ticket=[^\s&]+/gi, "ticket=[redacted]")
        .slice(0, 200);
}

function navigationShape(raw) {
    try {
        const url = new URL(String(raw || ""));
        return `${url.host}${url.pathname}`;
    } catch {
        return "[sin-url]";
    }
}

function authErrorBody(raw) {
    const html = String(raw || "");
    const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "";
    const body = html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&(?:nbsp|amp|quot|lt|gt|#39);/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    const salient = body.match(/(?:access[_-]?denied|invalid\s+request|too\s+many[^.]{0,80}|something\s+went\s+wrong[^.]{0,80}|error[^.]{0,80}|try\s+again[^.]{0,80})/gi) || [];
    return safeText([title, ...salient.slice(0, 4), body.slice(0, 240)].filter(Boolean).join(" | "));
}

// El sitekey de Auth0 puede viajar en la URL del script de Cloudflare y no
// aparecer en el DOM. Se guarda por página, nunca se imprime ni se guarda en disco.
const pageSitekeys = new WeakMap();

function watchAuthErrors(page) {
    const seen = new Set();
    page.on("request", (request) => {
        try {
            const parsed = new URL(request.url());
            const sitekeyMatch = `${parsed.pathname}${parsed.search}${request.postData() || ""}`
                .match(/0x[A-Za-z0-9_-]{10,}/);
            if (sitekeyMatch) pageSitekeys.set(page, sitekeyMatch[0]);
            if (parsed.host !== "auth.storage.tigrisdata.io" || request.method() !== "POST") return;
            const params = new URLSearchParams(request.postData() || "");
            const fields = [...params.keys()].map((key) => `${safeText(key)}:${String(params.get(key) || "").length}`);
            log("auth", `POST ${parsed.pathname} campos=[${fields.slice(0, 20).join(",")}]`);
        } catch {
            // La petición puede cerrarse durante una navegación; no es accionable.
        }
    });
    page.on("response", async (response) => {
        try {
            const parsed = new URL(response.url());
            const challengeHost = /^challenges\.cloudflare\.com$/.test(parsed.host);
            if (parsed.host !== "auth.storage.tigrisdata.io" && !challengeHost) return;
            if (parsed.pathname === "/u/signup" && response.request().method() === "POST") {
                const status = response.status();
                const headers = response.headers() || {};
                const location = String(headers.location || "");
                let destino = "[sin-destino]";
                try {
                    destino = navigationShape(new URL(location, parsed.href).href);
                } catch {
                    // Respuesta sin Location utilizable: sólo importa el estado HTTP.
                }
                lastSignupResponse = {
                    status,
                    destino,
                    accepted: status >= 200 && status < 400 && !/\/u\/(signup|login)/.test(destino),
                    at: Date.now(),
                    retryAfter: headers["retry-after"] || null,
                    rateLimitReset: headers["x-ratelimit-reset"] || headers["ratelimit-reset"] || null
                };
                if (status === 429) {
                    noteSignupRateLimit("Too many signups from the same IP", lastSignupResponse);
                }
                const limit = [headers["retry-after"] ? `retry-after=${headers["retry-after"]}` : "",
                    headers["x-ratelimit-reset"] ? `reset=${headers["x-ratelimit-reset"]}` : ""]
                    .filter(Boolean).join(" ");
                log("auth", `POST /u/signup HTTP ${status} destino=${destino}${limit ? ` ${limit}` : ""}`);
            }
            if (response.status() < 400) return;
            const text = await response.text().catch(() => "");
            let message = "";
            try {
                const payload = JSON.parse(text);
                message = [payload.error, payload.error_description, payload.message, payload.code, payload.name]
                    .filter(Boolean).join(" | ");
            } catch {
                message = authErrorBody(text);
            }
            const safe = safeText(message).slice(0, 200);
            if (parsed.host === "auth.storage.tigrisdata.io" &&
                /invalid\s+request|access[_-]?denied|something\s+went\s+wrong|too\s+many|captcha|turnstile|challenge|already\s+exists/i.test(safe)) {
                lastAuthRejection = safe;
                if (/too\s+many|rate.?limit/i.test(safe)) {
                    noteSignupRateLimit(safe, lastSignupResponse);
                }
            }
            const key = `${response.status()} ${parsed.pathname} ${safe}`;
            if (seen.has(key)) return;
            seen.add(key);
            log("auth", `${response.status()} ${parsed.pathname}: ${safe || "[sin cuerpo]"}`);
        } catch {
            // La respuesta puede cerrarse durante una navegación; no es accionable.
        }
    });
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeProvider(value) {
    const raw = String(value || "").trim().toLowerCase();
    if (["mail-tm", "mailtm", "mail.tm"].includes(raw)) return "mail-tm";
    if (["tempmail-org", "tempmail.org", "temp-mail-org", "temp-mail.org", "temp-mail"].includes(raw)) {
        return "tempmail-org";
    }
    if (["guerrilla", "guerrillamail", "guerrilla-mail", "guerrilla-mail.com", "guerrillamail.com"].includes(raw)) {
        return "guerrilla";
    }
    if (["noximail", "noxi-mail", "noximail.com"].includes(raw)) return "noximail";
    if (["gmail-plus", "gmailplus", "gmail+", "gmail_plus", "gmail"].includes(raw)) return "gmail-plus";
    if (["dropmail", "dropmail-me", "dropmail.me", "drop-mail"].includes(raw)) return "dropmail";
    if (["tempmail", "tempmail-lol", "tempmail.lol", "tempmaillol"].includes(raw)) return "tempmail";
    return null;
}

function providerOrder(after = null) {
    const current = normalizeProvider(after);
    const index = current ? MAILBOX_PROVIDERS.indexOf(current) : -1;
    if (index < 0) return MAILBOX_PROVIDERS;
    return [...MAILBOX_PROVIDERS.slice(index + 1), ...MAILBOX_PROVIDERS.slice(0, index + 1)];
}

function proxyShape(entry) {
    try {
        const url = new URL(entry);
        return `${url.protocol}//${url.host}`;
    } catch {
        return "[proxy]";
    }
}

function playwrightProxy(entry) {
    if (!entry) return undefined;
    try {
        const url = new URL(entry);
        const proxy = { server: `${url.protocol}//${url.host}` };
        if (url.username) proxy.username = decodeURIComponent(url.username);
        if (url.password) proxy.password = decodeURIComponent(url.password);
        return proxy;
    } catch {
        return { server: entry };
    }
}

// La salida es pegajosa mientras dura la cuenta: la fija el índice del bucket
// y el estado guarda sólo el desplazamiento, nunca la URL ni sus credenciales.
function proxySeed(itemId, state = {}) {
    const poolIndex = Number(state.poolIndex);
    if (Number.isSafeInteger(poolIndex) && poolIndex >= 0) return poolIndex;
    return crypto.createHash("sha256").update(String(itemId)).digest().readUInt32BE(0);
}

function proxyIndexForRotation(itemId, rotation, state = {}) {
    if (PROXY_LIST.length === 0) return 0;
    const offset = Math.max(0, Number(rotation) || 0);
    return (proxySeed(itemId, state) + offset) % PROXY_LIST.length;
}

// El buscador reescribe la lista y el pool se recarga en caliente: reiniciar
// el proceso perdería el claim en curso. Cada recarga incrementa la generación
// para que las marcas de salidas muertas por índice no sobrevivan al cambio.
// La base es única por proceso: un estado escrito por una corrida anterior no
// debe bloquear las salidas de la corrida nueva.
let poolGeneration = Date.now();

function reloadProxyPool(entries) {
    const next = [...new Set((entries || []).filter(Boolean))];
    if (next.length === 0) return false;
    PROXY_LIST.length = 0;
    PROXY_LIST.push(...next);
    activeProxyEntry = PROXY_LIST[0] || null;
    proxyDispatchers.clear();
    poolGeneration += 1;
    return true;
}

function proxyForItem(itemId, state = {}, now = Date.now()) {
    if (PROXY_LIST.length === 0) return null;
    let rotation = Math.max(0, Number(state.proxyRotation) || 0);
    // El claim no puede reutilizar una salida muerta ni una en cooldown:
    // avanza el desplazamiento sobre el mismo pool ordenado, sin reordenar
    // provision-proxies.txt ni alterar las claves posicionales del estado.
    if (exitUnavailable(state, proxyIndexForRotation(itemId, rotation, state), now)) {
        const usable = nextProxyRotation(itemId, state, now);
        if (usable === null) return null;
        rotation = usable;
    }
    const index = proxyIndexForRotation(itemId, rotation, state);
    return {
        entry: PROXY_LIST[index],
        index,
        rotation,
        shape: proxyShape(PROXY_LIST[index])
    };
}

function rateLimitedExitDeadline(state, index, now = Date.now()) {
    return Number(state?.rateLimitedExitUntil?.[String(index)]) || 0;
}

function exitUnavailable(state, index, now = Date.now()) {
    // Los índices sólo valen para la generación de pool que los marcó: tras un
    // reabastecimiento el orden cambió y una marca vieja bloquearía una salida
    // sana.
    if (Number(state?.poolGeneration || 0) !== poolGeneration) return false;
    return state?.deadExits?.[String(index)] === true ||
        rateLimitedExitDeadline(state, index, now) > now;
}

function nextProxyRotation(itemId, state, now = Date.now()) {
    if (PROXY_LIST.length === 0) return 0;
    const current = Math.max(0, Number(state.proxyRotation) || 0);
    for (let step = 1; step <= PROXY_LIST.length; step += 1) {
        const rotation = (current + step) % PROXY_LIST.length;
        const index = proxyIndexForRotation(itemId, rotation, state);
        if (!exitUnavailable(state, index, now)) return rotation;
    }
    return null;
}

// Auth0 publica "Too many signups from the same IP" sin fecha en el DOM. Si
// el POST /u/signup trae Retry-After o X-RateLimit-Reset se usa ese dato; si
// no, la ventana local (SIGNUP_RATE_LIMIT_WAIT_MS) es la mejor cota disponible.
function rateLimitDeadlineFromHeaders(source = null) {
    if (!source) return 0;
    const retryAfter = source.retryAfter;
    if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds) && seconds >= 0) return Date.now() + seconds * 1000;
        const date = Date.parse(retryAfter);
        if (Number.isFinite(date)) return date;
    }
    const reset = Number(source.rateLimitReset);
    if (Number.isFinite(reset) && reset > 0) {
        // Auth0 publica segundos restantes; también se acepta epoch.
        if (reset > 1e12) return reset;
        if (reset > 1e9) return reset * 1000;
        return Date.now() + reset * 1000;
    }
    return 0;
}

function noteSignupRateLimit(message, source = null) {
    const text = safeText(message || "rate limit de Auth0").slice(0, 140);
    const now = Date.now();
    const headerDeadline = rateLimitDeadlineFromHeaders(source || lastSignupResponse);
    const until = headerDeadline > now ? headerDeadline : now + SIGNUP_RATE_LIMIT_WAIT_MS;
    lastSignupRateLimit = {
        message: text,
        until,
        header: headerDeadline > now,
        at: now
    };
    log("signup", `rate limit de Auth0; ventana hasta ${new Date(until).toISOString()} (${headerDeadline > now ? "header" : "cooldown del agente"})`);
    return lastSignupRateLimit;
}

function rateLimitedUntilIso(fallbackMs = 0) {
    const until = Math.max(
        Number(lastSignupRateLimit?.until) || 0,
        Number(fallbackMs) || 0
    );
    return new Date(until > 0 ? until : Date.now() + SIGNUP_RATE_LIMIT_WAIT_MS).toISOString();
}

function rateLimitSource() {
    return lastSignupRateLimit?.header ? "header" : "cooldown";
}

function isSignupRateLimitMessage(message) {
    const text = safeText(message);
    return /too many signups from the same ip/i.test(text) ||
        /^verify:\s*rate limit/i.test(text);
}

// El Worker recibe errores de hasta 200 caracteres y la UI lee el deadline de
// este marcador. Se reserva su espacio antes de recortar el resto del mensaje.
function messageWithRateLimitDeadline(error) {
    const raw = safeText(error?.message || "error interno");
    if (!isSignupRateLimitMessage(raw) || raw.includes("rate-limited-until=")) return raw;
    const marker = `; rate-limited-until=${rateLimitedUntilIso()}; rate-limit-source=${rateLimitSource()}`;
    const info = lastSignupRateLimit;
    const detail = info?.message && !raw.includes(info.message)
        ? ` (${safeText(info.message)})`
        : "";
    const budget = Math.max(0, 200 - marker.length - detail.length);
    return `${raw.slice(0, budget)}${detail}${marker}`;
}

function markRateLimitedExit(itemId, state) {
    if (PROXY_LIST.length === 0) return 0;
    const index = proxyIndexForRotation(itemId, state.proxyRotation, state);
    const until = Math.max(
        Date.now() + SIGNUP_RATE_LIMIT_WAIT_MS,
        Number(lastSignupRateLimit?.until) || 0
    );
    state.rateLimitedExitUntil = {
        ...(state.rateLimitedExitUntil || {}),
        [String(index)]: until
    };
    state.poolGeneration = poolGeneration;
    saveState(itemId, state);
    return until;
}

function earliestRateLimitDeadline(state, now = Date.now()) {
    const deadlines = Object.values(state?.rateLimitedExitUntil || {})
        .map((value) => Number(value) || 0)
        .filter((until) => until > now);
    return deadlines.length ? Math.min(...deadlines) : 0;
}

// geoip consulta la IP a través del proxy durante el launch. Una salida que
// rechaza CONNECT no puede recuperarse dentro de la misma corrida: se marca
// muerta y se descarta en las rotaciones siguientes.
function proxyUnusableError(error) {
    const message = String(error?.message || error || "");
    return error?.proxyUnrendered === true ||
        /Failed to get IP address/i.test(message) ||
        /Proxy rejected the CONNECT tunnel/i.test(message) ||
        /ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED/i.test(message) ||
        // El navegador habla con la salida, no con el host: un refused, reset o
        // host desconocido en la primera navegación es la salida muerta. Sin
        // esto el fallo se reportaba como error del item y quemaba un intento
        // del claim con el buzón intacto (corrida fix-domain-74).
        /NS_ERROR_(?:PROXY_)?CONNECTION_REFUSED|NS_ERROR_NET_RESET|NS_ERROR_UNKNOWN_HOST|NS_ERROR_NET_TIMEOUT/i.test(message) ||
        /ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_NAME_NOT_RESOLVED/i.test(message) ||
        // El túnel se abre pero el documento nunca compromete: Playwright agota
        // el timeout de "commit" con la salida ya muda. Sin esta rama el item
        // gastaba el intento que pertenecía a la salida (corrida bucket-90).
        /Timeout \d+ms exceeded[\s\S]*waiting until "commit"/i.test(message) ||
        /proxy.*(?:403|407|tunnel|refused|timeout)/i.test(message) ||
        // El shell "Loading <url>" es una salida que abre el túnel pero no
        // entrega el documento de Auth0. Igual que un CONNECT rechazado: es
        // fallo de salida, nunca de credenciales ni de buzón.
        /documento de carga sin render/i.test(message) ||
        /sin signup tras/i.test(message) ||
        /sin ruta de autenticación tras/i.test(message) ||
        /enlace de signup no visible/i.test(message);
}

// El pool no se recupera dentro de la corrida: no queda ninguna salida sana.
// Reintentar el siguiente item repite el mismo aborto, así que el agente cierra
// la corrida completa en vez de esperar un revive. La variante con deadline de
// rate limit ("sin salidas sanas; Auth0 rate limit: ...") no entra aquí: esa
// ventana sí se espera y el Worker la usa para programar el reintento.
function proxyPoolExhausted(error) {
    return /^proxy: sin salidas (?:sanas para el registro|utilizables para el navegador)\b/i
        .test(safeText(error?.message || error || ""));
}

function markDeadExit(itemId, state) {
    if (PROXY_LIST.length === 0 || !state) return;
    const index = proxyIndexForRotation(itemId, state.proxyRotation, state);
    state.deadExits = {
        ...(state.deadExits || {}),
        [String(index)]: true
    };
    state.poolGeneration = poolGeneration;
    saveState(itemId, state);
    log("proxy", `salida ${index + 1}/${PROXY_LIST.length} descartada; no se reutilizará en esta corrida`);
}

// 429, 502, 503 y 504 son transitorios en los tres proveedores. 404/410 sí
// prueba que el buzón murió y debe rotarse.
function retryableMailStatus(status) {
    return status === 429 || status === 502 || status === 503 || status === 504;
}

function verificationTimeout(error) {
    return /^verify: verificaci[oó]n no completada en \d+s$/.test(
        safeText(error?.message || error)
    );
}

// Un solo desenlace por claim. El guard viaja dentro de `state` como propiedad
// no enumerable para que las funciones de signup compartan presupuesto sin
// escribir secretos ni campos internos en el archivo del item.
function createClaimGuard() {
    return {
        aborted: false,
        terminal: false,
        finishing: false,
        reportPromise: null,
        assertActive() {
            if (this.aborted || this.terminal || this.finishing) {
                const error = new StageError("worker", "claim finalizado; se suprime el trabajo tardío");
                error.claimFinished = true;
                throw error;
            }
        },
        beginComplete() {
            this.assertActive();
            this.finishing = true;
        },
        completeDone() {
            this.finishing = false;
            this.terminal = true;
        },
        completeFailed() {
            this.finishing = false;
        }
    };
}

function bindClaimState(state, claim = null) {
    if (!state) return state;
    Object.defineProperty(state, "claimBudget", {
        value: { used: 0 }, enumerable: false, configurable: true, writable: true
    });
    Object.defineProperty(state, "claimGuard", {
        value: claim, enumerable: false, configurable: true, writable: true
    });
    return state;
}

function markEmailSent(state) {
    const key = emailKey(state?.email);
    if (!key) return;
    const previous = (Array.isArray(state.sentEmails) ? state.sentEmails : []).map(emailKey);
    state.sentEmails = [...new Set([...previous, key])].filter(Boolean).slice(-USED_EMAIL_HISTORY_LIMIT);
}

function reserveSignupAttempt(state) {
    const guard = state?.claimGuard;
    if (guard) guard.assertActive();
    markEmailSent(state);
    const budget = state?.claimBudget;
    if (!budget) return 1;
    budget.used += 1;
    log("signup", `alta ${budget.used}/${SIGNUP_ATTEMPTS_PER_CLAIM} en este intento`);
    if (budget.used > SIGNUP_ATTEMPTS_PER_CLAIM) {
        const error = new StageError("signup",
            `presupuesto de altas agotado (${SIGNUP_ATTEMPTS_PER_CLAIM} por intento)`);
        error.signupBudgetExhausted = true;
        throw error;
    }
    return budget.used;
}

function assertClaimActive(state) {
    const guard = state?.claimGuard;
    if (guard) guard.assertActive();
}

async function guardedReportFailure(guard, base, token, itemId, error, opts = {}) {
    if (!guard || guard.terminal || guard.reportPromise) return false;
    guard.reportPromise = reportFailure(base, token, itemId, error, opts)
        .then((reported) => {
            if (reported) guard.terminal = true;
            return reported;
        })
        .finally(() => {
            guard.reportPromise = null;
        });
    return guard.reportPromise;
}

function verificationTimeoutError() {
    return new StageError("verify", VERIFY_TIMEOUT_MESSAGE);
}

function verifyFailureKind(error) {
    const message = safeText(error?.message || error);
    if (!message) return null;
    if (verificationTimeout(error)) return "timeout";
    if (/buzón expirado/.test(message)) return "expired";
    if (/no llegó el email de verificación/.test(message)) return "missing";
    if (/buzón HTTP (401|403|429|5\d\d)|proveedores de buzón agotados|accounts HTTP (401|403|429|5\d\d)|token HTTP (401|403|429|5\d\d)|HTTP (401|403|429|5\d\d)|account_required|UnauthorizedException|ForbiddenException|rate.?limit/i.test(message)) {
        return "provider";
    }
    return null;
}

// El rechazo de Auth0 decide la recuperación: captcha rota salida, email
// existente entra por login, rate limit rota buzón. Mezclarlos quemaba intentos.
function signupRejectionKind(value) {
    const message = safeText(value?.message || value || "");
    if (value?.existingAccount ||
        /already exists|user exists|account exists|email[^\n]{0,40}already|already[^\n]{0,40}email|something went wrong/i.test(message)) {
        // Auth0 devuelve este texto genérico cuando el correo ya tiene cuenta.
        // Reenviar el mismo buzón sólo quema el intento.
        return "existing";
    }
    if (value?.captchaRejection ||
        /captcha|turnstile|challenge|robot|verification failed|invalid token|token expired/i.test(message)) {
        return "captcha";
    }
    if (signupRateLimited(message)) return "rate-limit";
    if (/auth0:|invalid request|access denied/i.test(message)) return "auth0";
    return null;
}

// "Something went wrong! Invalid Request" es visible en el navegador, pero el
// texto genérico también aparece cuando el correo ya existe. Sólo se marca el
// dominio cuando el mensaje nombra Invalid Request o Access Denied.
function signupDomainRejection(value) {
    const message = safeText(value?.message || value || "");
    if (!/invalid request|access denied/i.test(message)) return "";
    if (/captcha|turnstile|token expired/i.test(message)) return "";
    return message.slice(0, 120);
}

function classifyTurnstilePreflight(preflight, fresh = false) {
    // En el alta se limpia el campo antes de esperar: un token >20 chars que
    // aparece después pertenece al state actual. Auth0 lo inyecta sin API
    // global ni iframe visible, y ése es el que acepta el POST /u/signup.
    if (fresh && Number(preflight.tokenLength || 0) > 20) return "continue";
    if (!preflight.api && !preflight.iframes) return "discard";
    if (Number(preflight.tokenLength || 0) > 20) return "continue";
    return preflight.sitekey ? "solver" : "discard";
}

// Limpia un valor residual del campo antes de esperar el token de esta visita.
// No dispara callbacks ni escribe un token: sólo descarta el que venía cargado.
async function clearStaleCaptcha(page) {
    const cleared = await evaluateStable(page, (names) => {
        let changed = false;
        for (const name of names) {
            const field = document.querySelector(`input[name="${name}"]`);
            if (field && String(field.value || "").length > 20) {
                field.value = "";
                changed = true;
            }
        }
        return changed;
    }, CAPTCHA_INPUT_NAMES).catch(() => false);
    return Boolean(cleared);
}

async function turnstilePreflight(page, fresh = false) {
    const raw = await evaluateStable(page, () => {
        const nodes = [...document.querySelectorAll(
            '.cf-turnstile, [data-sitekey], input[name="captcha"], input[name*="turnstile"], iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"]'
        )];
        const sitekeyAttr = nodes
            .map((node) => String(node.getAttribute("data-sitekey") || ""))
            .find((value) => /^0x[A-Za-z0-9_-]{10,}$/.test(value)) || "";
        const scripts = [...document.scripts]
            .map((node) => String(node.textContent || ""))
            .join("\n");
        const sitekeyScript = (scripts.match(/sitekey\s*[:=]\s*['"](0x[A-Za-z0-9_-]{10,})['"]/i) || [])[1] || "";
        const source = document.documentElement.outerHTML;
        const sitekeyInSource = /sitekey\s*[:=]\s*['"](0x[A-Za-z0-9_-]{10,})['"]/i.test(source);
        const captchaField = nodes.find((node) => node.tagName === "INPUT") ||
            document.querySelector('input[name="captcha"]');
        return {
            api: typeof window.turnstile?.render === "function",
            nodes: nodes.length,
            iframes: nodes.filter((node) => node.tagName === "IFRAME").length,
            cfHost: nodes.some((node) => node.tagName === "IFRAME" &&
                /challenges\.cloudflare\.com/.test(String(node.getAttribute("src") || ""))),
            captchaInput: Boolean(captchaField),
            captchaVisible: Boolean(captchaField && captchaField.offsetParent !== null),
            sitekeyInSource,
            sitekey: sitekeyAttr || sitekeyScript,
            websiteURL: `${location.origin}${location.pathname}`
        };
    }, null).catch(() => null);
    if (!raw) return {
        status: "discard", exitValid: false, needsSolver: false,
        api: false, nodes: 0, iframes: 0, captchaInput: false,
        captchaVisible: false, tokenLength: 0, sitekey: "", sitekeyInSource: false
    };
    const token = await evaluateStable(page, turnstileTokenFromPage, CAPTCHA_INPUT_NAMES).catch(() => "");
    const sitekey = String(raw.sitekey || pageSitekeys.get(page) || "");
    const enriched = {
        api: Boolean(raw.api),
        nodes: Number(raw.nodes || 0),
        iframes: Number(raw.iframes || 0),
        cfHost: Boolean(raw.cfHost),
        captchaInput: Boolean(raw.captchaInput),
        captchaVisible: Boolean(raw.captchaVisible),
        tokenLength: String(token || "").length,
        sitekey,
        sitekeyInSource: Boolean(raw.sitekeyInSource),
        websiteURL: String(raw.websiteURL || SIGNUP_URL)
    };
    const status = classifyTurnstilePreflight(enriched, fresh);
    return {
        ...enriched,
        status,
        exitValid: status !== "discard",
        needsSolver: status === "solver"
    };
}

async function waitForTurnstileWidget(page, fresh = false) {
    const started = Date.now();
    for (let pass = 0; pass < 2; pass += 1) {
        const passStarted = Date.now();
        log("turnstile", `esperando widget tras cambio de proveedor · techo ${TURNSTILE_WIDGET_WAIT_MS}ms${pass ? " · tras recarga" : ""}`);
        while (Date.now() - passStarted < TURNSTILE_WIDGET_WAIT_MS) {
            const preflight = await turnstilePreflight(page, fresh);
            if (preflight.status !== "discard") return Date.now() - started;
            await sleep(1000);
        }
        const preflight = await turnstilePreflight(page, fresh);
        log("turnstile", `widget sin renderizar tras ${Date.now() - passStarted}ms; se evalúa el preflight`);
        // Un fallo transitorio de challenges.cloudflare.com deja el sitekey en el
        // documento pero nunca carga la API ni el iframe. Con una sola salida,
        // descartar aquí cuesta el intento completo: una recarga única (mismo
        // state) y la reselección del proveedor reproducen el formulario que el
        // alta espera, sin rotar buzón ni tocar el pool.
        if (pass > 0 || !preflight.sitekey) return 0;
        log("turnstile", "widget con sitekey y sin API/iframe; recarga única y reintento in-place");
        await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
        await chooseEmailSignup(page);
    }
    return 0;
}

function localSolverBaseUrl() {
    if (!LOCAL_SOLVER_URL) return "";
    try {
        const url = new URL(LOCAL_SOLVER_URL);
        const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(url.hostname);
        if (!local || url.protocol !== "http:") return "";
        return url.toString().replace(/\/+$/, "");
    } catch {
        return "";
    }
}

function localSolverEnabled() {
    if (!LOCAL_SOLVER) return false;
    if (LOCAL_SOLVER !== "cfast" && LOCAL_SOLVER !== "generic2captcha") return false;
    return Boolean(localSolverBaseUrl());
}

// cfast recibe la proxy como URL única (`--proxy`). La entrada ya trae el
// esquema y las credenciales; nunca se imprime.
function localSolverProxyUrl(entry) {
    if (!entry) return "";
    try {
        const url = new URL(entry);
        if (!url.hostname) return "";
        return url.toString();
    } catch {
        return "";
    }
}

function localSolverProxyParams(entry) {
    if (!entry) return null;
    try {
        const url = new URL(entry);
        const scheme = String(url.protocol || "").replace(":", "").toLowerCase();
        const proxyType = scheme === "socks4" ? "socks4"
            : scheme === "socks5" || scheme === "socks5h" ? "socks5"
                : "http";
        const port = Number(url.port || (proxyType === "http" ? 80 : 1080));
        if (!url.hostname || !Number.isInteger(port) || port <= 0) return null;
        const params = { proxyType, proxyAddress: url.hostname, proxyPort: port };
        if (url.username) params.proxyLogin = decodeURIComponent(url.username);
        if (url.password) params.proxyPassword = decodeURIComponent(url.password);
        return params;
    } catch {
        return null;
    }
}

async function localSolverFetch(method, pathname, body = null) {
    const baseUrl = localSolverBaseUrl();
    if (!baseUrl) throw new StageError("turnstile", "solver local sin URL HTTP localhost");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        // El solver es local: se llama en modo directo para no enrutarlo por la
        // propia proxy que más tarde usará para resolver el challenge.
        return await withNodeProxyMode("direct", async () => {
            const response = await fetch(`${baseUrl}${pathname}`, {
                method,
                ...(body ? {
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body)
                } : {}),
                signal: controller.signal
            });
            const text = await response.text();
            let data = {};
            if (text) {
                try { data = JSON.parse(text); } catch { data = {}; }
            }
            if (!response.ok) {
                throw new StageError("turnstile", `solver local HTTP ${response.status}`);
            }
            return data;
        });
    } catch (error) {
        if (error instanceof StageError) throw error;
        if (error?.name === "AbortError") {
            throw new StageError("turnstile", "solver local sin respuesta");
        }
        throw new StageError("turnstile", `solver local fetch: ${safeText(error?.message || error)}`);
    } finally {
        clearTimeout(timer);
    }
}

function localSolverTaskError(result, fallback) {
    const code = safeText(result?.errorCode || result?.error || "");
    const description = safeText(result?.errorDescription || "");
    return new StageError("turnstile", `solver local ${code || description || fallback}`,
        { solverErrorCode: code });
}

// cfast expone el mismo/http shape que 2Captcha con otras rutas: POST /in.php
// devuelve `request=<task_id>` y GET /res.php?action=get&id= devuelve
// `request=<token>` junto al UA del perfil que generó el token.
async function solveCfastLocally(preflight, proxyEntry) {
    const proxy = localSolverProxyUrl(proxyEntry);
    if (!proxy) throw new StageError("turnstile", "solver local sin proxy activa");
    const created = await localSolverFetch("POST", "/in.php", {
        url: preflight.websiteURL || SIGNUP_URL,
        sitekey: preflight.sitekey,
        action: "",
        cdata: "",
        proxy
    });
    if (Number(created.status) !== 1) throw localSolverTaskError(created, "in.php rechazado");
    const taskId = safeText(created.request || "");
    if (!taskId) throw new StageError("turnstile", "solver local sin taskId");
    const deadline = Date.now() + LOCAL_SOLVER_TIMEOUT_MS;
    for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            throw new StageError("turnstile", `solver local sin solución en ${Math.round(LOCAL_SOLVER_TIMEOUT_MS / 1000)}s`);
        }
        await sleep(Math.min(LOCAL_SOLVER_POLL_MS, remaining));
        const query = `?action=get&id=${encodeURIComponent(taskId)}`;
        const result = await localSolverFetch("GET", `/res.php${query}`);
        if (Number(result.status) === 1) {
            const token = String(result.request || "");
            if (!token) throw new StageError("turnstile", "solver local sin token en la solución");
            return { token, userAgent: String(result.user_agent || "") };
        }
        const code = safeText(result.error || "");
        if (code === "CAPCHA_NOT_READY" || code === "CAPTCHA_NOT_READY") continue;
        throw localSolverTaskError(result, "res.php rechazado");
    }
}

async function solveGeneric2CaptchaLocally(preflight, proxyEntry) {
    const task = {
        type: "TurnstileTask",
        websiteURL: preflight.websiteURL || SIGNUP_URL,
        websiteKey: preflight.sitekey
    };
    Object.assign(task, localSolverProxyParams(proxyEntry) || {});
    const created = await localSolverFetch("POST", "/createTask", { task });
    if (Number(created.errorId) !== 0) throw localSolverTaskError(created, "createTask rechazado");
    const taskId = Number(created.taskId || 0);
    if (!taskId) throw new StageError("turnstile", "solver local sin taskId");
    const deadline = Date.now() + LOCAL_SOLVER_TIMEOUT_MS;
    for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            throw new StageError("turnstile", `solver local sin solución en ${Math.round(LOCAL_SOLVER_TIMEOUT_MS / 1000)}s`);
        }
        await sleep(Math.min(LOCAL_SOLVER_POLL_MS, remaining));
        const result = await localSolverFetch("POST", "/getTaskResult", { taskId });
        if (Number(result.errorId) !== 0) throw localSolverTaskError(result, "getTaskResult rechazado");
        if (result.status === "processing") continue;
        const token = String(result?.solution?.token || "");
        if (!token) throw new StageError("turnstile", "solver local sin token en la solución");
        return { token, userAgent: "" };
    }
}

async function solveTurnstileLocally(preflight, proxyEntry) {
    if (!localSolverBaseUrl()) throw new StageError("turnstile", "solver local no configurado");
    return LOCAL_SOLVER === "cfast"
        ? solveCfastLocally(preflight, proxyEntry)
        : solveGeneric2CaptchaLocally(preflight, proxyEntry);
}

async function injectTurnstileToken(page, token) {
    const injected = await evaluateStable(page, (input) => {
        const names = new Set(input.names.map((name) => String(name).toLowerCase()));
        const fields = [...document.querySelectorAll("input, textarea")]
            .filter((node) => names.has(String(node.getAttribute("name") || "").toLowerCase()));
        let count = 0;
        for (const field of fields) {
            const setter = Object.getOwnPropertyDescriptor(field.constructor.prototype, "value")?.set;
            if (typeof setter === "function") setter.call(field, input.token);
            else field.value = input.token;
            field.dispatchEvent(new Event("input", { bubbles: true }));
            field.dispatchEvent(new Event("change", { bubbles: true }));
            count += 1;
        }
        if (count === 0) {
            const form = [...document.querySelectorAll("form")]
                .find((node) => node.querySelector("#email, input[name='email']"));
            if (form) {
                const field = document.createElement("input");
                field.type = "hidden";
                field.name = "captcha";
                field.value = input.token;
                form.appendChild(field);
                count = 1;
            }
        }
        return count;
    }, { token, names: CAPTCHA_INPUT_NAMES });
    if (!injected) throw new StageError("turnstile", "sin campo para inyectar el token de Turnstile");
}

const mailboxPages = new WeakMap();

// v3 expone /wait con long-poll y límites de tasa explícitos. Reintentar
// códigos transitorios con backoff conserva el buzón; 404/410 sí significa
// que murió.
function syntheticFetchResponse(status = 503) {
    return new Response("", { status, headers: { "content-type": "text/plain" } });
}

async function mailboxFetch(pathname, { method = "GET", body = null, timeoutMs = 0 } = {}) {
    let attempt = 0;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        let response;
        try {
            response = await fetch(`${MAILBOX_API}${pathname}`, {
                method,
                headers: body ? { "Content-Type": "application/json" } : {},
                ...(body ? { body: JSON.stringify(body) } : {})
            });
        } catch (error) {
            response = syntheticFetchResponse(503);
            log("mailbox", `fetch transitorio: ${safeText(error?.message || "fetch failed")}`);
        }
        if (!retryableMailStatus(response.status)) return response;
        attempt += 1;
        await response.text().catch(() => {});
        const retryAfter = Number(response.headers.get("retry-after"));
        const backoff = Math.min(
            MAILBOX_RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 5),
            MAILBOX_RETRY_MAX_MS
        );
        const delay = Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : backoff;
        if (timeoutMs && Date.now() + delay >= deadline) return response;
        log("mailbox", `HTTP ${response.status}; reintentando en ${Math.round(delay / 1000)}s`);
        await sleep(delay);
    }
}

async function mailTmFetch(pathname, { method = "GET", body = null, token = null, timeoutMs = 0 } = {}) {
    let attempt = 0;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const headers = { Accept: "application/json" };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (body) headers["Content-Type"] = "application/json";
        let response;
        try {
            response = await fetch(`${MAILTM_API}${pathname}`, {
                method,
                headers,
                ...(body ? { body: JSON.stringify(body) } : {})
            });
        } catch (error) {
            response = syntheticFetchResponse(503);
            log("mailbox", `mail.tm fetch transitorio: ${safeText(error?.message || "fetch failed")}`);
        }
        if (!retryableMailStatus(response.status)) return response;
        attempt += 1;
        await response.text().catch(() => {});
        const retryAfter = Number(response.headers.get("retry-after"));
        const backoff = Math.min(
            MAILBOX_RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 5),
            MAILBOX_RETRY_MAX_MS
        );
        const delay = Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : backoff;
        if (timeoutMs && Date.now() + delay >= deadline) return response;
        log("mailbox", `mail.tm HTTP ${response.status}; reintentando en ${Math.round(delay / 1000)}s`);
        await sleep(delay);
    }
}

async function mailTmDomain() {
    const response = await mailTmFetch("/domains", { timeoutMs: 20000 });
    if (!response.ok) return MAILTM_DOMAIN_FALLBACK;
    const data = await response.json().catch(() => ({}));
    const list = Array.isArray(data)
        ? data
        : data["hydra:member"] || data.member || data.data || [];
    const domain = list.find((entry) => {
        const value = entry && (entry.domain || String(entry));
        return value && entry?.isActive !== false && entry?.isPrivate !== true;
    });
    return domain ? (domain.domain || String(domain)) : MAILTM_DOMAIN_FALLBACK;
}

async function createMailTmMailbox() {
    const domain = await mailTmDomain();
    const local = `prisma${crypto.randomBytes(4).toString("hex")}`;
    const address = `${local}@${domain}`;
    const password = `Mtm-${crypto.randomBytes(8).toString("base64url")}!Aa1`;
    const account = await mailTmFetch("/accounts", {
        method: "POST",
        body: { address, password },
        timeoutMs: 30000
    });
    if (!account.ok) {
        const detail = await account.text().catch(() => "");
        if (!/already|exists/i.test(detail)) {
            throw new StageError("mailbox", `mail.tm accounts HTTP ${account.status}`);
        }
    }
    const tokenResponse = await mailTmFetch("/token", {
        method: "POST",
        body: { address, password },
        timeoutMs: 30000
    });
    if (!tokenResponse.ok) {
        throw new StageError("mailbox", `mail.tm token HTTP ${tokenResponse.status}`);
    }
    const data = await tokenResponse.json().catch(() => ({}));
    if (!data.token) throw new StageError("mailbox", "mail.tm sin token");
    return { address, token: data.token, password, provider: "mail-tm" };
}

async function mailTmAlive(token) {
    if (!token) return false;
    try {
        const response = await mailTmFetch("/me", { token, timeoutMs: 20000 });
        return response.ok || response.status === 429 || response.status >= 500;
    } catch {
        return true;
    }
}

async function mailTmEmails(token) {
    const response = await mailTmFetch("/messages", { token, timeoutMs: 30000 });
    if (response.status === 404 || response.status === 410) {
        throw new StageError("verify", "buzón expirado");
    }
    if (!response.ok) throw new StageError("verify", `buzón HTTP ${response.status}`);
    const data = await response.json().catch(() => ({}));
    const list = Array.isArray(data)
        ? data
        : data["hydra:member"] || data.member || data.data || [];
    const bodies = [];
    for (const message of list.slice(0, 20)) {
        if (!message?.id) continue;
        const full = await mailTmFetch(`/messages/${encodeURIComponent(message.id)}`, {
            token,
            timeoutMs: 30000
        });
        if (!full.ok) continue;
        const detail = await full.json().catch(() => ({}));
        bodies.push([detail.html, detail.text, message.subject].filter(Boolean).join("\n"));
    }
    return bodies;
}

async function waitMailTmVerificationLink(token, timeoutMs, page) {
    const deadline = Date.now() + timeoutMs;
    const started = Date.now();
    let resent = false;
    while (Date.now() < deadline) {
        const emails = await mailTmEmails(token);
        const links = verificationLinks(emails);
        if (links.length > 0) return links[0];
        if (emails.length > 0) {
            log("verify", `correo recibido sin enlace reconocido: ${emails.length}`);
        }
        if (page && !resent && Date.now() - started >= VERIFY_RESEND_MS) {
            resent = true;
            const result = await resendVerification(page);
            if (result !== null) {
                log("verify", `reenvío solicitado desde la consola: ${result}`);
            }
        }
        await sleep(4000);
    }
    throw verificationTimeoutError();
}

async function guerrillaFetch(params, { timeoutMs = 20000 } = {}) {
    const url = new URL(GUERRILLA_API);
    for (const [key, value] of Object.entries(params || {})) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    let attempt = 0;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        let response;
        try {
            response = await fetch(url, { headers: { Accept: "application/json" } });
        } catch (error) {
            response = syntheticFetchResponse(503);
            log("mailbox", `guerrilla fetch transitorio: ${safeText(error?.message || "fetch failed")}`);
        }
        if (!retryableMailStatus(response.status)) return response;
        attempt += 1;
        const delay = Math.min(30000, 2000 * 2 ** Math.max(0, attempt - 1));
        if (timeoutMs && Date.now() + delay >= deadline) return response;
        log("mailbox", `guerrilla HTTP ${response.status}; reintentando en ${Math.round(delay / 1000)}s`);
        await sleep(delay);
    }
}

async function createGuerrillaMailbox() {
    const response = await guerrillaFetch({ f: "get_email_address" }, { timeoutMs: 30000 });
    if (!response.ok) throw new StageError("mailbox", `guerrilla accounts HTTP ${response.status}`);
    const data = await response.json().catch(() => ({}));
    // safeText() sustituye la dirección por [email]; aquí se necesita el valor
    // real para registrarlo. El token se conserva como valor, nunca se imprime.
    const address = String(data.email_addr || data.email || "").replace(/\s+/g, "").slice(0, 320);
    const sidToken = String(data.sid_token || "").trim().slice(0, 200);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || !sidToken) {
        throw new StageError("mailbox", "guerrilla respuesta incompleta");
    }
    return {
        address,
        token: sidToken,
        password: `Gml-${crypto.randomBytes(8).toString("base64url")}!Aa1`,
        provider: "guerrilla"
    };
}

async function guerrillaEmails(token) {
    const response = await guerrillaFetch(
        { f: "get_email_list", offset: 0, sid_token: token },
        { timeoutMs: 30000 }
    );
    if (!response.ok) {
        throw new StageError(response.status === 404 || response.status === 410 ? "verify" : "mailbox",
            `guerrilla inbox HTTP ${response.status}`);
    }
    const data = await response.json().catch(() => ({}));
    const list = Array.isArray(data.list) ? data.list : [];
    const emails = [];
    for (const item of list) {
        const id = item?.mail_id;
        if (!id || String(id) === "1") {
            if (item?.mail_body || item?.mail_excerpt) {
                emails.push({ subject: item?.mail_subject || "", body: item?.mail_body || item?.mail_excerpt || "", html: item?.mail_body || "" });
            }
            continue;
        }
        const detailResponse = await guerrillaFetch(
            { f: "fetch_email", email_id: id, sid_token: token },
            { timeoutMs: 30000 }
        );
        if (!detailResponse.ok) continue;
        const detail = await detailResponse.json().catch(() => ({}));
        emails.push({
            subject: detail?.mail_subject || item?.mail_subject || "",
            body: detail?.mail_body || detail?.mail_excerpt || "",
            html: detail?.mail_body || ""
        });
    }
    return emails;
}

async function guerrillaAlive(token) {
    if (!token) return false;
    try {
        const response = await guerrillaFetch(
            { f: "check_email", seq: 0, sid_token: token },
            { timeoutMs: 20000 }
        );
        if (response.ok) return true;
        return response.status !== 401 && response.status !== 403 && response.status !== 404 && response.status !== 410;
    } catch {
        return true;
    }
}

async function waitGuerrillaVerificationLink(token, timeoutMs = VERIFY_TIMEOUT_MS, page = null) {
    const deadline = Date.now() + timeoutMs;
    const started = Date.now();
    let resent = false;
    while (Date.now() < deadline) {
        const emails = await guerrillaEmails(token);
        const links = verificationLinks(emails);
        if (links.length > 0) return links[0];
        if (emails.length > 0) log("verify", `correo recibido sin enlace reconocido: ${emails.length}`);
        if (page && !resent && Date.now() - started >= VERIFY_RESEND_MS) {
            resent = true;
            const result = await resendVerification(page);
            if (result !== null) log("verify", `reenvío solicitado desde la consola: ${result}`);
        }
        await sleep(4000);
    }
    throw verificationTimeoutError();
}

let dropMailTokenCache = { token: "", expiresAt: 0 };

async function dropMailAuthToken() {
    if (DROPMAIL_TOKEN) return DROPMAIL_TOKEN;
    if (dropMailTokenCache.token && dropMailTokenCache.expiresAt > Date.now() + 60_000) {
        return dropMailTokenCache.token;
    }
    try {
        const saved = readJson(DROPMAIL_TOKEN_PATH);
        const token = String(saved?.token || "").trim();
        const expiresAt = Number(saved?.expiresAt) || 0;
        if (token.startsWith("af_") && expiresAt > Date.now() + 60_000) {
            dropMailTokenCache = { token, expiresAt };
            return token;
        }
    } catch {
        // Sin token guardado o archivo ilegible: se genera uno nuevo.
    }
    let response;
    try {
        response = await fetch(DROPMAIL_TOKEN_GENERATE, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ type: "af", lifetime: "1d" })
        });
    } catch {
        throw new StageError("mailbox", "dropmail requiere PROVISION_DROPMAIL_TOKEN");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.captcha) {
        throw new StageError("mailbox", "dropmail requiere PROVISION_DROPMAIL_TOKEN");
    }
    const token = String(data?.token || "").trim();
    if (!token.startsWith("af_")) {
        throw new StageError("mailbox", "dropmail requiere PROVISION_DROPMAIL_TOKEN");
    }
    const expiresAt = Date.now() + 24 * 3600 * 1000;
    dropMailTokenCache = { token, expiresAt };
    try {
        writeJson(DROPMAIL_TOKEN_PATH, { token, expiresAt, generatedAt: new Date().toISOString() });
    } catch {
        // El token sigue válido en memoria aunque no se pueda persistir.
    }
    return token;
}

async function dropMailGraphql(query, variables = {}, { timeoutMs = 30000 } = {}) {
    const token = await dropMailAuthToken();
    const url = `${DROPMAIL_API}/${encodeURIComponent(token)}`;
    let attempt = 0;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        let response;
        try {
            response = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({ query, variables })
            });
        } catch (error) {
            response = syntheticFetchResponse(503);
            log("mailbox", `dropmail fetch transitorio: ${safeText(error?.message || "fetch failed")}`);
        }
        if (!retryableMailStatus(response.status)) return response;
        attempt += 1;
        const delay = Math.min(30000, 2000 * 2 ** Math.max(0, attempt - 1));
        if (timeoutMs && Date.now() + delay >= deadline) return response;
        log("mailbox", `dropmail HTTP ${response.status}; reintentando en ${Math.round(delay / 1000)}s`);
        await sleep(delay);
    }
}

async function createDropMailMailbox() {
    const response = await dropMailGraphql("mutation { introduceSession { id expiresAt addresses { address } } }");
    if (!response.ok) throw new StageError("mailbox", `dropmail session HTTP ${response.status}`);
    const data = await response.json().catch(() => ({}));
    if (Array.isArray(data.errors) && data.errors.length > 0) {
        throw new StageError("mailbox", `dropmail session: ${safeText(data.errors[0]?.message || "error")}`);
    }
    const session = data?.data?.introduceSession;
    const address = String(session?.addresses?.[0]?.address || "").replace(/\s+/g, "").slice(0, 320);
    const id = String(session?.id || "").trim().slice(0, 200);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || !id) {
        throw new StageError("mailbox", "dropmail respuesta incompleta");
    }
    return {
        address,
        token: id,
        password: `Dml-${crypto.randomBytes(8).toString("base64url")}!Aa1`,
        provider: "dropmail"
    };
}

async function dropMailEmails(token) {
    const response = await dropMailGraphql(
        "query($id: ID!) { session(id: $id) { mails { rawSize headerFrom text html } } }",
        { id: token }
    );
    if (!response.ok) {
        throw new StageError(response.status === 404 || response.status === 410 ? "verify" : "mailbox",
            `dropmail inbox HTTP ${response.status}`);
    }
    const data = await response.json().catch(() => ({}));
    if (Array.isArray(data.errors) && data.errors.length > 0) {
        const msg = safeText(data.errors[0]?.message || "error");
        if (/not found|expired|invalid/i.test(msg)) throw new StageError("verify", "buzón expirado");
        throw new StageError("mailbox", `dropmail inbox: ${msg}`);
    }
    const mails = Array.isArray(data?.data?.session?.mails) ? data.data.session.mails : [];
    return mails.map((mail) => ({ from: mail?.headerFrom || "", text: mail?.text || "", html: mail?.html || "" }));
}

async function dropMailAlive(token) {
    if (!token) return false;
    try {
        const response = await dropMailGraphql(
            "query($id: ID!) { session(id: $id) { id } }",
            { id: token },
            { timeoutMs: 20000 }
        );
        if (!response.ok) return response.status !== 401 && response.status !== 403 && response.status !== 404 && response.status !== 410;
        const data = await response.json().catch(() => ({}));
        if (Array.isArray(data.errors) && data.errors.length > 0) return false;
        return Boolean(data?.data?.session?.id);
    } catch {
        return true;
    }
}

async function waitDropMailVerificationLink(token, timeoutMs = VERIFY_TIMEOUT_MS, page = null) {
    const deadline = Date.now() + timeoutMs;
    const started = Date.now();
    let resent = false;
    while (Date.now() < deadline) {
        const emails = await dropMailEmails(token);
        const links = verificationLinks(emails);
        if (links.length > 0) return links[0];
        if (emails.length > 0) log("verify", `correo recibido sin enlace reconocido: ${emails.length}`);
        if (page && !resent && Date.now() - started >= VERIFY_RESEND_MS) {
            resent = true;
            const result = await resendVerification(page);
            if (result !== null) log("verify", `reenvío solicitado desde la consola: ${result}`);
        }
        await sleep(4000);
    }
    throw verificationTimeoutError();
}

// page.waitForURL depende del evento de navegación y del modo de espera; en la
// cadena Auth0 eso deja metricas engañosas. Sondear page.url() desde Node da
// el mismo resultado sin importar cuándo ocurrió la redirección.
async function waitForRoute(page, pattern, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (pattern.test(page.url())) return true;
        await sleep(250);
    }
    throw new StageError("browser", `sin ${label} tras ${timeoutMs}ms`);
}

// La consola puede redirigir a /to_<org> después de domcontentloaded. Mirar
// page.url() una sola vez decide mal y deja esperando /u/login con sesión activa.
// La raíz sin organización es un estado propio: con sesión muerta no redirige y
// sin sesión tarda en abrir Auth0. Devolver "root" permite renovar el state en
// lugar de agotar el timeout y reportar un falso "sin ruta de autenticación".
async function waitForAuthRoute(page, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let rootSeenAt = 0;
    while (Date.now() < deadline) {
        const url = page.url();
        if (/\/to_[A-Za-z0-9]+/.test(url)) return "console";
        if (/\/u\/login/.test(url)) return "login";
        if (/\/u\/signup/.test(url)) return "signup";
        if (/verifyemail|check-your-inbox/.test(url)) return "verify";
        if (/^https:\/\/console\.storage\.dev(?:\/|$)/.test(url)) {
            // Cualquier ruta de consola sin /to_<org> es "raíz funcional": la
            // sesión no resolvió organización. Mantener el temporizador aunque la
            // URL cambie entre paths de consola evita timeouts de 30 s.
            if (!rootSeenAt) rootSeenAt = Date.now();
            else if (Date.now() - rootSeenAt >= 20000) return "root";
        } else {
            rootSeenAt = 0;
        }
        await sleep(250);
    }
    if (rootSeenAt) return "root";
    throw new StageError(
        "browser",
        `sin ruta de autenticación tras ${timeoutMs}ms: ${navigationShape(page.url())}`
    );
}

// Algunas salidas responden 200 con un documento de carga que nunca completa
// la redirección a Auth0. La URL ya es /u/login, pero el DOM sigue vacío y el
// enlace de signup jamás aparece: eso es fallo de salida, no de credenciales.
// Con proxy la SPA tarda ~8 s en hidratar y montar el formulario; 8 s de techo
// marcaban salidas sanas como muertas (corrida fix-domain-74b).
async function assertAuthPageRendered(page, label) {
    const deadline = Date.now() + 20000;
    let snapshot = null;
    while (Date.now() < deadline) {
        snapshot = await page.evaluate(() => ({
            title: document.title || "",
            bodyLength: (document.body?.innerText || "").trim().length,
            signupLinks: document.querySelectorAll('a[href*="/u/signup"], a[href*="screen_hint=signup"]').length,
            inputs: document.querySelectorAll("input").length
        })).catch(() => null);
        const shell = snapshot && /^loading\s+https?:\/\//i.test(snapshot.title);
        const rendered = snapshot && (
            snapshot.signupLinks > 0 ||
            snapshot.inputs > 0 ||
            (!shell && snapshot.bodyLength > 30)
        );
        if (rendered) return;
        await sleep(250);
    }
    const detail = snapshot
        ? `titulo=${safeText(snapshot.title)} cuerpo=${snapshot.bodyLength} enlaces=${snapshot.signupLinks}`
        : "sin DOM";
    const error = new StageError("proxy", `documento de carga sin render en ${label}: ${detail}`);
    error.proxyUnrendered = true;
    throw error;
}

// Auth0 inicia su propia navegación mientras el submit todavía se está cerrando.
// page.goto entonces falla con "interrupted by another navigation". Esperar a
// que termine la navegación en curso y repetir sobre la misma URL conserva el
// state nuevo sin perder el formulario de alta. Firefox reporta el mismo caso
// como NS_BINDING_ABORTED cuando la SPA de la consola navega (por ejemplo a
// /verifyemail tras el refresh del token) mientras el goto está en vuelo; la
// corrida fix-domain-74d murió ahí con el enlace de verificación ya entregado.
async function gotoStable(page, url, attempts = 3) {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
            // "commit" basta para continuar con la ruta cuando Auth0 mantiene
            // abierta una petición y domcontentloaded nunca llega a dispararse.
            const waitUntil = attempt === 1 ? "domcontentloaded" : "commit";
            const timeout = attempt === 1 ? 60000 : 30000;
            await page.goto(url, { waitUntil, timeout });
            return;
        } catch (error) {
            const message = String(error?.message || "");
            const interrupted = /interrupted by another navigation|NS_BINDING_ABORTED/i.test(message);
            const timedOut = /Timeout \d+ms exceeded|Navigation timeout/i.test(message);
            if ((!interrupted && !timedOut) || attempt === attempts) throw error;
            log("nav", `${interrupted ? "navegación interrumpida" : "goto sin domcontentloaded"}; reintentando ${attempt}/${attempts - 1}`);
            await page.waitForLoadState("domcontentloaded").catch(() => {});
            await sleep(500 * attempt);
        }
    }
}

function fileLog(stage, message) {
    try {
        fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
        try {
            if (fs.statSync(LOG_FILE).size > 200_000) fs.truncateSync(LOG_FILE, 0);
        } catch {
            // El archivo todavía no existe.
        }
        fs.appendFileSync(
            LOG_FILE,
            `${new Date().toISOString()} [${stage}] ${safeText(message)}\n`,
            { mode: 0o600 }
        );
    } catch {
        // El log no debe detener el aprovisionamiento.
    }
}

function log(stage, message) {
    const line = `[provision] ${stage} ${safeText(message)}`;
    console.log(line);
    fileLog(stage, message);
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
}

function loadMailboxCooldowns() {
    try {
        const raw = readJson(MAILBOX_COOLDOWNS_PATH);
        return Object.entries(raw || {})
            .map(([provider, until]) => [normalizeProvider(provider), Number(until) || 0])
            .filter(([provider, until]) => provider && until > Date.now());
    } catch {
        return [];
    }
}

function saveMailboxCooldowns() {
    try {
        const active = {};
        for (const [provider, until] of mailboxCooldowns) {
            if (until > Date.now()) active[provider] = until;
        }
        writeJson(MAILBOX_COOLDOWNS_PATH, active);
    } catch (error) {
        log("mailbox", `no se pudo guardar cooldown de proveedores: ${safeText(error?.message || error)}`);
    }
}

function mailboxCooldownRemaining(provider) {
    const selected = normalizeProvider(provider);
    const until = selected ? Number(mailboxCooldowns.get(selected) || 0) : 0;
    return Math.max(0, until - Date.now());
}

function markMailboxCooldown(provider, reason = "") {
    const selected = normalizeProvider(provider);
    if (!selected) return;
    mailboxCooldowns.set(selected, Date.now() + MAILBOX_COOLDOWN_MS);
    saveMailboxCooldowns();
    log("mailbox", `proveedor ${selected} en cooldown ${Math.round(MAILBOX_COOLDOWN_MS / 1000)}s${reason ? `; ${reason}` : ""}`);
}

function workerBaseUrl() {
    const configured = String(process.env.STORAGE_WORKER_URL || "").trim();
    if (configured) return configured.replace(/\/+$/, "");
    const envPath = path.join(ROOT, ".env");
    const line = fs.readFileSync(envPath, "utf8")
        .split(/\r?\n/)
        .find((entry) => entry.startsWith("VITE_STORAGE_WORKER_URL="));
    const value = String(line || "").slice("VITE_STORAGE_WORKER_URL=".length).trim().replace(/\/+$/, "");
    if (!value) throw new StageError("config", "falta VITE_STORAGE_WORKER_URL en .env");
    return value;
}

function parseArgs(argv) {
    const options = { loop: false, maxItems: 1, pollMs: 1000 };
    for (const arg of argv) {
        if (arg === "--loop") options.loop = true;
        else if (arg === "--once") options.loop = false;
        else if (arg.startsWith("--max-items=")) options.maxItems = Number(arg.split("=")[1]);
        else if (arg.startsWith("--poll-ms=")) options.pollMs = Number(arg.split("=")[1]);
    }
    if (!Number.isSafeInteger(options.maxItems) || options.maxItems < 1) {
        throw new StageError("config", "--max-items debe ser un entero positivo");
    }
    if (!Number.isSafeInteger(options.pollMs) || options.pollMs < 1000) {
        throw new StageError("config", "--poll-ms debe ser al menos 1000");
    }
    return options;
}

function isTransientWorkerError(error) {
    const message = safeText(error?.message || error);
    const code = safeText(error?.cause?.code || error?.code || "");
    return /fetch failed|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up/i.test(message)
        || /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND/.test(code);
}

async function workerRequest(base, pathname, { token = "", method = "GET", body = null } = {}) {
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== null) headers["Content-Type"] = "application/json";
    let lastError = null;
    for (let attempt = 1; attempt <= 4; attempt += 1) {
        try {
            const response = await nativeFetch(`${base}${pathname}`, {
                method,
                headers,
                body: body === null ? undefined : JSON.stringify(body)
            });
            const text = await response.text();
            let data = {};
            if (text) {
                try { data = JSON.parse(text); } catch { data = {}; }
            }
            if (!response.ok) {
                // El detalle del Worker (motivo real del 409/500) no se pierde:
                // viaja en la alerta y en el estado del item.
                const detail = safeText(String(data?.message || data?.error || "")).slice(0, 140);
                const error = new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
                error.status = response.status;
                error.data = data;
                throw error;
            }
            return data;
        } catch (error) {
            lastError = error;
            if (!isTransientWorkerError(error) || attempt === 4) throw error;
            const delayMs = Math.min(1000 * 2 ** (attempt - 1), 8000);
            log("worker", `fetch transitorio ${method} ${pathname}; reintentando en ${Math.round(delayMs / 1000)}s`);
            await sleep(delayMs);
        }
    }
    throw lastError;
}

// La contraseña del fundador se rota en el panel del Worker y el Launcher la
// escribe en `%APPDATA%\.prisma\storage-founder.txt`. Esa es la fuente vigente:
// el viejo `worker-secrets.json` queda como respaldo para corridas manuales.
function founderCredentials() {
    const explicit = String(process.env.WORKER_SECRETS_PATH || "").trim();
    const appData = String(process.env.APPDATA || "").trim() ||
        path.join(String(process.env.USERPROFILE || ""), "AppData", "Roaming");
    const sources = explicit
        ? [() => readJson(explicit)]
        : [
            () => {
                const text = fs.readFileSync(path.join(appData, ".prisma", "storage-founder.txt"), "utf8")
                    .replace(/^\uFEFF/, "");
                const username = /^\s*Usuario:\s*(.+)$/mi.exec(text)?.[1]?.trim();
                const password = /^\s*Clave:\s*(.+)$/mi.exec(text)?.[1]?.trim();
                return { username, password };
            },
            () => readJson(SECRETS_PATH)
        ];
    for (const load of sources) {
        try {
            const founder = load();
            if (founder && founder.username && founder.password) return founder;
        } catch {
            // Fuente ausente o ilegible: se prueba la siguiente.
        }
    }
    return { username: "", password: "" };
}

const WORKER_SESSION_FILE = () => path.join(STATE_DIR, "worker-session.json");

function tokenExpiry(token) {
    try {
        const payload = JSON.parse(Buffer.from(String(token).split(".")[0], "base64url").toString("utf8"));
        return Number(payload.exp || 0);
    } catch {
        return 0;
    }
}

// El token dura 12 h: reusarlo evita repetir el PBKDF2 del login, que en el
// plan gratuito a veces excede el límite de CPU del Worker (503 intermitente).
function readWorkerSession(base) {
    try {
        const cached = readJson(WORKER_SESSION_FILE());
        if (!cached || cached.base !== base || !cached.token) return "";
        if (Number(cached.exp || 0) * 1000 < Date.now() + 5 * 60 * 1000) return "";
        return cached.token;
    } catch {
        return "";
    }
}

function saveWorkerSession(base, token) {
    try {
        fs.mkdirSync(STATE_DIR, { recursive: true });
        fs.writeFileSync(WORKER_SESSION_FILE(), JSON.stringify({ base, token, exp: tokenExpiry(token) }), { mode: 0o600 });
    } catch {
        // Sin caché el próximo login simplemente se repite.
    }
}

async function workerLogin(base) {
    const cached = readWorkerSession(base);
    if (cached) return cached;
    const founder = founderCredentials();
    if (!founder.username || !founder.password) {
        throw new StageError("auth", "el archivo local de Founder está incompleto");
    }
    // El plan gratuito del Worker limita la CPU (10 ms) y el PBKDF2 del login
    // a veces lo excede: Cloudflare responde 503 "Exceeded CPU Limit" de forma
    // intermitente. Reintentar con pausa evita falsos ceros en los conteos.
    let lastError = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const session = await workerRequest(base, "/api/auth/login", {
                method: "POST",
                body: { username: founder.username, password: founder.password }
            });
            if (!session.token) throw new StageError("auth", "el Worker no devolvió sesión");
            saveWorkerSession(base, session.token);
            return session.token;
        } catch (error) {
            lastError = error;
            const transient = Number(error?.status) === 503 ||
                /exceeded cpu|1102|HTTP 503/i.test(String(error?.message || ""));
            if (!transient || attempt === 3) throw error;
            log("auth", `login del Worker falló (intento ${attempt}/3); reintento`);
            await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
        }
    }
    throw lastError;
}

function stateFile(itemId) {
    return path.join(STATE_DIR, "items", `${itemId}.json`);
}

function profileDir(itemId) {
    return path.join(STATE_DIR, "camoufox-profiles", itemId);
}

function loadState(itemId) {
    const file = stateFile(itemId);
    if (!fs.existsSync(file)) return {};
    return readJson(file);
}

function saveState(itemId, state) {
    writeJson(stateFile(itemId), { ...state, itemId, updatedAt: new Date().toISOString() });
}

function redactState(itemId) {
    const state = loadState(itemId);
    delete state.password;
    delete state.mailboxToken;
    delete state.accessKeyId;
    delete state.secretAccessKey;
    state.stage = "completed";
    saveState(itemId, state);
}

function newPassword() {
    return `Prisma!${crypto.randomBytes(24).toString("base64url")}!9aA`;
}

async function ensureTempMailOrgPage(context) {
    if (!context) throw new StageError("mailbox", "tempmail.org sin contexto de navegador");
    let page = mailboxPages.get(context);
    if (page && !page.isClosed()) return page;
    page = await context.newPage();
    await gotoStable(page, TEMPM_ORG_URL);
    await page.waitForSelector("body", { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(2500);
    mailboxPages.set(context, page);
    return page;
}

async function tempMailOrgEvaluate(page, pathname, { method = "GET", body = null, token = null } = {}) {
    const params = {
        url: `${TEMPM_ORG_API}${pathname}`,
        method,
        body,
        token
    };
    return page.evaluate(async (input) => {
        const headers = { Accept: "application/json" };
        if (input.token) headers.Authorization = `Bearer ${input.token}`;
        if (input.body) headers["Content-Type"] = "application/json";
        const response = await fetch(input.url, {
            method: input.method,
            headers,
            ...(input.body ? { body: JSON.stringify(input.body) } : {})
        });
        const text = await response.text();
        let data = {};
        try {
            data = text ? JSON.parse(text) : {};
        } catch {
            data = { text: text.slice(0, 200) };
        }
        return {
            status: response.status,
            retryAfter: response.headers.get("retry-after"),
            data
        };
    }, params);
}

async function tempMailOrgFetch(page, pathname, { method = "GET", body = null, token = null, timeoutMs = 0, quotaFatal = false } = {}) {
    let attempt = 0;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        let result;
        try {
            if (timeoutMs) {
                let timer = null;
                try {
                    result = await Promise.race([
                        tempMailOrgEvaluate(page, pathname, { method, body, token }),
                        new Promise((_, reject) => {
                            timer = setTimeout(() => reject(new Error("tempmail.org sin respuesta")), timeoutMs);
                        })
                    ]);
                } finally {
                    if (timer) clearTimeout(timer);
                }
            } else {
                result = await tempMailOrgEvaluate(page, pathname, { method, body, token });
            }
        } catch (error) {
            result = { status: 503, retryAfter: null, data: {} };
            log("mailbox", `tempmail.org fetch transitorio: ${safeText(error?.message || "fetch failed")}`);
        }
        // La creación de buzones devuelve 429 cuando se agotó la cuota. Agotar
        // el backoff aquí quemaba dos salidas antes de rotar de proveedor.
        if (quotaFatal && Number(result.status) === 429) return result;
        if (!retryableMailStatus(result.status)) return result;
        attempt += 1;
        const retryAfter = Number(result.retryAfter);
        const backoff = Math.min(
            MAILBOX_RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 5),
            MAILBOX_RETRY_MAX_MS
        );
        const delay = Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : backoff;
        if (timeoutMs && Date.now() + delay >= deadline) return result;
        log("mailbox", `tempmail.org HTTP ${result.status}; reintentando en ${Math.round(delay / 1000)}s`);
        await sleep(delay);
    }
}

async function createTempMailOrgMailbox(page) {
    const context = typeof page?.context === "function" ? page.context() : page;
    const mailboxPage = await ensureTempMailOrgPage(context);
    const result = await tempMailOrgFetch(mailboxPage, "/mailbox", {
        method: "POST",
        timeoutMs: 45000,
        quotaFatal: true
    });
    if (result.status !== 200 && result.status !== 201) {
        throw new StageError("mailbox", `tempmail.org accounts HTTP ${result.status}`, {
            quotaExhausted: Number(result.status) === 429,
            status: Number(result.status) || 0
        });
    }
    const data = result.data || {};
    const address = data.mailbox || data.address || data.email || data.emailAddress;
    const token = data.token || data.accessToken || data.access_token || data.jwt;
    if (!address || !token) throw new StageError("mailbox", "tempmail.org respuesta incompleta");
    return {
        address,
        token,
        password: `Tmo-${crypto.randomBytes(8).toString("base64url")}!Aa1`,
        provider: "tempmail-org"
    };
}

async function tempMailOrgAlive(token, page) {
    if (!token) return false;
    if (typeof page?.context !== "function") return false;
    try {
        const mailboxPage = await ensureTempMailOrgPage(page.context());
        const result = await tempMailOrgFetch(mailboxPage, "/messages", {
            token,
            timeoutMs: 20000
        });
        if ([401, 403, 404, 410].includes(result.status)) return false;
        return result.status === 200 || retryableMailStatus(result.status);
    } catch {
        return true;
    }
}

function tempMailOrgMessages(data) {
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.messages)) return data.messages;
    if (Array.isArray(data?.items)) return data.items;
    if (Array.isArray(data?.results)) return data.results;
    if (Array.isArray(data?.data)) return data.data;
    if (data && typeof data === "object") {
        const list = Object.values(data).find((entry) => Array.isArray(entry));
        if (list) return list;
    }
    return [];
}

async function tempMailOrgEmails(token, page) {
    if (typeof page?.context !== "function") {
        throw new StageError("verify", "proveedor de buzón requiere navegador");
    }
    const mailboxPage = await ensureTempMailOrgPage(page.context());
    const result = await tempMailOrgFetch(mailboxPage, "/messages", {
        token,
        timeoutMs: 30000
    });
    if (result.status === 404 || result.status === 410) {
        throw new StageError("verify", "buzón expirado");
    }
    if (!retryableMailStatus(result.status) && result.status !== 200) {
        throw new StageError("verify", `buzón HTTP ${result.status}`);
    }
    const list = tempMailOrgMessages(result.data).slice(0, 20);
    const bodies = [];
    for (const message of list) {
        const id = message?._id || message?.id || message?.mail_id || message?.mailboxId;
        if (!id) {
            bodies.push(JSON.stringify(message || {}));
            continue;
        }
        const full = await tempMailOrgFetch(mailboxPage, `/messages/${encodeURIComponent(String(id))}`, {
            token,
            timeoutMs: 30000
        });
        if (!retryableMailStatus(full.status) && full.status !== 200) continue;
        if (full.status !== 200) continue;
        const raw = full.data || {};
        const detail = raw.message && typeof raw.message === "object"
            ? raw.message
            : raw.data && typeof raw.data === "object" && (raw.data.bodyHtml || raw.data.bodyText || raw.data.html || raw.data.text)
                ? raw.data
                : raw;
        bodies.push([
            detail.bodyHtml,
            detail.bodyText,
            detail.bodyPreview,
            detail.body,
            detail.html,
            detail.text,
            detail.body_plain,
            detail.subject,
            message.subject,
            message.from
        ].filter(Boolean).join("\n"));
    }
    return bodies;
}

async function waitTempMailOrgVerificationLink(token, timeoutMs, page) {
    const deadline = Date.now() + timeoutMs;
    const started = Date.now();
    let resent = false;
    let polls = 0;
    while (Date.now() < deadline) {
        const emails = await tempMailOrgEmails(token, page);
        const links = verificationLinks(emails);
        if (links.length > 0) return links[0];
        if (emails.length > 0) {
            log("verify", `correo recibido sin enlace reconocido: ${emails.length}`);
        }
        if (page && !resent && Date.now() - started >= VERIFY_RESEND_MS) {
            resent = true;
            const result = await resendVerification(page);
            if (result !== null) {
                log("verify", `reenvío solicitado desde la consola: ${result}`);
            }
        }
        // Auth0 entrega el correo en ~10-20 s: seis sondeos de 5 s evitan
        // perder la ventana de 60 s del buzón por un backoff prematuro.
        polls += 1;
        const delay = polls < TEMPM_ORG_FAST_POLLS
            ? TEMPM_ORG_POLL_MS
            : Math.min(MAILBOX_RETRY_BASE_MS * 2 ** Math.min(polls - TEMPM_ORG_FAST_POLLS, 4), MAILBOX_RETRY_MAX_MS);
        await sleep(Math.min(delay, Math.max(0, deadline - Date.now())));
    }
    throw verificationTimeoutError();
}

async function createTempMailLolMailbox() {
    const response = await mailboxFetch("/inboxes", {
        method: "POST",
        body: { community: false, domain: MAILBOX_DOMAIN },
        timeoutMs: 45000
    });
    if (!response.ok) throw new StageError("mailbox", `HTTP ${response.status}`);
    const data = await response.json();
    const inbox = data.inbox || data;
    const address = inbox.address;
    const token = inbox.token;
    if (!address || !token) {
        throw new StageError("mailbox", "respuesta incompleta");
    }
    return { address, token, password: newPassword(), provider: "tempmail" };
}

function noximailUrl(pathname, params = {}) {
    const url = new URL(pathname, NOXIMAIL_API);
    for (const [key, value] of Object.entries(params || {})) {
        if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
    return `${url.pathname}${url.search}`;
}

async function noximailFetch(pathname, { timeoutMs = 20000 } = {}) {
    let attempt = 0;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        let response;
        try {
            response = await fetch(`${NOXIMAIL_API}${pathname}`, {
                headers: { Accept: "application/json" }
            });
        } catch (error) {
            response = syntheticFetchResponse(503);
            log("mailbox", `noximail fetch transitorio: ${safeText(error?.message || "fetch failed")}`);
        }
        if (!retryableMailStatus(response.status)) return response;
        attempt += 1;
        await response.text().catch(() => {});
        const retryAfter = Number(response.headers.get("retry-after"));
        const backoff = Math.min(
            MAILBOX_RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 5),
            MAILBOX_RETRY_MAX_MS
        );
        const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff;
        if (timeoutMs && Date.now() + delay >= deadline) return response;
        log("mailbox", `noximail HTTP ${response.status}; reintentando en ${Math.round(delay / 1000)}s`);
        await sleep(delay);
    }
}

// Intersección del listado vivo, los dominios con MX verificados y el libro.
// El dominio configurado gana si sigue activo y no rechazado; después manda el
// libro y por último el primer dominio activo que no esté rechazado.
function selectNoximailDomain(activeDomains, configured = "") {
    const allowed = new Set(NOXIMAIL_MX_DOMAINS);
    const active = [];
    for (const entry of Array.isArray(activeDomains) ? activeDomains : []) {
        const raw = typeof entry === "string" ? entry : entry?.name || entry?.domain || "";
        const domain = emailDomain(`x@${String(raw).trim().toLowerCase()}`);
        if (domain && allowed.has(domain) && entry?.active !== false && !active.includes(domain)) {
            active.push(domain);
        }
    }
    const ledger = loadDomainLedger();
    const rejected = new Set(Object.keys(ledger.rejected));
    const wanted = emailDomain(`x@${String(configured || "").trim().toLowerCase()}`);
    if (wanted && active.includes(wanted) && !rejected.has(wanted)) return wanted;
    const accepted = preferredEmailDomains()
        .find((domain) => active.includes(domain) && !rejected.has(domain));
    if (accepted) return accepted;
    return active.find((domain) => !rejected.has(domain)) || "";
}

async function noximailDomain() {
    const response = await noximailFetch("/api/open/domains", { timeoutMs: 20000 });
    if (!response.ok) throw new StageError("mailbox", `noximail dominios HTTP ${response.status}`);
    const data = await response.json().catch(() => ({}));
    const domain = selectNoximailDomain(data.domains || [], NOXIMAIL_DOMAIN);
    if (!domain) {
        log("mailbox", "noximail sin dominios activos con MX fuera del libro de rechazados");
        throw new StageError("mailbox", "noximail sin dominio elegible");
    }
    if (NOXIMAIL_DOMAIN && domain !== NOXIMAIL_DOMAIN) {
        log("mailbox", "dominio configurado de Noximail fuera del listado activo; usando el libro");
    }
    return domain;
}

async function createNoximailMailbox() {
    const domain = await noximailDomain();
    const response = await noximailFetch(noximailUrl("/api/open/email", { domain }), { timeoutMs: 30000 });
    if (!response.ok) throw new StageError("mailbox", `noximail HTTP ${response.status}`);
    const data = await response.json().catch(() => ({}));
    const address = emailDomain(data.email) ? String(data.email).trim().toLowerCase() : "";
    if (!address) throw new StageError("mailbox", "noximail respuesta incompleta");
    if (emailDomain(address) !== domain) throw new StageError("mailbox", "noximail devolvió otro dominio");
    // La bandeja se lee por dirección; el token de sesión no hace falta para
    // verificar y no se guarda fuera del estado local del buzón.
    return { address, token: address, password: newPassword(), provider: "noximail" };
}

async function noximailAlive(token) {
    const response = await noximailFetch(noximailUrl("/api/open/inbox", { email: token }), { timeoutMs: 20000 });
    if (response.status === 404 || response.status === 410) return false;
    return response.ok || response.status === 429 || response.status >= 500;
}

async function noximailEmails(token) {
    const response = await noximailFetch(noximailUrl("/api/open/inbox", { email: token }), { timeoutMs: 30000 });
    if (response.status === 404 || response.status === 410) {
        throw new StageError("verify", "buzón expirado");
    }
    if (!response.ok) throw new StageError("verify", `buzón HTTP ${response.status}`);
    const data = await response.json().catch(() => ({}));
    const messages = Array.isArray(data.messages) ? data.messages : Array.isArray(data.emails) ? data.emails : [];
    return messages.slice(0, 20);
}

async function waitNoximailVerificationLink(token, timeoutMs, page) {
    const deadline = Date.now() + timeoutMs;
    const started = Date.now();
    let resent = false;
    while (Date.now() < deadline) {
        const emails = await noximailEmails(token);
        const links = verificationLinks(emails);
        if (links.length > 0) return links[0];
        if (emails.length > 0) {
            log("verify", `correo recibido sin enlace reconocido: ${emails.length}`);
        }
        if (page && !resent && Date.now() - started >= VERIFY_RESEND_MS) {
            resent = true;
            const result = await resendVerification(page);
            if (result !== null) {
                log("verify", `reenvío solicitado desde la consola: ${result}`);
            }
        }
        await sleep(2000);
    }
    throw verificationTimeoutError();
}

function dropTempMailOrgPage(page) {
    if (typeof page?.context !== "function") return;
    const context = page.context();
    const cached = mailboxPages.get(context);
    if (cached && !cached.isClosed()) cached.close().catch(() => {});
    mailboxPages.delete(context);
}

// --- Buzón Gmail con plus-addressing -------------------------------------
// El módulo se carga sólo cuando gmail-plus entra en juego: la vía por
// navegador no necesita imapflow ni credenciales de correo.
let gmailModule = null;
let gmailReader = null;
let gmailProbe = null; // { ok, reason }

function gmailApi() {
    if (gmailModule) return gmailModule;
    try {
        gmailModule = require("./provision/gmail-mailbox.cjs");
    } catch (error) {
        throw new StageError("mailbox",
            `gmail-plus no disponible: ${safeText(error?.message || error)} (npm i imapflow mailparser)`);
    }
    return gmailModule;
}

function gmailConfigOrThrow() {
    const api = gmailApi();
    const config = api.gmailConfig();
    if (!config.user || !config.pass) {
        throw new StageError("mailbox",
            `gmail-plus sin credenciales; define GMAIL_USER/GMAIL_APP_PASSWORD o ${api.DEFAULT_SECRETS_PATH}`);
    }
    return config;
}

async function gmailReaderInstance() {
    if (gmailReader) return gmailReader;
    const api = gmailApi();
    gmailReader = new api.GmailLinkReader(gmailConfigOrThrow(), {
        logger: (line) => log("mailbox", line)
    });
    return gmailReader;
}

// Una conexión por proceso: el primer sondeo paga el handshake y el resultado
// se reutiliza. Un fallo se reintenta tras un minuto: el operador puede dejar
// el archivo de secretos o corregir la app password con el agente vivo, y una
// credencial mala no debe quedar grabada hasta reiniciar.
const GMAIL_PROBE_RETRY_MS = 60000;

async function gmailReadable() {
    if (gmailProbe && (gmailProbe.ok || Date.now() - gmailProbe.at < GMAIL_PROBE_RETRY_MS)) {
        return gmailProbe.ok;
    }
    try {
        const reader = await gmailReaderInstance();
        await reader.connect();
        gmailProbe = { ok: true, reason: "", at: Date.now() };
    } catch (error) {
        gmailProbe = {
            ok: false,
            reason: safeText(error?.message || error).slice(0, 160),
            at: Date.now()
        };
        log("mailbox", `gmail-plus ilegible: ${gmailProbe.reason}`);
        // El lector guarda el config leído al construirse; si las credenciales
        // cambiaron en disco hay que reconstruirlo, no sólo reintentar.
        if (/credenciales|authentication|falta/i.test(gmailProbe.reason)) await closeGmailReader();
    }
    return gmailProbe.ok;
}

async function closeGmailReader() {
    const reader = gmailReader;
    gmailReader = null;
    if (reader) await reader.close().catch(() => {});
}

async function createGmailPlusMailbox(itemId = "") {
    const api = gmailApi();
    const config = gmailConfigOrThrow();
    const base = api.gmailPlusBase(config);
    if (!base) throw new StageError("mailbox", "gmail-plus: base Gmail inválida");
    const trace = String(itemId || "").replace(/[^a-z0-9]/gi, "").slice(0, 10).toLowerCase() || "item";
    const address = api.createAlias({
        base,
        tag: `tigris-${trace}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`
    });
    // Credenciales malas se detectan aquí, no 30 s después en el gate de lectura.
    if (!await gmailReadable()) {
        throw new StageError("mailbox", `buzón gmail-plus no legible: ${gmailProbe?.reason || "sin causa"}`);
    }
    return { address, password: newPassword(), token: address, provider: "gmail-plus" };
}

async function mailboxReadable(token, provider, page) {
    if (!token) return false;
    const selected = normalizeProvider(provider) || "tempmail-org";
    const run = async () => {
        if (selected === "gmail-plus") return gmailReadable();
        if (selected === "mail-tm") {
            const response = await mailTmFetch("/me", { token, timeoutMs: 20000 });
            return response.ok;
        }
        if (selected === "noximail") return noximailAlive(token);
        if (selected === "tempmail-org") {
            if (typeof page?.context !== "function") return false;
            const mailboxPage = await ensureTempMailOrgPage(page.context());
            const result = await tempMailOrgFetch(mailboxPage, "/messages", {
                token,
                timeoutMs: 20000
            });
            return result.status === 200;
        }
        if (selected === "guerrilla") {
            const response = await guerrillaFetch(
                { f: "check_email", seq: 0, sid_token: token },
                { timeoutMs: 20000 }
            );
            return response.ok;
        }
        if (selected === "dropmail") {
            const response = await dropMailGraphql(
                "query($id: ID!) { session(id: $id) { id } }",
                { id: token },
                { timeoutMs: 20000 }
            );
            if (!response.ok) return false;
            const data = await response.json().catch(() => ({}));
            return !Array.isArray(data.errors) && Boolean(data?.data?.session?.id);
        }
        const response = await mailboxFetch(`/inboxes/${encodeURIComponent(token)}`, {
            timeoutMs: 20000
        });
        if (!response.ok) return false;
        const data = await response.json().catch(() => ({}));
        const inbox = data.inbox || data;
        return !inbox.expired;
    };
    try {
        return await withNodeProxyMode("direct", run);
    } catch (error) {
        if (activeProxyEntry && isMailboxIpBlockError(error)) {
            log("mailbox", `lectura de buzón bloqueada por IP; reintentando vía proxy`);
            return await withNodeProxyMode("proxy", run).catch(() => false);
        }
        return false;
    }
}

async function waitForMailboxReadable(mailbox, page) {
    const started = Date.now();
    const deadline = started + MAILBOX_READY_TIMEOUT_MS;
    let polls = 0;
    log("mailbox", `esperando buzón legible de ${mailbox.provider} (${Math.round(MAILBOX_READY_TIMEOUT_MS / 1000)}s)`);
    while (Date.now() < deadline) {
        polls += 1;
        if (await mailboxReadable(mailbox.token, mailbox.provider, page)) {
            log("mailbox", `buzón ${mailbox.provider} legible tras ${Math.round((Date.now() - started) / 1000)}s (${polls} sondeos)`);
            return true;
        }
        await sleep(Math.min(MAILBOX_READY_POLL_MS, Math.max(0, deadline - Date.now())));
    }
    return false;
}

async function createMailbox(page = null, itemId = "", after = null) {
    const configured = providerOrder(after);
    const order = configured.filter((provider) => {
        const remaining = mailboxCooldownRemaining(provider);
        if (remaining > 0) {
            log("mailbox", `proveedor ${provider} en cooldown; omitido (${Math.ceil(remaining / 1000)}s)`);
            return false;
        }
        return true;
    });
    if (order.length === 0) {
        const pending = configured
            .map((provider) => `${provider}:${Math.ceil(mailboxCooldownRemaining(provider) / 1000)}s`)
            .join(", ");
        throw new StageError("verify", `proveedores de buzón en cooldown: ${pending}`);
    }
    let lastError = null;
    for (const provider of order) {
        const run = async () => {
            if (provider === "mail-tm") return createMailTmMailbox();
            if (provider === "gmail-plus") return createGmailPlusMailbox(itemId);
            if (provider === "tempmail-org") return createTempMailOrgMailbox(page);
            if (provider === "guerrilla") return createGuerrillaMailbox();
            if (provider === "dropmail") return createDropMailMailbox();
            if (provider === "noximail") return createNoximailMailbox();
            return createTempMailLolMailbox();
        };
        try {
            let mailbox;
            try {
                mailbox = await withNodeProxyMode("direct", run);
            } catch (error) {
                if (!isMailboxRateExhausted(error) && activeProxyEntry && isMailboxIpBlockError(error)) {
                    log("mailbox", `proveedor ${provider} bloqueado por IP; reintentando vía proxy`);
                    mailbox = await withNodeProxyMode("proxy", run);
                } else {
                    throw error;
                }
            }
            if (!await waitForMailboxReadable(mailbox, page)) {
                if (provider === "tempmail-org") dropTempMailOrgPage(page);
                lastError = new StageError("mailbox", `buzón ${provider} no legible tras ${Math.round(MAILBOX_READY_TIMEOUT_MS / 1000)}s`);
                log("mailbox", `proveedor ${provider} falló: ${safeText(lastError.message)}`);
                continue;
            }
            log("mailbox", `buzón ${provider} preparado${itemId ? ` · ${itemId}` : ""}`);
            return mailbox;
        } catch (error) {
            lastError = error;
            if (isMailboxRateExhausted(error)) {
                if (provider === "tempmail-org") dropTempMailOrgPage(page);
                markMailboxCooldown(provider, "HTTP 429/cuota");
                continue;
            }
            log("mailbox", `proveedor ${provider} falló: ${safeText(error?.message || error)}`);
        }
    }
    throw new StageError("verify", `proveedores de buzón agotados: ${safeText(lastError?.message || "sin causa")}`);
}

async function mailboxAlive(token, provider = MAILBOX_PROVIDER, page = null) {
    if (!token) return false;
    const run = async () => {
        const selected = normalizeProvider(provider) || "mail-tm";
        if (selected === "gmail-plus") return gmailReadable();
        if (selected === "mail-tm") return mailTmAlive(token);
        if (selected === "tempmail-org") return tempMailOrgAlive(token, page);
        if (selected === "guerrilla") return guerrillaAlive(token);
        if (selected === "dropmail") return dropMailAlive(token);
        if (selected === "noximail") return noximailAlive(token);
        try {
            const response = await mailboxFetch(`/inboxes/${encodeURIComponent(token)}`, {
                timeoutMs: 20000
            });
            if (response.ok) {
                const data = await response.json();
                const inbox = data.inbox || data;
                return !inbox.expired;
            }
            // Sólo 404/410 prueba que el buzón expiró. Códigos transitorios no
            // descartan credenciales válidas.
            return response.status !== 404 && response.status !== 410;
        } catch {
            return true;
        }
    };
    try {
        return await withNodeProxyMode("direct", run);
    } catch (error) {
        if (activeProxyEntry && isMailboxIpBlockError(error)) {
            log("mailbox", "alive bloqueado por IP; reintentando vía proxy");
            return withNodeProxyMode("proxy", run);
        }
        return true;
    }
}

function emailKey(value) {
    return String(value || "").trim().toLowerCase();
}

function emailDomain(value) {
    const address = emailKey(value);
    const at = address.lastIndexOf("@");
    if (at < 1 || at === address.length - 1) return "";
    const domain = address.slice(at + 1);
    if (!/^[a-z0-9.-]{1,253}$/.test(domain) || domain.includes("..")) return "";
    return domain;
}

function emptyDomainLedger() {
    return { version: 1, accepted: {}, rejected: {}, history: [] };
}

function sanitizeDomainMap(value) {
    const output = {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return output;
    for (const [rawDomain, rawEntry] of Object.entries(value)) {
        const domain = emailDomain(`x@${rawDomain}`);
        if (!domain) continue;
        output[domain] = {
            domain,
            count: Math.max(0, Number(rawEntry?.count) || 0),
            lastAt: safeText(rawEntry?.lastAt || "").slice(0, 40),
            lastBucket: BUCKET_RE.test(String(rawEntry?.lastBucket || "")) ? rawEntry.lastBucket : "",
            lastReason: safeText(rawEntry?.lastReason || "").slice(0, 120)
        };
    }
    return output;
}

function loadDomainLedger() {
    try {
        const raw = readJson(DOMAIN_LEDGER_PATH);
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyDomainLedger();
        return {
            version: 1,
            accepted: sanitizeDomainMap(raw.accepted),
            rejected: sanitizeDomainMap(raw.rejected),
            history: (Array.isArray(raw.history) ? raw.history : []).slice(-DOMAIN_HISTORY_LIMIT)
                .filter((entry) => entry && typeof entry === "object")
                .map((entry) => ({
                    at: safeText(entry.at || "").slice(0, 40),
                    domain: emailDomain(`x@${entry.domain || ""}`),
                    outcome: entry.outcome === "accepted" || entry.outcome === "rejected" ? entry.outcome : "",
                    bucket: BUCKET_RE.test(String(entry.bucket || "")) ? entry.bucket : "",
                    reason: safeText(entry.reason || "").slice(0, 120)
                }))
                .filter((entry) => entry.domain && entry.outcome)
        };
    } catch {
        return emptyDomainLedger();
    }
}

function saveDomainLedger(ledger) {
    writeJson(DOMAIN_LEDGER_PATH, {
        version: 1,
        accepted: ledger.accepted || {},
        rejected: ledger.rejected || {},
        history: (Array.isArray(ledger.history) ? ledger.history : []).slice(-DOMAIN_HISTORY_LIMIT)
    });
}

function applyDomainOutcome(ledger, email, outcome, meta = {}, at = new Date().toISOString()) {
    const domain = emailDomain(email);
    const selected = outcome === "accepted" || outcome === "rejected" ? outcome : "";
    if (!domain || !selected) return "";
    // Gmail no es un dominio desechable del libro: anotarlo contaminaría la
    // selección de dominios de los proveedores temporales.
    if (domain === "gmail.com") return "";
    const bucket = BUCKET_RE.test(String(meta.bucket || "")) ? String(meta.bucket) : "";
    const reason = safeText(meta.reason || "").slice(0, 120);
    const target = ledger[selected];
    const previous = selected === "accepted" ? ledger.rejected : ledger.accepted;
    // El ultimo desenlace manda: un dominio que vuelve a funcionar deja de
    // estar rechazado y uno que falla deja de recomendarse.
    delete previous[domain];
    const entry = target[domain] || { domain, count: 0, lastAt: "", lastBucket: "", lastReason: "" };
    entry.count += 1;
    entry.lastAt = at;
    if (bucket) entry.lastBucket = bucket;
    if (reason) entry.lastReason = reason;
    target[domain] = entry;
    ledger.history.push({ at, domain, outcome: selected, bucket, reason });
    ledger.history = ledger.history.slice(-DOMAIN_HISTORY_LIMIT);
    return domain;
}

function recordDomainOutcome(email, outcome, meta = {}) {
    const ledger = loadDomainLedger();
    const domain = applyDomainOutcome(ledger, email, outcome, meta);
    if (domain) saveDomainLedger(ledger);
    return domain;
}

// El dominio se registra en cuanto el alta es aceptada y el correo de
// verificación llega, no sólo tras /complete. Un bucket que muera en la etapa
// de consola no debe quemar un dominio que sí supo registrar y verificar:
// rotateMailbox() vuelve a pedirlo cuando DropMail lo ofrece de nuevo.
function recordUsableEmailDomain(state, reason) {
    try {
        const domain = recordDomainOutcome(state.email, "accepted", {
            bucket: state.bucket,
            reason
        });
        if (domain) log("mailbox", `dominio ${domain} anotado como aceptado · ${reason}`);
        return domain;
    } catch (error) {
        log("mailbox", `no se pudo anotar dominio aceptado: ${safeText(error?.message || error)}`);
        return "";
    }
}

function preferredEmailDomains() {
    const ledger = loadDomainLedger();
    return Object.keys(ledger.accepted)
        .filter((domain) => !ledger.rejected[domain])
        .sort((left, right) =>
            ledger.accepted[right].count - ledger.accepted[left].count ||
            String(ledger.accepted[right].lastAt || "").localeCompare(String(ledger.accepted[left].lastAt || "")));
}

function backfillDomainLedger() {
    try {
        const ledger = loadDomainLedger();
        const dir = path.join(STATE_DIR, "items");
        let added = 0;
        for (const file of fs.readdirSync(dir)) {
            if (!file.endsWith(".json")) continue;
            let saved;
            try { saved = readJson(path.join(dir, file)); } catch { continue; }
            if (saved?.stage !== "completed") continue;
            const bucket = BUCKET_RE.test(String(saved.bucket || "")) ? saved.bucket : "";
            if (applyDomainOutcome(ledger, saved.email, "accepted", {
                bucket,
                reason: "bucket registrado (historico)"
            })) added += 1;
        }
        if (added) saveDomainLedger(ledger);
        log("mailbox", `libro de dominios: ${added} buckets completados incorporados`);
        return added;
    } catch (error) {
        log("mailbox", `no se pudo backfill del libro de dominios: ${safeText(error?.message || error)}`);
        return 0;
    }
}

// Un correo ya registrado en el Worker o en otro item del pool produce el
// rechazo genérico de Auth0. Se comprueba antes de enviar el alta, sin imprimir
// direcciones: solo se guarda el conjunto en memoria para decidir la rotación.
// El archivo del item en curso se excluye: su propio buzón acaba de crearse y
// no debe contarse como "en uso" antes del primer envío.
async function knownEmails(base, token, excludeItemId = null) {
    const set = new Set();
    try {
        const data = await workerRequest(base, "/api/admin/storage-accounts", { token });
        for (const account of data?.accounts || []) {
            const key = emailKey(account.email);
            if (key) set.add(key);
        }
    } catch (error) {
        log("mailbox", `no se pudo consultar cuentas del Worker: ${safeText(error?.message || error)}`);
    }
    try {
        const dir = path.join(STATE_DIR, "items");
        for (const file of fs.readdirSync(dir)) {
            if (!file.endsWith(".json")) continue;
            if (excludeItemId && file === `${excludeItemId}.json`) continue;
            let saved;
            try { saved = readJson(path.join(dir, file)); } catch { continue; }
            for (const value of [
                saved.email,
                ...(Array.isArray(saved.usedEmails) ? saved.usedEmails : []),
                ...(Array.isArray(saved.sentEmails) ? saved.sentEmails : [])
            ]) {
                const key = emailKey(value);
                if (key) set.add(key);
            }
        }
    } catch (error) {
        log("mailbox", `no se pudo leer historial local de buzones: ${safeText(error?.message || error)}`);
    }
    return set;
}

async function rotateMailbox(itemId, state, reason = "", page = null, after = null, known = null) {
    const used = Array.isArray(state.usedEmails) ? state.usedEmails : [];
    const sent = Array.isArray(state.sentEmails) ? state.sentEmails : [];
    const rejected = new Set([
        ...used.map(emailKey),
        ...sent.map(emailKey),
        ...(known ? [...known].map(emailKey) : [])
    ]);
    const ledger = loadDomainLedger();
    const preferred = new Set(Object.keys(ledger.accepted).filter((domain) => !ledger.rejected[domain]));
    const rejectedDomains = new Set(Object.keys(ledger.rejected));
    const attemptLimit = ALLOWED_MAIL_DOMAINS.length ? FORCED_DOMAIN_ATTEMPTS : DOMAIN_PREFER_ATTEMPTS;
    let mailbox = null;
    // providerOrder(after) rota desde el proveedor indicado; "primary" usa el
    // configurado sin heredar el proveedor del intento anterior. tempmail.org
    // elige dominio al azar: se repite la emisión, con tope, hasta caer en un
    // dominio ya aceptado. Un dominio rechazado se evita pero no bloquea.
    for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
        mailbox = await createMailbox(page, itemId, after === "primary" ? null : (after || state.mailboxProvider));
        const domain = emailDomain(mailbox.address);
        if (rejected.has(emailKey(mailbox.address))) {
            log("mailbox", `buzón ya usado; solicitando otro (${attempt}/${attemptLimit})`);
            if (mailbox.provider === "tempmail-org") dropTempMailOrgPage(page);
            continue;
        }
        // El alias Gmail es único por emisión: el libro de dominios desechables
        // no aplica y no debe forzar reintentos para "elegir" gmail.com.
        if (mailbox.provider === "gmail-plus") break;
        if (ALLOWED_MAIL_DOMAINS.length) {
            if (!ALLOWED_MAIL_DOMAINS.includes(domain)) {
                if (attempt < attemptLimit) {
                    log("mailbox", `dominio ${domain} descartado; se requiere uno de ${ALLOWED_DOMAIN_LIST} (${attempt}/${attemptLimit})`);
                }
                if (mailbox.provider === "tempmail-org") dropTempMailOrgPage(page);
                continue;
            }
            break;
        }
        if (preferred.has(domain)) break;
        if (preferred.size === 0 && !rejectedDomains.has(domain)) break;
        if (attempt < attemptLimit) {
            log("mailbox", `dominio ${domain} fuera del libro; solicitando otro (${attempt}/${attemptLimit})`);
            if (mailbox.provider === "tempmail-org") dropTempMailOrgPage(page);
        }
    }
    if (!mailbox || rejected.has(emailKey(mailbox.address))) {
        throw new StageError("mailbox", "el proveedor devolvió un buzón ya usado");
    }
    if (ALLOWED_MAIL_DOMAINS.length && !ALLOWED_MAIL_DOMAINS.includes(emailDomain(mailbox.address))) {
        throw new StageError("mailbox", `el proveedor no entregó ${ALLOWED_DOMAIN_LIST} tras ${attemptLimit} intentos`);
    }
    state.email = mailbox.address;
    state.password = mailbox.password || newPassword();
    state.mailboxToken = mailbox.token;
    state.mailboxProvider = mailbox.provider || MAILBOX_PROVIDER;
    state.usedEmails = [...new Set([...used.map(emailKey), emailKey(mailbox.address)])]
        .filter(Boolean).slice(-USED_EMAIL_HISTORY_LIMIT);
    state.sentEmails = [...new Set(sent.map(emailKey))].filter(Boolean).slice(-USED_EMAIL_HISTORY_LIMIT);
    delete state.accessKeyId;
    delete state.secretAccessKey;
    state.stage = "signup";
    saveState(itemId, state);
    log("mailbox", `buzón nuevo para el registro (${state.mailboxProvider})${reason ? `; ${reason}` : ""}`);
}

async function ensureFreshMailbox(itemId, state, base, token, page, reason, known = null) {
    const used = known || (base && token ? await knownEmails(base, token, itemId) : new Set());
    const localSent = new Set((Array.isArray(state.sentEmails) ? state.sentEmails : [])
        .map(emailKey).filter(Boolean));
    const key = emailKey(state.email);
    if (key && (used.has(key) || localSent.has(key))) {
        log("mailbox", `correo ya en uso; descartado antes del alta (${reason})`);
        await rotateMailbox(itemId, state, `correo en uso; ${reason}`, page, "primary", used);
        return true;
    }
    return false;
}

function verificationLinks(emails) {
    const blob = JSON.stringify(emails || [])
        .replace(/\\u003d/gi, "=")
        .replace(/\\u0026/gi, "&")
        .replace(/&amp;/g, "&");
    const pattern = /https?:\/\/auth\.storage\.tigrisdata\.io\/u\/email-verification\?ticket=[^"'\\<> &]+/g;
    return [...new Set(blob.match(pattern) || [])];
}

// v3 /wait bloquea hasta 60 s y devuelve los correos que llegan. v2 borraba el
// inbox en cada lectura, así que un sondeo temprano podía descartar el enlace.
async function resendVerification(page) {
    const resend = page.getByRole("button", { name: /resend verification email/i }).first();
    if (!await resend.count()) return null;
    const responsePromise = page.waitForResponse(
        (response) => response.url().includes("/tigris-iam/resend-email-verification") &&
            response.request().method() === "POST",
        { timeout: 12000 }
    ).catch(() => null);
    await resend.click({ timeout: 10000 }).catch(() => {});
    const response = await responsePromise;
    const feedback = await signupFeedback(page);
    if (!response) return feedback || "sin respuesta del endpoint";
    let payload = {};
    try {
        payload = await response.json();
    } catch {
        payload = {};
    }
    const detail = safeText(String(payload.status || payload.message || "")).slice(0, 120);
    return `HTTP ${response.status()}${detail ? `: ${detail}` : ""}${feedback ? `: ${feedback}` : ""}`;
}

// Auth0 no garantiza el correo de verificación al crear la cuenta por API. Un
// login con las credenciales nuevas deja la cuenta en la pantalla de
// verificación; "Resend" ahí emite un enlace fresco y confirma que la cuenta
// existe. Presupuesto duro: 45 s, una sola vez por dirección.
async function primeVerificationEmail(page, itemId, state) {
    if (state.mailboxProvider !== "gmail-plus") return false;
    if (!state.email || state.verificationPrimedFor === state.email) return false;
    state.verificationPrimedFor = state.email;
    saveState(itemId, state);
    const deadline = Date.now() + 45000;
    try {
        if (await resendVerification(page) !== null) {
            log("verify", "reenvío solicitado en pantalla de verificación");
            return true;
        }
        await gotoStable(page, CONSOLE_URL);
        let route = await waitForAuthRoute(page, 20000);
        if (route === "console" || route === "root") {
            await clearAuthSession(page);
            await gotoStable(page, CONSOLE_URL);
            route = await waitForAuthRoute(page, 20000);
        }
        if (route === "verify") {
            const resent = await resendVerification(page);
            log("verify", `pantalla de verificación tras alta API; reenvío ${resent === null ? "sin botón" : "solicitado"}`);
            return resent !== null;
        }
        if (route === "login" || route === "signup") {
            if (route === "signup") {
                await gotoStable(page, CONSOLE_URL);
                route = await waitForAuthRoute(page, 20000);
            }
            if (route === "login" && await page.locator("#username, #email").first().count()) {
                await fillEmail(page, state.email, "login");
                await fillPassword(page, state.password, "login");
                const loginButton = page.getByRole("button", { name: "Login", exact: true }).first();
                if (await loginButton.count()) {
                    await safeClick(page, loginButton, "login tras alta API", { timeoutMs: 15000 });
                }
                while (Date.now() < deadline) {
                    const url = page.url();
                    if (/verifyemail|check-your-inbox|email-verification/.test(url)) break;
                    if (/\/to_[A-Za-z0-9]+/.test(url)) return true;
                    await sleep(500);
                }
            }
        }
        const resent = await resendVerification(page);
        if (resent !== null) {
            log("verify", `correo de verificación reenviado: ${resent}`);
            return true;
        }
        log("verify", `sin pantalla de verificación tras login (${navigationShape(page.url())})`);
        return false;
    } catch (error) {
        log("verify", `no se pudo forzar el correo de verificación: ${safeText(error?.message || error).slice(0, 140)}`);
        return false;
    }
}

async function waitGmailPlusVerificationLink(address, timeoutMs) {
    if (!address) throw new StageError("verify", "no llegó el email de verificación (gmail-plus): alias vacío");
    // El socket que abrió el alta puede llevar minutos ocioso: se descarta y se
    // abre una conexión nueva antes de esperar. Un IMAP caído se reportaba como
    // "missing" y rotaba un alias cuyo correo ya estaba en la bandeja.
    await closeGmailReader();
    const reader = await gmailReaderInstance();
    // Gmail entrega el correo de Auth0 con latencia variable: en la corrida
    // fix-domain-74c llegó a los ~3 min, después de las ventanas de 90 s, así
    // que cada rotación descartaba un alias cuyo correo sí estaba en camino.
    // El E2E usó 300 s; el agente iguala ese techo para gmail-plus.
    const window = Math.max(Number(timeoutMs) || 0, GMAIL_VERIFY_TIMEOUT_MS);
    try {
        return await reader.waitForLink({ address, timeoutMs: window });
    } catch (error) {
        // "missing" hace que recoverMailbox rote buzón y reenvíe el alta. Un
        // fallo de IMAP sin esa marca dejaría el item muerto sin recuperación.
        throw new StageError("verify",
            `no llegó el email de verificación (gmail-plus): ${safeText(error?.message || error).slice(0, 140)}`);
    }
}

async function waitVerificationLink(token, timeoutMs = VERIFY_TIMEOUT_MS, page = null, provider = MAILBOX_PROVIDER, address = "") {
    const run = async () => {
        const selected = normalizeProvider(provider) || "mail-tm";
        if (selected === "gmail-plus") return waitGmailPlusVerificationLink(address || token, timeoutMs);
        if (selected === "mail-tm") return waitMailTmVerificationLink(token, timeoutMs, page);
        if (selected === "tempmail-org") return waitTempMailOrgVerificationLink(token, timeoutMs, page);
        if (selected === "guerrilla") return waitGuerrillaVerificationLink(token, timeoutMs, page);
        if (selected === "dropmail") return waitDropMailVerificationLink(token, timeoutMs, page);
        if (selected === "noximail") return waitNoximailVerificationLink(token, timeoutMs, page);
        const deadline = Date.now() + timeoutMs;
        const started = Date.now();
        let resent = false;
        while (Date.now() < deadline) {
            const remaining = deadline - Date.now();
            const seconds = Math.max(1, Math.min(
                MAILBOX_WAIT_SECONDS,
                Math.ceil(remaining / 1000)
            ));
            const response = await mailboxFetch(
                `/inboxes/${encodeURIComponent(token)}/wait?timeout=${seconds}`,
                { timeoutMs: remaining + 10000 }
            );
            if (response.status === 404 || response.status === 410) {
                throw new StageError("verify", "buzón expirado");
            }
            if (!response.ok) throw new StageError("verify", `buzón HTTP ${response.status}`);
            const data = await response.json();
            const emails = Array.isArray(data.emails) ? data.emails : [];
            const links = verificationLinks(emails);
            if (links.length > 0) return links[0];
            if (emails.length > 0) {
                log("verify", `correo recibido sin enlace reconocido: ${emails.length}`);
            }
            if (page && !resent && Date.now() - started >= VERIFY_RESEND_MS) {
                resent = true;
                const result = await resendVerification(page);
                if (result !== null) {
                    log("verify", `reenvío solicitado desde la consola: ${result}`);
                }
            }
            await sleep(250);
        }
        throw verificationTimeoutError();
    };
    try {
        return await withNodeProxyMode("direct", run);
    } catch (error) {
        if (activeProxyEntry && isMailboxIpBlockError(error)) {
            log("mailbox", `verificación bloqueada por IP; reintentando vía proxy`);
            return withNodeProxyMode("proxy", run);
        }
        throw error;
    }
}

const contexts = new Set();
let warmItemId = null;
let warmProxyIndex = null;
let warmPromise = null;
process.on("SIGINT", () => {
    for (const context of [...contexts]) context.close().catch(() => {});
    process.exit(130);
});

async function closeContext(context) {
    if (!context) return;
    contexts.delete(context);
    await context.close().catch(() => {});
}

async function closeAllContexts() {
    const pending = warmPromise;
    warmItemId = null;
    warmPromise = null;
    if (pending) await pending.catch(() => null);
    const opened = [...contexts];
    contexts.clear();
    await Promise.all(opened.map((context) => context.close().catch(() => {})));
    await closeGmailReader();
}

const PROFILE_LOCK_FILES = ["lockfile", "parent.lock", ".parentlock", "SingletonLock", "SingletonCookie", "SingletonSocket"];

function clearProfileLocks(profileDirPath) {
    for (const name of PROFILE_LOCK_FILES) {
        const file = path.join(profileDirPath, name);
        try {
            if (fs.existsSync(file)) fs.rmSync(file, { force: true });
        } catch {
            // Un lock que no se puede borrar se resuelve en el reintento.
        }
    }
}

function isProfileLockError(error) {
    return /Opening in existing browser session|profile is already in use|profile already in use|parent\.lock|SingletonLock|Failed to launch the browser process/i
        .test(String(error?.message || ""));
}

async function minimizedContext(profileDirPath, proxy = null) {
    const { Camoufox } = await camoufoxApi();
    const launchOptions = {
        headless: !SHOW_BROWSER,
        user_data_dir: profileDirPath,
        ...(SHOW_BROWSER ? { window: [1280, 900] } : { viewport: { width: 1280, height: 900 } }),
        locale: "en-US",
        os: "windows",
        // Las salidas proxy terminan TLS con su propio CA; sin esto el navegador
        // aborta page.goto con ERR_CERT_AUTHORITY_INVALID antes del signup.
        ignoreHTTPSErrors: true,
        // Auth0 aplica el rate limit a la IP del navegador; el proxy Node no
        // cubre este tráfico. geoip alinea WebRTC y zona horaria con la salida.
        ...(proxy ? { proxy: playwrightProxy(proxy.entry), geoip: true } : {}),
    };
    if (proxy) log("proxy", `navegador vía salida ${proxy.index + 1}/${PROXY_LIST.length} · ${proxy.shape}`);
    // Headless de Camoufox conserva visibilityState=visible; con
    // PROVISION_SHOW_BROWSER=1 se abre una ventana real y se omite el viewport
    // fijo para no trabar Juggler cuando Camoufox fija el tamaño de ventana.
    for (let attempt = 0; attempt < 2; attempt += 1) {
        clearProfileLocks(profileDirPath);
        try {
            const context = await Camoufox(launchOptions);
            contexts.add(context);
            const page = context.pages()[0] || await context.newPage();
            page.on("framenavigated", (frame) => {
                if (frame === page.mainFrame()) log("nav", navigationShape(frame.url()));
            });
            watchAuthErrors(page);
            return { context, page };
        } catch (error) {
            if (attempt === 0 && isProfileLockError(error)) {
                log("browser", "perfil bloqueado, locks limpiados, reintentando");
                await sleep(750);
                continue;
            }
            throw error;
        }
    }
}

function navigationRace(error) {
    const message = String(error?.message || "");
    return /Execution context was destroyed|Cannot find context with specified id/.test(message);
}

async function evaluateStable(page, fn, argument) {
    const deadline = Date.now() + 15000;
    let lastError = null;
    while (Date.now() < deadline) {
        try {
            return await page.evaluate(fn, argument);
        } catch (error) {
            if (!navigationRace(error)) throw error;
            lastError = error;
            await sleep(200);
        }
    }
    throw lastError;
}

// Interacción humana: visible → stable → editable. Nunca "attached": un nodo
// montado pero oculto detrás del selector de proveedor acepta fill() y pierde
// el valor al cambiar de pantalla. Cada espera registra selector, estado y timeout.
async function waitForLocatorState(locator, state, timeoutMs, label) {
    const started = Date.now();
    const deadline = started + timeoutMs;
    let detail = "";
    while (Date.now() < deadline) {
        try {
            if (state === "visible" && await locator.isVisible()) {
                log("wait", `${label} · visible · ${Date.now() - started}ms/${timeoutMs}ms`);
                return true;
            }
            if (state === "stable") {
                const before = await locator.boundingBox();
                if (before) {
                    await sleep(120);
                    const after = await locator.boundingBox();
                    if (after && Math.abs(before.x - after.x) <= 1 && Math.abs(before.y - after.y) <= 1 &&
                        Math.abs(before.width - after.width) <= 1 && Math.abs(before.height - after.height) <= 1) {
                        log("wait", `${label} · stable · ${Date.now() - started}ms/${timeoutMs}ms`);
                        return true;
                    }
                }
            }
            if (state === "editable" && await locator.isVisible() && await locator.isEnabled()) {
                const readOnly = await locator.evaluate((node) => Boolean(node.readOnly)).catch(() => false);
                if (!readOnly) {
                    log("wait", `${label} · editable · ${Date.now() - started}ms/${timeoutMs}ms`);
                    return true;
                }
            }
        } catch (error) {
            detail = safeText(error?.message || "");
        }
        await sleep(100);
    }
    log("wait", `${label} · ${state} · sin estado tras ${timeoutMs}ms${detail ? ` · ${detail}` : ""}`);
    return false;
}

async function safeClick(page, locator, label, { noWaitAfter = true, timeoutMs = INTERACTION_VISIBLE_TIMEOUT_MS } = {}) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        if (!await waitForLocatorState(locator, "visible", timeoutMs, label)) continue;
        if (!await waitForLocatorState(locator, "stable", INTERACTION_STABLE_TIMEOUT_MS, label)) continue;
        await locator.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
        const point = await locator.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const top = document.elementFromPoint(x, y);
            return {
                x, y,
                covered: Boolean(top && !node.contains(top) && !top.contains(node)),
                tag: String(top?.tagName || "")
            };
        }).catch(() => null);
        if (point?.covered) {
            log("click", `${label} · overlay ${safeText(point.tag)}; reintentando`);
            await sleep(300);
            continue;
        }
        try {
            if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
                await page.mouse.click(point.x, point.y);
            } else {
                await locator.click({ timeout: 5000, noWaitAfter: true });
            }
            log("click", `${label} · ratón · intento ${attempt + 1}/3`);
            if (noWaitAfter) await sleep(120);
            return true;
        } catch (error) {
            log("click", `${label} · reintentando: ${safeText(error?.message || error)}`);
            await sleep(300);
        }
    }
    return false;
}

async function safeFill(page, locator, value, label) {
    const expected = String(value);
    for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!await waitForLocatorState(locator, "visible", INTERACTION_VISIBLE_TIMEOUT_MS, label)) continue;
        if (!await waitForLocatorState(locator, "stable", INTERACTION_STABLE_TIMEOUT_MS, label)) continue;
        if (!await waitForLocatorState(locator, "editable", INTERACTION_VISIBLE_TIMEOUT_MS, label)) continue;
        if (!await safeClick(page, locator, label, { noWaitAfter: false })) continue;
        try {
            await locator.fill("");
            await page.keyboard.type(expected, { delay: 18 });
            const actual = await locator.inputValue();
            if (actual === expected) {
                log("fill", `${label} · ${actual.length} chars · intento ${attempt + 1}/2`);
                return true;
            }
            log("fill", `${label} · valor persistido ${actual.length} chars; reintentando`);
        } catch (error) {
            log("fill", `${label} · reintentando: ${safeText(error?.message || error)}`);
        }
        await sleep(150);
    }
    return false;
}

async function humanize(page) {
    const moves = [
        [420, 310], [760, 520], [640, 430]
    ];
    for (const [x, y] of moves) {
        try { await page.mouse.move(x, y, { steps: 8 }); } catch {}
        await sleep(80 + Math.floor(Math.random() * 120));
    }
    try { await page.mouse.wheel(0, 120); } catch {}
    await sleep(100 + Math.floor(Math.random() * 100));
    try { await page.mouse.wheel(0, -120); } catch {}
    log("human", `movimiento y scroll tras goto · ${navigationShape(page.url())}`);
}

async function waitForDom(page, predicate, argument, { timeoutMs = 20000, label = "interfaz" } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            if (await page.evaluate(predicate, argument)) return true;
        } catch {
            // Navegación en curso: se vuelve a sondear.
        }
        await sleep(250);
    }
    throw new StageError("browser", `sin ${label} tras ${timeoutMs}ms`);
}

async function waitForEnabled(locator, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            if (await locator.isEnabled()) return true;
        } catch {
            // El botón se vuelve a montar al actualizar el panel.
        }
        await sleep(250);
    }
    return false;
}

function prewarmContext(itemId) {
    if (!itemId) return null;
    const proxy = proxyForItem(itemId, loadState(itemId));
    const proxyIndex = proxy ? proxy.index : null;
    if (warmItemId === itemId && warmProxyIndex === proxyIndex && warmPromise) return warmPromise;
    if (warmPromise) warmPromise.then((opened) => closeContext(opened?.context)).catch(() => {});
    warmItemId = itemId;
    warmProxyIndex = proxyIndex;
    warmPromise = minimizedContext(profileDir(itemId), proxy)
        .catch((error) => {
            log("browser", `contexto previo no disponible: ${safeText(error.message)}`);
            return null;
        });
    return warmPromise;
}

async function takeWarmContext(itemId, proxy = null) {
    const proxyIndex = proxy ? proxy.index : null;
    if (!warmPromise || warmItemId !== itemId || warmProxyIndex !== proxyIndex) {
        if (warmPromise) {
            const stale = warmPromise;
            warmItemId = null;
            warmProxyIndex = null;
            warmPromise = null;
            const opened = await stale.catch(() => null);
            await closeContext(opened?.context);
        }
        return null;
    }
    const opened = await warmPromise;
    warmItemId = null;
    warmProxyIndex = null;
    warmPromise = null;
    return opened;
}

// El perfil grabado es una pista: se consulta primero y cualquier selector
// ausente o roto cae al selector fijo del agente. No sustituye al fallback.
function loadNavProfile() {
    if (navProfileLoaded) return navProfileCache;
    navProfileLoaded = true;
    try {
        const profile = JSON.parse(fs.readFileSync(NAV_PROFILE_PATH, "utf8"));
        if (!profile || profile.version !== 1 || !profile.routes || typeof profile.routes !== "object") {
            throw new Error("perfil de navegación no válido");
        }
        navProfileCache = profile;
        const routes = Object.keys(profile.routes).join(",") || "sin rutas";
        log("nav", `perfil de navegación cargado · rutas=${routes}`);
        log("nav", `plan de alta grabado: ${planSummary(signupPlan(profile))}`);
    } catch (error) {
        navProfileCache = null;
        const message = safeText(error?.message || error);
        if (!/ENOENT/i.test(message)) log("nav", `perfil de navegación no disponible: ${message}`);
    }
    return navProfileCache;
}

function navSelectors(route, role) {
    return selectorsFor(loadNavProfile(), route, role);
}

async function fillFromProfile(page, route, role, value) {
    for (const selector of navSelectors(route, role)) {
        try {
            const locator = page.locator(selector).first();
            if (await locator.count() === 0) continue;
            if (await safeFill(page, locator, value, `${role} · perfil`)) return true;
        } catch (error) {
            log("nav", `selector de perfil no utilizable (${role}): ${safeText(error?.message || error)}`);
        }
    }
    return false;
}

async function fillNative(page, selector, value) {
    const locator = page.locator(selector).first();
    if (await locator.count() === 0) throw new StageError("form", `sin campo ${selector}`);
    if (!await safeFill(page, locator, value, `campo ${selector}`)) {
        throw new StageError("form", `no se pudo rellenar ${selector}`);
    }
}

async function fillEmail(page, value, route = "") {
    if (route && await fillFromProfile(page, route, "email", value)) return;
    // Auth0 renombró el campo de correo del login: #email pasó a #username.
    // El alta sigue usando #email, por eso se prueba primero #username.
    for (const selector of ["#username", "#email"]) {
        if (await page.locator(selector).first().count() > 0) {
            await fillNative(page, selector, value);
            return;
        }
    }
    throw new StageError("form", "sin campo de correo (#username o #email)");
}

async function fillPassword(page, value, route = "") {
    if (route && await fillFromProfile(page, route, "password", value)) return;
    const selectors = ["#password", 'input[name="password"]', 'input[type="password"]'];
    for (const selector of selectors) {
        if (await page.locator(selector).first().count() > 0) {
            await fillNative(page, selector, value);
            return;
        }
    }
    throw new StageError("form", "sin campo de contraseña (#password, name=password o type=password)");
}

async function openLoginWithState(page, item = null) {
    // /u/login sin el parámetro state de Auth0 devuelve "something went wrong"
    // y no renderiza el formulario. Entrar por la consola propaga el state en
    // ambos sentidos: alta nueva y reanudación de una cuenta ya verificada.
    await gotoStable(page, CONSOLE_URL);
    let route = await waitForAuthRoute(page, 30000);
    if (route === "verify") {
        await waitForRoute(page, /\/u\/login|\/to_[A-Za-z0-9]+/, 90000, "login tras verificación");
        route = await waitForAuthRoute(page, 30000);
    }
    for (let rootAttempt = 0; rootAttempt < 2 && route === "root"; rootAttempt += 1) {
        // Raíz sin organización: la sesión guardada no abre /to_<org> y el login
        // directo sin state de Auth0 devuelve "something went wrong". Limpiar
        // cookies y storage y recargar la consola fuerza un state nuevo.
        log("login", `consola en raíz sin organización; limpieza de sesión y recarga (${rootAttempt + 1}/2)`);
        await page.context().clearCookies();
        await page.evaluate(() => {
            try { localStorage.clear(); sessionStorage.clear(); } catch {}
        }).catch(() => {});
        await gotoStable(page, CONSOLE_URL);
        route = await waitForAuthRoute(page, 45000);
        if (route === "console") return true;
    }
    if (route === "console") return true;
    if (route === "signup") {
        const loginLink = page.locator('a[href^="/u/login"]').first();
        if (await loginLink.count()) {
            await safeClick(page, loginLink, "enlace de login");
            route = await waitForAuthRoute(page, 30000);
            if (route === "console") return true;
        }
    }
    if (route === "verify") {
        await waitForRoute(page, /\/u\/login|\/to_[A-Za-z0-9]+/, 90000, "login tras verificación");
        route = await waitForAuthRoute(page, 30000);
        if (route === "console") return true;
    }
    if (route === "root") {
        await gotoStable(page, CONSOLE_URL);
        route = await waitForAuthRoute(page, 30000);
        if (route === "console") return true;
    }
    await page.waitForSelector("#username, #email", { timeout: 20000 }).catch(() => {});
    return false;
}

function turnstileTokenFromPage(nameList) {
    const names = new Set(nameList.map((name) => String(name).toLowerCase()));
    const fromInputs = [...document.querySelectorAll("input, textarea")]
        .filter((node) => names.has(String(node.getAttribute("name") || "").toLowerCase()))
        .map((node) => String(node.value || ""))
        .filter((value) => value.length > 20);
    let fromApi = "";
    try {
        if (typeof window.turnstile?.getResponse === "function") {
            fromApi = String(window.turnstile.getResponse() || "");
        }
    } catch {
        // El widget todavía no respondió.
    }
    return [...fromInputs, fromApi]
        .filter((value) => value.length > 20)
        .sort((a, b) => b.length - a.length)[0] || "";
}

async function turnstileWidgetSnapshot(page) {
    const raw = await evaluateStable(page, () => {
        const visible = (el) => {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const nodes = [...document.querySelectorAll(
            '.cf-turnstile, input[name="captcha"], input[name*="turnstile"], iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"]'
        )];
        const detail = nodes.slice(0, 6).map((el) => {
            let host = "";
            try {
                host = new URL(el.getAttribute("src") || "", location.href).host;
            } catch {
                host = "";
            }
            return `${el.tagName.toLowerCase()}:${el.getAttribute("name") || ""}:${host}:visible=${visible(el)}:len=${String(el.value || "").length}`;
        });
        return {
            count: nodes.length,
            api: typeof window.turnstile?.render === "function",
            detail
        };
    }, null).catch(() => null);
    if (!raw) return "sin DOM";
    return `nodos=${raw.count} api=${raw.api} detalle=${raw.detail.map((entry) => safeText(entry)).join(" | ")}`;
}

// Auth0 puede enlazar el campo del captcha a un callback propio. Sin dispararlo,
// el token queda en el input pero el formulario no lo registra antes del submit.
async function triggerTurnstileCallback(page) {
    const result = await evaluateStable(page, () => {
        const field = document.querySelector('input[name="captcha"], input[name*="turnstile"], input[name="cf-turnstile-response"]');
        if (!field) return "sin-campo";
        const host = field.closest(".cf-turnstile") || field.parentElement;
        const callback = field.getAttribute("data-callback") || host?.getAttribute("data-callback") || "";
        if (!callback) return "sin-callback";
        if (typeof window[callback] !== "function") return "callback-no-fn";
        try {
            window[callback](String(field.value || ""));
            return "ok";
        } catch {
            return "callback-error";
        }
    }).catch(() => "sin-DOM");
    if (result === "ok") log("turnstile", "callback de Auth0 disparado con el token");
    return result;
}

// Una sola espera natural de hasta 120 s. No hay ciclos de recarga: recargar
// cambia la huella de la salida y descarta un token que estaba por emitirse.
// El solver local entra después del deadline y sólo en el estado 3 del preflight.
async function waitForTurnstile(page, proxyEntry = activeProxyEntry) {
    const started = Date.now();
    const deadline = started + TURNSTILE_WAIT_MS;
    let lastBeat = 0;
    log("turnstile", `esperando token natural · techo ${TURNSTILE_WAIT_MS}ms`);
    while (Date.now() < deadline) {
        const token = await evaluateStable(page, turnstileTokenFromPage, CAPTCHA_INPUT_NAMES);
        if (token) {
            log("turnstile", `token natural recibido (${token.length} chars) tras ${Date.now() - started}ms`);
            return { token, source: "natural" };
        }
        const elapsed = Date.now() - started;
        if (elapsed - lastBeat >= 20000) {
            lastBeat = elapsed;
            log("turnstile", `sin token aún · ${Math.round(elapsed / 1000)}s/${Math.round(TURNSTILE_WAIT_MS / 1000)}s`);
        }
        await sleep(2000);
    }
    const preflight = await turnstilePreflight(page, true);
    const visibility = await evaluateStable(page, () => document.visibilityState).catch(() => "desconocido");
    log("turnstile", `sin token tras ${TURNSTILE_WAIT_MS}ms · estado=${preflight.status} api=${preflight.api} iframes=${preflight.iframes} sitekey=${preflight.sitekey ? "sí" : "no"} visibility=${visibility} · widget=${await turnstileWidgetSnapshot(page)}`);
    if (preflight.status === "discard") {
        throw new StageError("turnstile", "salida sin token fresco ni widget de Turnstile");
    }
    if (!localSolverEnabled()) {
        throw new StageError("turnstile", "sin token natural ni solver local");
    }
    const solution = await solveTurnstileLocally(preflight, proxyEntry);
    const pageUa = await evaluateStable(page, () => navigator.userAgent).catch(() => "");
    const uaState = !solution.userAgent ? "desconocido"
        : (solution.userAgent === pageUa ? "igual" : "distinto");
    log("turnstile", `solver local ${LOCAL_SOLVER}: UA del perfil ${uaState} respecto al navegador`);
    await injectTurnstileToken(page, solution.token);
    const verified = await evaluateStable(page, turnstileTokenFromPage, CAPTCHA_INPUT_NAMES).catch(() => "");
    if (verified !== solution.token) throw new StageError("turnstile", "token del solver no persistió en el campo");
    log("turnstile", `token del solver local inyectado y verificado (${solution.token.length} chars)`);
    return { token: solution.token, source: "solver" };
}

const STATIC_SIGNUP_VALIDATION =
    /^(Please enter an email address|Email is not valid\.|Password is required|The password is too weak|Your password must contain:.*|At least \d+ characters.*|At least \d+ of the following.*|Lower case letters \(a-z\).*|Upper case letters \(A-Z\).*|Numbers \(0-9\).*|Special characters.*)$/i;

function signupRateLimited(value) {
    const message = safeText(value?.message || value || "");
    return /too many signups from the same IP|rate.?limit/i.test(message);
}

function signupNeedsRecovery(value) {
    const message = safeText(value?.message || value || "");
    return signupRateLimited(message) ||
        /auth0:|invalid request|access denied|something went wrong/i.test(message);
}

function loginFailureFeedback(value) {
    const message = safeText(value?.message || value || "");
    if (!/wrong|invalid|incorrect|does not match|verify your email|unverified/i.test(message)) return "";
    return message.slice(0, 140);
}

// Vista observable de Auth0. 0=Login, 1="Sign up with an account" y 2=formulario
// de alta. Sólo la vista 2 puede recibir credenciales; las demás se navegan.
const PAGE_CURRENT_VIEW_LOGIN = 0;
const PAGE_CURRENT_VIEW_EMAIL_PROVIDER = 1;
const PAGE_CURRENT_VIEW_SIGNUP = 2;

function pageViewError(value) {
    const message = safeText(value?.message || value || "");
    return /something went wrong|invalid request|access denied|oops[,!]?|unexpected error|unable to continue/i.test(message);
}

function detectPageCurrentView(raw) {
    if (!raw) return -1;
    if (raw.emailVisible && raw.passwordVisible && raw.submitVisible) return PAGE_CURRENT_VIEW_SIGNUP;
    if (raw.emailProviderVisible || /sign up with an account/i.test(String(raw.text || ""))) {
        return PAGE_CURRENT_VIEW_EMAIL_PROVIDER;
    }
    if (raw.loginFormVisible || raw.loginButtonVisible) return PAGE_CURRENT_VIEW_LOGIN;
    return -1;
}

async function pageCurrentView(page) {
    const raw = await evaluateStable(page, () => {
        const visible = (el) => {
            if (!el) return false;
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const read = (el) => String(el?.innerText || el?.getAttribute("aria-label") || el?.value || "")
            .replace(/\s+/g, " ").trim().toLowerCase();
        const controls = [...document.querySelectorAll("button, [role='button'], a, input[type='submit']")]
            .filter(visible).map(read).filter(Boolean);
        const headings = [...document.querySelectorAll("h1, h2, h3, p, label")]
            .filter(visible).map(read).filter(Boolean);
        const text = `${controls.join(" ")} ${headings.join(" ")} ${String(document.body?.innerText || "").replace(/\s+/g, " ")}`.slice(0, 1200);
        const email = [...document.querySelectorAll("#email, input[name='email']")].some(visible);
        const password = [...document.querySelectorAll("#password, input[name='password'], input[type='password']")].some(visible);
        const submit = [...document.querySelectorAll("button[type='submit'], input[type='submit']")].some(visible);
        return {
            emailVisible: email,
            passwordVisible: password,
            submitVisible: submit,
            emailProviderVisible: /sign up with email|continue with email|use email|sign up by email/i.test(controls.join(" ")),
            loginButtonVisible: /^(log in|login|iniciar sesión)$/i.test(controls.join(" ")),
            loginFormVisible: /log in to|welcome back/i.test(text) && email && password,
            text
        };
    }, null).catch(() => null);
    return detectPageCurrentView(raw);
}

function nextPageCurrentView(view, raw) {
    const observed = detectPageCurrentView(raw);
    if (observed >= 0) return observed;
    if (view === PAGE_CURRENT_VIEW_LOGIN) return PAGE_CURRENT_VIEW_EMAIL_PROVIDER;
    if (view === PAGE_CURRENT_VIEW_EMAIL_PROVIDER) return PAGE_CURRENT_VIEW_SIGNUP;
    return -1;
}

function shouldResetPageCurrentView(view, message, resetsUsed = 0) {
    return view === PAGE_CURRENT_VIEW_SIGNUP && Number(resetsUsed) === 0 && pageViewError(message);
}

async function signupPageViewError(page) {
    const feedback = await signupFeedback(page).catch(() => "");
    const rejection = await signupAuthRejectionFromPage(page).catch(() => "");
    return safeText(`${feedback} ${rejection}`).slice(0, 160);
}

async function waitForPageCurrentView(page, expected, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    let observed = -1;
    while (Date.now() < deadline) {
        observed = await pageCurrentView(page);
        if (observed === expected ||
            (expected === PAGE_CURRENT_VIEW_EMAIL_PROVIDER && observed === PAGE_CURRENT_VIEW_SIGNUP)) return observed;
        await sleep(250);
    }
    return observed;
}

async function resolveSignupForm(page) {
    // El perfil grabado puede nombrar el botón de envío; subir al form ancestor
    // fija el formulario correcto cuando la página sirve varios a la vez.
    for (const selector of navSelectors("signup", "submit")) {
        try {
            const button = page.locator(selector).first();
            if (await button.count() === 0) continue;
            const form = button.locator("xpath=ancestor::form[1]").first();
            if (await form.count() === 0 || !await form.isVisible().catch(() => false)) continue;
            const email = form.locator("#email, input[name='email']").first();
            const password = form.locator("#password, input[name='password'], input[type='password']").first();
            if (await email.count() > 0 && await password.count() > 0) {
                log("nav", "formulario de alta resuelto por perfil de navegación");
                return form;
            }
        } catch (error) {
            log("nav", `selector de perfil sin form (${safeText(error?.message || error)})`);
        }
    }
    const index = await page.evaluate(() => {
        const visible = (el) => {
            if (!el) return false;
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        return [...document.querySelectorAll("form")].findIndex((form) => {
            const email = form.querySelector("#email, input[name='email']");
            const password = form.querySelector("#password, input[name='password'], input[type='password']");
            const submit = form.querySelector('button[type="submit"][name="action"], input[type="submit"][name="action"]');
            return visible(email) && visible(password) && visible(submit);
        });
    }).catch(() => -1);
    return index >= 0 ? page.locator("form").nth(index) : null;
}

async function signupFormKind(page) {
    const raw = await evaluateStable(page, () => {
        const visible = (el) => {
            if (!el) return false;
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const read = (el) => (el?.innerText || el?.value || el?.getAttribute("aria-label") || "")
            .replace(/\s+/g, " ").trim();
        const form = [...document.querySelectorAll("form")].find((candidate) => {
            const email = candidate.querySelector("#email, input[name='email']");
            const password = candidate.querySelector("#password, input[name='password'], input[type='password']");
            const submit = candidate.querySelector('button[type="submit"], input[type="submit"]');
            return visible(email) && visible(password) && visible(submit);
        }) || null;
        const submit = form?.querySelector('button[type="submit"], input[type="submit"]') || null;
        const headings = [...document.querySelectorAll("h1, h2, h3, p")]
            .filter(visible).map(read).filter(Boolean).slice(0, 8);
        return {
            pathname: location.pathname.toLowerCase(),
            action: String(form?.getAttribute("action") || "").toLowerCase(),
            submit: read(submit).toLowerCase(),
            headings: headings.join(" ").toLowerCase()
        };
    }).catch(() => null);
    if (!raw) return "unknown";
    const control = `${raw.action} ${raw.submit}`;
    if (/\/u\/login/.test(raw.pathname) || /log[ -]?in|sign[ -]?in/.test(control)) return "login";
    if (/\/u\/signup/.test(raw.pathname) || /sign[ -]?up|create (your )?account|register/.test(control)) return "signup";
    if (/log[ -]?in|sign[ -]?in/.test(raw.headings)) return "login";
    if (/sign[ -]?up|create (your )?account|register/.test(raw.headings)) return "signup";
    return "unknown";
}

async function clearAuthSession(page) {
    await page.context().clearCookies();
    await page.evaluate(() => {
        try { localStorage.clear(); sessionStorage.clear(); } catch {}
    }).catch(() => {});
}

// El device flow de Auth0 liga la autorización pendiente a la sesión: limpiar
// cookies y storage a secas rompe ese vínculo y el Confirm termina en denied.
// /v2/logout cierra la sesión de forma controlada antes de abrir la URL de
// aprobación; el returnTo es la consola, nunca una URL con parámetros nuevos.
async function logoutAuth0Session(page) {
    const logoutUrl = "https://auth.storage.tigrisdata.io/v2/logout?returnTo=" +
        encodeURIComponent(CONSOLE_URL) + "&federated=false";
    await gotoStable(page, logoutUrl, 2);
    await sleep(1000);
}

// La página de error de Auth0 ofrece «Sign out and try again»: ese botón
// descarta la transacción rota (el resume de alta sobre una cuenta existente) y
// emite una de login. Limpiar cookies a secas no la elimina: el authorize
// siguiente la reanuda igual y repite "An account for this email already exists".
async function dismissAuthError(page) {
    const button = page.getByRole("button", { name: /sign out and try again/i }).first();
    if (!await button.count().catch(() => 0)) return false;
    await button.click({ timeout: 5000 }).catch(() => {});
    await sleep(3000);
    return true;
}

// La aprobación se envía con el botón del formulario de Auth0. Leer el state
// sólo como comprobación estructural: nunca se guarda ni se imprime su valor.
async function deviceConfirmFormShape(page) {
    return page.evaluate(() => {
        const forms = Array.from(document.querySelectorAll("form"));
        const form = forms.find((candidate) => candidate.querySelector('input[name="state"]')) || null;
        const state = form?.querySelector('input[name="state"]');
        const button = form?.querySelector('button[type="submit"], input[type="submit"], button');
        return {
            hasForm: Boolean(form),
            stateLength: String(state?.value || "").length,
            hasButton: Boolean(button)
        };
    }).catch(() => ({ hasForm: false, stateLength: 0, hasButton: false }));
}

async function waitForDeviceApprovalResult(page, child, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) return child.exitCode === 0 ? "success" : "failed";
        const shape = navigationShape(page.url());
        if (/device\/success/.test(shape)) return "success";
        if (/device\/denied/.test(shape)) return "denied";
        await sleep(250);
    }
    return "timeout";
}

async function fillSignupForm(page, email, password) {
    const form = await resolveSignupForm(page);
    if (!form) throw new StageError("form", "formulario de alta con email, password y submit no visible");
    if (!await fillFromProfile(page, "signup", "email", email)) {
        const emailField = form.locator("#email, input[name='email']").first();
        if (!await safeFill(page, emailField, email, "email de alta")) {
            throw new StageError("form", "email de alta no escribible");
        }
    }
    if (!await fillFromProfile(page, "signup", "password", password)) {
        const passwordField = form.locator("#password, input[name='password'], input[type='password']").first();
        if (!await safeFill(page, passwordField, password, "password de alta")) {
            throw new StageError("form", "password de alta no escribible");
        }
    }
    return form;
}

// El alta sólo se envía si el form correcto conserva exactamente el buzón y la
// contraseña generados. Esto detecta el formulario de Google/GitHub, el login
// reutilizado y el catálogo de campos que se vacían al resolverse Turnstile.
async function signupFieldsFilled(form, email, password) {
    if (!form) return false;
    const emailValue = await form.locator("#email, input[name='email']").first().inputValue().catch(() => "");
    const passValue = await form.locator('#password, input[name="password"], input[type="password"]').first().inputValue().catch(() => "");
    return emailKey(emailValue) === emailKey(email) && String(passValue || "") === String(password || "");
}

async function signupEmptyFields(page) {
    const messages = await evaluateStable(page, () => [...document.querySelectorAll(
        '[role="alert"], .ulp-input-error-message, [id*="error"], [class*="error"]'
    )].filter((node) => {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }).map((node) => (node.innerText || "").replace(/\s+/g, " ").trim()).filter(Boolean)).catch(() => []);
    const text = safeText(messages.join(" | "));
    return /please enter an email address|password is required/i.test(text) ? text.slice(0, 120) : "";
}

async function signupFeedback(page) {
    const messages = await evaluateStable(page, () => [...document.querySelectorAll(
        '[role="alert"], [data-sonner-toast], [class*="error"], [id*="error"], [data-error-code], .ulp-input-error-message, #prompt-alert'
    )].filter((node) => {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }).map((node) => (node.innerText || "").replace(/\s+/g, " ").trim()).filter(Boolean));
    const visible = messages.filter((message) => !STATIC_SIGNUP_VALIDATION.test(message));
    return safeText(visible.join(" | ")).slice(0, 140);
}

async function signupAuthRejectionFromPage(page) {
    const raw = await evaluateStable(page, () => {
        const params = [...new URLSearchParams(location.search).keys()].join(" ").toLowerCase();
        const body = (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 240);
        return { params, body };
    }).catch(() => null);
    if (!raw) return "";
    const params = safeText(raw.params);
    const body = safeText(raw.body);
    if (/already exists|user exists|account exists|email[^\n]{0,40}already/i.test(body)) return "email already exists";
    if (/captcha|turnstile|challenge|robot|verification failed|invalid token|token expired/i.test(body)) return "captcha rechazado";
    if (/invalid request|access denied/i.test(body)) return "invalid request";
    if (/error/.test(params) && /access_denied|invalid/.test(`${params} ${body}`)) return "invalid request";
    if (/something went wrong/i.test(body)) return "something went wrong";
    return "";
}

async function signupPageSnapshot(page) {
    const raw = await evaluateStable(page, () => {
        const visible = (el) => {
            if (!el) return false;
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const read = (el) => (el.innerText || el.getAttribute("aria-label") || el.value || "")
            .replace(/\s+/g, " ").trim();
        const messages = [...document.querySelectorAll(
            '[role="alert"], [data-sonner-toast], [class*="error"], [id*="error"], [data-error-code], .ulp-input-error-message, #prompt-alert, [class*="message"], [class*="notice"], [class*="toast"], [class*="banner"]'
        )].filter(visible).map(read).filter((text) => text.length > 3 && text.length < 240);
        const controls = [...document.querySelectorAll("button, [role='button'], a, input[type='submit']")]
            .filter(visible).map(read).filter(Boolean).slice(0, 12);
        const headings = [...document.querySelectorAll("h1, h2, h3, p, span, div")]
            .filter(visible).map(read)
            .filter((text) => text.length > 3 && text.length < 240).slice(0, 20);
        return {
            title: document.title || "",
            queryParams: [...new URLSearchParams(location.search).keys()].slice(0, 12),
            messages: [...new Set(messages)].slice(0, 8),
            controls: [...new Set(controls)],
            headings: [...new Set(headings)],
            emailVisible: visible(document.querySelector("#email")),
            passwordVisible: visible(document.querySelector("#password, input[name='password'], input[type='password']")),
            body: (document.documentElement?.innerText || document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 320)
        };
    }, null).catch(() => null);
    if (!raw) return "sin DOM para diagnosticar";
    const messages = raw.messages.map((message) => safeText(message))
        .filter((message) => !STATIC_SIGNUP_VALIDATION.test(message));
    const controls = raw.controls.map((label) => safeText(label).slice(0, 60));
    const headings = raw.headings.map((text) => safeText(text).slice(0, 120))
        .filter((text) => !STATIC_SIGNUP_VALIDATION.test(text));
    return `ruta=${navigationShape(page.url())} titulo=${safeText(raw.title)} params=[${raw.queryParams.join(",")}] email=${raw.emailVisible} password=${raw.passwordVisible} controles=[${controls.join(" | ")}] mensajes=[${messages.join(" | ")}] texto=[${headings.join(" | ")}] cuerpo=${safeText(raw.body)}`;
}

async function submitWithRateLimitRecovery(page, itemId, state, rebind = null, base = null, token = null) {
    let activePage = page;
    let rotations = 0;
    let mailboxRecoveries = 0;
    const known = base && token ? await knownEmails(base, token, itemId) : null;
    for (let attempt = 0; attempt < TURNSTILE_ROTATION_LIMIT + 2; attempt += 1) {
        assertClaimActive(state);
        try {
            await submitSignup(activePage, itemId, state, base, token);
            return activePage;
        } catch (error) {
            if (error?.signupNotSent) {
                if (!rebind) throw error;
                // Auth0 sigue sirviendo login tras dos renovaciones de state:
                // no hubo submit, así que no se gasta el buzón ni se cuenta
                // como alta enviada. Se descarta la salida y se reintenta.
                markDeadExit(itemId, state);
                const detail = safeText(error?.message || error).slice(0, 140);
                activePage = await rebind(`sin submit: ${detail}`);
                log("signup", `formulario de login persistente; salida rotada sin cambiar buzón · ${detail}`);
                continue;
            }
            if (proxyUnusableError(error)) {
                if (!rebind) throw error;
                // Salida que abre pero no renderiza Auth0: se descarta y se
                // reencuadra el contexto sin emitir buzón nuevo. El correo
                // actual sigue válido; quemarlo aquí perdería una cuenta sana.
                markDeadExit(itemId, state);
                const detail = safeText(error?.message || error).slice(0, 140);
                activePage = await rebind(`salida sin render: ${detail}`);
                log("proxy", `salida sin render; rotada sin cambiar buzón · ${detail}`);
                continue;
            }
            const domainRejection = signupDomainRejection(error);
            if (domainRejection) {
                try {
                    const domain = recordDomainOutcome(state.email, "rejected", {
                        bucket: state.bucket,
                        reason: `signup; ${domainRejection}`
                    });
                    if (domain) log("mailbox", `dominio ${domain} anotado como rechazado · ${domainRejection}`);
                } catch (ledgerError) {
                    log("mailbox", `no se pudo anotar dominio rechazado: ${safeText(ledgerError?.message || ledgerError)}`);
                }
            }
            const kind = signupRejectionKind(error);
            if (error?.stage === "turnstile" || kind === "captcha") {
                if (!rebind || rotations >= TURNSTILE_ROTATION_LIMIT - 1) throw error;
                rotations += 1;
                const turnstileMessage = safeText(error?.message || error);
                if (error?.stage === "turnstile" &&
                    /descartad|sin token fresco|sin widget|api=false/i.test(turnstileMessage)) {
                    // Sin API ni iframe el widget nunca renderizó en esta salida:
                    // rotar sin marcarla la deja disponible para el siguiente item.
                    markDeadExit(itemId, state);
                }
                const reason = error?.stage === "turnstile"
                    ? (localSolverEnabled() ? "sin token natural ni solver local" : "sin token natural")
                    : kind || "captcha";
                await rotateMailbox(itemId, state, `signup; ${reason}`, activePage, "primary", known);
                activePage = await rebind(`turnstile: ${reason}`);
                log("signup", `Turnstile sin token; salida y buzón rotados (${rotations}/${TURNSTILE_ROTATION_LIMIT - 1})`);
                continue;
            }
            if (kind === "existing") {
                // El correo ya está registrado: no se reanuda por login. Se emite
                // un buzón nuevo antes de volver a intentar el alta.
                if (mailboxRecoveries >= 2) throw error;
                mailboxRecoveries += 1;
                await rotateMailbox(itemId, state, "signup; correo en uso", activePage, "primary", known);
                if (rebind) activePage = await rebind("signup; correo en uso");
                log("mailbox", "correo en uso; buzón nuevo para el registro");
                continue;
            }
            const rateLimited = signupRateLimited(error);
            if (!signupNeedsRecovery(error) || mailboxRecoveries >= 2) throw error;
            mailboxRecoveries += 1;
            const recoveryReason = rateLimited ? "signup; rate limit" : "signup; rechazo Auth0";
            await rotateMailbox(itemId, state, recoveryReason, activePage, "primary", known);
            if (rebind) activePage = await rebind(recoveryReason);
            if (rateLimited) await sleep(SIGNUP_RATE_LIMIT_WAIT_MS);
            log("mailbox", `alta reenviada con buzón ${state.mailboxProvider} tras ${rateLimited ? "rate limit" : "rechazo Auth0"}; pausa ${rateLimited ? `${Math.round(SIGNUP_RATE_LIMIT_WAIT_MS / 1000)}s` : "sin pausa"}`);
        }
    }
    return activePage;
}

async function chooseEmailSignup(page) {
    // Auth0 deja #email visible antes de resolver el selector de proveedor.
    // Hasta que se pulsa "Sign up with email", fill() no persiste en los campos:
    // verificar escribibilidad evita dar el form por abierto con credenciales
    // que luego desaparecen. No se toca el widget de Turnstile.
    const deadline = Date.now() + 20000;
    const profileProvider = providerSelectors(loadNavProfile());
    const provider = page.locator([
        ...profileProvider,
        'button:has-text("Sign up with email")',
        'button:has-text("Continue with email")',
        'button:has-text("Use email")',
        'button:has-text("Sign up by email")',
        '[role="button"]:has-text("Sign up with email")'
    ].join(", ")).first();
    const emailInput = page.locator("#email, input[name='email']").first();
    while (Date.now() < deadline) {
        if (await provider.isVisible().catch(() => false)) {
            await safeClick(page, provider, "Sign up with email", { timeoutMs: 10000 });
            log("signup", "selector de proveedor; abriendo Sign up with email");
            const readyDeadline = Date.now() + 20000;
            while (Date.now() < readyDeadline) {
                // El proveedor se oculta, no se desmonta: esperar "detached"
                // agotaría el timeout con el formulario ya listo.
                if (!(await provider.isVisible().catch(() => false))
                    && await emailInput.isVisible().catch(() => false)) break;
                await sleep(250);
            }
        }
        if (await emailInput.isVisible().catch(() => false)) {
            // Sondeo sin escribir. El correo real se escribe en fillSignupForm(),
            // después del preflight de Turnstile. Un valor de prueba aquí queda
            // visible en el formulario si el flujo se corta antes de ese fill.
            if (await waitForLocatorState(emailInput, "editable", INTERACTION_VISIBLE_TIMEOUT_MS, "email · proveedor")) return true;
        }
        await sleep(250);
    }
    log("signup", `selector sin proveedor ni email: ${await signupPageSnapshot(page)} · plan=${planSummary(signupPlan(loadNavProfile()))}`);
    return false;
}

async function submitSignup(page, itemId, state, base = null, token = null) {
    assertClaimActive(state);
    lastAuthRejection = "";
    lastSignupRateLimit = null;
    const known = base && token ? await knownEmails(base, token, itemId) : null;
    if (base && token) {
        await ensureFreshMailbox(itemId, state, base, token, page, "alta nueva", known);
    }
    if (API_SIGNUP) return submitSignupApi(itemId, state);
    // /u/signup sin el parámetro state de Auth0 devuelve "something went wrong".
    // Entrar por la consola propaga el state y deja el formulario disponible.
    // Auth0 devuelve al formulario cuando el token de Turnstile caduca o el
    // formulario se rechaza; un segundo intento con state nuevo lo resuelve.
    // Cada envío del formulario usa un correo distinto: el buzón se rota antes
    // de renovar el state y antes de cualquier reenvío dentro del formulario.
    // Un formulario de login visible no cuenta como reenvío: se renueva el state
    // con la misma dirección para no quemar un buzón válido.
    let stateRefreshes = 0;
    let PAGE_CURRENT_VIEW = PAGE_CURRENT_VIEW_LOGIN;
    let pageViewResets = 0;
    const resetSignupPageView = async () => {
        pageViewResets += 1;
        await clearAuthSession(page);
        PAGE_CURRENT_VIEW = PAGE_CURRENT_VIEW_LOGIN;
        attempt -= 1;
        log("signup", `vista ${PAGE_CURRENT_VIEW_SIGNUP} con error; volviendo a Login una vez y reiniciando PAGE_CURRENT_VIEW=0`);
        return true;
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
        assertClaimActive(state);
        if (attempt > 0) {
            log("signup", "alta devuelta al formulario; reintentando con state y correo nuevos");
            await rotateMailbox(itemId, state, "signup; state nuevo", page, "primary", known);
            await page.context().clearCookies();
            await page.evaluate(() => {
                try { localStorage.clear(); sessionStorage.clear(); } catch {}
            }).catch(() => {});
        }
        await gotoStable(page, CONSOLE_URL);
        let route = await waitForAuthRoute(page, 30000);
        for (let cleanup = 0; cleanup < 2 && (route === "console" || route === "root"); cleanup += 1) {
            // Sesión previa o consola sin org: limpiar y recargar para forzar un
            // state nuevo de Auth0. "root" tras E-06 significa consola sin /to_<org>.
            log("signup", `consola sin login (${route}); limpieza de sesión ${cleanup + 1}/2`);
            await page.context().clearCookies();
            await page.evaluate(() => {
                try { localStorage.clear(); sessionStorage.clear(); } catch {}
            }).catch(() => {});
            await gotoStable(page, CONSOLE_URL);
            route = await waitForAuthRoute(page, 45000);
        }
        if (route === "login" || route === "signup") {
            await assertAuthPageRendered(page, "entrada a autenticación");
            const expected = route === "login" ? PAGE_CURRENT_VIEW_LOGIN : PAGE_CURRENT_VIEW_EMAIL_PROVIDER;
            PAGE_CURRENT_VIEW = await waitForPageCurrentView(page, expected);
            if (PAGE_CURRENT_VIEW < 0) PAGE_CURRENT_VIEW = expected;
            log("signup", `vista de autenticación ${PAGE_CURRENT_VIEW}; credenciales sólo en ${PAGE_CURRENT_VIEW_SIGNUP}`);
        }
        if (route === "verify") return;
        if (route === "login") {
            const signupLink = page.locator([
                'a[href^="/u/signup"]',
                'a[href*="/u/signup"]',
                'a[href*="screen_hint=signup"]',
                'a:has-text("Sign up")',
                'button:has-text("Sign up")'
            ].join(", ")).first();
            let opened = false;
            try {
                await waitForLocatorState(signupLink, "visible", 20000, "enlace de signup");
                await safeClick(page, signupLink, "enlace de signup");
                opened = true;
            } catch {
                const current = page.url();
                if (/\/u\/login/.test(current)) {
                    const fallback = current.replace(/\/u\/login([?#]|$)/, "/u/signup$1");
                    if (fallback !== current) {
                        log("signup", "enlace de signup no visible; navegando directo a /u/signup");
                        await gotoStable(page, fallback);
                        opened = true;
                    }
                }
            }
            if (opened) {
                try {
                    await waitForRoute(page, /\/u\/signup/, 30000, "signup");
                } catch (routeError) {
                    // El fallback que reescribe /u/login conserva un state ya
                    // usado y Auth0 devuelve al login. Renovar el state desde la
                    // consola con sesión limpia antes de declarar la salida mala.
                    if (!/\/u\/login/.test(page.url())) throw routeError;
                    log("signup", "signup devuelto a login; renovando state");
                    await page.context().clearCookies();
                    await page.evaluate(() => {
                        try { localStorage.clear(); sessionStorage.clear(); } catch {}
                    }).catch(() => {});
                    await gotoStable(page, CONSOLE_URL);
                    route = await waitForAuthRoute(page, 45000);
                    if (route !== "login" && route !== "signup") throw routeError;
                    await assertAuthPageRendered(page, "state renovado");
                    if (route === "login") {
                        await safeClick(page, signupLink, "enlace de signup", { timeoutMs: 20000 });
                    }
                    await waitForRoute(page, /\/u\/signup/, 30000, "signup");
                }
                PAGE_CURRENT_VIEW = await waitForPageCurrentView(page, PAGE_CURRENT_VIEW_EMAIL_PROVIDER);
                if (PAGE_CURRENT_VIEW < 0) PAGE_CURRENT_VIEW = PAGE_CURRENT_VIEW_EMAIL_PROVIDER;
            } else {
                throw new StageError("signup", `enlace de signup no visible: ${navigationShape(page.url())}`);
            }
        } else if (route !== "signup") {
            throw new StageError(
                "signup",
                `no se pudo abrir el formulario de alta tras limpiar sesión: ${navigationShape(page.url())}`
            );
        }
        // Una sola humanización por llegada a /u/signup, antes del primer fill.
        await humanize(page);
        if (!(await chooseEmailSignup(page))) {
            throw new StageError("signup", `selector de proveedor sin formulario de email: ${navigationShape(page.url())}`);
        }
        PAGE_CURRENT_VIEW = await waitForPageCurrentView(page, PAGE_CURRENT_VIEW_SIGNUP);
        if (PAGE_CURRENT_VIEW !== PAGE_CURRENT_VIEW_SIGNUP) {
            throw new StageError("signup", `vista ${PAGE_CURRENT_VIEW} sin formulario de alta; credenciales no escritas`);
        }
        const viewError = await signupPageViewError(page);
        if (shouldResetPageCurrentView(PAGE_CURRENT_VIEW, viewError, pageViewResets)) {
            if (await resetSignupPageView()) continue;
        }
        const formKind = await signupFormKind(page);
        if (formKind === "login") {
            if (stateRefreshes >= 2) {
                // Devolver la página aquí hacía que processItem marcara stage=verify
                // sin submit: el correo quedaba a medio escribir y la espera de
                // verificación se colgaba. No es una alta aceptada, es un reintento.
                const error = new StageError("signup", "formulario de login tras renovar state; alta no enviada y buzón conservado");
                error.signupNotSent = true;
                throw error;
            }
            stateRefreshes += 1;
            PAGE_CURRENT_VIEW = PAGE_CURRENT_VIEW_LOGIN;
            log("signup", `formulario de login detectado; state renovado sin tocar buzón (${stateRefreshes}/2): ${await signupPageSnapshot(page)}`);
            await clearAuthSession(page);
            attempt -= 1;
            continue;
        }
        if (formKind !== "signup") {
            throw new StageError("signup",
                `formulario de alta no confirmado (${formKind}); credenciales no escritas: ${await signupPageSnapshot(page)}`);
        }
        if (PAGE_CURRENT_VIEW !== PAGE_CURRENT_VIEW_SIGNUP) {
            throw new StageError("signup", `credenciales no escritas en vista ${PAGE_CURRENT_VIEW}; sólo ${PAGE_CURRENT_VIEW_SIGNUP} recibe el alta`);
        }
        const emailSelectors = ["#email", "input[name='email']", ...navSelectors("signup", "email")];
        await waitForDom(page, (selectors) => selectors.some((selector) => {
            try { return Boolean(document.querySelector(selector)); } catch { return false; }
        }), emailSelectors, { timeoutMs: 20000, label: "campo de correo de alta" });
        if (await clearStaleCaptcha(page)) {
            log("signup", "campo captcha limpio; se exige token fresco de esta visita");
        }
        const widgetWaitMs = await waitForTurnstileWidget(page, true);
        if (widgetWaitMs) log("signup", `Turnstile widget listo tras ${widgetWaitMs}ms`);
        const preflight = await turnstilePreflight(page, true);
        log("signup", `preflight turnstile estado=${preflight.status} api=${preflight.api} iframes=${preflight.iframes} sitekey=${preflight.sitekey ? "sí" : "no"} token=${preflight.tokenLength}`);
        // El token se exige fresco: clearStaleCaptcha() borró el residual y la
        // salida se descarta sólo si no lo renueva ni expone widget.
        if (preflight.status === "discard") {
            throw new StageError("turnstile", "salida descartada en preflight de Turnstile");
        }
        let form = await fillSignupForm(page, state.email, state.password);
        if (!await signupFieldsFilled(form, state.email, state.password)) {
            throw new StageError("form", "buzón no ingresado antes de Turnstile");
        }
        log("signup", "buzón verificado antes de Turnstile");
        await waitForTurnstile(page);
        form = await fillSignupForm(page, state.email, state.password);
        if (!await signupFieldsFilled(form, state.email, state.password)) {
            throw new StageError("form", "buzón no ingresado tras Turnstile");
        }
        log("signup", "buzón verificado tras Turnstile");
        const passLocator = form.locator('#password, input[name="password"], input[type="password"]').first();
        const passDiag = await passLocator.evaluate((input) => ({
            len: String(input.value || "").length,
            valid: Boolean(input.validity?.valid),
            validation: String(input.validationMessage || "").slice(0, 120),
            type: String(input.type || ""),
            name: String(input.name || ""),
            autocomplete: String(input.autocomplete || ""),
            disabled: Boolean(input.disabled),
            readOnly: Boolean(input.readOnly)
        })).catch(() => null);
        if (passDiag) {
            log("signup", `password post-fill len=${passDiag.len} valid=${passDiag.valid} type=${safeText(passDiag.type)} name=${safeText(passDiag.name)} autocomplete=${safeText(passDiag.autocomplete)} disabled=${passDiag.disabled} readOnly=${passDiag.readOnly} validation=${safeText(passDiag.validation || "none")}`);
        }
        const tokenLength = await evaluateStable(page, turnstileTokenFromPage, CAPTCHA_INPUT_NAMES)
            .catch(() => "")
            .then((token) => String(token || "").length);
        log("signup", `token pre-submit len=${tokenLength}`);
        // La raíz de la consola con sesión vieja también aparece cuando el alta
        // fue rechazada. Sólo cuentan verificación, login o una organización real.
        const accepted = /verifyemail|check-your-inbox|\/u\/login|\/to_[A-Za-z0-9]+/;
        let submitStartedAt = Date.now();
        let rootAcceptLogged = false;
        // La raíz de la consola sin /to_<org> es una respuesta válida del alta
        // cuando el POST fue aceptado y no hay rechazo visible. Aceptarla sin
        // esa prueba convertía un registro correcto en timeout de 90 s.
        const signupAccepted = async () => {
            const url = page.url();
            if (accepted.test(url)) return true;
            if (!/^https:\/\/console\.storage\.dev(?:\/|$)/.test(url)) return false;
            const response = lastSignupResponse;
            if (!response?.accepted || response.at < submitStartedAt || Date.now() - response.at < 3000) return false;
            const rejection = await signupAuthRejectionFromPage(page);
            if (lastAuthRejection || rejection) return false;
            if (!rootAcceptLogged) {
                log("signup", `alta aceptada con consola sin organización; HTTP ${response.status} destino=${response.destino}`);
                rootAcceptLogged = true;
            }
            return true;
        };
        const formShape = async (target) => target.evaluate((node) => [...node.querySelectorAll("input")].map((input) => ({
            name: input.getAttribute("name") || "",
            len: String(input.value || "").length
        }))).catch(() => []);
        const logFormShape = async (target, label) => {
            const shape = await formShape(target);
            log("signup", `${label} campos=[${shape.slice(0, 12).map((entry) => `${safeText(entry.name)}:${entry.len}`).join(",")}]`);
        };
        reserveSignupAttempt(state);
        await logFormShape(form, "formulario pre-submit");
        await triggerTurnstileCallback(page);
        submitStartedAt = Date.now();
        lastSignupResponse = null;
        rootAcceptLogged = false;
        let submitButton = form.locator('button[type="submit"][name="action"]').first();
        for (const selector of submitSelectors(loadNavProfile())) {
            const candidate = form.locator(selector).first();
            if (await candidate.count() > 0) {
                submitButton = candidate;
                log("nav", `submit de alta resuelto por perfil: ${selector}`);
                break;
            }
        }
        for (let clickAttempt = 0; clickAttempt < 3; clickAttempt += 1) {
            if (await signupAccepted()) break;
            try {
                if (!await safeClick(page, submitButton, "submit de alta")) {
                    throw new Error("submit de alta no clickable");
                }
                break;
            } catch (error) {
                if (!navigationRace(error) || clickAttempt === 2) throw error;
                await sleep(300);
                form = await fillSignupForm(page, state.email, state.password);
                submitButton = form.locator('button[type="submit"][name="action"]').first();
            }
        }
        let deadline = Date.now() + 90000;
        let postSubmitAt = Date.now();
        const snapshotRoutes = new Set();
        const captureSnapshot = async (label) => {
            const shape = navigationShape(page.url());
            if (snapshotRoutes.has(shape)) return;
            snapshotRoutes.add(shape);
            log("signup", `diagnóstico del alta (${label}): ${await signupPageSnapshot(page)}`);
        };
        let emptyResubmit = false;
        let feedback = "";
        while (Date.now() < deadline) {
            if (await signupAccepted()) return;
            if (Date.now() - postSubmitAt > 3000) {
                await captureSnapshot("respuesta");
                const pageRejection = await signupAuthRejectionFromPage(page);
                if (lastAuthRejection || pageRejection) {
                    const reason = safeText(lastAuthRejection || pageRejection).slice(0, 120);
                    const rejectionKind = signupRejectionKind(reason);
                    if (rejectionKind === "rate-limit") {
                        noteSignupRateLimit(reason, lastSignupResponse);
                    }
                    log("signup", `alta rechazada por Auth0: ${reason}`);
                    const metadata = rejectionKind === "existing"
                        ? { existingAccount: true }
                        : rejectionKind === "captcha"
                            ? { captchaRejection: true }
                            : {};
                    throw new StageError("verify", `auth0: ${reason}`, metadata);
                }
            }
            if (/\/u\/signup/.test(page.url())) {
                const emptyFields = await signupEmptyFields(page);
                if (emptyFields) {
                    await captureSnapshot("campos vacíos");
                    if (emptyResubmit) {
                        throw new StageError("form", `alta con campos vacíos tras reenvío: ${emptyFields}`);
                    }
                    emptyResubmit = true;
                    await rotateMailbox(itemId, state, "signup; campos vacíos", page, "primary", known);
                    log("signup", `campos vacíos tras submit; rellenando formulario y reenviando con correo nuevo: ${emptyFields}`);
                    if (!(await chooseEmailSignup(page))) {
                        throw new StageError("signup", `selector sin formulario tras campos vacíos: ${navigationShape(page.url())}`);
                    }
                    PAGE_CURRENT_VIEW = await waitForPageCurrentView(page, PAGE_CURRENT_VIEW_SIGNUP);
                    if (PAGE_CURRENT_VIEW !== PAGE_CURRENT_VIEW_SIGNUP) {
                        throw new StageError("signup", `credenciales no escritas en vista ${PAGE_CURRENT_VIEW} tras campos vacíos`);
                    }
                    form = await fillSignupForm(page, state.email, state.password);
                    let retryTokenLength = await evaluateStable(page, turnstileTokenFromPage, CAPTCHA_INPUT_NAMES)
                        .catch(() => "")
                        .then((token) => String(token || "").length);
                    if (!retryTokenLength) {
                        await waitForTurnstile(page);
                        form = await fillSignupForm(page, state.email, state.password);
                        retryTokenLength = await evaluateStable(page, turnstileTokenFromPage, CAPTCHA_INPUT_NAMES)
                            .catch(() => "")
                            .then((token) => String(token || "").length);
                    }
                    reserveSignupAttempt(state);
                    await logFormShape(form, "formulario reenviado");
                    log("signup", `token reenviado len=${retryTokenLength}`);
                    await triggerTurnstileCallback(page);
                    submitStartedAt = Date.now();
                    lastSignupResponse = null;
                    rootAcceptLogged = false;
                    let retrySubmit = form.locator('button[type="submit"][name="action"]').first();
                    for (const selector of submitSelectors(loadNavProfile())) {
                        const candidate = form.locator(selector).first();
                        if (await candidate.count() > 0) {
                            retrySubmit = candidate;
                            break;
                        }
                    }
                    for (let clickAttempt = 0; clickAttempt < 3; clickAttempt += 1) {
                        if (await signupAccepted()) break;
                        try {
                            if (!await safeClick(page, retrySubmit, "reenvío de alta")) {
                                throw new Error("reenvío de alta no clickable");
                            }
                            break;
                        } catch (error) {
                            if (!navigationRace(error) || clickAttempt === 2) throw error;
                            await sleep(300);
                            form = await fillSignupForm(page, state.email, state.password);
                            retrySubmit = form.locator('button[type="submit"][name="action"]').first();
                        }
                    }
                    deadline = Date.now() + 90000;
                    postSubmitAt = Date.now();
                    snapshotRoutes.clear();
                    continue;
                }
                feedback = await signupFeedback(page);
                if (feedback) {
                    log("signup", `alta devuelta al formulario: ${feedback}`);
                    await captureSnapshot("formulario");
                    const feedbackViewError = safeText(`${feedback} ${await signupAuthRejectionFromPage(page).catch(() => "")}`);
                    if (shouldResetPageCurrentView(PAGE_CURRENT_VIEW, feedbackViewError, pageViewResets)) {
                        if (await resetSignupPageView()) continue;
                    }
                    const feedbackKind = signupRejectionKind(feedback);
                    if (feedbackKind === "existing" || feedbackKind === "captcha") {
                        const metadata = feedbackKind === "existing"
                            ? { existingAccount: true }
                            : { captchaRejection: true };
                        throw new StageError("verify", `auth0: ${feedback}`, metadata);
                    }
                    if (signupDomainRejection(feedback)) {
                        throw new StageError("verify", `auth0: ${feedback}`);
                    }
                    const retryPass = form.locator('#password, input[name="password"], input[type="password"]').first();
                    const postFeedbackDiag = await retryPass.evaluate((input) => ({
                        len: String(input.value || "").length,
                        valid: Boolean(input.validity?.valid),
                        validation: String(input.validationMessage || "").slice(0, 120)
                    })).catch(() => null);
                    if (postFeedbackDiag) {
                        log("signup", `password post-feedback len=${postFeedbackDiag.len} valid=${postFeedbackDiag.valid} validation=${safeText(postFeedbackDiag.validation || "none")}`);
                    }
                    if (signupRateLimited(feedback)) {
                        noteSignupRateLimit(feedback, lastSignupResponse);
                        throw new StageError("verify", `rate limit: ${feedback}`);
                    }
                    break;
                }
            }
            await sleep(250);
        }
        if (await signupAccepted()) return;
        await captureSnapshot("fin de espera");
        if (attempt === 0) continue;
        throw new StageError("browser", `sin respuesta del alta tras 90000ms${feedback ? `: ${feedback}` : ""}`);
    }
}

// Alta por API: sin navegador y sin Turnstile. El contrato del tenant vive en
// provision/api-signup.cjs; aquí sólo se clasifica para que la recuperación
// existente (buzón nuevo, salida nueva, presupuesto) siga mandando.
// Vive después de submitSignup para que el orden de lectura siga siendo el de
// la vía por navegador; las declaraciones se izan en todo el módulo.
async function submitSignupApi(itemId, state) {
    assertClaimActive(state);
    lastAuthRejection = "";
    let api;
    try {
        api = require("./provision/api-signup.cjs");
    } catch (error) {
        throw new StageError("signup", `api-signup no disponible: ${safeText(error?.message || error)}`);
    }
    reserveSignupAttempt(state);
    let result = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        result = await api.signupViaApi({ email: state.email, password: state.password });
        const attemptKind = api.signupFailureKind(result);
        if (attemptKind !== "network" && attemptKind !== "timeout") break;
        log("signup", `api alta sin respuesta (${attemptKind}); reintento ${attempt + 1}/3`);
        await sleep(2000 * (attempt + 1));
    }
    const kind = api.signupFailureKind(result);
    log("signup", `api alta resultado=${kind} status=${result?.status ?? 0}${result?.code ? ` code=${safeText(result.code)}` : ""}`);
    if (kind === "created") {
        log("signup", "cuenta creada por API; verificación de correo pendiente");
        return;
    }
    if (kind === "exists") {
        throw new StageError("verify", "auth0 api: user_exists", { existingAccount: true });
    }
    if (kind === "rate_limited") {
        noteSignupRateLimit("auth0 api");
        throw new StageError("verify", "rate limit: auth0 api");
    }
    // Los fallos de configuración no se arreglan rotando buzón: se reportan con
    // causa y sin el prefijo "auth0:" para que no entren al bucle de recuperación.
    if (kind === "disabled") {
        throw new StageError("signup", "alta deshabilitada en el tenant (signup_disabled)");
    }
    if (kind === "connection") {
        throw new StageError("signup", "conexión Auth0 desconocida (connection not found)");
    }
    const detail = safeText(result?.description || result?.code || "").slice(0, 140);
    throw new StageError("signup", `alta rechazada por la API: ${result?.status ?? 0}${detail ? ` ${detail}` : ""}`);
}

async function verifyEmail(page, verificationUrl) {
    await gotoStable(page, verificationUrl);
    // La raíz de la consola no es prueba de sesión: aparece antes de /to_<org>
    // y dejaba pasar el control con la redirección aún pendiente.
    const target = /\/u\/login|\/to_[A-Za-z0-9]+/;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !target.test(page.url())) {
        const action = page.getByRole("button", { name: /verify|continue|activate/i }).first();
        if (await action.count()) {
            // La consola encadena redirecciones que nunca terminan de cargar;
            // no esperar la navegación aquí deja que waitForRoute resuelva.
            await action.click({ timeout: 5000, noWaitAfter: true }).catch(() => {});
            break;
        }
        await sleep(250);
    }
    try {
        await waitForRoute(page, target, 90000, "login u organización tras verificación");
    } catch (error) {
        const url = page.url();
        if (/\/to_[A-Za-z0-9]+/.test(url) || /\/u\/login/.test(url)) return;
        if (/^https:\/\/console\.storage\.dev(?:\/|$)/.test(url)) {
            log("verify", `consola sin organización tras verificación (${navigationShape(url)}); se fuerza login`);
            return;
        }
        if (/verifyemail|check-your-inbox/.test(url)) {
            log("verify", "verificación aún en pantalla; se fuerza login con state nuevo");
            return;
        }
        throw error;
    }
}

async function tryCreateOrgIfNeeded(page, item) {
    const url = page.url();
    if (!/^https:\/\/console\.storage\.dev(?:\/|$)/.test(url)) return null;
    if (/\/u\/(login|signup|email-verification)/.test(url)) return null;
    if (/\/to_[A-Za-z0-9]+/.test(url)) return url.match(/\/to_([A-Za-z0-9]+)/)?.[1] || null;

    const snapshot = await page.evaluate(() => {
        const norm = (value) => String(value || "").replace(/\s+/g, " ").trim();
        const visible = (el) => {
            if (!el) return false;
            const style = window.getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
        };
        const inputs = [...document.querySelectorAll("input, textarea")]
            .filter(visible)
            .map((el) => ({
                type: norm(el.getAttribute("type") || el.type || "text").toLowerCase(),
                name: norm(el.getAttribute("name") || "").toLowerCase(),
                placeholder: norm(el.getAttribute("placeholder") || "").toLowerCase(),
                aria: norm(el.getAttribute("aria-label") || "").toLowerCase(),
                id: norm(el.getAttribute("id") || "").toLowerCase(),
            }));
        const buttons = [...document.querySelectorAll("button, [role='button'], input[type='submit']")]
            .filter(visible)
            .map((el) => norm(el.textContent || el.getAttribute("value") || "").toLowerCase())
            .filter(Boolean);
        const body = norm(document.body?.innerText || "").toLowerCase();
        return { inputs, buttons, body };
    }).catch(() => null);
    if (!snapshot) return null;

    const hasPassword = snapshot.inputs.some((input) => input.type === "password" || input.name.includes("password"));
    if (hasPassword) return null;

    const orgInput = snapshot.inputs.find((input) => {
        if (input.type === "password" || input.type === "hidden") return false;
        const hay = `${input.name} ${input.placeholder} ${input.aria} ${input.id}`;
        return /organization|org name|workspace|team name|company/.test(hay);
    });
    const strongBody = /create.*organization|name your organization|organization name|create your organization|set up your organization|workspace/.test(snapshot.body);
    const createButton = snapshot.buttons.find((text) => /create organization|create workspace|create team|continue|next|get started/.test(text));
    if (!orgInput || !strongBody || !createButton) return null;

    const orgName = `prisma-${String(item?.poolIndex ?? "org").padStart(2, "0")}-${Date.now().toString(36).slice(-4)}`;
    log("login", `onboarding org detectado; creando organización segura (${navigationShape(url)})`);

    const filled = await page.evaluate((target) => {
        const norm = (value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
        const visible = (el) => {
            if (!el) return false;
            const style = window.getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
        };
        const inputs = [...document.querySelectorAll("input, textarea")].filter(visible);
        const match = inputs.find((el) => {
            const type = norm(el.getAttribute("type") || el.type || "text");
            if (type === "password" || type === "hidden") return false;
            const hay = `${norm(el.getAttribute("name"))} ${norm(el.getAttribute("placeholder"))} ${norm(el.getAttribute("aria-label"))} ${norm(el.getAttribute("id"))}`;
            return /organization|org name|workspace|team name|company/.test(hay);
        });
        if (!match) return false;
        match.focus();
        match.value = "";
        match.dispatchEvent(new Event("input", { bubbles: true }));
        match.value = target;
        match.dispatchEvent(new Event("input", { bubbles: true }));
        match.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
    }, orgName).catch(() => false);
    if (!filled) return null;

    const clicked = await page.evaluate(() => {
        const norm = (value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
        const visible = (el) => {
            if (!el) return false;
            const style = window.getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
        };
        const buttons = [...document.querySelectorAll("button, [role='button'], input[type='submit']")].filter(visible);
        const btn = buttons.find((el) => /create organization|create workspace|create team|continue|next|get started/.test(norm(el.textContent || el.getAttribute("value"))));
        if (!btn) return false;
        btn.click();
        return true;
    }).catch(() => false);
    if (!clicked) return null;

    try {
        await waitForRoute(page, /\/to_[A-Za-z0-9]+/, 45000, "organización tras onboarding seguro");
    } catch {
        return null;
    }
    return page.url().match(/\/to_([A-Za-z0-9]+)/)?.[1] || null;
}

// Un formulario de alta bajo /u/login contiene autocomplete=new-password o
// textos de registro. Escribir ahí las credenciales de alta produce el/error
// "Something went wrong" y quema el buzón. Se detecta antes de cualquier fill.
async function loginLooksLikeSignup(page) {
    const raw = await evaluateStable(page, () => {
        const visible = (el) => {
            if (!el) return false;
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const password = [...document.querySelectorAll('input[type="password"]')].find(visible);
        const controls = [...document.querySelectorAll("button, input[type='submit']")]
            .filter(visible)
            .map((el) => String(el.innerText || el.getAttribute("value") || "").replace(/\s+/g, " ").trim())
            .join(" ")
            .toLowerCase();
        const headings = [...document.querySelectorAll("h1, h2, h3")]
            .filter(visible)
            .map((el) => String(el.innerText || "").replace(/\s+/g, " ").trim())
            .join(" ")
            .toLowerCase();
        return {
            autocomplete: String(password?.getAttribute("autocomplete") || "").toLowerCase(),
            controls,
            headings,
            body: String(document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 240).toLowerCase()
        };
    }).catch(() => null);
    if (!raw) return false;
    // "Sign up" también aparece como enlace en un login sano. Sólo cuenta como
    // formulario de alta si no hay botón Login o el password pide new-password.
    return /new-password/.test(raw.autocomplete)
        || (!/login/.test(raw.controls) && /create (your )?account|sign[ -]?up|register/.test(`${raw.controls} ${raw.headings}`));
}

// Sesión Auth0 mínima para aprobar el device flow. No exige organización: la
// consola puede quedar en root y el CLI sólo necesita el cookie de sesión.
async function loginAuth0Session(page, email, password, item = null) {
    for (let round = 0; round < 2; round += 1) {
        await openLoginWithState(page, item);
        const shape = navigationShape(page.url());
        if (!/\/u\/login/.test(shape)) {
            if (/\/to_[A-Za-z0-9]+/.test(shape) || /console\.storage\.dev/.test(shape)) return true;
            continue;
        }
        const feedback = await signupFeedback(page).catch(() => "");
        if (feedback && signupRateLimited(feedback)) {
            noteSignupRateLimit(feedback, lastSignupResponse);
            throw new StageError("verify", `rate limit login: ${feedback}`);
        }
        const looksSignup = await loginLooksLikeSignup(page);
        const loginButton = page.getByRole("button", { name: "Login", exact: true }).first();
        const hasLoginButton = await loginButton.count().catch(() => 0);
        if ((looksSignup && !hasLoginButton) || /something went wrong|invalid request/i.test(feedback)) {
            await clearAuthSession(page);
            await gotoStable(page, CONSOLE_URL);
            continue;
        }
        const field = page.locator("#username, #email").first();
        if (await field.count().catch(() => 0)) {
            await fillEmail(page, email, "login");
            await fillPassword(page, password, "login");
            const captcha = await page.evaluate(() => Boolean(
                document.querySelector('input[name="captcha"], input[name*="turnstile"], .cf-turnstile') ||
                typeof window.turnstile?.getResponse === "function"
            )).catch(() => false);
            if (captcha) {
                await waitForTurnstile(page);
                await triggerTurnstileCallback(page);
            }
            await safeClick(page, loginButton, "botón de login para device flow", { timeoutMs: 15000 });
            await sleep(2500);
            const rejected = loginFailureFeedback(await signupFeedback(page).catch(() => ""));
            if (rejected) throw new StageError("verify", `login rechazado: ${rejected}`);
            if (!/\/u\/login/.test(navigationShape(page.url()))) return true;
        }
    }
    throw new StageError("verify", `sesión Auth0 no iniciada: ${navigationShape(page.url())}`);
}

async function loginConsole(page, email, password, item = null) {
    const deadline = Date.now() + 180000;
    let loginAttempts = 0;
    let brokenConsoleRecoveries = 0;
    let renewedLogins = 0;
    let consoleRootHits = 0;
    let verifyPendingHits = 0;
    let signupGuardHits = 0;
    let signupResumeRecoveries = 0;
    let humanized = false;
    while (Date.now() < deadline) {
        const url = page.url();
        const org = url.match(/\/to_([A-Za-z0-9]+)/)?.[1] || null;
        if (org) return org;

        if (/verifyemail|check-your-inbox/.test(url)) {
            // La cuenta existe pero el correo no está verificado: el login no
            // va a resolver organización. Un reintento de recarga y, si sigue
            // ahí, se devuelve el control para abrir el enlace del buzón en
            // lugar de gastar los 180 s del bucle (fix-domain-74d).
            verifyPendingHits += 1;
            if (verifyPendingHits >= 2) {
                throw new StageError("verify", `verificación pendiente antes de login: ${navigationShape(url)}`);
            }
            await gotoStable(page, CONSOLE_URL);
            await sleep(1500);
            continue;
        }

        if (/\/u\/(login|signup)/.test(url)) {
            const feedback = await signupFeedback(page).catch(() => "");
            if (feedback && signupRateLimited(feedback)) {
                noteSignupRateLimit(feedback, lastSignupResponse);
                throw new StageError("verify", `rate limit login: ${feedback}`);
            }
            if (/\/u\/signup/.test(url)) {
                await gotoStable(page, CONSOLE_URL);
                await sleep(1000);
                continue;
            }
            const looksSignup = await loginLooksLikeSignup(page);
            const hasLoginButton = await page.getByRole("button", { name: "Login", exact: true }).first()
                .count().catch(() => 0);
            const bodyText = await page.evaluate(() => document.body?.innerText || "").catch(() => "");
            const brokenLogin = /something went wrong|invalid request/i.test(`${feedback} ${bodyText}`);
            if ((looksSignup && !hasLoginButton) || (brokenLogin && !hasLoginButton)) {
                signupGuardHits += 1;
                log("login", `formulario de alta o login roto; credenciales no escritas (${signupGuardHits}/2)`);
                if (signupGuardHits >= 2) {
                    throw new StageError("verify", `login con formulario de alta o error: ${navigationShape(page.url())}`);
                }
                await clearAuthSession(page);
                await gotoStable(page, CONSOLE_URL);
                await sleep(1500);
                continue;
            }
            const hasLogin = await page.locator("#username, #email").first().count().catch(() => 0);
            if (hasLogin > 0) {
                if (!humanized) {
                    await humanize(page);
                    humanized = true;
                }
                await fillEmail(page, email, "login");
                await fillPassword(page, password, "login");
                // El login de Auth0 también pide Turnstile tras varias altas desde
                // la misma salida. Sin token el botón vuelve al form sin mensaje.
                const captcha = await page.evaluate(() => Boolean(
                    document.querySelector('input[name="captcha"], input[name*="turnstile"], .cf-turnstile') ||
                    typeof window.turnstile?.getResponse === "function"
                )).catch(() => false);
                if (captcha) {
                    await waitForTurnstile(page);
                    await triggerTurnstileCallback(page);
                }
                loginAttempts += 1;
                const loginButton = page.getByRole("button", { name: "Login", exact: true }).first();
                if (await loginButton.count()) {
                    await safeClick(page, loginButton, "botón de login", { timeoutMs: 15000 });
                }
                await sleep(2500);
                const rejected = loginFailureFeedback(await signupFeedback(page).catch(() => ""));
                if (rejected) throw new StageError("verify", `login rechazado: ${rejected}`);
                continue;
            }
        }

        if (/verifyemail|check-your-inbox|email-verification/.test(url)) {
            await sleep(2000);
            continue;
        }

        if (/^https:\/\/console\.storage\.dev(?:\/|$)/.test(url)) {
            // Console root or "Finishing creating your bucket": wait calmly, refresh periodically.
            await sleep(loginAttempts < 2 ? 5000 : 8000);
            if (/\/to_[A-Za-z0-9]+/.test(page.url())) continue;
            const currentUrl = page.url();
            const bodyText = await page.evaluate(() => document.body?.innerText || "").catch(() => "");
            const bodyError = /something went wrong|invalid request/i.test(bodyText);
            const urlError = /[?&](error=access_denied|error_description=[^&]*invalid)/i.test(currentUrl);
            // La descripción distingue el veto de dominio del rate limit de
            // Auth0 ("Too many signups from the same IP" también vuelve como
            // access_denied). Sin ella los dos casos se trataban igual.
            const denyDescription = (() => {
                try {
                    return new URL(currentUrl).searchParams.get("error_description") || "";
                } catch {
                    return "";
                }
            })();
            // Auth0 acepta el login (302) y deniega la reanudación de la
            // organización cuando el dominio del correo está bloqueado por una
            // política post-login. "Sign out and try again" y la renovación de
            // state repiten el mismo desenlace, así que el rechazo se reporta a
            // processItem(): rotar buzón y emitir un alta nueva es la única
            // salida que no quema los intentos del claim.
            // "An account for this email already exists, sign in instead." no es
            // veto de dominio: el authorize volviA3 a reanudarse como alta sobre
            // una cuenta ya verificada. Rotar buzA3n acA- quema un alta nueva y
            // repite el mismo desenlace, asA- que se limpia la sesiA3n y se
            // vuelve al login real con el mismo buzA3n.
            const accountExists = /already exists|sign in instead/i.test(`${denyDescription} ${bodyText}`);
            if (accountExists && signupResumeRecoveries < 2) {
                signupResumeRecoveries += 1;
                // El botón de la página de error descarta la transacción de alta;
                // sin eso el authorize nuevo la reanuda y repite el mismo error.
                const dismissed = await dismissAuthError(page);
                log("login", `resume como alta de cuenta existente (${signupResumeRecoveries}/2); ${dismissed ? "sign out" : "limpieza"} y login con el mismo buzA3n`);
                await page.context().clearCookies().catch(() => {});
                await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} }).catch(() => {});
                await openLoginWithState(page, item);
                loginAttempts = 0;
                consoleRootHits = 0;
                continue;
            }
            if (urlError || (bodyError && loginAttempts > 0)) {
                const deniedDomain = emailDomain(email);
                const deniedDetail = denyDescription
                    ? ` (${safeText(denyDescription).slice(0, 90)})`
                    : "/Invalid Request";
                throw new StageError("verify",
                    `login denegado por dominio${deniedDomain ? ` ${deniedDomain}` : ""}: access_denied${deniedDetail}`,
                    { loginDenied: true, emailDomain: deniedDomain, errorDescription: denyDescription });
            }
            const consoleError = bodyError || urlError;
            if (consoleError) {
                brokenConsoleRecoveries += 1;
                log("login", `console rota/error (${brokenConsoleRecoveries}/2): ${navigationShape(currentUrl)}; señal=${bodyError ? "cuerpo" : "url"}; renovando state`);
                const recovered = await page.evaluate(() => {
                    const norm = (v) => String(v || "").replace(/\s+/g, " ").trim().toLowerCase();
                    const visible = (el) => {
                        if (!el) return false;
                        const s = window.getComputedStyle(el);
                        const r = el.getBoundingClientRect();
                        return s.visibility !== "hidden" && s.display !== "none" && r.width > 0 && r.height > 0;
                    };
                    const btn = [...document.querySelectorAll("button, [role='button'], a, input[type='submit']")]
                        .filter(visible)
                        .find((el) => /sign out and try again|back to home|sign out|try again/.test(norm(el.textContent || el.getAttribute("value"))));
                    if (!btn) return false;
                    btn.click();
                    return true;
                }).catch(() => false);
                if (recovered) {
                    await sleep(3000);
                }
                await page.context().clearCookies().catch(() => {});
                await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} }).catch(() => {});
                // La consola guarda el error del authorize anterior. Recargar el
                // mismo state repite Invalid Request; reentrar por la consola con
                // sesión limpia emite un state nuevo y devuelve el form de login.
                await openLoginWithState(page, item);
                const orgAfterRenew = page.url().match(/\/to_([A-Za-z0-9]+)/)?.[1] || null;
                if (orgAfterRenew) return orgAfterRenew;
                if (/\/u\/login/.test(page.url()) && renewedLogins < 3) {
                    renewedLogins += 1;
                    loginAttempts = 0;
                    consoleRootHits = 0;
                    continue;
                }
                if (brokenConsoleRecoveries >= 2) {
                    throw new StageError("browser", `console rota tras login: ${navigationShape(page.url())}`);
                }
                await gotoStable(page, CONSOLE_URL);
                await sleep(1500);
                continue;
            }
            // Safe org creation: only on console.storage.dev, no /u/*, no password input, strong signal.
            const orgCreated = await tryCreateOrgIfNeeded(page, item).catch(() => null);
            if (orgCreated) return orgCreated;
            consoleRootHits += 1;
            if (consoleRootHits >= 6) {
                throw new StageError("browser", `sin organización tras login: bucle console sin /to_ (${consoleRootHits} hits, ${navigationShape(page.url())})`);
            }
            if (loginAttempts === 0 && Date.now() - deadline + 180000 > 45000) {
                brokenConsoleRecoveries += 1;
                log("login", `console atascada sin org ni login (${brokenConsoleRecoveries}/2); limpieza de sesión y recarga`);
                if (brokenConsoleRecoveries >= 2) {
                    throw new StageError("browser", `console atascada sin organización tras login: ${navigationShape(page.url())}`);
                }
                await page.context().clearCookies().catch(() => {});
                await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} }).catch(() => {});
                // Limpiar storage con la SPA viva deja que ésta reescriba el
                // token desde memoria y vuelva a la raíz con refresh_token
                // (fix-domain-74d, dos limpiezas seguidas). El logout del
                // tenant cierra la sesión de verdad antes de recargar.
                await logoutAuth0Session(page).catch(() => {});
                await gotoStable(page, CONSOLE_URL);
                await sleep(1500);
                continue;
            }
            log("login", `console sin /to_ (${consoleRootHits}/6, loginAttempts=${loginAttempts}); recargando`);
            await gotoStable(page, CONSOLE_URL);
            continue;
        }

        await gotoStable(page, CONSOLE_URL);
        await sleep(1500);
    }

    const finalUrl = page.url();
    const org = finalUrl.match(/\/to_([A-Za-z0-9]+)/)?.[1] || null;
    if (org) return org;
    const feedback = await signupFeedback(page).catch(() => "");
    const detail = feedback ? `: ${feedback}` : "";
    throw new StageError("browser", `sin organizaci\u00f3n tras login tras 180000ms: ${navigationShape(finalUrl)}${detail}`);
}

async function tryLoginExisting(page, email, password, item = null) {
    try {
        await loginConsole(page, email, password, item);
        log("signup", "cuenta existente reanudada por login");
        return true;
    } catch (error) {
        // El dominio bloqueado se descubre en el login, no en el alta. Se anota
        // aquí porque restartSignup() emitirá un buzón nuevo con el libro ya
        // actualizado y no repetirá el dominio vetado.
        if (error?.loginDenied) {
            try {
                const domain = recordDomainOutcome(email, "rejected", {
                    bucket: item?.bucket,
                    reason: "login; access_denied Invalid Request"
                });
                if (domain) log("mailbox", `dominio ${domain} anotado como rechazado · login denegado`);
            } catch (ledgerError) {
                log("mailbox", `no se pudo anotar dominio rechazado: ${safeText(ledgerError?.message || ledgerError)}`);
            }
        }
        return false;
    }
}

async function tryResumeSignup(page, state) {
    if (await tryLoginExisting(page, state.email, state.password, { poolIndex: state.poolIndex, bucket: state.bucket })) return true;
    if (!state.mailboxToken) return false;
    try {
        const verificationUrl = await waitVerificationLink(state.mailboxToken, VERIFY_TIMEOUT_MS, page, state.mailboxProvider, state.email);
        await verifyEmail(page, verificationUrl);
        log("signup", "verificación reanudada desde el buzón");
        return true;
    } catch {
        return false;
    }
}

async function restartSignup(page, itemId, state, rebind = null, base = null, token = null) {
    let activePage = page;
    // Un reinicio de alta es un registro nuevo, no una reanudación: usar el
    // correo anterior repetía la cuenta rechazada. Siempre se emite uno nuevo.
    const known = base && token ? await knownEmails(base, token, itemId) : null;
    await rotateMailbox(itemId, state, "signup; reinicio", activePage, "primary", known);
    activePage = await submitWithRateLimitRecovery(activePage, itemId, state, rebind, base, token);
    state.stage = "verify";
    saveState(itemId, state);
    log("signup", "alta enviada");
    return activePage;
}

async function bucketRowText(page, bucket) {
    return page.evaluate((name) => {
        const link = [...document.querySelectorAll("a")]
            .find((node) => (node.innerText || "").trim() === name);
        if (!link) return null;
        let node = link;
        for (let i = 0; i < 5 && node.parentElement; i += 1) node = node.parentElement;
        return (node.innerText || "").replace(/\s+/g, " ");
    }, bucket);
}

async function bucketListReady(page, bucket) {
    return page.evaluate((name) => {
        const row = [...document.querySelectorAll("a")]
            .some((node) => (node.innerText || "").trim() === name);
        const create = [...document.querySelectorAll("button")]
            .some((node) => /^(New|Create) bucket$/i.test((node.innerText || "").trim()));
        return row || create;
    }, bucket);
}

async function bucketListSnapshot(page, bucket) {
    const raw = await page.evaluate((name) => {
        const rows = [...document.querySelectorAll("a")]
            .map((node) => (node.innerText || "").trim().slice(0, 80))
            .filter(Boolean);
        return {
            readyState: document.readyState,
            title: document.title,
            rows: rows.length,
            targetRow: rows.some((value) => value === name),
            create: [...document.querySelectorAll("button")]
                .some((node) => /^(New|Create) bucket$/i.test((node.innerText || "").trim())),
            body: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 320)
        };
    }, bucket).catch(() => null);
    if (!raw) return "sin DOM para diagnosticar";
    return `readyState=${safeText(raw.readyState)} titulo=${safeText(raw.title)} ruta=${navigationShape(page.url())} filas=${raw.rows} filaDestino=${raw.targetRow} crear=${raw.create} texto=${safeText(raw.body)}`;
}

async function waitForBucketList(page, org, bucket) {
    const target = `${CONSOLE_URL}/to_${org}/buckets`;
    if (navigationShape(page.url()) !== navigationShape(target)) {
        await gotoStable(page, target);
    } else {
        log("bucket", "lista de buckets ya abierta; sin navegación repetida");
    }
    const started = Date.now();
    const deadline = started + BUCKET_LIST_TIMEOUT_MS;
    const reloadAt = started + Math.min(BUCKET_LIST_FIRST_WINDOW_MS, BUCKET_LIST_TIMEOUT_MS);
    let reloaded = false;
    while (Date.now() < deadline) {
        if (await bucketListReady(page, bucket).catch(() => false)) return true;
        if (!reloaded && Date.now() >= reloadAt) {
            reloaded = true;
            log("bucket", `lista de buckets sin fila ni botón tras ${BUCKET_LIST_FIRST_WINDOW_MS}ms; recargando una vez`);
            await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 }).catch((error) => {
                log("bucket", `recarga fallida; reabriendo lista: ${safeText(error?.message || error)}`);
                return gotoStable(page, target);
            });
        }
        await sleep(250);
    }
    throw new StageError("bucket", `sin lista de buckets tras ${BUCKET_LIST_TIMEOUT_MS}ms (${await bucketListSnapshot(page, bucket)})`);
}

async function ensurePrivateBucket(page, org, bucket) {
    await waitForBucketList(page, org, bucket);

    const existing = await bucketRowText(page, bucket);
    if (existing) {
        if (/\bpublic\b/i.test(existing)) {
            throw new StageError("bucket", "el bucket existente no es privado");
        }
        log("bucket", "bucket privado reutilizado en la consola");
        return;
    }

    const newBucket = page.getByRole("button", { name: /^(New|Create) bucket$/ }).first();
    if (await newBucket.count() === 0) throw new StageError("bucket", "sin botón de creación");
    await newBucket.click();
    await waitForDom(page, () => Boolean(document.querySelector("#create-bucket-name")) ||
        [...document.querySelectorAll("button")].some((node) => /start fresh/i.test(node.innerText || "")),
        null, { label: "modal de creación de bucket" });
    const startFresh = page.getByRole("button", { name: /Start fresh/ }).first();
    if (await startFresh.count() > 0) {
        await startFresh.click();
        await page.waitForSelector("#create-bucket-name", { state: "visible", timeout: 15000 });
    }
    await fillNative(page, "#create-bucket-name", bucket);

    // El switch de visibilidad nace apagado. Si aparece encendido, se apaga;
    // nunca se activa: la lectura se firma dentro del Worker.
    await page.evaluate(() => {
        const target = [...document.querySelectorAll('[role="switch"]')].find((node) => {
            const group = node.closest('[data-slot="field"]') || node.parentElement;
            return /^public$/i.test((group?.innerText || "").trim());
        });
        if (target && target.getAttribute("aria-checked") === "true") target.click();
    });

    await page.getByRole("button", { name: "Create bucket" }).last().click();
    const deadline = Date.now() + 20000;
    let feedback = "";
    while (Date.now() < deadline) {
        if (await bucketRowText(page, bucket)) break;
        // El texto del modal no es confirmación: estaba abierto antes del clic.
        // Sólo un aviso de error permite cortar la espera de la fila.
        feedback = await page.evaluate(() =>
            [...document.querySelectorAll('[role="alert"], [data-sonner-toast]')]
                .map((node) => (node.innerText || "").replace(/\s+/g, " ").trim())
                .filter(Boolean)
                .join(" | ")
        );
        if (/requested bucket name is not available|bucket namespace is shared|invalid|already exists/i.test(feedback)) break;
        await sleep(250);
    }
    if (/requested bucket name is not available|bucket namespace is shared/i.test(feedback)) {
        throw new StageError("bucket", `nombre de bucket globalmente ocupado: ${bucket}`);
    }
    const after = await bucketRowText(page, bucket);
    if (!after) {
        const dialogText = await page.evaluate(() =>
            (document.querySelector('[role="dialog"]')?.innerText || "").replace(/\s+/g, " ").trim()
        ).catch(() => "");
        const detail = safeText([feedback, dialogText].filter(Boolean).join(" | ")).slice(0, 140);
        throw new StageError("bucket", `bucket no confirmado en la consola${detail ? `: ${detail}` : ""}`);
    }
    if (/\bpublic\b/i.test(after)) {
        throw new StageError("bucket", "el bucket quedó público; se esperaba privado");
    }
    log("bucket", "bucket privado creado");
}

// Dominio público validado para Tigris: 403 prueba bucket privado existente,
// 404 prueba que el nombre no quedó creado. Un 200 sería exposición pública.
async function verifyPrivateBucket(bucket) {
    const url = `https://${bucket}.${PRIVATE_BUCKET_BASE_URL.replace(/^https:\/\//, "")}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const response = await proxiedFetch(url, { method: "GET", signal: controller.signal });
        if (response.status === 403) {
            log("bucket", "sonda privada 403 confirmada");
            return;
        }
        if (response.status === 404) {
            throw new StageError("bucket", "bucket ausente en la sonda privada (404)");
        }
        if (response.status >= 200 && response.status < 300) {
            throw new StageError("bucket", `bucket accesible sin firma (HTTP ${response.status})`);
        }
        throw new StageError("bucket", `sonda privada HTTP ${response.status}`);
    } catch (error) {
        if (error instanceof StageError) throw error;
        throw new StageError("bucket", `sonda privada sin respuesta: ${safeText(error?.message || error)}`);
    } finally {
        clearTimeout(timer);
    }
}

// Sonda previa al alta para el namespace global de Tigris: el host privado
// responde 403 si el nombre existe (aunque sea de otra cuenta) y 404 si está
// libre. Devuelve un tri-estado para no bloquear por un fallo de red.
// Safe-check del namespace global. La sonda la firma el Worker con una
// credencial activa del pool: el host privado sin firma devuelve 403 para
// cualquier nombre, así que sondearlo desde el agente sería un falso positivo.
// Un endpoint ausente (Worker viejo) se trata como desconocido y no bloquea.
async function bucketNameStatus(base, token, bucket) {
    try {
        const data = await workerRequest(
            base,
            `/api/admin/bucket-name-status?bucket=${encodeURIComponent(bucket)}`,
            { token }
        );
        const status = String(data?.status || "unknown");
        return ["free", "exists"].includes(status) ? status : "unknown";
    } catch {
        return "unknown";
    }
}

function captureKeys(blob) {
    const accessKeyId = blob.match(/tid_[A-Za-z0-9_-]{20,}/)?.[0] || null;
    const secretAccessKey = blob.match(/tsec_[A-Za-z0-9_+\/=:-]{20,}/)?.[0] || null;
    if (!accessKeyId || !secretAccessKey) {
        throw new StageError("keys", "par de access key incompleto");
    }
    return { accessKeyId, secretAccessKey };
}

async function openAccessKeyRow(page, keyName) {
    const anchored = page.locator(`a[data-test-id="accesskey-name-link"]:has-text("${keyName}")`).first();
    if (await anchored.count() > 0) {
        await anchored.click({ timeout: 10000 });
        return;
    }
    const linked = page.locator(`a:has-text("${keyName}"), button:has-text("${keyName}")`).first();
    if (await linked.count() > 0) {
        await linked.click({ timeout: 10000 });
        return;
    }
    const text = page.getByText(keyName, { exact: false }).first();
    if (await text.count() > 0) {
        await text.click({ force: true, timeout: 10000 });
        return;
    }
    throw new StageError("role", `sin fila visible para la access key ${keyName}`);
}

async function grantReadWrite(page, org, keyName, bucket) {
    const accessKeysUrl = `${CONSOLE_URL}/to_${org}/accesskeys`;
    let rowReady = false;
    for (let attempt = 0; attempt < 3 && !rowReady; attempt += 1) {
        if (attempt === 0) {
            await gotoStable(page, accessKeysUrl);
        } else {
            await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 })
                .catch(() => gotoStable(page, accessKeysUrl));
        }
        rowReady = await waitForDom(
            page,
            (name) => (document.body.innerText || "").includes(name),
            keyName,
            { timeoutMs: 20000, label: "fila de access key" }
        ).then(() => true).catch(() => false);
        if (!rowReady) {
            const rows = await page.evaluate(() => [...document.querySelectorAll("tr, li")]
                .filter((node) => /prisma-launcher-/.test(node.innerText || "")).length).catch(() => 0);
            log("keys", `fila no visible tras carga ${attempt + 1}/3; filas prisma-launcher visibles=${rows}`);
        }
    }
    if (!rowReady) throw new StageError("role", `sin fila de access key ${keyName} tras 3 cargas`);
    await openAccessKeyRow(page, keyName);
    const roles = page.locator([
        'button:has-text("Bucket roles")',
        '[role="tab"]:has-text("Bucket roles")',
        'a:has-text("Bucket roles")'
    ].join(", ")).filter({ hasText: /bucket roles/i }).first();
    if (await roles.count()) {
        await roles.waitFor({ state: "visible", timeout: 20000 });
        await roles.click();
    } else {
        await page.getByText(/bucket roles/i).first().waitFor({ state: "visible", timeout: 20000 });
        await page.getByText(/bucket roles/i).first().click();
    }
    try {
        await waitForDom(page, () => {
            const selects = [...document.querySelectorAll("select")];
            return selects.some((select) => [...select.options].some((option) => option.value === "ReadWrite")) &&
                selects.some((select) => [...select.options].some((option) => option.value === ""));
        }, null, { label: "selector de permisos por bucket" });
    } catch (error) {
        const retry = page.getByText(/bucket roles/i).first();
        if (await retry.count()) await retry.click().catch(() => {});
        await waitForDom(page, () => {
            const selects = [...document.querySelectorAll("select")];
            return selects.some((select) => [...select.options].some((option) => option.value === "ReadWrite")) &&
                selects.some((select) => [...select.options].some((option) => option.value === ""));
        }, null, { label: "selector de permisos por bucket" });
    }
    const rowIndex = await page.evaluate((bucketName) => {
        const label = [...document.querySelectorAll("*")]
            .find((node) => node.children.length === 0 &&
                (node.innerText || "").trim() === bucketName);
        if (!label) return -1;
        let row = label;
        for (let i = 0; i < 6 && row.parentElement; i += 1) row = row.parentElement;
        const select = row.querySelector("select");
        return select ? [...document.querySelectorAll("select")].indexOf(select) : -1;
    }, bucket);
    const candidates = await page.evaluate((bucketName) => [...document.querySelectorAll("select")]
        .map((select, index) => ({
            index,
            hasReadWrite: [...select.options].some((option) => option.value === "ReadWrite"),
            hasEmpty: [...select.options].some((option) => option.value === ""),
            mentionsBucket: [...select.options].some((option) => option.text.includes(bucketName))
        }))
        .filter((entry) => entry.hasReadWrite), bucket);
    if (candidates.length === 0) throw new StageError("role", "sin selector de permiso por bucket");
    const chosen = candidates.find((entry) => entry.index === rowIndex) ||
        candidates.find((entry) => entry.hasEmpty) ||
        candidates.find((entry) => entry.mentionsBucket) ||
        candidates[candidates.length - 1];
    const permission = page.locator("select").nth(chosen.index);
    // Idempotencia: un reintento tras un `/complete` fallido vuelve a entrar a
    // esta pantalla con ReadWrite ya aplicado. El selector no cambia y el botón
    // Update nace deshabilitado, así que reasignar el permiso es un falso
    // negativo. Solo se acepta el atajo cuando el selector pertenece a la fila
    // del bucket destino; si la fila no se identificó, se sigue el flujo normal.
    const currentRole = await permission.inputValue().catch(() => "");
    if (chosen.index === rowIndex && currentRole === "ReadWrite") {
        log("role", `ReadWrite ya aplicado en ${bucket}; sin Update`);
        return;
    }
    await permission.selectOption("ReadWrite");
    const update = page.getByRole("button", { name: "Update", exact: true }).first();
    if (!await waitForEnabled(update, 15000)) {
        // El panel puede montar el selector después del primer cambio y dejar
        // el botón deshabilitado hasta que el evento change se propague.
        await permission.selectOption("ReadWrite");
        await permission.dispatchEvent("change");
        if (!await waitForEnabled(update, 5000)) {
            if (chosen.index === rowIndex &&
                await permission.inputValue().catch(() => "") === "ReadWrite") {
                log("role", `ReadWrite ya seleccionado en ${bucket}; Update deshabilitado sin cambio`);
                return;
            }
            throw new StageError("role", "Update sigue deshabilitado");
        }
    }
    await update.click();
    await waitForDom(page, () => [...document.querySelectorAll("select")]
        .some((select) => [...select.options].some((option) => option.value === "ReadWrite") &&
            select.value === "ReadWrite"),
        null, { timeoutMs: 20000, label: `confirmación de ReadWrite para ${bucket}` });
}

function keyPairOnPage() {
    const text = document.body.innerText || "";
    const inputs = [...document.querySelectorAll("input, textarea")].map((node) => node.value || "");
    const codes = [...document.querySelectorAll("code, pre")].map((node) => node.textContent || "");
    const attributes = [...document.querySelectorAll("*")]
        .flatMap((node) => [...node.attributes].map((attribute) => attribute.value));
    const blob = [text, ...inputs, ...codes, ...attributes].join("\n");
    return /tid_[A-Za-z0-9_-]{20,}/.test(blob) && /tsec_[A-Za-z0-9_+\/=:-]{20,}/.test(blob);
}

async function captureNewAccessKey(page, org, keyName, itemId, state) {
    await gotoStable(page, `${CONSOLE_URL}/to_${org}/accesskeys`);
    await waitForDom(page, () => [...document.querySelectorAll("button")]
        .some((node) => /create new access key/i.test(node.innerText || "")),
        null, { label: "botón de creación de access key" });
    await page.getByRole("button", { name: /Create new access key/i }).first().click();
    await page.waitForSelector("#create-access-key-name", { state: "visible", timeout: 15000 });
    await fillNative(page, "#create-access-key-name", keyName);
    await page.getByRole("button", { name: "Create key", exact: true }).click();
    await waitForDom(page, keyPairOnPage, null, { timeoutMs: 20000, label: "par de access key" });
    const captured = await page.evaluate(() => ({
        text: document.body.innerText || "",
        inputs: [...document.querySelectorAll("input, textarea")].map((node) => node.value || ""),
        codes: [...document.querySelectorAll("code, pre")].map((node) => node.textContent || ""),
        attributes: [...document.querySelectorAll("*")]
            .flatMap((node) => [...node.attributes].map((attribute) => attribute.value))
    }));
    const keys = captureKeys([captured.text, ...captured.inputs, ...captured.codes, ...captured.attributes].join("\n"));
    state.keyName = keyName;
    state.accessKeyId = keys.accessKeyId;
    state.secretAccessKey = keys.secretAccessKey;
    state.stage = "keys";
    state.roleGranted = false;
    saveState(itemId, state);
    log("keys", "par guardado antes de asignar permisos");
}

async function ensureAccessKey(page, org, bucket, poolIndex, itemId, state) {
    let keyName = state.keyName;
    if (!state.accessKeyId || !state.secretAccessKey) {
        // Si el par se perdió, la key anterior puede seguir existiendo con un
        // secreto irrecuperable. Se emite una key nueva con nombre distinto.
        keyName = `prisma-launcher-${Number(poolIndex)}-${Date.now().toString(36)}`;
        await captureNewAccessKey(page, org, keyName, itemId, state);
    } else {
        log("keys", "reutilizando la access key guardada");
    }
    if (state.roleGranted === true) {
        // El permiso ya se confirmó en un intento anterior; el fallo posterior
        // (por ejemplo un HTTP 502 en /complete) no debe repetir la asignación.
        log("keys", "permiso ReadWrite ya confirmado; no se reasigna");
    } else {
        await grantReadWrite(page, org, keyName, bucket);
        state.roleGranted = true;
        saveState(itemId, state);
    }
    return {
        keyName,
        accessKeyId: state.accessKeyId,
        secretAccessKey: state.secretAccessKey
    };
}

function cancelRequested(error) {
    return /cancel|fue cancelada/i.test(safeText(error?.data?.message || error?.message || ""));
}

async function provisionItemCompleted(base, token, itemId) {
    try {
        const status = await workerRequest(base, "/api/admin/provision/status", { token });
        return (status?.items || []).some((item) =>
            String(item?.id || "") === String(itemId) &&
            item?.status === "completed" && Boolean(item?.accountId)
        );
    } catch {
        return false;
    }
}

async function reportFailure(base, token, itemId, error, opts = {}) {
    const message = messageWithRateLimitDeadline(error);
    try {
        const body = { error: message };
        if (opts.leaseToken) body.leaseToken = opts.leaseToken;
        const response = await workerRequest(base, `/api/admin/provision/items/${itemId}/fail`, {
            method: "POST",
            token,
            body
        });
        log("fail", message);
        // La respuesta viaja al loop: el Worker puede cerrar la corrida en el
        // mismo /fail (`stopped: true`) cuando el error es terminal.
        return response && typeof response === "object" ? response : { ok: true };
    } catch (reportError) {
        // Un /fail tardío tras /complete llega como 409. No se reporta como
        // fallo ni se reencola: el estado remoto manda.
        if (reportError?.status === 409 && await provisionItemCompleted(base, token, itemId)) {
            log("fail", "item ya completado; fail tardío omitido");
            return { ok: true, itemCompleted: true };
        }
        log("fail", `no se pudo reportar: ${safeText(reportError.message)}`);
        return false;
    }
}

// Cierre explícito de la corrida desde el agente. Es idempotente: si el Worker
// ya la detuvo en /fail, la segunda llamada sólo confirma los contadores.
async function stopProvisionRun(base, token) {
    try {
        const result = await workerRequest(base, "/api/admin/provision/stop", {
            method: "POST",
            token,
            body: {}
        });
        log("stop", `corrida detenida · trabajos ${Number(result?.jobs || 0)} · tareas ${Number(result?.items || 0)}`);
        return true;
    } catch (error) {
        log("stop", `no se pudo detener la corrida: ${safeText(error?.message || error)}`);
        return false;
    }
}

function cliEntryOrThrow() {
    if (!CLI_ENTRY || !fs.existsSync(CLI_ENTRY)) {
        throw new StageError("cli", "PROVISION_CLI_ENTRY no válido");
    }
    return CLI_ENTRY;
}

function cliEnvFor(itemId) {
    const entry = PROXY_LIST[CLI_PROXY_INDEX % PROXY_LIST.length];
    if (!entry) throw new StageError("proxy", "sin salida configurada para la CLI");
    // En modo organización por item la sesión OAuth se comparte: el login se
    // hace una vez y cada bucket sólo crea y selecciona su organización.
    const home = ORG_PER_ITEM && CLI_SHARED_HOME
        ? CLI_SHARED_HOME
        : path.join(CLI_HOME_ROOT, String(itemId).replace(/[^A-Za-z0-9-]/g, ""));
    fs.mkdirSync(home, { recursive: true });
    // La CLI importa "open" de forma estática y abre el navegador del sistema.
    // El loader ESM lo convierte en no-op; Camoufox aprueba el device flow.
    const bootstrap = pathToFileURL(path.resolve(__dirname, "no-open-bootstrap.mjs")).href;
    const noOpenImport = `--import="${bootstrap}"`;
    const priorOptions = String(process.env.NODE_OPTIONS || "").trim();
    return {
        ...process.env,
        USERPROFILE: home,
        HOME: home,
        HTTPS_PROXY: entry,
        HTTP_PROXY: entry,
        NO_PROXY: "",
        NODE_USE_ENV_PROXY: "1",
        NODE_OPTIONS: priorOptions ? `${priorOptions} ${noOpenImport}` : noOpenImport,
        TIGRIS_NO_BANNER: "1"
    };
}

async function cliRun(itemId, args, { timeoutMs = 120000 } = {}) {
    const entry = cliEntryOrThrow();
    const child = spawn(process.execPath, [entry, ...args], {
        env: cliEnvFor(itemId),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    const exitCode = await new Promise((resolve) => {
        child.on("exit", (code, signal) => {
            clearTimeout(timer);
            resolve(signal ? -1 : Number(code) || 0);
        });
    });
    if (exitCode !== 0) {
        throw new StageError("cli", `${args[0]} terminó ${exitCode}: ${safeText(stderr).slice(0, 160)}`);
    }
    return stdout;
}

// Device flow de la CLI: el código llega por stdout y la aprobación se hace en
// un perfil de Camoufox sin sesión de consola. El perfil de la cuenta ya tiene
// SSO de Auth0: reutilizarlo deja /device/confirmation sin login y el Confirm es
// denegado. /v2/logout sin client_id devuelve 400 y no rompe esa sesión.
// El device_code se consume en la primera aprobación: denegar invalida la URL
// y obliga a iniciar un login nuevo, no a reabrirla.
async function cliDeviceLogin(itemId, state, proxy = null) {
    const entry = cliEntryOrThrow();
    const env = cliEnvFor(itemId);
    const child = spawn(process.execPath, [entry, "login", "oauth"], {
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    const device = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new StageError("cli", "sin código de dispositivo tras 45s")), 45000);
        let done = false;
        child.stdout.on("data", (chunk) => {
            stdout += chunk.toString();
            if (done) return;
            const codeMatch = stdout.match(/confirmation code:\s*([A-Z0-9-]{4,})/i);
            if (!codeMatch) return;
            done = true;
            clearTimeout(timer);
            const urlMatch = stdout.match(/visit:\s*(https:\/\/\S+)/i);
            resolve({
                code: codeMatch[1],
                url: urlMatch ? urlMatch[1] : "https://auth.storage.tigrisdata.io/activate"
            });
        });
        child.on("exit", (code) => {
            clearTimeout(timer);
            if (!done) reject(new StageError("cli", `login terminó ${code} sin código: ${safeText(stderr).slice(0, 120)}`));
        });
    });
    log("cli", "device flow iniciado");
    const approvalUrl = `${device.url.replace(/\/$/, "")}?user_code=${encodeURIComponent(device.code)}`;
    // Perfil nuevo por intento: sin cookies del alta ni de la consola, Auth0
    // obliga a login con el state del device flow antes de la confirmación.
    const safeItemId = String(itemId).replace(/[^A-Za-z0-9-]/g, "");
    const deviceProfile = path.join(STATE_DIR, "camoufox-profiles", `${safeItemId}-device-${Date.now().toString(36)}`);
    let opened = null;
    let approved = false;
    try {
        opened = await minimizedContext(deviceProfile, proxy);
        const approvalPage = opened.page;
        await gotoStable(approvalPage, approvalUrl);
        const deadline = Date.now() + 180000;
        let approvalAttempts = 0;
        let reopenAttempts = 0;
        while (Date.now() < deadline) {
            if (child.exitCode !== null) {
                approved = child.exitCode === 0;
                break;
            }
            const shape = navigationShape(approvalPage.url());
            if (/device\/confirmation/.test(shape)) {
                const form = await deviceConfirmFormShape(approvalPage);
                if (!form.hasForm || !form.stateLength || !form.hasButton) {
                    reopenAttempts += 1;
                    if (reopenAttempts >= 3) {
                        throw new StageError("cli", "formulario de aprobación sin state utilizable tras tres reaperturas");
                    }
                    log("cli", `formulario de aprobación sin state utilizable; state=${form.stateLength} · ${shape}`);
                    await gotoStable(approvalPage, approvalUrl);
                    await sleep(1000);
                    continue;
                }
                approvalAttempts += 1;
                log("cli", `aprobación con state=${form.stateLength} · ${shape}`);
                const confirm = approvalPage.getByRole("button", { name: /^(Confirm|Approve|Authorize)$/i }).first();
                if (!await confirm.count().catch(() => 0)) {
                    throw new StageError("cli", "botón de aprobación ausente en el formulario de dispositivo");
                }
                await safeClick(approvalPage, confirm, "confirmación del dispositivo", { timeoutMs: 10000 });
                const result = await waitForDeviceApprovalResult(approvalPage, child, 30000);
                log("cli", `resultado de aprobación=${result} · state=${form.stateLength}`);
                if (result === "success") {
                    const exit = await new Promise((resolve) => {
                        if (child.exitCode !== null) return resolve(child.exitCode);
                        const onExit = (code) => {
                            clearTimeout(timer);
                            child.off("exit", onExit);
                            resolve(code);
                        };
                        const timer = setTimeout(() => {
                            child.off("exit", onExit);
                            resolve(null);
                        }, 30000);
                        child.once("exit", onExit);
                    });
                    approved = exit === 0;
                    break;
                } else if (result === "denied") {
                    throw new StageError("cli", "aprobación de dispositivo denegada; se requiere un device flow nuevo");
                } else if (result === "failed") {
                    break;
                } else if (approvalAttempts >= 3) {
                    throw new StageError("cli", "sin desenlace de aprobación de dispositivo");
                }
            } else if (/\/u\/login/.test(shape)) {
                const loginButton = approvalPage.getByRole("button", { name: "Login", exact: true }).first();
                const hasLoginButton = await loginButton.count().catch(() => 0);
                const looksSignup = await loginLooksLikeSignup(approvalPage).catch(() => false);
                if (looksSignup && !hasLoginButton) {
                    throw new StageError("cli", "formulario de alta en el login del device flow");
                }
                const field = approvalPage.locator("#email, #username").first();
                if (await field.count().catch(() => 0) && hasLoginButton) {
                    await fillEmail(approvalPage, state.email, "login");
                    await fillPassword(approvalPage, state.password, "login");
                    const captcha = await approvalPage.evaluate(() => Boolean(
                        document.querySelector('input[name="captcha"], input[name*="turnstile"], .cf-turnstile') ||
                        typeof window.turnstile?.getResponse === "function"
                    )).catch(() => false);
                    if (captcha) {
                        await waitForTurnstile(approvalPage);
                        await triggerTurnstileCallback(approvalPage);
                    }
                    await safeClick(approvalPage, loginButton, "botón de login del device flow", { timeoutMs: 15000 });
                    await waitForRoute(
                        approvalPage,
                        /device\/confirmation|device\/success|device\/denied/,
                        30000,
                        "confirmación del dispositivo tras login"
                    ).catch(() => {});
                }
            } else if (/device\/denied/.test(shape)) {
                throw new StageError("cli", "aprobación de dispositivo denegada; se requiere un device flow nuevo");
            } else if (/\/u\/signup/.test(shape)) {
                await gotoStable(approvalPage, approvalUrl);
            }
            await sleep(1000);
        }
        if (!approved) {
            throw new StageError("cli", `autorización de dispositivo no completada: ${safeText(stderr).slice(0, 120)}`);
        }
        log("cli", "sesión OAuth de CLI lista");
    } finally {
        if (!approved && child.exitCode === null) child.kill();
        await closeContext(opened?.context);
    }
}

// Organización propia por item: una sola por bucket, reutilizada en los
// reintentos. El token en caché pertenece a la organización seleccionada al
// iniciar sesión, así que tras cada selección se comprueba cuál es la
// organización activa del token y se renueva con device flow sólo si no
// coincide. El nombre es único: el namespace de organizaciones es global.
async function cliOrgForItem(item, state, proxy) {
    const itemId = item.id;
    const cliWhoami = () => cliRun(itemId, ["whoami", "--format", "json"]).catch((error) => String(error?.message || ""));
    let whoami = await cliWhoami();
    if (!/"authMethod"\s*:\s*"oauth"/.test(whoami)) {
        // El HOME compartido puede quedar con el id token vencido o rotado por
        // otro proceso: se renueva con device flow en vez de gastar el intento.
        log("cli", "sesión de la CLI vencida; se renueva con device flow");
        await cliDeviceLogin(itemId, state, proxy);
        whoami = await cliWhoami();
        if (!/"authMethod"\s*:\s*"oauth"/.test(whoami)) {
            throw new StageError("cli", "la sesión compartida de la CLI no está autenticada; inicia sesión una vez en ese HOME");
        }
    }
    let orgName = String(state.orgName || "").trim();
    if (orgName) {
        const previous = orgName;
        // `cliRun` lanza si el comando falla: la organización guardada puede
        // pertenecer a otra identidad o haber quedado inaccesible (token
        // demasiado grande), así que un fallo de selección lleva a crear otra.
        const selectPrevious = await cliRun(itemId, ["organizations", "select", previous])
            .then(() => true, () => false);
        if (selectPrevious) {
            log("org", `organización ${previous} reutilizada del intento anterior`);
            await cliEnsureOrgToken(itemId, state, proxy, previous);
            return previous;
        }
        log("org", `organización ${previous} no disponible; se crea otra`);
        delete state.orgName;
        saveState(itemId, state);
        orgName = "";
    }
    // Un nombre condenado (deshabilitado en el namespace) no debe gastar una
    // organización: se sondea el bucket antes de crear nada.
    const probe = await cliRun(itemId, ["buckets", "get", item.bucket, "--format", "json"])
        .catch((error) => ({ code: 1, stderr: String(error?.message || error) }));
    if (probe.code !== 0 && /disabled/i.test(String(probe.stderr || ""))) {
        throw new StageError("bucket", `nombre de bucket globalmente ocupado: ${item.bucket}`);
    }
    orgName = `prisma-${Number(item.poolIndex) || 0}-${Date.now().toString(36)}`;
    const create = () => cliRun(itemId, ["organizations", "create", orgName]);
    try {
        await create();
    } catch (error) {
        // El access token en caché puede pertenecer a otra organización (la CLI
        // no lo refresca al cambiar de selección). Se renueva con un device
        // flow sobre la seleccionada y se reintenta una vez.
        log("org", `creación denegada (${safeText(error?.message || error).slice(0, 80)}); renovando sesión de la CLI`);
        await cliDeviceLogin(itemId, state, proxy);
        await create().catch((retryError) => {
            throw new StageError("cli", `organización no creada: ${safeText(retryError?.message || retryError).slice(0, 160)}`);
        });
    }
    await cliRun(itemId, ["organizations", "select", orgName]).catch(() => {
        throw new StageError("cli", "organización no seleccionada");
    });
    state.orgName = orgName;
    saveState(itemId, state);
    await cliEnsureOrgToken(itemId, state, proxy, orgName);
    log("org", `organización ${orgName} lista para el bucket`);
    return orgName;
}

// Renueva el device flow sólo si el token activo no es de la organización
// seleccionada (la CLI no refresca al cambiar de selección y el IAM responde
// Access Denied).
async function cliEnsureOrgToken(itemId, state, proxy, orgName) {
    const whoami = await cliRun(itemId, ["whoami", "--format", "json"]).catch(() => "");
    let active = "";
    try { active = String(JSON.parse(whoami)?.activeOrganization || ""); } catch { active = ""; }
    if (active === orgName) return;
    await cliDeviceLogin(itemId, state, proxy);
}

// El Worker admite un solo item por email: la cuenta de una organización usa
// una variante +etiqueta de la identidad para no chocar con la cuenta original.
function orgAccountEmail(poolIndex) {
    const at = IDENTITY_EMAIL.lastIndexOf("@");
    if (at <= 0) return IDENTITY_EMAIL;
    return `${IDENTITY_EMAIL.slice(0, at)}+prisma-${Number(poolIndex) || 0}@${IDENTITY_EMAIL.slice(at + 1)}`;
}

// La key se crea con permisos por bucket y sin operaciones por defecto. El
// secreto se escribe en un dotenv local y se lee aquí; nunca se imprime.
async function cliProvisionBucket(itemId, bucket, poolIndex, state) {
    const home = cliEnvFor(itemId).USERPROFILE;
    try {
        await cliRun(itemId, ["buckets", "create", bucket, "--access", "private", "--format", "json"]);
        log("bucket", "bucket privado creado por CLI");
    } catch (error) {
        // Un reintento del mismo item encuentra su bucket ya creado. Si la CLI
        // lo puede leer en la organización seleccionada, es nuestro y se sigue
        // con la key; si no, el error original manda.
        const inspection = await cliRun(itemId, ["buckets", "get", bucket, "--format", "json"]).catch(() => null);
        if (!inspection) {
            // Un nombre deshabilitado en el namespace no se recupera: se cierra
            // como bloqueante para que el Worker avance el índice.
            if (/disabled/i.test(String(error?.message || error))) {
                throw new StageError("bucket", `nombre de bucket globalmente ocupado: ${bucket}`);
            }
            throw error;
        }
        log("bucket", "bucket ya existente en esta organización; se reutiliza");
    }
    const inspection = await cliRun(itemId, ["buckets", "get", bucket, "--format", "json"]);
    // La versión actual de la CLI ya no imprime el nivel de acceso; se rechaza
    // sólo si lo declara público de forma explícita.
    if (/public/i.test(inspection)) {
        throw new StageError("bucket", "la CLI confirmó el bucket como público");
    }
    const keyName = state.keyName || `prisma-launcher-${Number(poolIndex)}-${Date.now().toString(36)}`;
    const envPath = path.join(home, `access-key-${Number(poolIndex)}.env`);
    await cliRun(itemId, [
        "access-keys", "create", keyName,
        "--bucket", bucket,
        "--role", "Editor",
        "--default-permissions", "disable",
        "--env", envPath,
        "--for", "tigris"
    ]);
    const dotenv = fs.readFileSync(envPath, "utf8");
    const readVar = (name) => {
        const match = dotenv.match(new RegExp(`^${name}=(.*)$`, "m"));
        return match ? match[1].trim().replace(/^["']|["']$/g, "") : "";
    };
    state.keyName = keyName;
    state.accessKeyId = readVar("TIGRIS_STORAGE_ACCESS_KEY_ID");
    state.secretAccessKey = readVar("TIGRIS_STORAGE_SECRET_ACCESS_KEY");
    state.stage = "keys";
    state.roleGranted = true;
    saveState(itemId, state);
    if (!/^tid_/.test(state.accessKeyId) || !/^tsec_/.test(state.secretAccessKey)) {
        throw new StageError("keys", "la CLI no entregó el par de credenciales");
    }
    log("keys", "par guardado por CLI con rol Editor sobre el bucket");
}

// El relay local puede caerse durante la pausa larga entre altas. Antes de
// abrir el navegador se comprueba que siga escuchando; si volvió, el item no
// gasta el intento por un reinicio de dos segundos.
const LOCAL_EXIT_WAIT_MS = Math.max(0, Math.min(180000,
    Number(process.env.PROVISION_LOCAL_EXIT_WAIT_MS || 60000) || 60000));

function localExitTarget(entry) {
    try {
        const url = new URL(String(entry || ""));
        const host = url.hostname.toLowerCase();
        if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return null;
        return { host, port: Number(url.port) || 80 };
    } catch {
        return null;
    }
}

function probeLocalExit(entry) {
    const target = localExitTarget(entry);
    if (!target) return Promise.resolve(null);
    const net = require("node:net");
    return new Promise((resolve) => {
        const socket = net.connect({ host: target.host, port: target.port });
        const done = (value) => {
            try { socket.destroy(); } catch {}
            resolve(value);
        };
        socket.setTimeout(1500);
        socket.once("connect", () => done(true));
        socket.once("timeout", () => done(false));
        socket.once("error", () => done(false));
    });
}

function startLocalRelay() {
    const script = String(process.env.PROVISION_LOCAL_RELAY || "").trim();
    if (!script || !fs.existsSync(script)) return false;
    try {
        const { spawn } = require("node:child_process");
        const dir = path.dirname(script);
        const out = fs.openSync(path.join(dir, "relay.out.log"), "a");
        const err = fs.openSync(path.join(dir, "relay.err.log"), "a");
        const child = spawn(process.execPath, [script], {
            cwd: dir,
            detached: true,
            stdio: ["ignore", out, err],
            windowsHide: true
        });
        child.unref();
        log("proxy", `relay local relanzado pid=${child.pid}`);
        return true;
    } catch (error) {
        log("proxy", `no se pudo relanzar el relay local: ${safeText(error?.message || error)}`);
        return false;
    }
}

async function waitForLocalExits() {
    const locals = PROXY_LIST.filter((entry) => localExitTarget(entry));
    if (locals.length === 0 || locals.length !== PROXY_LIST.length) return true;
    const deadline = Date.now() + LOCAL_EXIT_WAIT_MS;
    let announced = false;
    let spawned = false;
    for (;;) {
        const results = await Promise.all(locals.map((entry) => probeLocalExit(entry)));
        if (results.some((up) => up === true)) return true;
        if (!spawned) {
            spawned = startLocalRelay();
            if (spawned) {
                await sleep(1500);
                continue;
            }
        }
        if (Date.now() >= deadline) {
            log("proxy", `salidas locales sin respuesta tras ${Math.ceil(LOCAL_EXIT_WAIT_MS / 1000)}s; se continúa`);
            return false;
        }
        if (!announced) {
            log("proxy", "salida local sin respuesta; esperando a que el relay vuelva");
            announced = true;
        }
        await sleep(3000);
    }
}

// El relay puede morir en cualquier punto (la PTY, un reinicio de WARP, un
// proceso externo). Si la salida es local y el puerto no acepta, se relanza y
// se espera antes de descartarla: una salida local caída no es un proxy muerto.
async function recoverLocalExit(entry) {
    if (!localExitTarget(entry)) return false;
    if (await probeLocalExit(entry)) return true;
    if (!startLocalRelay()) return false;
    await sleep(1500);
    return await waitForLocalExits();
}

// Pausa proactiva entre altas. Se mide desde el inicio de cada alta, no desde
// el submit, para no dejar un token de Turnstile esperando. El heartbeat del
// claim sigue activo durante la espera. La marca se guarda en disco: un
// reinicio del agente no debe acortar la pausa y disparar el rate limit de
// Auth0 por IP.
const PACE_STATE_FILE = path.join(STATE_DIR, "pace.json");
function loadLastSignupStartedAt() {
    try {
        const value = Number(readJson(PACE_STATE_FILE).lastSignupStartedAt) || 0;
        return value > 0 ? value : 0;
    } catch {
        return 0;
    }
}
let lastSignupStartedAt = loadLastSignupStartedAt();
async function paceSignup() {
    if (SIGNUP_INTERVAL_MS > 0) {
        const wait = lastSignupStartedAt + SIGNUP_INTERVAL_MS - Date.now();
        if (wait > 0) {
            log("pace", `pausa de ${Math.ceil(wait / 1000)}s antes de la siguiente alta`);
            await sleep(wait);
        }
    }
    await waitForLocalExits();
    lastSignupStartedAt = Date.now();
    try {
        writeJson(PACE_STATE_FILE, { lastSignupStartedAt });
    } catch {}
}

// Un bucket creado en un intento anterior pertenece a la cuenta que lo creó.
// El namespace de Tigris es global: si esa cuenta no se puede reanudar, un
// alta nueva con otro correo choca contra el mismo nombre y quema el bucket.
const BUCKET_ORPHANED_ERROR = "bucket creado sin credenciales";

// Etapas en las que la cuenta de Tigris ya existe. Un reintento debe entrar
// con el mismo correo; sólo las etapas previas rotan buzón.
const ACCOUNT_EXISTS_STAGES = ["console", "keys", "completed"];

async function processItem(base, token, item, warmed = null, opts = {}) {
    let context = null;
    let page = null;
    let state = loadState(item.id);
    let proxy = proxyForItem(item.id, state);
    try {
        if (!BUCKET_RE.test(String(item.bucket || ""))) {
            throw new StageError("worker", "bucket no válido");
        }
        if (state.itemId !== item.id) {
            state = { itemId: item.id, bucket: item.bucket, poolIndex: item.poolIndex, stage: "new" };
        }
        if (state.bucket !== item.bucket) {
            throw new StageError("worker", "el bucket de la tarea cambió");
        }
        const claimLease = String(opts.leaseToken || "");
        if (claimLease && state.claimLease !== claimLease) {
            // Claim nuevo (reintento, reutilización en otro job o proceso
            // reiniciado): las salidas descartadas por el ciclo anterior se
            // vuelven a probar. Sin esto, un item reutilizado arranca con el
            // pool vacío y aborta la corrida completa.
            delete state.deadExits;
            delete state.rateLimitedExitUntil;
        }
        if (claimLease) state.claimLease = claimLease;
        const workerAttempt = Number(item.attempts) || 1;
        if (state.email && Number(state.workerAttempt || 0) !== workerAttempt) {
            // Un intento que llegó a la consola ya creó la cuenta, y el bucket
            // pudo quedar creado en ella. Reintentar con otro correo crea una
            // cuenta nueva y el nombre del bucket choca en el namespace global.
            if (ACCOUNT_EXISTS_STAGES.includes(String(state.stage || ""))) {
                log("mailbox", `intento ${workerAttempt}; cuenta existente reutilizada`);
            } else {
                // Antes de la consola no hay bucket: se rota correo para no
                // repetir una cuenta rechazada. La salida y el historial de
                // buzones se conservan para no repetir direcciones.
                delete state.email;
                delete state.password;
                delete state.mailboxToken;
                delete state.mailboxProvider;
                state.stage = "new";
                log("mailbox", `intento ${workerAttempt}; correo del intento anterior descartado`);
            }
        }
        if (Number(state.workerAttempt || 0) !== workerAttempt) {
            // Las salidas descartadas pertenecen a la observación del intento
            // anterior: una corrida que murió por lentitud de la salida no debe
            // dejar el item sin pool para siempre. Cada intento vuelve a probar.
            delete state.deadExits;
        }
        state.workerAttempt = workerAttempt;
        bindClaimState(state, opts.claim || null);
        saveState(item.id, state);
        proxy = proxyForItem(item.id, state);
        if (!proxy && PROXY_LIST.length > 0 &&
            PROXY_LIST.every((entry) => localExitTarget(entry)) &&
            await recoverLocalExit(PROXY_LIST[0])) {
            // Todas las salidas son locales y el relay ya responde: las marcas
            // del ciclo anterior no aplican a esta instancia del relay.
            delete state.deadExits;
            delete state.rateLimitedExitUntil;
            proxy = proxyForItem(item.id, state);
            saveState(item.id, state);
            log("proxy", "relay local recuperado; salidas descartadas se vuelven a probar");
        }
        if (proxy) {
            activeProxyEntry = proxy.entry;
            state.proxyRotation = proxy.rotation;
            saveState(item.id, state);
            log("proxy", `bucket ${item.bucket} · salida ${proxy.index + 1}/${PROXY_LIST.length} · ${proxy.shape}`);
        } else {
            log("proxy", "sin salidas; el bucket no se reclamará");
        }
        // Safe-check antes de gastar un alta: si el nombre ya existe en el
        // namespace global y no hay una cuenta guardada que lo respalde, el
        // índice se bloquea y el Worker salta al siguiente. Si hay cuenta
        // guardada, se intenta reanudarla: el bucket puede ser nuestro.
        const bucketStatus = await bucketNameStatus(base, token, item.bucket);
        if (bucketStatus === "exists") {
            if (state.email) {
                log("bucket", `safe-check: ${item.bucket} existe; se intenta reanudar la cuenta guardada`);
                state.stage = "console";
                saveState(item.id, state);
            } else {
                log("bucket", `safe-check: ${item.bucket} ya existe en el namespace global; se salta el índice`);
                throw new StageError("bucket", `nombre de bucket globalmente ocupado: ${item.bucket}`);
            }
        } else if (bucketStatus === "unknown") {
            log("bucket", `safe-check sin respuesta para ${item.bucket}; el alta continúa`);
        }
        const openWithUsableProxy = async (reuseWarm = false) => {
            if (!proxyForItem(item.id, state)) {
                const wait = earliestRateLimitDeadline(state) - Date.now();
                if (wait > 0 && wait <= MAX_RATE_LIMIT_HOLD_MS) {
                    log("proxy", `salidas en cooldown por rate limit; esperando ${Math.ceil(wait / 1000)}s`);
                    await sleep(wait + 1000);
                }
            }
            let localRecoveredExit = null;
            for (let attempt = 0; attempt <= PROXY_LIST.length; attempt += 1) {
                proxy = proxyForItem(item.id, state);
                if (!proxy) break;
                activeProxyEntry = proxy.entry;
                state.proxyRotation = proxy.rotation;
                saveState(item.id, state);
                const opened = reuseWarm ? await takeWarmContext(item.id, proxy).catch(() => null) : null;
                if (opened) return opened;
                try {
                    return await minimizedContext(profileDir(item.id), proxy);
                } catch (error) {
                    if (!proxyUnusableError(error) || attempt === PROXY_LIST.length) throw error;
                    if (localRecoveredExit !== proxy.entry && await recoverLocalExit(proxy.entry)) {
                        // La salida local seguía viva o volvió: no se marca muerta
                        // ni se gasta la única salida del pool.
                        localRecoveredExit = proxy.entry;
                        log("proxy", `salida local ${proxy.index + 1}/${PROXY_LIST.length} recuperada; reintentando`);
                        continue;
                    }
                    markDeadExit(item.id, state);
                    const nextRotation = nextProxyRotation(item.id, state);
                    if (nextRotation === null) {
                        throw new StageError("proxy", "sin salidas utilizables para el navegador");
                    }
                    state.proxyRotation = nextRotation;
                    saveState(item.id, state);
                    log("proxy", `apertura fallida en salida ${proxy.index + 1}/${PROXY_LIST.length}; rotando`);
                }
            }
            throw new StageError("proxy", "sin salidas utilizables para el navegador");
        };

        const opened = await openWithUsableProxy(Boolean(warmed));
        context = opened.context;
        page = opened.page;
        const rotateExit = async (reason = "salida inválida") => {
            if (!PROXY_LIST.length) return page;
            const rateLimitedReason = /rate limit/i.test(String(reason || ""));
            const rateLimitUntil = rateLimitedReason ? markRateLimitedExit(item.id, state) : 0;
            await closeContext(context);
            let nextRotation = nextProxyRotation(item.id, state);
            if (nextRotation === null) {
                const wait = earliestRateLimitDeadline(state) - Date.now();
                if (rateLimitUntil && wait > 0 && wait <= MAX_RATE_LIMIT_HOLD_MS) {
                    // La salida única sigue en su ventana: esperar aquí mantiene
                    // el claim vivo en vez de reportar un fallo que gasta intento.
                    log("proxy", `sin salidas sanas; esperando ${Math.ceil(wait / 1000)}s al rate limit de Auth0`);
                    await sleep(wait + 1000);
                    nextRotation = nextProxyRotation(item.id, state);
                }
            }
            if (nextRotation === null) {
                if (rateLimitUntil) {
                    // Se conserva la causa real y la hora de liberación: la UI
                    // del Worker muestra el aviso rojo con esa fecha.
                    const detail = safeText(lastSignupRateLimit?.message || "Too many signups from the same IP").slice(0, 90);
                    const marker = `; rate-limited-until=${rateLimitedUntilIso(rateLimitUntil)}; rate-limit-source=${rateLimitSource()}`;
                    const base = `sin salidas sanas; Auth0 rate limit: ${detail}`;
                    throw new StageError("proxy", `${base.slice(0, 200 - "proxy: ".length - marker.length)}${marker}`);
                }
                throw new StageError("proxy", "sin salidas sanas para el registro; se aborta el intento");
            }
            state.proxyRotation = nextRotation;
            saveState(item.id, state);
            proxy = proxyForItem(item.id, state);
            activeProxyEntry = proxy.entry;
            log("proxy", `${safeText(reason)}; salida rotada a ${proxy.index + 1}/${PROXY_LIST.length} · ${proxy.shape}`);
            const next = await openWithUsableProxy(false);
            context = next.context;
            page = next.page;
            return page;
        };

        const knownMailboxes = base && token ? await knownEmails(base, token, item.id) : null;

        if (ORG_PER_ITEM) {
            if (!IDENTITY_EMAIL || !IDENTITY_PASSWORD) {
                throw new StageError("config", "faltan PROVISION_IDENTITY_EMAIL y PROVISION_IDENTITY_PASSWORD en modo organización por item");
            }
            state.stage = "console";
            state.email = IDENTITY_EMAIL;
            // La identidad es la dueña de la organización: su clave es la del
            // login del device flow y la que el Worker guarda cifrada.
            state.password = IDENTITY_PASSWORD;
            saveState(item.id, state);
        }

        if (!state.email || !state.password) {
            // after="primary" respeta PROVISION_MAIL_PROVIDER; rotateMailbox
            // comprueba usedEmails y descarta repeticiones antes de guardar el buzón.
            await rotateMailbox(item.id, state, "inicial", page, "primary", knownMailboxes);
        }
        if (knownMailboxes && (state.stage === "new" || state.stage === "signup")) {
            await ensureFreshMailbox(item.id, state, base, token, page, "inicial", knownMailboxes);
        }

        if (ORG_PER_ITEM) {
            // Identidad existente: no hay alta ni buzón que gestionar; la
            // organización se crea en el paso CLI antes del bucket.
        } else if (state.stage === "new" || state.stage === "signup") {
            await paceSignup();
            page = await submitWithRateLimitRecovery(page, item.id, state, rotateExit, base, token);
            // En la vía API el navegador no se movió: la cuenta existe aunque la
            // página siga en blanco o en la raíz de la consola.
            state.stage = /\/u\/login|\/to_[A-Za-z0-9]+/.test(page.url()) ? "console" : "verify";
            if (API_SIGNUP) state.stage = "verify";
            saveState(item.id, state);
            log("signup", state.stage === "verify" ? "alta enviada" : "alta resuelta en login o consola");
            if (state.stage === "verify") {
                recordUsableEmailDomain(state, "alta aceptada; verificación pendiente");
            }
        } else {
            const resumed = await tryResumeSignup(page, state);
            if (resumed) {
                state.stage = "console";
                saveState(item.id, state);
                log("signup", "cuenta reanudada desde el estado guardado");
            } else if (ACCOUNT_EXISTS_STAGES.includes(String(state.stage || ""))) {
                // La cuenta ya existía y no se pudo reanudar. No se envía un
                // alta nueva: el bucket puede estar creado y su nombre es
                // global. El Worker trata este marker como bloqueante y avanza
                // el índice sin reutilizar el bucket.
                throw new StageError(
                    "bucket",
                    `${BUCKET_ORPHANED_ERROR}: ${item.bucket}; la cuenta original no se pudo reanudar`
                );
            } else {
                await paceSignup();
                page = await restartSignup(page, item.id, state, rotateExit, base, token);
            }
        }
        // La verificación puede repetirse: un dominio bloqueado por Auth0 se
        // descubre recién en el login, con la cuenta ya verificada. La función
        // usa el buzón vigente y deja la página en /u/login o /to_<org>.
        const completeVerification = async () => {
            if (ORG_PER_ITEM || state.stage !== "verify") return;
            if (!await mailboxAlive(state.mailboxToken, state.mailboxProvider, page)) {
                await rotateMailbox(item.id, state, "buzón expirado antes de verificar", page, state.mailboxProvider, knownMailboxes);
                page = await submitWithRateLimitRecovery(page, item.id, state, rotateExit, base, token);
                state.stage = "verify";
                saveState(item.id, state);
                log("signup", "alta reenviada con buzón nuevo");
            }
            const recoverMailbox = async (error, phase) => {
                assertClaimActive(state);
                const kind = verifyFailureKind(error);
                if (!kind) throw error;
                // La causa real se perdía: el log sólo nombraba `missing` y el
                // ítem rotaba buzón sin saber si el correo no llegó o el IMAP
                // murió. safeText redacta correo, URL y ticket.
                log("verify", `${phase} sin enlace (${kind}): ${safeText(error?.message || error)}`);
                if (kind === "timeout" || kind === "missing") {
                    try {
                        const domain = recordDomainOutcome(state.email, "rejected", {
                            bucket: state.bucket,
                            reason: `verificación; ${kind}`
                        });
                        if (domain) log("mailbox", `dominio ${domain} anotado como rechazado · verificación ${kind}`);
                    } catch (ledgerError) {
                        log("mailbox", `no se pudo anotar dominio rechazado: ${safeText(ledgerError?.message || ledgerError)}`);
                    }
                }
                await rotateMailbox(item.id, state, `${phase}; ${kind}`, page, state.mailboxProvider, knownMailboxes);
                page = await submitWithRateLimitRecovery(page, item.id, state, rotateExit, base, token);
                state.stage = "verify";
                saveState(item.id, state);
                log("signup", kind === "expired"
                    ? "alta reenviada con buzón nuevo tras expiración"
                    : kind === "missing"
                        ? "alta reenviada con buzón nuevo sin correo de verificación"
                        : kind === "timeout"
                            ? `alta reenviada con buzón ${state.mailboxProvider} tras agotar ventana de verificación`
                            : `alta reenviada con buzón ${state.mailboxProvider} tras fallo del proveedor`);
            };
            // La primicia del correo se fuerza una vez por dirección; el rebind
            // de recoverMailbox emite una dirección nueva y vuelve a pasar por aquí.
            const awaitVerification = async () => {
                if (API_SIGNUP) await primeVerificationEmail(page, item.id, state);
                return waitVerificationLink(
                    state.mailboxToken,
                    VERIFY_TIMEOUT_MS,
                    page,
                    state.mailboxProvider,
                    state.email
                );
            };
            let verificationUrl;
            try {
                verificationUrl = await awaitVerification();
            } catch (error) {
                await recoverMailbox(error, "verificación inicial");
                try {
                    verificationUrl = await awaitVerification();
                } catch (secondError) {
                    await recoverMailbox(secondError, "reintento de verificación");
                    verificationUrl = await awaitVerification();
                }
            }
            await verifyEmail(page, verificationUrl);
            recordUsableEmailDomain(state, "verificación completada");
            log("verify", "enlace de verificación abierto; sesión pendiente");
        };

        if (state.stage === "verify") await completeVerification();

        let org = null;
        let loginDenials = 0;
        for (;;) {
            if (BUCKET_BACKEND === "cli") {
                // La aprobación pertenece al application OAuth de la CLI, no al de
                // la consola: se abre con sesión limpia para que /device/confirmation
                // derive al /u/login correcto y no reutilice un cookie ajeno.
                if (ORG_PER_ITEM) {
                    await cliOrgForItem(item, state, proxy);
                    log("org", "organización del item lista; bucket y key por CLI");
                } else {
                    await cliDeviceLogin(item.id, state, proxy);
                    log("verify", "correo verificado, sesión iniciada y OAuth de CLI iniciada");
                }
                break;
            }
            try {
                org = await loginConsole(page, state.email, state.password, item);
                log("verify", "correo verificado y sesión iniciada");
                break;
            } catch (error) {
                if (!error?.loginDenied) throw error;
                loginDenials += 1;
                if (loginDenials > LOGIN_DOMAIN_ROTATIONS) throw error;
                try {
                    const domain = recordDomainOutcome(state.email, "rejected", {
                        bucket: state.bucket,
                        reason: "login; access_denied Invalid Request"
                    });
                    if (domain) log("mailbox", `dominio ${domain} anotado como rechazado · login denegado`);
                } catch (ledgerError) {
                    log("mailbox", `no se pudo anotar dominio rechazado: ${safeText(ledgerError?.message || ledgerError)}`);
                }
                log("login", `dominio bloqueado en login; buzón y alta nuevos (${loginDenials}/${LOGIN_DOMAIN_ROTATIONS})`);
                await rotateMailbox(item.id, state, "login denegado por dominio", page, state.mailboxProvider, knownMailboxes);
                // La denegación llega con la IP de la salida ya marcada por
                // Auth0: emitir el alta nueva sobre la misma salida repite el
                // rechazo y quema el buzón (corrida bucket-90). Rotar primero.
                page = await rotateExit("login denegado por dominio; salida marcada por Auth0");
                page = await submitWithRateLimitRecovery(page, item.id, state, rotateExit, base, token);
                state.stage = "verify";
                saveState(item.id, state);
                await completeVerification();
            }
        }
        state.stage = "console";
        saveState(item.id, state);
        const existingAccounts = await workerRequest(base, "/api/admin/storage-accounts", { token });
        const alreadyProvisioned = (existingAccounts.accounts || []).find((account) => String(account.bucket || "") === String(item.bucket || ""));
        if (alreadyProvisioned) {
            throw new StageError("bucket", `nombre de bucket globalmente ocupado: ${item.bucket}`);
        }
        if (BUCKET_BACKEND === "cli") {
            await cliProvisionBucket(item.id, item.bucket, item.poolIndex, state);
        } else {
            await ensurePrivateBucket(page, org, item.bucket);
            await verifyPrivateBucket(item.bucket);
            await ensureAccessKey(page, org, item.bucket, item.poolIndex, item.id, state);
        }
        const completeBody = {
            email: ORG_PER_ITEM ? orgAccountEmail(item.poolIndex) : state.email,
            password: state.password,
            accessKeyId: state.accessKeyId,
            secretAccessKey: state.secretAccessKey
        };
        if (opts.leaseToken) completeBody.leaseToken = opts.leaseToken;
        if (opts.claim) opts.claim.beginComplete();
        let completedFromConflict = false;
        try {
            await workerRequest(base, `/api/admin/provision/items/${item.id}/complete`, {
                method: "POST",
                token,
                body: completeBody
            });
        } catch (error) {
            if (error?.status === 409 && await provisionItemCompleted(base, token, item.id)) {
                // Worker ya cerró el item con otra petición válida; el bucket
                // existe y no se debe reportar un /fail por el 409.
                completedFromConflict = true;
            } else {
                if (opts.claim) opts.claim.completeFailed();
                throw error;
            }
        }
        if (opts.claim) opts.claim.completeDone();
        try {
            const domain = recordDomainOutcome(state.email, "accepted", {
                bucket: item.bucket,
                reason: completedFromConflict ? "bucket registrado (409)" : "bucket registrado"
            });
            if (domain) log("mailbox", `dominio ${domain} anotado como aceptado · ${item.bucket}`);
        } catch (ledgerError) {
            log("mailbox", `no se pudo anotar dominio aceptado: ${safeText(ledgerError?.message || ledgerError)}`);
        }
        redactState(item.id);
        log("complete", completedFromConflict
            ? `bucket ${item.bucket} ya registrado; 409 tratado como éxito`
            : `bucket ${item.bucket} registrado en el pool`);
        // El Worker encoló el siguiente item dentro de /complete. Pedirlo aquí
        // solapa el arranque del navegador con el cierre de esta tarea.
        const nextPath = opts.agentId
            ? `/api/admin/provision/next?agentId=${encodeURIComponent(opts.agentId)}`
            : "/api/admin/provision/next";
        const nextData = await workerRequest(base, nextPath, { token });
        const warm = nextData.item ? prewarmContext(nextData.item.id) : null;
        return {
            ok: true,
            cancelled: nextData.job?.cancelRequested === true,
            nextData,
            warm
        };
    } catch (error) {
        const guard = opts.claim || null;
        if (guard?.aborted || guard?.terminal) {
            return { ok: false, cancelled: true, claimFinished: true };
        }
        if (proxyUnusableError(error)) markDeadExit(item.id, state);
        if (state.stage && state.stage !== "completed" && state.itemId) {
            saveState(item.id, state);
        }
        if (cancelRequested(error)) return { ok: false, cancelled: true };
        const restart = verificationTimeout(error);
        const stopRun = proxyPoolExhausted(error) && !guard?.terminal;
        let reported = null;
        if (guard) {
            reported = await guardedReportFailure(guard, base, token, item.id, error, { leaseToken: opts.leaseToken });
        } else {
            reported = await reportFailure(base, token, item.id, error, { leaseToken: opts.leaseToken });
        }
        return {
            ok: false,
            cancelled: false,
            restart,
            stopRun: stopRun || reported?.stopped === true
        };
    } finally {
        await closeContext(context);
    }
}

function idleDelayMs(data, streak, pollMs) {
    const due = Date.parse(data.item?.nextRunAt || data.job?.nextRunAt || "");
    if (Number.isFinite(due) && due > Date.now()) {
        return Math.min(Math.max(due - Date.now() + 250, pollMs), 60_000);
    }
    // El Worker decide el backoff del reintento; aquí sólo se espacia el sondeo.
    return Math.min(pollMs * 2 ** Math.min(streak - 1, 6), 60_000);
}

async function withItemTimeout(promise, ms, label, claim = null) {
    let timer = null;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    const error = new StageError("browser", `${label} sin progreso tras ${Math.round(ms / 1000)}s`);
                    error.itemTimeout = true;
                    reject(error);
                }, ms);
            })
        ]);
    } catch (error) {
        if (!error?.itemTimeout || !claim) throw error;
        // Si ya estaba en /complete o /fail, esperar un margen corto evita un
        // segundo reporte cuando el desenlace legítimo todavía está en vuelo.
        if (claim.finishing || claim.reportPromise) {
            let graceTimer = null;
            try {
                const settled = await Promise.race([
                    promise.then((value) => ({ value }), (failure) => ({ failure })),
                    new Promise((resolve) => {
                        graceTimer = setTimeout(() => resolve(null), CLAIM_TERMINAL_GRACE_MS);
                    })
                ]);
                if (settled?.value) return settled.value;
                if (settled?.failure) throw settled.failure;
            } finally {
                if (graceTimer) clearTimeout(graceTimer);
            }
        }
        claim.aborted = true;
        throw error;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// Antes de reclamar el primer item: comprueba las salidas locales y completa
// con nuevas si quedan pocas. Un fallo del buscador no detiene el arranque; el
// agente sigue con lo que haya en el archivo.
async function replenishPoolOnStart() {
    try {
        const { replenishProxyPool } = require("./provision/proxy-harvest.cjs");
        log("proxy", `buscador de salidas: mínimo ${HARVEST_MIN}, tope ${HARVEST_LIMIT}`);
        const result = await replenishProxyPool({
            file: PROXY_LIST_PATH,
            limit: HARVEST_LIMIT,
            min: HARVEST_MIN,
            log
        });
        if (result.pool.length === 0) {
            log("proxy", "el buscador no encontró salidas vivas");
            return;
        }
        reloadProxyPool(result.pool);
        log("proxy", `pool listo: ${result.pool.length} salida(s) — ` +
            `${result.aliveExisting}/${result.existing} locales vivas, ${result.harvested} nuevas`);
    } catch (error) {
        log("proxy", `buscador de salidas: ${safeText(error?.message || error)}`);
    }
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    if (REQUIRE_PROXY && HARVEST_ON_START && !String(process.env.PROVISION_PROXIES || "").trim()) {
        await replenishPoolOnStart();
    }
    if (PROXY_LIST.length === 0 && REQUIRE_PROXY) {
        log("proxy", "sin salidas; agente en espera, no reclama items ni expone la IP del host");
        for (;;) await sleep(60000);
    }
    activeProxyEntry = PROXY_LIST[0] || null;
    const base = workerBaseUrl();
    const token = await workerLogin(base);
    log("worker", "sesión de Founder lista");
    backfillDomainLedger();
    const agentId = String(process.env.PROVISION_AGENT_ID || `legacy-${crypto.randomUUID()}`).slice(0, 120);
    const leaseHeartbeatMs = Math.max(15000, Math.min(300000, Number(process.env.PROVISION_LEASE_HEARTBEAT_MS) || 45000));
    log("agent", `agentId=${agentId} heartbeatMs=${leaseHeartbeatMs}`);
    log("signup", API_SIGNUP
        ? `vía api (auth0 dbconnections) · buzón ${MAILBOX_PROVIDERS.join(",")}`
        : `vía navegador (Turnstile) · buzón ${MAILBOX_PROVIDERS.join(",")}`);
    if (SIGNUP_MODE_RESOLVED.error) {
        log("signup", `modo de alta: ${SIGNUP_MODE_RESOLVED.error} en ${SIGNUP_MODE_PATH}`);
    }

    let created = 0;
    let processed = 0;
    let pendingNext = null;
    let pendingWarm = null;
    let idleStreak = 0;
    let workerTransientStreak = 0;
    try {
        while (created < options.maxItems) {
            let data;
            try {
                data = pendingNext || await workerRequest(base, `/api/admin/provision/next?agentId=${encodeURIComponent(agentId)}`, { token });
                workerTransientStreak = 0;
            } catch (error) {
                if (!isTransientWorkerError(error)) throw error;
                workerTransientStreak += 1;
                const delayMs = Math.min(1000 * 2 ** Math.min(workerTransientStreak - 1, 6), 60000);
                log("worker", `next transitorio; reintentando en ${Math.round(delayMs / 1000)}s`);
                await sleep(delayMs);
                continue;
            }
            pendingNext = null;
            if (data.job?.cancelRequested) {
                log("cancel", "corrida cancelada desde el dashboard");
                break;
            }
            if (!data.item) {
                if (!data.job) {
                    log("idle", "corrida finalizada; sin cuenta activa");
                    break;
                }
                idleStreak += 1;
                log("idle", `esperando reintento · creadas ${created}/${options.maxItems}`);
                if (!options.loop) break;
                await sleep(idleDelayMs(data, idleStreak, options.pollMs));
                continue;
            }
            idleStreak = 0;
            processed += 1;
            const leaseToken = data.item.leaseToken || data.item.lease_token || null;
            log("claim", `bucket ${data.item.bucket} idx=${Number(data.item.poolIndex)} intento=${Number(data.item.attempts)} lease=${leaseToken ? "1" : "0"}`);
            const warmed = pendingWarm;
            pendingWarm = null;
            const claim = createClaimGuard();
            let heartbeatTimer = null;
            let heartbeatChain = Promise.resolve();
            let leaseLost = false;
            const clearHeartbeatTimer = () => {
                if (heartbeatTimer) {
                    clearInterval(heartbeatTimer);
                    heartbeatTimer = null;
                }
            };
            const heartbeatOnce = async () => {
                heartbeatChain = heartbeatChain.then(async () => {
                    if (leaseLost || claim.terminal) return;
                    try {
                        await workerRequest(base, "/api/admin/provision/heartbeat", {
                            method: "POST",
                            token,
                            body: { itemId: data.item.id, leaseToken }
                        });
                    } catch (hbErr) {
                        if (leaseLost || claim.terminal) return;
                        if (hbErr?.status === 409 || /lease/i.test(String(hbErr?.data?.error || hbErr?.message || ""))) {
                            // Un /complete en vuelo ya consumi� el lease: el 409 del
                            // heartbeat es la carrera normal, no una p�rdida real.
                            if (claim.finishing) return;
                            leaseLost = true;
                            claim.aborted = true;
                            clearHeartbeatTimer();
                            log("lease", "lease perdido durante ejecucion; se abandona el item");
                        } else {
                            log("lease", `heartbeat fallo: ${safeText(hbErr?.message || hbErr)}`);
                        }
                    }
                }).catch(() => {});
                return heartbeatChain;
            };
            const stopHeartbeat = async () => {
                clearHeartbeatTimer();
                await heartbeatChain;
            };
            if (leaseToken) {
                heartbeatTimer = setInterval(heartbeatOnce, leaseHeartbeatMs);
                if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();
            }
            let result;
            try {
                result = await withItemTimeout(
                    processItem(base, token, data.item, warmed, { leaseToken, agentId, claim }),
                    ITEM_TIMEOUT_MS,
                    `item ${data.item.bucket}`,
                    claim
                );
            } catch (error) {
                await stopHeartbeat();
                if (error?.itemTimeout) {
                    claim.aborted = true;
                    log("stall", `item ${data.item.bucket} sin progreso tras ${ITEM_TIMEOUT_SECONDS}s; se reporta y se cierra contexto`);
                    await closeAllContexts().catch(() => {});
                    pendingWarm = null;
                    pendingNext = null;
                    if (!leaseLost && !claim.terminal) {
                        await guardedReportFailure(claim, base, token, data.item.id, error, { leaseToken });
                    }
                    result = { ok: false, cancelled: false, restart: false, aborted: true };
                } else {
                    throw error;
                }
            }
            await stopHeartbeat();
            if (leaseLost && !result?.ok) {
                log("lease", "item abandonado por lease perdido; el worker lo reclamara");
                await closeAllContexts().catch(() => {});
                pendingWarm = null;
                pendingNext = null;
                continue;
            }
            // Un 409 de heartbeat que lleg� tarde no invalida un /complete ya
            // confirmado: el item existe y la corrida debe seguir con el next.
            if (result?.ok) {
                leaseLost = false;
                claim.aborted = false;
            }
            if (claim.aborted) continue;
            if (result.stopRun) {
                // Sin salidas sanas no hay revive que valga: se cierra la
                // corrida en el Worker y el agente sale del loop.
                log("stop", "el pool de proxies quedó sin salidas; se detiene la corrida completa");
                await stopProvisionRun(base, token);
                break;
            }
            if (result.restart) {
                log("restart", `verificación superó ${VERIFY_TIMEOUT_SECONDS}s; intento reportado; watchdog reiniciará el agente`);
                break;
            }
            if (result.ok) created += 1;
            if (result.cancelled) {
                log("cancel", "tarea cancelada; se detiene el agente");
                break;
            }
            if (result.nextData) pendingNext = result.nextData;
            if (result.warm) pendingWarm = result.warm;
            if (!options.loop || created >= options.maxItems) break;
            // Sin sleep: /complete ya trajo la tarea siguiente.
        }
    } finally {
        await closeAllContexts();
    }
    log("done", `tareas atendidas ${processed} · cuentas creadas ${created}`);
}

const exportedForV2 = {
    PROVISION_AGENT_VERSION: "v1",
    parseArgs,
    workerBaseUrl,
    workerLogin,
    workerRequest,
    loadState,
    saveState,
    redactState,
    stateFile,
    profileDir,
    newPassword,
    processItem,
    PAGE_CURRENT_VIEW_LOGIN,
    PAGE_CURRENT_VIEW_EMAIL_PROVIDER,
    PAGE_CURRENT_VIEW_SIGNUP,
    detectPageCurrentView,
    nextPageCurrentView,
    pageViewError,
    shouldResetPageCurrentView,
    signupPlan,
    planSummary,
    providerSelectors,
    submitSelectors,
    reportFailure,
    stopProvisionRun,
    proxyPoolExhausted,
    guardedReportFailure,
    createClaimGuard,
    bindClaimState,
    reserveSignupAttempt,
    assertClaimActive,
    provisionItemCompleted,
    nextProxyRotation,
    markDeadExit,
    markRateLimitedExit,
    noteSignupRateLimit,
    rateLimitDeadlineFromHeaders,
    messageWithRateLimitDeadline,
    proxyForItem,
    closeAllContexts,
    takeWarmContext,
    prewarmContext,
    withItemTimeout,
    isTransientWorkerError,
    emailDomain,
    selectNoximailDomain,
    loadDomainLedger,
    saveDomainLedger,
    recordDomainOutcome,
    preferredEmailDomains,
    backfillDomainLedger,
    signupDomainRejection,
    StageError,
    safeText,
    BUCKET_RE,
    BUCKET_BACKEND,
    CLI_PROXY_INDEX,
    SIGNUP_ATTEMPTS_PER_CLAIM,
    SIGNUP_MODE,
    API_SIGNUP,
    CLAIM_TERMINAL_GRACE_MS,
    ITEM_TIMEOUT_MS,
    VERIFY_TIMEOUT_MS,
    VERIFY_TIMEOUT_SECONDS,
    PROXY_LIST,
    REQUIRE_PROXY,
    reloadProxyPool,
    currentPoolGeneration: () => poolGeneration,
};

if (require.main === module) {
    if (String(process.env.PROVISION_AGENT_V2 || "0") === "1") {
        import("./provision/cli.mjs")
            .then(({ runCli }) => runCli(process.argv.slice(2), process.env))
            .catch((error) => {
                console.error(`[provision] fatal ${safeText(error?.message || error)}`);
                process.exitCode = 1;
            });
    } else {
        main().catch((error) => {
            console.error(`[provision] fatal ${safeText(error?.message || error)}`);
            process.exitCode = 1;
        });
    }
}

module.exports = exportedForV2;
