// Buzón por IMAP sobre la cuenta de Gmail del usuario: cada alta usa un alias
// `usuario+etiqueta@gmail.com`, todos entregados al mismo INBOX. Sin pool
// externo ni límites por IP. Las credenciales viven FUERA del repo en
// %APPDATA%\.prisma\gmail-imap.json (nunca en el chat ni en git).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ImapFlow } from "imapflow";

export function imapConfigFile(appData = process.env.APPDATA) {
    return join(appData, ".prisma", "gmail-imap.json");
}

export function loadImapConfig(file = imapConfigFile()) {
    if (!existsSync(file)) {
        return null;
    }
    try {
        const parsed = JSON.parse(readFileSync(file, "utf8"));
        if (!parsed.user || !parsed.appPassword) {
            return null;
        }
        return {
            host: parsed.host || "imap.gmail.com",
            port: Number(parsed.port || 993),
            user: String(parsed.user),
            appPassword: String(parsed.appPassword)
        };
    } catch {
        return null;
    }
}

export function createAliasMailbox(config, tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`) {
    const local = String(config.user).split("@")[0];
    const email = `${local}+${tag}@gmail.com`;
    return { provider: "gmail-imap", email, alias: email };
}

// Quita los saltos suaves y decodifica quoted-printable antes de buscar links.
export function decodeMailSource(text) {
    return String(text || "")
        .replace(/=\r?\n/g, "")
        .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

// Espera un mensaje dirigido al alias y devuelve el primer match del patrón
// sobre el cuerpo decodificado. Una sola conexión IMAP por espera.
export async function waitForLinkInImap(config, mailbox, pattern, { timeoutMs = 300000, pollMs = 5000 } = {}) {
    const client = new ImapFlow({
        host: config.host,
        port: config.port,
        secure: true,
        auth: { user: config.user, pass: config.appPassword },
        logger: false
    });
    await client.connect();
    try {
        await client.mailboxOpen("INBOX");
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const uids = (await client.search({ to: mailbox.alias }, { uid: true }).catch(() => null)) || [];
            for (const uid of uids) {
                const message = await client.fetchOne(uid, { source: true }, { uid: true }).catch(() => null);
                const body = decodeMailSource(message?.source?.toString("utf8") || "");
                const match = body.match(pattern);
                if (match) {
                    return match[0].replace(/&amp;/g, "&");
                }
            }
            await new Promise((resolve) => setTimeout(resolve, pollMs));
        }
        return null;
    } finally {
        await client.logout().catch(() => {});
    }
}
