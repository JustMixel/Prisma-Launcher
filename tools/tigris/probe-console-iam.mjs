// Mapeo de permisos: detalle de la access key creada y página de IAM
// policies (texto, controles y formulario de creación, sin guardar).
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAccounts } from "./credentialsStore.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

const account = loadAccounts().at(-1);
if (!account) throw new Error("no hay cuentas guardadas");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browser = await chromium.launch({ executablePath: EDGE, headless: false, args: ["--disable-blink-features=AutomationControlled"] });
const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
const page = await context.newPage();
const report = { at: new Date().toISOString(), views: [] };

async function snapshot(name, full = 2500) {
    await page.waitForTimeout(3000);
    const text = await page.locator("body").innerText().catch(() => "");
    const controls = await page.locator("button, a, input, select, textarea, [role='button']").evaluateAll((nodes) => nodes.map((node) => ({
        tag: node.tagName.toLowerCase(),
        type: node.getAttribute("type") || "",
        text: (node.innerText || "").trim().slice(0, 70),
        placeholder: node.getAttribute("placeholder") || "",
        value: node.getAttribute("type") === "password" ? "(oculto)" : String(node.value || "").slice(0, 40)
    })).filter((entry) => entry.text || entry.placeholder));
    report.views.push({ name, url: page.url(), text: text.replace(/\s+/g, " ").slice(0, full), controls });
    await page.screenshot({ path: join(outDir, `iam-${name}-${stamp}.png`), fullPage: true }).catch(() => {});
    console.log(`== ${name} ${page.url()}`);
    console.log(text.replace(/\s+/g, " ").slice(0, 700));
    return controls;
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
    await page.waitForTimeout(3000);

    await page.getByRole("link", { name: "Access keys", exact: true }).first().click({ timeout: 15000 });
    await page.waitForTimeout(2500);
    const keyRow = page.getByText(account.accessKeyId.slice(0, 12), { exact: false }).first();
    if (await keyRow.count()) {
        await keyRow.click({ timeout: 10000 }).catch(() => {});
        await snapshot("access-key-detail");
    } else {
        await snapshot("access-keys");
    }

    await page.getByRole("link", { name: "IAM policies", exact: true }).first().click({ timeout: 15000 });
    await page.waitForTimeout(2500);
    const controls = await snapshot("iam-policies");
    const create = page.getByRole("button", { name: /create|new|policy/i }).first();
    if (await create.count()) {
        await create.click({ timeout: 10000 }).catch(() => {});
        await snapshot("iam-policy-form");
    }
} catch (error) {
    console.log("error:", error.message);
    report.error = error.message;
} finally {
    writeFileSync(join(outDir, `iam-${stamp}.json`), JSON.stringify(report, null, 2));
    await browser.close();
}
