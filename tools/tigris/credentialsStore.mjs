// Almacén legible de credenciales Tigris por cuenta. Vive FUERA del repo
// (%APPDATA%\.prisma\tigris-accounts.json) y se escribe con sangría para que
// el usuario pueda abrirlo en cualquier editor.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function credentialsFile(appData = process.env.APPDATA) {
    return join(appData, ".prisma", "tigris-accounts.json");
}

export function loadAccounts(file = credentialsFile()) {
    if (!existsSync(file)) {
        return [];
    }
    try {
        const parsed = JSON.parse(readFileSync(file, "utf8"));
        return Array.isArray(parsed.accounts) ? parsed.accounts : [];
    } catch {
        return [];
    }
}

// Guarda (o actualiza por email) una cuenta. Campos esperados:
// email, password, organization, bucket, accessKeyId, secretAccessKey,
// createdAt, status, notes.
export function saveAccount(account, file = credentialsFile()) {
    const accounts = loadAccounts(file);
    const index = accounts.findIndex((entry) => entry.email === account.email);
    if (index === -1) {
        accounts.push(account);
    } else {
        accounts[index] = { ...accounts[index], ...account };
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ updatedAt: new Date().toISOString(), accounts }, null, 2)}\n`, "utf8");
    return accounts;
}

export function markAccount(email, patch, file = credentialsFile()) {
    const accounts = loadAccounts(file);
    const index = accounts.findIndex((entry) => entry.email === email);
    if (index === -1) {
        return null;
    }
    accounts[index] = { ...accounts[index], ...patch };
    writeFileSync(file, `${JSON.stringify({ updatedAt: new Date().toISOString(), accounts }, null, 2)}\n`, "utf8");
    return accounts[index];
}
