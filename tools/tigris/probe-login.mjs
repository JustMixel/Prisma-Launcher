// Diagnóstico del login de la consola con una cuenta guardada: completa el
// formulario de Auth0, envía con Enter y reporta errores/captcha visibles.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAccounts } from "./credentialsStore.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

const account = loadAccounts().filter((entry) => entry.status === "verified").at(-1);
if (!account) throw new Error("no hay cuentas verificadas guardadas");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browser = await chromium.launch({ executablePath: EDGE, headless: false, args: ["--disable-blink-features=AutomationControlled"] });
const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
const page = await context.newPage();
const report = { email: account.email, at: new Date().toISOString() };

try {
    await page.goto("https://console.storage.dev", { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(4000);

    await page.locator("#username").fill(account.email);
    await page.locator("#password").fill(account.password);
    report.filled = true;

    const captchaBefore = await page.evaluate(() => ({
        turnstile: Boolean(document.querySelector('.cf-turnstile, iframe[src*="challenges.cloudflare.com"]')),
        hidden: document.querySelector('input[name="captcha"]')?.value || ""
    }));
    report.captchaBefore = captchaBefore;
    await page.waitForTimeout(6000);
    const captchaToken = await page.evaluate(() => document.querySelector('input[name="captcha"], input[name="cf-turnstile-response"]')?.value || "").catch(() => "");
    report.captchaToken = Boolean(captchaToken);

    await page.locator("#password").press("Enter");
    await page.waitForTimeout(10000);
    report.urlAfter = page.url();
    report.alerts = await page.locator('[role="alert"], .ulp-error-info, .error, .auth0-lock-error-msg').allInnerTexts().catch(() => []);
    report.bodyText = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 800);
} catch (error) {
    report.error = error.message;
} finally {
    await page.screenshot({ path: join(outDir, `login-${stamp}.png`), fullPage: true }).catch(() => {});
    writeFileSync(join(outDir, `login-${stamp}.json`), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, bodyText: undefined }, null, 2));
    console.log("texto:", report.bodyText?.slice(0, 300));
    await browser.close();
}
