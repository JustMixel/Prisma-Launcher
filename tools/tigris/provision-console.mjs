// Tramo final del aprovisionamiento: login, creación de bucket, creación de
// access key y guardado legible de las credenciales en tigris-accounts.json.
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
const bucketName = `prisma-mods-${Math.floor(Date.now() / 1000)}`;

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browser = await chromium.launch({ executablePath: EDGE, headless: false, args: ["--disable-blink-features=AutomationControlled"] });
const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
const page = await context.newPage();
const report = { email: account.email, bucketName, at: new Date().toISOString(), steps: [] };
const step = (name, detail = "") => {
    report.steps.push({ name, detail });
    console.log(`- ${name}${detail ? `: ${detail}` : ""}`);
};

async function dumpInputs(label) {
    const inputs = await page.locator("input, textarea, select").evaluateAll((nodes) => nodes.map((node) => ({
        tag: node.tagName.toLowerCase(),
        type: node.getAttribute("type") || "",
        name: node.getAttribute("name") || "",
        placeholder: node.getAttribute("placeholder") || "",
        value: node.getAttribute("type") === "password" ? "(oculto)" : String(node.value || "").slice(0, 40)
    })));
    const text = await page.locator("body").innerText().catch(() => "");
    step(label, text.replace(/\s+/g, " ").slice(-400));
    report.steps.push({ name: `${label}-inputs`, detail: JSON.stringify(inputs) });
    console.log("  inputs:", JSON.stringify(inputs));
    return inputs;
}

async function clickConfirm(names) {
    for (const name of names) {
        const button = page.getByRole("button", { name }).last();
        if (await button.count().catch(() => 0)) {
            await button.click({ timeout: 10000 });
            return true;
        }
    }
    return false;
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
    await page.waitForTimeout(3500);
    step("login", page.url());

    // Bucket (si la cuenta ya tiene uno registrado, no se crea otro)
    let bucketCreated = Boolean(account.bucket);
    if (!bucketCreated) {
        await page.getByRole("link", { name: "Buckets", exact: true }).first().click({ timeout: 15000 });
        await page.waitForTimeout(3000);
        await page.getByRole("button", { name: "Create bucket", exact: true }).first().click({ timeout: 15000 });
        await page.waitForTimeout(2000);
        await dumpInputs("formulario bucket");
        await page.locator("input[name='name']").first().fill(bucketName);
        await clickConfirm([/^create bucket$/i, /^create$/i, /^crear/i]);
        await page.waitForTimeout(5000);
        const afterBucket = await page.locator("body").innerText().catch(() => "");
        bucketCreated = afterBucket.includes(bucketName);
        step("bucket creado", bucketCreated ? bucketName : `no confirmado (texto: ${afterBucket.replace(/\s+/g, " ").slice(-200)})`);
        await page.screenshot({ path: join(outDir, `bucket-${stamp}.png`), fullPage: true }).catch(() => {});
        if (bucketCreated) {
            markAccount(account.email, { bucket: bucketName });
        }
    } else {
        step("bucket", `ya registrado: ${account.bucket}`);
    }

    // Access key
    await page.getByRole("link", { name: "Access keys", exact: true }).first().click({ timeout: 15000 });
    await page.waitForTimeout(3000);
    await page.getByRole("button", { name: "Create new access key", exact: true }).first().click({ timeout: 15000 });
    await page.waitForTimeout(2500);
    await dumpInputs("formulario access key");
    await page.locator("input[name='name']").first().fill(`prisma-agent-${Math.floor(Date.now() / 1000)}`);
    await clickConfirm([/^create key$/i, /^create access key$/i, /^create$/i, /^generate/i]);
    await page.waitForTimeout(5000);
    const keyText = await page.locator("body").innerText().catch(() => "");
    const values = await page.locator("input").evaluateAll((nodes) => nodes.map((node) => String(node.value || "")));
    const blob = `${keyText}\n${values.join("\n")}`;
    const accessKeyId = blob.match(/tid_[A-Za-z0-9_-]+/)?.[0] || "";
    const secretAccessKey = blob.match(/tsec_[A-Za-z0-9_+/=-]+/)?.[0] || "";
    report.accessKeyFound = Boolean(accessKeyId && secretAccessKey);
    step("access key", report.accessKeyFound ? "capturada" : `no capturada (texto: ${keyText.replace(/\s+/g, " ").slice(-300)})`);
    await page.screenshot({ path: join(outDir, `access-key-${stamp}.png`), fullPage: true }).catch(() => {});
    if (accessKeyId && secretAccessKey) {
        markAccount(account.email, {
            bucket: account.bucket || (bucketCreated ? bucketName : null),
            accessKeyId,
            secretAccessKey,
            status: "ready",
            provisionedAt: new Date().toISOString()
        });
        step("credenciales guardadas", "en tigris-accounts.json");
    }
} catch (error) {
    step("error", error.message);
    markAccount(account.email, { lastError: error.message });
} finally {
    writeFileSync(join(outDir, `provision-console-${stamp}.json`), JSON.stringify(report, null, 2));
    await browser.close();
}
