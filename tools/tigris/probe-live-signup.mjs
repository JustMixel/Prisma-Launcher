// Intento real de alta: buzón temp.tf + formulario de Auth0 + Turnstile.
// Objetivo del paso: saber si Turnstile se resuelve solo en Edge headless.
// No imprime secretos completos; guarda el detalle en out/live-signup-*.json.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const MAIL_QUERY = "providers=outlook%2Chotmail%2Cgmail%2Chigh.edu.pl&dot=1&plus=1";
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

const mailbox = await (await fetch(`https://temp.tf/api/account?${MAIL_QUERY}`)).json();
if (!mailbox.email) {
    throw new Error("temp.tf no devolvió un buzón");
}
const password = `Px${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}!9`;
console.log("buzón:", mailbox.email);

const browser = await chromium.launch({
    executablePath: EDGE,
    headless: !process.argv.includes("--headed"),
    args: ["--disable-blink-features=AutomationControlled"]
});
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "es-DO" });
const page = await context.newPage();

const report = { mailbox: mailbox.email, startedAt: new Date().toISOString(), steps: [], turnstileToken: false };
const step = (name, detail = "") => {
    report.steps.push({ name, detail, at: new Date().toISOString() });
    console.log(`- ${name}${detail ? `: ${detail}` : ""}`);
};

try {
    await page.goto("https://console.storage.dev", { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(3500);
    await page.getByRole("link", { name: /sign up/i }).first().click({ timeout: 15000 });
    await page.waitForTimeout(3000);
    await page.getByRole("button", { name: /sign up with email/i }).first().click({ timeout: 15000 });
    await page.waitForTimeout(2500);
    step("formulario de alta abierto", page.url());

    await page.locator("#email").fill(mailbox.email);
    await page.locator("#password").fill(password);
    step("formulario completado");

    // Turnstile: esperar hasta 40 s a que el widget emita su token.
    const deadline = Date.now() + 40000;
    let token = "";
    while (Date.now() < deadline && !token) {
        token = await page.evaluate(() => {
            const input = document.querySelector('input[name="captcha"], input[name="cf-turnstile-response"]');
            if (input && input.value) return input.value;
            if (window.turnstile?.getResponse) {
                try { return turnstile.getResponse() || ""; } catch { return ""; }
            }
            return "";
        }).catch(() => "");
        if (!token) await page.waitForTimeout(1000);
    }
    report.turnstileToken = Boolean(token);
    step("turnstile", token ? "token emitido automáticamente" : "sin token tras 40 s");

    if (token) {
        await page.getByRole("button", { name: /create account/i }).first().click({ timeout: 15000 });
        await page.waitForTimeout(6000);
        step("create account enviado", page.url());
        const bodyText = await page.locator("body").innerText().catch(() => "");
        report.afterSignupText = bodyText.replace(/\s+/g, " ").slice(0, 1200);
        step("respuesta", report.afterSignupText.slice(0, 300));
    }
} catch (error) {
    step("error", error.message);
} finally {
    await page.screenshot({ path: join(outDir, `live-signup-${stamp}.png`), fullPage: true }).catch(() => {});
    writeFileSync(join(outDir, `live-signup-${stamp}.json`), JSON.stringify({ ...report, passwordHint: "guardada sólo en memoria de la corrida" }, null, 2));
    await browser.close();
}
