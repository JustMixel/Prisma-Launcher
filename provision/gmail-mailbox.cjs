// Buzón Gmail con plus-addressing para el alta por API.
// Una sola cuenta base; cada item recibe base+tigris-<tag>@gmail.com.
// Lee INBOX y la carpeta Junk por IMAP con app password (Gmail exige 2FA).
// El app password vive en el archivo local de secretos o en el entorno; nunca
// se imprime, se guarda en D1 ni viaja al Worker.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");

const DEFAULT_SECRETS_PATH = "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\mail-secrets.json";
// Enlaces de verificación por correo, por proveedor. B2 usa dominios backblaze.com
// con token en path o query; Tigris mantiene su ticket. Se prueban en orden.
const VERIFY_LINK_PATTERNS = [
    /https?:\/\/auth\.storage\.tigrisdata\.io\/u\/email-verification\?ticket=[^"'&\s<>]+/i,
    /https?:\/\/(?:[a-z0-9-]+\.)*backblaze\.com\/[^\s"'<>]*(?:verify|verification|confirm|validate)[^\s"'<>]*/i,
    /https?:\/\/(?:[a-z0-9-]+\.)*backblaze\.com\/[^\s"'<>]*[?&](?:token|ticket|code)=[^"'&\s<>]+/i
];

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function readSecrets(file) {
    try {
        const raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function gmailConfig(env = process.env) {
    const secretsPath = env.PROVISION_GMAIL_SECRETS || env.MAIL_SECRETS_PATH || DEFAULT_SECRETS_PATH;
    const disk = readSecrets(secretsPath);
    const user = String(env.GMAIL_USER || disk.gmailUser || disk.user || "").trim().toLowerCase();
    const pass = String(env.GMAIL_APP_PASSWORD || disk.gmailAppPassword || disk.appPassword || "")
        .replace(/\s+/g, "");
    const port = Number(env.GMAIL_IMAP_PORT || 993) || 993;
    return {
        user,
        pass,
        host: String(env.GMAIL_IMAP_HOST || "imap.gmail.com").trim(),
        port,
        secure: port === 993,
        secretsPath
    };
}

function gmailPlusBase(config = gmailConfig()) {
    const raw = String(process.env.PROVISION_GMAIL_PLUS_BASE || config.user || "").trim().toLowerCase();
    const local = raw.includes("@") ? raw.slice(0, raw.indexOf("@")) : raw;
    const withoutPlus = local.split("+")[0];
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(withoutPlus)) return "";
    return withoutPlus;
}

function createAlias({ base, tag = "" } = {}) {
    const local = String(base || "").trim().toLowerCase().split("@")[0].split("+")[0];
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(local)) {
        throw new Error("gmail: base inválida (PROVISION_GMAIL_PLUS_BASE o GMAIL_USER)");
    }
    const suffix = String(tag || `tigris-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`)
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48);
    if (!suffix) throw new Error("gmail: tag de alias vacío");
    return `${local}+${suffix}@gmail.com`;
}

function assertConfig(config) {
    if (!config?.user || !config?.pass) {
        throw new Error(
            "gmail: faltan credenciales; define GMAIL_USER y GMAIL_APP_PASSWORD " +
            `o crea ${DEFAULT_SECRETS_PATH} con {"gmailUser","gmailAppPassword"}`
        );
    }
    if (!/@gmail\.com$/i.test(config.user)) {
        throw new Error("gmail: GMAIL_USER no es una cuenta @gmail.com");
    }
}

function messageMatchesAddress(message, address) {
    const wanted = String(address || "").trim().toLowerCase();
    if (!wanted || !message) return false;
    const recipients = [
        ...(message.envelope?.to || []),
        ...(message.envelope?.cc || [])
    ].map((entry) => String(entry?.address || "").toLowerCase());
    if (recipients.includes(wanted)) return true;
    const headers = message.headers ? Buffer.from(message.headers).toString("utf8") : "";
    if (headers && headers.toLowerCase().includes(wanted)) return true;
    return false;
}

function linkFromBlob(blob) {
    const text = String(blob || "")
        .replace(/&amp;/gi, "&")
        .replace(/=3D/gi, "=")
        .replace(/=\r?\n/g, "");
    for (const pattern of VERIFY_LINK_PATTERNS) {
        const match = text.match(pattern);
        if (match) return match[0].replace(/[).,;]+$/, "");
    }
    return "";
}

async function extractVerificationLink(source) {
    if (!source) return "";
    const raw = Buffer.from(source).toString("utf8");
    const rawLink = linkFromBlob(raw);
    if (rawLink) return rawLink;
    let parsed;
    try {
        const { simpleParser } = require("mailparser");
        parsed = await simpleParser(source);
    } catch {
        return "";
    }
    return linkFromBlob([
        parsed.subject || "",
        parsed.text || "",
        typeof parsed.html === "string" ? parsed.html : ""
    ].join("\n"));
}

class GmailLinkReader {
    constructor(config = gmailConfig(), { logger = () => {} } = {}) {
        assertConfig(config);
        this.config = config;
        this.logger = logger;
        this.client = null;
        this.folders = null;
        this.seen = new Set();
    }

    async connect() {
        if (this.client) return this.client;
        let imapflow;
        try {
            ({ ImapFlow: imapflow } = require("imapflow"));
        } catch {
            throw new Error("gmail: falta imapflow; ejecuta npm i imapflow mailparser");
        }
        try {
            require.resolve("mailparser");
        } catch {
            throw new Error("gmail: falta mailparser; ejecuta npm i imapflow mailparser");
        }
        const client = new imapflow({
            host: this.config.host,
            port: this.config.port,
            secure: this.config.secure,
            auth: { user: this.config.user, pass: this.config.pass },
            logger: false,
            clientInfo: { name: "prisma-provision", version: "1.0.0" }
        });
        client.on("error", () => {});
        try {
            await client.connect();
            const list = await client.list();
            const spam = list.find((entry) => /\\Junk/i.test(String(entry.specialUse || "")))?.path ||
                list.find((entry) => /(^|\/)Spam$/i.test(String(entry.path || "")))?.path ||
                "[Gmail]/Spam";
            this.folders = ["INBOX", spam];
            this.client = client;
            this.logger(`gmail: conectado; carpetas ${this.folders.join(" + ")}`);
            return client;
        } catch (error) {
            await client.logout().catch(() => {});
            // imapflow resume el rechazo del servidor en `response`, no en
            // `message` ("Command failed"). Sin leerlo, todo fallo de auth se
            // reporta como "no se pudo conectar" y se persigue la causa errónea.
            const message = String(error?.message || error);
            const response = String(
                error?.response || error?.responseText || error?.serverResponse || ""
            ).trim();
            const text = [message, response].filter(Boolean).join(" ");
            if (/AUTHENTICATIONFAILED|invalid credentials|authentication failed|login failed|invalid login/i.test(text)) {
                throw new Error(
                    "gmail: IMAP rechazó las credenciales [AUTHENTICATIONFAILED] — " +
                    "app password incorrecta o revocada, o 2FA no activo en la cuenta"
                );
            }
            if (/IMAP access is disabled|IMAP.*disabled|disabled.*IMAP/i.test(text)) {
                throw new Error(
                    "gmail: IMAP deshabilitado en la cuenta — Gmail > Configuración > " +
                    "Reenvío y correo POP/IMAP > Habilitar IMAP"
                );
            }
            const code = error?.code ? ` (${error.code})` : "";
            const detail = response ? `: ${response.slice(0, 160)}` : "";
            throw new Error(`gmail: no se pudo conectar a ${this.config.host}:${this.config.port}${code}${detail}`);
        }
    }

    async reset() {
        await this.close();
        return this.connect();
    }

    async waitForLink({ address, timeoutMs = 180000, pollMs = 5000, lookbackMs = 1800000 } = {}) {
        if (!address) throw new Error("gmail: falta la dirección del alias");
        let client = await this.connect();
        const started = Date.now();
        const deadline = started + Math.max(5000, timeoutMs);
        // Gmail evalúa SINCE contra la fecha de su zona horaria (PST), no UTC:
        // entre 00:00Z y 08:00Z un SINCE de "hoy" excluye todo el correo del día.
        // El día extra absorbe ese desfase sin depender de la hora del servidor.
        const since = new Date(started - Math.max(60000, lookbackMs) - 24 * 3600 * 1000);
        const progressEvery = Math.max(30000, pollMs * 2);
        let scanned = 0;
        let matchedTotal = 0;
        let errors = 0;
        let lastError = "";
        let lastProgress = started;
        const report = () => {
            if (Date.now() - lastProgress < progressEvery) return;
            lastProgress = Date.now();
            this.logger(`gmail: ${scanned} correos revisados, ${matchedTotal} coincidencias, ${errors} errores` +
                (lastError ? `; ${lastError.slice(0, 120)}` : ""));
        };
        while (Date.now() < deadline) {
            // Un socket que Gmail cerró durante el alta no se recupera con
            // reintentos de comando: se descarta y se abre otro antes de seguir.
            if (client?.usable === false) {
                errors += 1;
                this.logger("gmail: conexión IMAP caída; reconectando");
                client = await this.reset().catch((error) => {
                    errors += 1;
                    lastError = String(error?.message || error);
                    return null;
                });
                if (!client) {
                    await sleep(Math.min(2000, Math.max(0, deadline - Date.now())));
                    report();
                    continue;
                }
            }
            for (const folder of this.folders) {
                let lock;
                try {
                    lock = await client.getMailboxLock(folder);
                } catch (error) {
                    errors += 1;
                    lastError = String(error?.message || error);
                    continue;
                }
                try {
                    const uids = await client.search({ since }, { uid: true });
                    if (!uids.length) continue;
                    const matched = [];
                    // Gmail no rellena delivered-to para sus propios alias: la
                    // dirección destino vive en To:. Se piden ambos y la cabecera
                    // completa se compara como último recurso.
                    for await (const message of client.fetch(
                        uids,
                        { envelope: true, headers: ["to", "cc", "delivered-to", "x-original-to"] },
                        { uid: true }
                    )) {
                        scanned += 1;
                        const key = `${folder}:${message.uid}`;
                        if (this.seen.has(key)) continue;
                        if (!messageMatchesAddress(message, address)) continue;
                        matchedTotal += 1;
                        matched.push({ key, uid: message.uid });
                    }
                    for (const entry of matched.reverse()) {
                        const full = await client.fetchOne(entry.uid, { source: true }, { uid: true });
                        // Sólo se marca visto tras una lectura completa: un fetch
                        // fallido debe reintentar el mismo UID en el siguiente
                        // sondeo, no perder el correo de verificación.
                        if (!full?.source) continue;
                        this.seen.add(entry.key);
                        const link = await extractVerificationLink(full.source);
                        if (link) return link;
                    }
                } catch (error) {
                    errors += 1;
                    lastError = String(error?.message || error);
                    client = await this.reset().catch(() => null);
                    if (!client) break;
                } finally {
                    lock.release();
                }
            }
            report();
            await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
        }
        const detail = lastError ? `; último error: ${lastError.slice(0, 120)}` : "";
        throw new Error(`gmail: sin enlace de verificación para el alias en ${Math.round(timeoutMs / 1000)}s (${scanned} correos revisados, ${errors} errores${detail})`);
    }

    async close() {
        if (this.client) {
            await this.client.logout().catch(() => {});
            this.client = null;
        }
    }
}

module.exports = {
    DEFAULT_SECRETS_PATH,
    gmailConfig,
    gmailPlusBase,
    createAlias,
    extractVerificationLink,
    messageMatchesAddress,
    GmailLinkReader
};
