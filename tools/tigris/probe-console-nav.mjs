// Navega la consola desde la home (clicks reales, sin URLs directas) y
// vuelca texto completo + controles de Buckets y Access keys para ubicar
// los botones de creación.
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
const report = { email: account.email, at: new Date().toISOString(), views: [] };

async function snapshot(name) {
    await page.waitForTimeout(3500);
    const text = await page.locator("body").innerText().catch(() => "");
    const controls = await page.locator("button, a, input, select, [role='button']").evaluateAll((nodes) => nodes.map((node) => ({
        tag: node.tagName.toLowerCase(),
        role: node.getAttribute("role") || "",
        type: node.getAttribute("type") || "",
        text: (node.innerText || "").trim().slice(0, 80),
        href: node.getAttribute("href") || "",
        placeholder: node.getAttribute("placeholder") || ""
    })).filter((entry) => entry.text || entry.href || entry.placeholder));
    report.views.push({ name, url: page.url(), text: text.replace(/\s+/g, " ").slice(0, 3000), controls });
    await page.screenshot({ path: join(outDir, `nav-${name}-${stamp}.png`), fullPage: true }).catch(() => {});
    console.log(`== ${name} ${page.url()}`);
    console.log(text.replace(/\s+/g, " ").slice(0, 600));
}

try {
    await page.goto("https://console.storage.dev", { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.locator("#username").fill(account.email);
    await page.locator("#password").fill(account.password);
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
        const token = await page.evaluate(() => document.querySelector('input[name="captcha"], input[name="cf-turnstile-response"]')?.value || "").catch(() => "");
        if (token) break;
        await page.waitForTimeout(1000);
    }
    await page.locator("#password").press("Enter");
    await page.waitForURL((url) => /console\.storage\.dev/.test(String(url)) && !/auth\./.test(String(url)), { timeout: 45000 });
    await snapshot("home");

    for (const label of ["Buckets", "Access keys"]) {
        const link = page.getByRole("link", { name: label, exact: true }).first();
        if (!(await link.count())) {
            console.log(`sin link ${label}`);
            continue;
        }
        await link.click({ timeout: 15000 });
        await snapshot(label.toLowerCase().replace(" ", "-"));
    }
} catch (error) {
    console.log("error:", error.message);
    report.error = error.message;
} finally {
    writeFileSync(join(outDir, `nav-${stamp}.json`), JSON.stringify(report, null, 2));
    await browser.close();
}
