// Login, creación de bucket y de access key en la consola, y guardado de las
// credenciales en el almacén legible. Es el tramo final del aprovisionamiento.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAccounts, markAccount } from "./credentialsStore.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

const account = loadAccounts().filter((entry) => entry.status === "verified").at(-1);
if (!account) throw new Error("no hay cuentas verificadas guardadas");
const bucketName = `prisma-mods-test-${Math.random().toString(36).slice(2, 7)}`;

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browser = await chromium.launch({ executablePath: EDGE, headless: false, args: ["--disable-blink-features=AutomationControlled"] });
const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
const page = await context.newPage();
const report = { email: account.email, bucketName, at: new Date().toISOString(), steps: [] };
let bucketCreated = false;
let keyCreated = false;
const step = (name, detail = "") => {
    report.steps.push({ name, detail });
    console.log(`- ${name}${detail ? `: ${detail}` : ""}`);
};

async function dumpControls(label) {
    const controls = await page.locator("button, a").evaluateAll((nodes) => nodes
        .map((node) => (node.innerText || "").trim())
        .filter(Boolean)).catch(() => []);
    step(label, [...new Set(controls)].slice(0, 40).join(" | "));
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
    await page.waitForTimeout(4000);
    step("login", page.url());

    // Bucket
    await page.goto("https://console.storage.dev/buckets", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    await dumpControls("buckets: controles");
    const createBucket = page.getByRole("button", { name: /create|new|nuevo|crear/i }).first();
    if (await createBucket.count()) {
        await createBucket.click({ timeout: 15000 });
        await page.waitForTimeout(2000);
        const inputs = await page.locator("input").evaluateAll((nodes) => nodes.map((node) => ({
            name: node.getAttribute("name") || "", placeholder: node.getAttribute("placeholder") || "", type: node.getAttribute("type") || ""
        })));
        step("formulario bucket", JSON.stringify(inputs));
        const nameInput = page.locator("input[name='name'], input[placeholder*='bucket' i], input[placeholder*='nombre' i], input[type='text']").first();
        await nameInput.fill(bucketName);
        const confirm = page.getByRole("button", { name: /create|crear|save|guardar/i }).last();
        await confirm.click({ timeout: 15000 });
        await page.waitForTimeout(5000);
        step("bucket creado?", bucketName);
        await page.screenshot({ path: join(outDir, `bucket-${stamp}.png`), fullPage: true }).catch(() => {});
    } else {
        step("bucket", "no encontré botón de creación");
    }

    // Access key
    await page.goto("https://console.storage.dev/access-keys", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    await dumpControls("access keys: controles");
    const createKey = page.getByRole("button", { name: /create|new|nuevo|crear/i }).first();
    if (await createKey.count()) {
        await createKey.click({ timeout: 15000 });
        await page.waitForTimeout(2500);
        const inputs = await page.locator("input").evaluateAll((nodes) => nodes.map((node) => ({
            name: node.getAttribute("name") || "", placeholder: node.getAttribute("placeholder") || "", type: node.getAttribute("type") || ""
        })));
        step("formulario key", JSON.stringify(inputs));
        const keyNameInput = page.locator("input[type='text']").first();
        await keyNameInput.fill(`prisma-${Date.now()}`);
        await page.getByRole("button", { name: /create|crear|save|guardar|generate|generar/i }).last().click({ timeout: 15000 });
        await page.waitForTimeout(4000);
        const bodyText = await page.locator("body").innerText().catch(() => "");
        report.keyPageText = bodyText.replace(/\s+/g, " ").slice(0, 1200);
        step("key creada?", report.keyPageText.slice(0, 250));
        await page.screenshot({ path: join(outDir, `access-key-${stamp}.png`), fullPage: true }).catch(() => {});
    } else {
        step("access key", "no encontré botón de creación");
    }
    markAccount(account.email, {
        ...(bucketCreated ? { bucket: bucketName } : {}),
        status: keyCreated ? "ready" : "verified"
    });
} catch (error) {
    step("error", error.message);
    const bodyText = await page.locator("body").innerText().catch(() => "");
    report.errorBody = bodyText.replace(/\s+/g, " ").slice(0, 500);
    report.errorUrl = page.url();
    await page.screenshot({ path: join(outDir, `error-${stamp}.png`), fullPage: true }).catch(() => {});
    markAccount(account.email, { lastError: error.message });
} finally {
    writeFileSync(join(outDir, `console-create-${stamp}.json`), JSON.stringify(report, null, 2));
    await browser.close();
}
