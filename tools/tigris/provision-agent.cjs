// Agente local del pool automático de Tigris.
// El Worker coordina jobs; este proceso hace el alta por navegador, crea el
// bucket privado y la access key, y reporta el resultado por /complete o /fail.
// Los secretos viven en archivos locales y en el Worker; nunca se imprimen.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "../..");
const PLAYWRIGHT_PATH = path.resolve(__dirname, "../yeap/node_modules/playwright-core");
const { chromium } = require(PLAYWRIGHT_PATH);

const SIGNUP_URL = "https://auth.storage.tigrisdata.io/u/signup";
const LOGIN_URL = "https://auth.storage.tigrisdata.io/u/login";
const CONSOLE_URL = "https://console.storage.dev";
const MAILBOX_API = "https://api.tempmail.lol/v2";
const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

const STATE_DIR = process.env.PROVISION_STATE_DIR ||
    "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-agent";
const SECRETS_PATH = process.env.WORKER_SECRETS_PATH ||
    "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\worker-secrets.json";
const EDGE_PATH = process.env.EDGE_PATH ||
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

class StageError extends Error {
    constructor(stage, message) {
        super(`${stage}: ${message}`);
        this.stage = stage;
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

function log(stage, message) {
    console.log(`[provision] ${stage} ${safeText(message)}`);
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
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
    const options = { loop: false, maxItems: 1, pollMs: 30000 };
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

async function workerRequest(base, pathname, { token = "", method = "GET", body = null } = {}) {
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== null) headers["Content-Type"] = "application/json";
    const response = await fetch(`${base}${pathname}`, {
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
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        error.data = data;
        throw error;
    }
    return data;
}

async function workerLogin(base) {
    const founder = readJson(SECRETS_PATH);
    if (!founder.username || !founder.password) {
        throw new StageError("auth", "el archivo local de Founder está incompleto");
    }
    const session = await workerRequest(base, "/api/auth/login", {
        method: "POST",
        body: { username: founder.username, password: founder.password }
    });
    if (!session.token) throw new StageError("auth", "el Worker no devolvió sesión");
    return session.token;
}

function stateFile(itemId) {
    return path.join(STATE_DIR, "items", `${itemId}.json`);
}

function profileDir(itemId) {
    return path.join(STATE_DIR, "profiles", itemId);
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

async function createMailbox() {
    const response = await fetch(`${MAILBOX_API}/inbox/create`, { method: "POST" });
    if (!response.ok) throw new StageError("mailbox", `HTTP ${response.status}`);
    const mailbox = await response.json();
    if (!mailbox.address || !mailbox.token) {
        throw new StageError("mailbox", "respuesta incompleta");
    }
    return { address: mailbox.address, token: mailbox.token };
}

function extractMessages(raw) {
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { return []; }
    if (Array.isArray(parsed)) return parsed;
    return parsed?.emails || parsed?.messages || parsed?.inbox || [];
}

async function waitVerificationLink(token, timeoutMs = 180000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const response = await fetch(`${MAILBOX_API}/inbox?token=${encodeURIComponent(token)}`);
        if (!response.ok) throw new StageError("verify", `buzón HTTP ${response.status}`);
        const raw = await response.text();
        const decoded = raw
            .replace(/\\u003d/gi, "=")
            .replace(/\\u0026/gi, "&")
            .replace(/&amp;/g, "&");
        const blob = JSON.stringify(extractMessages(decoded));
        const pattern = /https?:\/\/auth\.storage\.tigrisdata\.io\/u\/email-verification\?ticket=[^"'\\<> ]+/g;
        const links = [...new Set((blob.match(pattern) || []))];
        if (links.length > 0) return links[0];
        await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    throw new StageError("verify", "no llegó el email de verificación");
}

let activeContext = null;
process.on("SIGINT", () => {
    if (activeContext) activeContext.close().catch(() => {});
    process.exit(130);
});

async function minimizedContext(profileDirPath) {
    const context = await chromium.launchPersistentContext(profileDirPath, {
        executablePath: EDGE_PATH,
        headless: false,
        viewport: { width: 1280, height: 900 },
        locale: "en-US",
        args: [
            "--disable-blink-features=AutomationControlled",
            "--start-minimized",
            "--window-position=-32000,-32000",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-session-crashed-bubble"
        ]
    });
    activeContext = context;
    const page = context.pages()[0] || await context.newPage();
    try {
        const session = await context.newCDPSession(page);
        const { windowId } = await session.send("Browser.getWindowForTarget");
        await session.send("Browser.setWindowBounds", {
            windowId,
            bounds: { windowState: "minimized" }
        });
    } catch {
        // El flag --start-minimized ya mantiene la ventana fuera del foco.
    }
    return { context, page };
}

async function fillNative(page, selector, value) {
    const locator = page.locator(selector).first();
    if (await locator.count() === 0) throw new StageError("form", `sin campo ${selector}`);
    await locator.evaluate((input, next) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, next);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
    }, value);
}

function captchaReady() {
    return (document.querySelector('input[name="captcha"]')?.value || "").length > 20;
}

async function waitForTurnstile(page) {
    try {
        await page.waitForFunction(captchaReady, null, { timeout: 30000 });
        return;
    } catch {
        // Turnstile a veces pide un clic antes de emitir el token.
    }
    for (let attempt = 0; attempt < 12; attempt += 1) {
        try {
            const frame = page.frames().find((item) => /turnstile|challenges\.cloudflare/i.test(item.url()));
            if (frame) {
                await frame.locator('input[type="checkbox"], [role="checkbox"], .cf-turnstile')
                    .first()
                    .click({ force: true, timeout: 2000 });
            }
        } catch {
            // El widget puede no estar listo todavía.
        }
        try {
            await page.waitForFunction(captchaReady, null, { timeout: 8000 });
            return;
        } catch {
            // Siguiente intento.
        }
    }
    throw new StageError("signup", "Turnstile sin token");
}

async function submitSignup(page, email, password) {
    // /u/signup sin el parámetro state de Auth0 devuelve "something went wrong".
    // Entrar por la consola propaga el state y deja el formulario disponible.
    await page.goto(CONSOLE_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForURL(/auth\.storage\.tigrisdata\.io\/u\/login/, { timeout: 30000 });
    await page.waitForTimeout(3000);
    await page.locator('a[href^="/u/signup"]').first().click();
    await page.waitForURL(/\/u\/signup/, { timeout: 30000 });
    await page.waitForSelector("#email", { timeout: 20000 });
    await fillNative(page, "#email", email);
    await fillNative(page, "#password", password);
    await waitForTurnstile(page);
    await page.locator('button[type="submit"][name="action"]').evaluate((button) => button.click());
    await page.waitForURL(/verifyemail|check-your-inbox|auth\.storage\.tigrisdata\.io\/u\/login|console\.storage\.dev/, {
        timeout: 90000
    });
}

async function verifyEmail(page, verificationUrl) {
    await page.goto(verificationUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(8000);
    if (/email-verification/i.test(page.url())) {
        const action = page.getByRole("button", { name: /verify|continue|activate/i }).first();
        if (await action.count()) {
            await action.click();
            await page.waitForTimeout(8000);
        }
    }
    await page.waitForURL(/auth\.storage\.tigrisdata\.io\/u\/login|console\.storage\.dev/, { timeout: 90000 });
}

async function loginConsole(page, email, password) {
    if (!/\/to_[A-Za-z0-9]+/.test(page.url())) {
        await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(5000);
        await fillNative(page, "#email", email);
        await fillNative(page, "#password", password);
        await page.getByRole("button", { name: "Login", exact: true }).click();
        await page.waitForURL(/console\.storage\.dev/, { timeout: 90000 });
    }
    let org = page.url().match(/\/to_([A-Za-z0-9]+)/)?.[1] || null;
    if (!org) {
        await page.goto(CONSOLE_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForURL(/\/to_[A-Za-z0-9]+/, { timeout: 90000 });
        org = page.url().match(/\/to_([A-Za-z0-9]+)/)?.[1] || null;
    }
    if (!org) throw new StageError("login", "sin organización en la consola");
    return org;
}

async function ensurePrivateBucket(page, org, bucket) {
    await page.goto(`${CONSOLE_URL}/to_${org}/buckets`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(6000);
    const current = await page.evaluate(() => document.body.innerText || "");
    if (current.includes(bucket)) {
        log("bucket", "bucket ya presente en la consola");
        return;
    }
    await page.getByRole("button", { name: "Create bucket" }).first().click();
    await page.waitForTimeout(3000);
    await fillNative(page, "#create-bucket-name", bucket);
    const switchedOff = await page.evaluate(() => {
        for (const node of document.querySelectorAll('[role="switch"]')) {
            const text = (node.parentElement?.parentElement?.innerText || "").replace(/\s+/g, " ");
            if (/public/i.test(text) && node.getAttribute("aria-checked") === "true") {
                node.click();
                return true;
            }
        }
        return false;
    });
    if (!switchedOff) {
        await page.evaluate(() => {
            const target = [...document.querySelectorAll("label, button")]
                .find((node) => /^private$/i.test((node.innerText || "").trim()));
            if (target) target.click();
        });
    }
    await page.waitForTimeout(600);
    await page.getByRole("button", { name: "Create bucket" }).last().click();
    await page.waitForTimeout(10000);
    const after = await page.evaluate(() => document.body.innerText || "");
    if (!after.includes(bucket)) throw new StageError("bucket", "bucket no confirmado en la consola");
}

function captureKeys(blob) {
    const accessKeyId = blob.match(/tid_[A-Za-z0-9_-]{20,}/)?.[0] || null;
    const secretAccessKey = blob.match(/tsec_[A-Za-z0-9_+\/=:-]{20,}/)?.[0] || null;
    if (!accessKeyId || !secretAccessKey) {
        throw new StageError("keys", "par de access key incompleto");
    }
    return { accessKeyId, secretAccessKey };
}

async function grantReadWrite(page, keyName, bucket) {
    await page.locator(`a[data-test-id="accesskey-name-link"]:has-text("${keyName}")`).first().click();
    await page.waitForTimeout(6000);
    await page.getByText("Bucket roles", { exact: true }).first().click();
    await page.waitForTimeout(5000);
    const candidates = await page.evaluate(() => [...document.querySelectorAll("select")]
        .map((select, index) => ({
            index,
            hasReadWrite: [...select.options].some((option) => option.value === "ReadWrite"),
            bucket: [...select.options].map((option) => option.text).join(" ").includes("bucket")
        }))
        .filter((entry) => entry.hasReadWrite));
    if (candidates.length === 0) throw new StageError("role", "sin selector de permiso por bucket");
    const chosen = candidates[candidates.length - 1];
    await page.locator("select").nth(chosen.index).selectOption("ReadWrite");
    const update = page.getByRole("button", { name: "Update", exact: true }).first();
    if (await update.isDisabled()) throw new StageError("role", "Update sigue deshabilitado");
    await update.click();
    await page.waitForTimeout(8000);
    const confirmed = await page.evaluate(() => [...document.querySelectorAll("select")]
        .some((select) => [...select.options].some((option) => option.value === "ReadWrite") &&
            select.value === "ReadWrite"));
    if (!confirmed) throw new StageError("role", `ReadWrite no confirmado para ${bucket}`);
}

async function createAccessKey(page, org, bucket, poolIndex) {
    const keyName = `prisma-launcher-${Number(poolIndex)}-${Date.now().toString(36)}`;
    await page.goto(`${CONSOLE_URL}/to_${org}/accesskeys`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.getByRole("button", { name: /Create new access key/i }).first().click();
    await page.waitForTimeout(3000);
    await fillNative(page, "#create-access-key-name", keyName);
    await page.getByRole("button", { name: "Create key", exact: true }).click();
    await page.waitForTimeout(10000);
    const captured = await page.evaluate(() => ({
        text: document.body.innerText || "",
        inputs: [...document.querySelectorAll("input, textarea")].map((node) => node.value || ""),
        codes: [...document.querySelectorAll("code, pre")].map((node) => node.textContent || ""),
        attributes: [...document.querySelectorAll("*")]
            .flatMap((node) => [...node.attributes].map((attribute) => attribute.value))
    }));
    const keys = captureKeys([captured.text, ...captured.inputs, ...captured.codes, ...captured.attributes].join("\n"));
    await grantReadWrite(page, keyName, bucket);
    return { keyName, ...keys };
}

function cancelRequested(error) {
    return /cancel|fue cancelada/i.test(safeText(error?.data?.message || error?.message || ""));
}

async function reportFailure(base, token, itemId, error) {
    const message = safeText(error?.message || "error interno");
    try {
        await workerRequest(base, `/api/admin/provision/items/${itemId}/fail`, {
            method: "POST",
            token,
            body: { error: message }
        });
        log("fail", message);
    } catch (reportError) {
        log("fail", `no se pudo reportar: ${safeText(reportError.message)}`);
    }
}

async function processItem(base, token, item) {
    let context = null;
    let state = loadState(item.id);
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
        if (!state.email || !state.password) {
            const mailbox = await createMailbox();
            state.email = mailbox.address;
            state.password = newPassword();
            state.mailboxToken = mailbox.token;
            state.stage = "signup";
            saveState(item.id, state);
            log("mailbox", "buzón preparado");
        }

        const opened = await minimizedContext(profileDir(item.id));
        context = opened.context;
        const page = opened.page;
        if (state.stage === "new" || state.stage === "signup") {
            await submitSignup(page, state.email, state.password);
            state.stage = "verify";
            saveState(item.id, state);
            log("signup", "alta enviada");
        }
        if (state.stage === "verify") {
            const verificationUrl = await waitVerificationLink(state.mailboxToken);
            await verifyEmail(page, verificationUrl);
            state.stage = "console";
            saveState(item.id, state);
            log("verify", "correo verificado");
        }
        const org = await loginConsole(page, state.email, state.password);
        await ensurePrivateBucket(page, org, item.bucket);
        if (!state.accessKeyId || !state.secretAccessKey) {
            const keys = await createAccessKey(page, org, item.bucket, item.poolIndex);
            state.keyName = keys.keyName;
            state.accessKeyId = keys.accessKeyId;
            state.secretAccessKey = keys.secretAccessKey;
            state.stage = "keys";
            saveState(item.id, state);
            log("keys", "par capturado y rol ReadWrite aplicado");
        } else {
            await grantReadWrite(page, state.keyName || `prisma-launcher-${item.poolIndex}`, item.bucket);
        }
        await workerRequest(base, `/api/admin/provision/items/${item.id}/complete`, {
            method: "POST",
            token,
            body: {
                email: state.email,
                password: state.password,
                accessKeyId: state.accessKeyId,
                secretAccessKey: state.secretAccessKey
            }
        });
        redactState(item.id);
        log("complete", `bucket ${item.bucket} registrado en el pool`);
        return { ok: true, cancelled: false };
    } catch (error) {
        if (state.stage && state.stage !== "completed" && state.itemId) {
            saveState(item.id, state);
        }
        await reportFailure(base, token, item.id, error);
        return { ok: false, cancelled: cancelRequested(error) };
    } finally {
        activeContext = null;
        if (context) await context.close().catch(() => {});
    }
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const base = workerBaseUrl();
    const token = await workerLogin(base);
    log("worker", "sesión de Founder lista");

    let processed = 0;
    while (processed < options.maxItems) {
        const data = await workerRequest(base, "/api/admin/provision/next", { token });
        if (data.job?.cancelRequested) {
            log("cancel", "corrida cancelada desde el dashboard");
            break;
        }
        if (!data.item) {
            log("idle", "sin tareas pendientes");
            if (!options.loop) break;
            await new Promise((resolve) => setTimeout(resolve, options.pollMs));
            continue;
        }
        log("claim", `bucket ${data.item.bucket} · índice ${Number(data.item.poolIndex)}`);
        const result = await processItem(base, token, data.item);
        processed += 1;
        if (result.cancelled) {
            log("cancel", "tarea cancelada; se detiene el agente");
            break;
        }
        if (options.loop && processed < options.maxItems) {
            await new Promise((resolve) => setTimeout(resolve, options.pollMs));
        }
    }
}

main().catch((error) => {
    console.error(`[provision] fatal ${safeText(error?.message || error)}`);
    process.exitCode = 1;
});
