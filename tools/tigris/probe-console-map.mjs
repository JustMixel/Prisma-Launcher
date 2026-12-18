// Login con la última cuenta verificada guardada y mapeo de la consola:
// páginas de buckets y access keys, botones y formularios (sin crear nada).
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
console.log("cuenta:", account.email);

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browser = await chromium.launch({ executablePath: EDGE, headless: false, args: ["--disable-blink-features=AutomationControlled"] });
const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, locale: "es-DO" });
const page = await context.newPage();
const report = { email: account.email, startedAt: new Date().toISOString(), pages: [] };

async function dump(name) {
    await page.waitForTimeout(3000);
    const text = await page.locator("body").innerText().catch(() => "");
    const controls = await page.locator("button, a, input, select").evaluateAll((nodes) => nodes.map((node) => ({
        tag: node.tagName.toLowerCase(),
        type: node.getAttribute("type") || "",
        name: node.getAttribute("name") || "",
        placeholder: node.getAttribute("placeholder") || "",
        text: (node.innerText || "").trim().slice(0, 60)
    })).filter((entry) => entry.text || entry.name || entry.placeholder));
    report.pages.push({ name, url: page.url(), text: text.replace(/\s+/g, " ").slice(0, 1500), controls });
    await page.screenshot({ path: join(outDir, `console-${name}-${stamp}.png`), fullPage: true }).catch(() => {});
    console.log(`== ${name} (${page.url()})`);
    console.log(text.replace(/\s+/g, " ").slice(0, 350));
}

try {
    await page.goto("https://console.storage.dev", { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(4000);
    if (/auth\.storage\.tigrisdata\.io/.test(page.url())) {
        await page.locator("#username, input[name='username'], input[name='email']").first().fill(account.email);
        await page.locator("#password, input[name='password']").first().fill(account.password);
        await page.locator('button[type="submit"]').first().click({ timeout: 15000 });
        try {
            await page.waitForURL((url) => !/auth\.storage\.tigrisdata\.io\/u\/login/.test(String(url)), { timeout: 30000 });
        } catch {
            const loginError = await page.locator("body").innerText().catch(() => "");
            console.log("login sin salir:", loginError.replace(/\s+/g, " ").slice(0, 300));
        }
        await page.waitForTimeout(4000);
    }
    await dump("home");
    for (const path of ["/buckets", "/access-keys"]) {
        await page.goto(`https://console.storage.dev${path}`, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
        await dump(path.replace("/", "") || "home");
    }
} catch (error) {
    console.log("error:", error.message);
    report.error = error.message;
} finally {
    writeFileSync(join(outDir, `console-map-${stamp}.json`), JSON.stringify(report, null, 2));
    await browser.close();
}
