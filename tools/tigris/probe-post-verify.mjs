// Alta completa hasta la consola: buzón temp.tf, signup con Turnstile (modo
// con ventana), guardado inmediato de credenciales, verificación por correo
// y volcado del onboarding de console.storage.dev.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { saveAccount, markAccount } from "./credentialsStore.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const MAIL_QUERY = "providers=outlook%2Chotmail%2Cgmail%2Chigh.edu.pl&dot=1&plus=1";
const MAIL_API = "https://temp.tf/api";
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

const mailbox = await (await fetch(`${MAIL_API}/account?${MAIL_QUERY}`)).json();
if (!mailbox.email) throw new Error("temp.tf no devolvió un buzón");
const password = `Px${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}!9`;
saveAccount({ email: mailbox.email, password, status: "pending-signup", createdAt: new Date().toISOString() });
console.log("buzón:", mailbox.email, "(credenciales guardadas como pending-signup)");

async function fetchMessages(email, wait = false) {
    const response = await fetch(`${MAIL_API}/check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, wait })
    });
    if (!response.ok) throw new Error(`check ${response.status}`);
    return response.json();
}

const browser = await chromium.launch({
    executablePath: EDGE,
    headless: false,
    args: ["--disable-blink-features=AutomationControlled"]
});
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "es-DO" });
const page = await context.newPage();
const report = { email: mailbox.email, startedAt: new Date().toISOString(), steps: [] };
const step = (name, detail = "") => {
    report.steps.push({ name, detail, at: new Date().toISOString() });
    console.log(`- ${name}${detail ? `: ${detail}` : ""}`);
};

try {
    await page.goto("https://console.storage.dev", { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(3500);
    await page.getByRole("link", { name: /sign up/i }).first().click({ timeout: 15000 });
    await page.waitForTimeout(2500);
    await page.getByRole("button", { name: /sign up with email/i }).first().click({ timeout: 15000 });
    await page.waitForTimeout(2000);
    await page.locator("#email").fill(mailbox.email);
    await page.locator("#password").fill(password);

    const deadline = Date.now() + 45000;
    let token = "";
    while (Date.now() < deadline && !token) {
        token = await page.evaluate(() => document.querySelector('input[name="captcha"], input[name="cf-turnstile-response"]')?.value || "").catch(() => "");
        if (!token) await page.waitForTimeout(1000);
    }
    step("turnstile", token ? "token automático" : "sin token");
    if (!token) throw new Error("Turnstile no emitió token");

    await page.getByRole("button", { name: /create account/i }).first().click({ timeout: 15000 });
    await page.waitForTimeout(5000);
    markAccount(mailbox.email, { status: "pending-verification" });
    step("cuenta creada", page.url());

    // Correo de verificación: se espera hasta 3 minutos.
    const linkDeadline = Date.now() + 180000;
    let verifyLink = "";
    while (Date.now() < linkDeadline && !verifyLink) {
        const inbox = await fetchMessages(mailbox.email, false).catch(() => ({ data: [] }));
        const messages = Array.isArray(inbox.data) ? inbox.data : [];
        for (const message of messages) {
            const blob = JSON.stringify(message);
            const match = blob.match(/https:\/\/[^"\\\s<>]*email[^"\\\s<>]*ticket=[^"\\\s<>&]+/i)
                || blob.match(/https:\/\/[^"\\\s<>]*ticket=[^"\\\s<>&]+/i);
            if (match) {
                verifyLink = match[0].replace(/\\u0026/g, "&").replace(/&amp;/g, "&");
                report.mailMessageKeys = Object.keys(message);
                report.mailSubject = message.subject || message.Subject || "";
                break;
            }
        }
        if (!verifyLink) await page.waitForTimeout(4000);
    }
    if (!verifyLink) throw new Error("no llegó el correo de verificación");
    step("correo de verificación", report.mailSubject || "(sin asunto)");

    await page.goto(verifyLink, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(6000);
    markAccount(mailbox.email, { status: "verified" });
    step("verificado", page.url());

    const text = await page.locator("body").innerText().catch(() => "");
    report.consoleText = text.replace(/\s+/g, " ").slice(0, 2000);
    report.consoleUrl = page.url();
    report.links = await page.locator("a, button").evaluateAll((nodes) => nodes
        .map((node) => ({ tag: node.tagName.toLowerCase(), text: (node.innerText || "").trim().slice(0, 80), href: node.getAttribute("href") || "" }))
        .filter((entry) => entry.text || entry.href)).catch(() => []);
    await page.screenshot({ path: join(outDir, `post-verify-${stamp}.png`), fullPage: true }).catch(() => {});
    step("consola", report.consoleText.slice(0, 400));
} catch (error) {
    step("error", error.message);
    markAccount(mailbox.email, { status: "failed", lastError: error.message });
} finally {
    writeFileSync(join(outDir, `post-verify-${stamp}.json`), JSON.stringify(report, null, 2));
    await browser.close();
}
