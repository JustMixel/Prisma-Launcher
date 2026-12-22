// Agente de aprovisionamiento Tigris guiado por configuración.
// Flujo probado por cuenta: buzón temp.tf → alta Auth0 (Turnstile con ventana)
// → verificación por correo → bucket → access key → IAM policy vinculada →
// verificación S3 real → guardado legible → alta en el pool del Worker.
//
// Uso: node agent.mjs [--accounts=N] [--no-worker]
// Config: config.json (o config.example.json si todavía no existe).
import { chromium } from "playwright-core";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { loadAccounts, markAccount, saveAccount } from "./credentialsStore.mjs";
import { loginToConsole } from "./session.mjs";
import { createAliasMailbox, loadImapConfig, waitForLinkInImap } from "./imapMailbox.mjs";
import { loadProxies, proxyFor, proxySettings } from "./proxyPool.mjs";
import { harvestProxies, writeProxyFile } from "./proxyHarvest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(new URL("../../package.json", import.meta.url));
const { S3Client, PutObjectCommand, HeadObjectCommand, DeleteObjectCommand, CreateBucketCommand } = require("@aws-sdk/client-s3");
const localRequire = createRequire(import.meta.url);
const { IAMClient, CreatePolicyCommand, AttachUserPolicyCommand, CreateAccessKeyCommand } = localRequire("@aws-sdk/client-iam");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const MAIL_API = "https://temp.tf/api";
const CONSOLE = "https://console.storage.dev";

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
    const [key, value] = arg.replace(/^--/, "").split("=");
    return [key, value ?? "true"];
}));

const configPath = join(here, existsSync(join(here, "config.json")) ? "config.json" : "config.example.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const targetAccounts = Math.max(1, Number(args.accounts || config.targetAccounts || 1));
const workerEnabled = args["no-worker"] !== "true" && Boolean(config.worker?.enabled !== false);

// Proxies: una URL por línea en el archivo configurado (por defecto
// tools/tigris/proxies.txt, gitignoreado). Se rota uno por cuenta.
const proxyFile = config.proxy?.file
    ? String(config.proxy.file).replace(/%([A-Za-z_]+)%/g, (_, name) => process.env[name] || "")
    : join(here, "proxies.txt");
let proxies = loadProxies(proxyFile);
if (proxies.length === 0 && config.proxy?.autoHarvest !== false) {
    console.log("[agent] sin proxies cargados: recolectando y validando automáticamente…");
    const found = await harvestProxies({ require, limit: Number(config.proxy?.harvestLimit || 10) });
    if (found.length) {
        writeProxyFile(proxyFile, found.map((entry) => entry.proxy));
        proxies = loadProxies(proxyFile);
    }
}
if (proxies.length) {
    console.log(`[agent] proxies disponibles: ${proxies.length}`);
}

// Dispatcher HTTP y agente AWS para que todo salga por el proxy de la cuenta.
let activeProxyUrl = null;
let activeDispatcher = null;
function useProxyForHttp(proxyUrl) {
    if (activeDispatcher?.close) {
        activeDispatcher.close().catch(() => {});
    }
    activeProxyUrl = proxyUrl || null;
    activeDispatcher = null;
    if (!proxyUrl) {
        return;
    }
    try {
        const { ProxyAgent } = require("undici");
        activeDispatcher = new ProxyAgent(proxyUrl);
    } catch {
        activeDispatcher = null;
    }
}

function proxyFetch(url, options = {}) {
    return fetch(url, activeDispatcher ? { ...options, dispatcher: activeDispatcher } : options);
}

function awsRequestHandler() {
    if (!activeProxyUrl) {
        return undefined;
    }
    try {
        const { NodeHttpHandler } = localRequire("@smithy/node-http-handler");
        const { HttpsProxyAgent } = localRequire("https-proxy-agent");
        const agent = new HttpsProxyAgent(activeProxyUrl);
        return new NodeHttpHandler({ httpAgent: agent, httpsAgent: agent });
    } catch {
        return undefined;
    }
}

const log = (line) => console.log(`[agent] ${line}`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createTempTfMailbox() {
    // hotmail quedó fuera por defecto: la verificación de Auth0 no llega ahí
    // (observado en varias corridas) mientras outlook sí la entrega.
    const providers = (config.tempMail?.providers || ["outlook.com", "gmail.com", "high.edu.pl"]).join(",");
    const response = await proxyFetch(`${MAIL_API}/account?providers=${encodeURIComponent(providers)}&dot=1&plus=1`);
    const data = await response.json().catch(() => ({}));
    return data.email ? { provider: "temp.tf", email: data.email } : null;
}

// mail.tm: API pública con cuenta propia; sirve cuando temp.tf agota su pool.
async function createMailTmMailbox() {
    const domainsResponse = await fetch("https://api.mail.tm/domains?page=1");
    const domains = await domainsResponse.json().catch(() => ({}));
    const domain = (domains["hydra:member"] || [])[0]?.domain;
    if (!domain) return null;
    const address = `prisma${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@${domain}`;
    const password = crypto.randomUUID();
    const created = await fetch("https://api.mail.tm/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, password })
    });
    if (!created.ok) return null;
    const tokenResponse = await fetch("https://api.mail.tm/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, password })
    });
    const auth = await tokenResponse.json().catch(() => ({}));
    return auth.token ? { provider: "mail.tm", email: address, token: auth.token, password } : null;
}

async function newMailbox() {
    // Gmail por IMAP manda si está configurado: sin pool externo ni IP limits.
    const imapConfig = loadImapConfig();
    if (imapConfig) {
        const mailbox = createAliasMailbox(imapConfig);
        log(`buzón gmail-imap: ${mailbox.email}`);
        return mailbox;
    }
    const order = config.tempMail?.order || ["temp.tf", "guerrillamail"];
    for (const provider of order) {
        const mailbox = provider === "guerrillamail"
            ? await createGuerrillaMailMailbox()
            : await createTempTfMailbox();
        if (mailbox) {
            log(`buzón ${mailbox.provider}: ${mailbox.email}`);
            return mailbox;
        }
        log(`buzón ${provider} sin disponibilidad, siguiente`);
    }
    throw new Error("no hay buzones disponibles en ningún proveedor");
}

// Guerrilla Mail: API pública sin cuenta; sirve como respaldo cuando temp.tf
// agota su pool (Auth0 puede aceptarlo o no según el dominio).
async function createGuerrillaMailMailbox() {
    const response = await proxyFetch("https://api.guerrillamail.com/ajax.php?f=get_email_address&lang=es");
    const data = await response.json().catch(() => ({}));
    if (!data.email_addr || !data.sid_token) return null;
    return { provider: "guerrillamail", email: data.email_addr, token: data.sid_token };
}

// Mensajes (resumidos) del buzón, según su proveedor.
async function fetchMessages(mailbox) {
    if (mailbox.provider === "guerrillamail") {
        const response = await proxyFetch(`https://api.guerrillamail.com/ajax.php?f=get_email_list&offset=0&sid_token=${mailbox.token}`);
        const data = await response.json().catch(() => ({}));
        return (data.list || []).map((message) => ({ ...message, provider: "guerrillamail" }));
    }
    if (mailbox.provider === "mail.tm") {
        const response = await fetch("https://api.mail.tm/messages", { headers: { Authorization: `Bearer ${mailbox.token}` } });
        const data = await response.json().catch(() => ({}));
        return (data["hydra:member"] || []).map((message) => ({ ...message, provider: "mail.tm" }));
    }
    const response = await proxyFetch(`${MAIL_API}/check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: mailbox.email, wait: false })
    });
    if (!response.ok) throw new Error(`buzón: HTTP ${response.status}`);
    const data = await response.json();
    return Array.isArray(data.data) ? data.data : [];
}

// mail.tm no trae el cuerpo en el listado: se lee el detalle de cada mensaje.
async function messageBlob(mailbox, message) {
    if (mailbox.provider === "guerrillamail") {
        const response = await proxyFetch(`https://api.guerrillamail.com/ajax.php?f=fetch_email&sid_token=${mailbox.token}&email_id=${message.mail_id}`);
        const detail = await response.json().catch(() => ({}));
        return String(detail.mail_body || "");
    }
    if (mailbox.provider !== "mail.tm") {
        return JSON.stringify(message);
    }
    const response = await fetch(`https://api.mail.tm/messages/${message.id}`, { headers: { Authorization: `Bearer ${mailbox.token}` } });
    const detail = await response.json().catch(() => ({}));
    return `${detail.text || ""}\n${detail.html || ""}`;
}

async function waitForVerificationLink(page, mailbox, timeoutMs = 300000) {
    // Gmail IMAP: se espera el enlace en el INBOX compartido; si a los 2 min no
    // llegó, se pide un reenvío y se espera el resto.
    if (mailbox.provider === "gmail-imap") {
        const imapConfig = loadImapConfig();
        if (!imapConfig) {
            throw new Error("falta %APPDATA%\\.prisma\\gmail-imap.json con user y appPassword");
        }
        const pattern = /https:\/\/[^"\s<>]*ticket=[^"\s<>&]+/i;
        let link = await waitForLinkInImap(imapConfig, mailbox, pattern, { timeoutMs: Math.min(timeoutMs, 120000) });
        if (!link) {
            await page.getByRole("button", { name: /resend verification/i }).first().click({ timeout: 5000 }).catch(() => {});
            log(`reenvío del correo de verificación solicitado para ${mailbox.email}`);
            link = await waitForLinkInImap(imapConfig, mailbox, pattern, { timeoutMs: timeoutMs - 120000 });
        }
        if (!link) {
            throw new Error("no llegó el correo de verificación");
        }
        return link;
    }
    const deadline = Date.now() + timeoutMs;
    const started = Date.now();
    let resent = false;
    while (Date.now() < deadline) {
        const messages = await fetchMessages(mailbox).catch(() => []);
        for (const message of messages) {
            const blob = await messageBlob(mailbox, message);
            const match = blob.match(/https:\/\/[^"\\\s<>]*ticket=[^"\\\s<>&]+/i);
            if (match) return match[0].replace(/\\u0026/g, "&").replace(/&amp;/g, "&");
        }
        // Si el correo tarda, se pide un reenvío una vez desde la propia página.
        if (!resent && Date.now() - started > 60000) {
            resent = true;
            await page.getByRole("button", { name: /resend verification/i }).first().click({ timeout: 5000 }).catch(() => {});
            log(`reenvío del correo de verificación solicitado para ${mailbox.email}`);
        }
        await wait(3000);
    }
    throw new Error("no llegó el correo de verificación");
}

async function waitTurnstile(page, timeoutMs = 45000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const token = await page.evaluate(() => document.querySelector('input[name="captcha"], input[name="cf-turnstile-response"]')?.value || "").catch(() => "");
        if (token) return token;
        await page.waitForTimeout(1000);
    }
    return "";
}

async function confirmButton(page, names) {
    for (const name of names) {
        const button = page.getByRole("button", { name }).last();
        if (await button.count().catch(() => 0)) {
            await button.click({ timeout: 10000 });
            return true;
        }
    }
    return false;
}

function s3ClientFor(account) {
    const requestHandler = awsRequestHandler();
    return new S3Client({
        endpoint: "https://t3.storage.dev",
        region: "auto",
        credentials: { accessKeyId: account.accessKeyId, secretAccessKey: account.secretAccessKey },
        ...(requestHandler ? { requestHandler } : {})
    });
}

async function verifyStorage(account) {
    const client = s3ClientFor(account);
    const Key = `prisma-check-${Date.now()}.txt`;
    await client.send(new PutObjectCommand({ Bucket: account.bucket, Key, Body: Buffer.from("prisma tigris check") }));
    await client.send(new HeadObjectCommand({ Bucket: account.bucket, Key }));
    await client.send(new DeleteObjectCommand({ Bucket: account.bucket, Key }));
}

async function registerInWorker(account, cfg) {
    const workerUrl = String(cfg.worker?.baseUrl || "https://prisma-launcher-storage.erickcj2014.workers.dev").replace(/\/+$/, "");
    const expand = (value) => String(value).replace(/%([A-Za-z_]+)%/g, (_, name) => process.env[name] || "");
    const passwordFile = expand(cfg.worker?.founderPasswordFile || "%APPDATA%\\.prisma\\storage-founder.txt");
    const text = readFileSync(passwordFile, "utf8");
    const password = (text.match(/^Clave:\s*(.+)$/m)?.[1] || "").trim();
    if (!password) throw new Error("no encontré la clave del fundador en el archivo configurado");
    const loginResponse = await fetch(`${workerUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: cfg.worker?.founderUsername || "founder", password })
    });
    if (!loginResponse.ok) throw new Error(`login del storage: HTTP ${loginResponse.status}`);
    const { token } = await loginResponse.json();
    const response = await fetch(`${workerUrl}/api/admin/storage-accounts`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
            name: `Tigris · ${account.bucket}`,
            provider: "tigris",
            email: account.email,
            bucket: account.bucket,
            capacityBytes: Number(cfg.bucket?.capacityBytes || 5000000000),
            accessKeyId: account.accessKeyId,
            secretAccessKey: account.secretAccessKey
        })
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`alta en el pool: HTTP ${response.status} ${body.slice(0, 200)}`);
    return JSON.parse(body || "{}");
}

async function provisionAccount(index) {
    // Proxy rotado por cuenta (si hay lista): navegador y buzón salen por él.
    const proxyUrl = proxyFor(proxies, index);
    const proxy = proxySettings(proxyUrl);
    useProxyForHttp(proxyUrl);
    if (proxy) {
        log(`cuenta ${index}: proxy ${proxy.server}`);
    }
    const browser = await chromium.launch({
        executablePath: EDGE,
        headless: false,
        ...(proxy ? { proxy } : {}),
        args: ["--disable-blink-features=AutomationControlled"]
    });
    const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, locale: "es-DO" });
    const page = await context.newPage();
    let account = null;
    let storageReady = false;
    try {
        const mailbox = await newMailbox();
        const email = mailbox.email;
        const password = `Px${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}!9`;
        account = {
            email,
            password,
            mailboxProvider: mailbox.provider,
            mailboxPassword: mailbox.password || null,
            status: "pending-signup",
            createdAt: new Date().toISOString()
        };
        saveAccount(account);
        log(`cuenta ${index}: ${email}`);

        let turnstileToken = "";
        for (let attempt = 1; attempt <= 3 && !turnstileToken; attempt += 1) {
            await page.goto(CONSOLE, { waitUntil: "domcontentloaded", timeout: 60000 });
            await page.waitForTimeout(3500);
            await page.getByRole("link", { name: /sign up/i }).first().click({ timeout: 15000 });
            await page.waitForTimeout(2500);
            await page.getByRole("button", { name: /sign up with email/i }).first().click({ timeout: 15000 });
            await page.waitForTimeout(2000);
            await page.locator("#email").fill(email);
            await page.locator("#password").fill(password);
            turnstileToken = await waitTurnstile(page, 60000);
            if (!turnstileToken) {
                log(`cuenta ${index}: Turnstile sin token (intento ${attempt}/3)`);
            }
        }
        if (!turnstileToken) throw new Error("Turnstile no emitió token tras 3 intentos");
        await page.getByRole("button", { name: /create account/i }).first().click({ timeout: 15000 });
        await page.waitForTimeout(5000);
        const signupText = await page.locator("body").innerText().catch(() => "");
        if (!/verifyemail/i.test(page.url()) && /too many|rate limit|demasiad/i.test(signupText)) {
            const limitError = new Error("rate limit de alta por IP");
            limitError.rateLimited = true;
            throw limitError;
        }
        markAccount(email, { status: "pending-verification" });
        log(`cuenta ${index}: registrada, esperando verificación`);

        const verifyLink = await waitForVerificationLink(page, mailbox);
        await page.goto(verifyLink, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(6000);
        // La raíz sin organización no es sesión: sin /to_<org> hay que entrar
        // por login o /accesskeys rebota al authorize de alta.
        if (!/\/to_[A-Za-z0-9]+/.test(page.url())) {
            await loginToConsole(page, account);
        }
        markAccount(email, { status: "verified" });
        log(`cuenta ${index}: verificada`);
        const org = page.url().match(/\/to_([A-Za-z0-9]+)/)?.[1];
        if (!org) throw new Error(`sin organización tras verificar: ${page.url()}`);
        const base = `/to_${org}`;
        const bucket = `${config.bucket?.prefix || "prisma-mods-"}${Math.floor(Date.now() / 1000)}`;

        // Access key (reintenta la navegación si la consola aún no pintó el botón)
        let createKeyButton = page.getByRole("button", { name: /create new access key/i }).first();
        for (let attempt = 1; attempt <= 3; attempt += 1) {
            await page.goto(`${CONSOLE}${base}/accesskeys`, { waitUntil: "domcontentloaded" });
            await page.waitForTimeout(3000);
            if (/auth\./.test(page.url())) {
                log(`cuenta ${index}: sesión de consola perdida, re-login`);
                await loginToConsole(page, account);
                continue;
            }
            createKeyButton = page.getByRole("button", { name: /create new access key/i }).first();
            if (await createKeyButton.count().catch(() => 0)) {
                break;
            }
            log(`cuenta ${index}: access key aún no visible (intento ${attempt}/3)`);
            if (attempt === 3) {
                const consoleText = await page.locator("body").innerText().catch(() => "");
                log(`cuenta ${index}: estado de /accesskeys: ${consoleText.replace(/\s+/g, " ").slice(0, 300)}`);
            }
        }
        await createKeyButton.waitFor({ timeout: 20000 });
        await createKeyButton.click();
        await page.waitForTimeout(2500);
        await page.locator("input[name='name']").first().fill(`prisma-${bucket}`);
        await confirmButton(page, [/^create key$/i]);
        await page.waitForTimeout(5000);
        const blob = `${await page.locator("body").innerText()}\n${(await page.locator("input").evaluateAll((nodes) => nodes.map((node) => String(node.value || "")))).join("\n")}`;
        const accessKeyId = blob.match(/tid_[A-Za-z0-9_-]+/)?.[0] || "";
        const secretAccessKey = blob.match(/tsec_[A-Za-z0-9_+/=-]+/)?.[0] || "";
        if (!accessKeyId || !secretAccessKey) throw new Error("no se capturó la access key");
        account = markAccount(email, { accessKeyId, secretAccessKey });
        log(`cuenta ${index}: access key ${accessKeyId.slice(0, 12)}…`);

        // Bucket creado por la propia key: así es su dueña y puede cubrirlo con
        // una policy (Tigris rechaza policies sobre buckets ajenos a la key).
        await s3ClientFor(account).send(new CreateBucketCommand({ Bucket: bucket }));
        markAccount(email, { bucket });
        log(`cuenta ${index}: bucket ${bucket}`);

        // IAM: la key del console es la "bootstrap". Crea el bucket, la policy y
        // una segunda key de trabajo, y le adjunta la policy (Tigris sólo deja
        // adjuntar a keys que la propia key creó).
        const policyName = `prisma-${bucket}-${Math.floor(Date.now() / 1000)}`;
        const iamRequestHandler = awsRequestHandler();
        const iamBootstrap = new IAMClient({
            endpoint: "https://iam.storage.dev",
            region: "auto",
            credentials: { accessKeyId, secretAccessKey },
            ...(iamRequestHandler ? { requestHandler: iamRequestHandler } : {})
        });
        const policyDocument = JSON.stringify({
            Version: "2012-10-17",
            Statement: [{
                Effect: "Allow",
                Action: "s3:*",
                Resource: [`arn:aws:s3:::${bucket}`, `arn:aws:s3:::${bucket}/*`]
            }]
        });
        const createdPolicy = await iamBootstrap.send(new CreatePolicyCommand({
            PolicyName: policyName,
            PolicyDocument: policyDocument
        }));
        const policyArn = createdPolicy.Policy?.Arn;
        if (!policyArn) throw new Error("IAM no devolvió el ARN de la policy");
        const workingKey = await iamBootstrap.send(new CreateAccessKeyCommand({}));
        const working = workingKey.AccessKey || {};
        if (!working.AccessKeyId || !working.SecretAccessKey) throw new Error("IAM no devolvió la key de trabajo");
        await iamBootstrap.send(new AttachUserPolicyCommand({ PolicyArn: policyArn, UserName: working.AccessKeyId }));
        account = markAccount(email, {
            accessKeyId: working.AccessKeyId,
            secretAccessKey: working.SecretAccessKey,
            bootstrapAccessKeyId: accessKeyId,
            iamPolicy: policyName,
            iamPolicyArn: policyArn
        });
        log(`cuenta ${index}: policy ${policyName} vinculada a la key de trabajo`);

        // Verificación S3 real
        account = loadAccounts().find((entry) => entry.email === email);
        await verifyStorage(account);
        account = markAccount(email, { status: "ready", storageVerifiedAt: new Date().toISOString(), lastError: null });
        storageReady = true;
        log(`cuenta ${index}: verificación S3 OK`);

        if (workerEnabled) {
            await registerInWorker(account, config);
            markAccount(email, { workerRegisteredAt: new Date().toISOString() });
            log(`cuenta ${index}: registrada en el pool del Worker`);
        }
        return { ok: true, account };
    } catch (error) {
        const rateLimited = error.rateLimited === true;
        if (account) {
            markAccount(account.email, rateLimited
                ? { status: "rate-limited", lastError: error.message }
                : storageReady
                    ? { workerError: error.message, lastError: error.message }
                    : { status: "failed", lastError: error.message });
        }
        log(`cuenta ${index}: ERROR ${error.message}`);
        return { ok: false, error, rateLimited };
    } finally {
        useProxyForHttp(null);
        await browser.close().catch(() => {});
    }
}

const results = [];
for (let index = 1; index <= targetAccounts; index += 1) {
    const result = await provisionAccount(index);
    results.push(result);
    if (result.rateLimited) {
        log("rate limit de IP: se detiene la corrida; reintenta más tarde o configura proxies");
        break;
    }
    if (!result.ok && index < targetAccounts) {
        await wait(15000);
    }
}
const done = results.filter((result) => result.ok).length;
console.log(`\n[agent] resumen: ${done}/${targetAccounts} cuentas aprovisionadas`);
process.exitCode = done === targetAccounts ? 0 : 1;
