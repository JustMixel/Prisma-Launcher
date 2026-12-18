// Crea la IAM policy del bucket y la vincula a la access key de la cuenta.
// Al final deja el estado listo para la verificación S3.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAccounts, markAccount } from "./credentialsStore.mjs";
import { loginToConsole } from "./session.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

const account = loadAccounts().at(-1);
if (!account?.bucket || !account?.accessKeyId) throw new Error("la cuenta no tiene bucket y key");
const policyName = `prisma-${account.bucket}-${Math.floor(Date.now() / 1000)}`;
const policyDocument = {
    Version: "2012-10-17",
    Statement: [{
        Effect: "Allow",
        Action: "s3:*",
        Resource: [`arn:aws:s3:::${account.bucket}`, `arn:aws:s3:::${account.bucket}/*`]
    }]
};

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browser = await chromium.launch({ executablePath: EDGE, headless: false, args: ["--disable-blink-features=AutomationControlled"] });
const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
const page = await context.newPage();
const report = { at: new Date().toISOString(), policyName, steps: [] };
const step = (name, detail = "") => {
    report.steps.push({ name, detail });
    console.log(`- ${name}${detail ? `: ${detail}` : ""}`);
};

async function shot(name) {
    await page.screenshot({ path: join(outDir, `policy-${name}-${stamp}.png`), fullPage: true }).catch(() => {});
}

try {
    await loginToConsole(page, account);
    await page.waitForTimeout(3000);

    await page.getByRole("link", { name: "IAM policies", exact: true }).first().click({ timeout: 15000 });
    await page.waitForTimeout(2500);
    await page.getByRole("button", { name: /create new iam policy/i }).first().click({ timeout: 15000 });
    await page.waitForTimeout(2500);

    // Nombre (los inputs del launcher no siempre declaran type="text")
    const formInputs = await page.locator("input, textarea, select").evaluateAll((nodes) => nodes.map((node) => ({
        tag: node.tagName.toLowerCase(),
        type: node.getAttribute("type") || "",
        name: node.getAttribute("name") || "",
        placeholder: node.getAttribute("placeholder") || ""
    })));
    step("inputs del formulario", JSON.stringify(formInputs).slice(0, 600));
    const nameInput = page.locator("input:not([type='hidden']):not([type='checkbox']):not([type='radio']), textarea").first();
    await nameInput.fill(policyName);
    step("nombre completado", policyName);

    // Constructor de sentencia: acción y recursos del bucket
    const actionsInput = page.getByPlaceholder(/search actions/i).first();
    await actionsInput.fill("s3:*");
    await actionsInput.press("Enter");
    const resourceInput = page.getByPlaceholder(/resource arns/i).first();
    for (const resource of [`arn:aws:s3:::${account.bucket}`, `arn:aws:s3:::${account.bucket}/*`]) {
        await resourceInput.fill(resource);
        await resourceInput.press("Enter");
    }
    step("sentencia completada", `s3:* sobre ${account.bucket}`);
    await shot("builder");

    await page.getByRole("button", { name: /^create iam policy$/i }).first().click({ timeout: 15000 });
    await page.waitForTimeout(5000);
    const afterCreate = await page.locator("body").innerText().catch(() => "");
    step("creada", afterCreate.replace(/\s+/g, " ").slice(-250));
    await shot("created");

    // Abrir la policy desde la lista y vincular la key
    const base = new URL(page.url()).pathname.split("/").slice(0, 2).join("/");
    await page.goto(`https://console.storage.dev${base}/iampolicy`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    await page.getByText(policyName, { exact: false }).first().click({ timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const detailText = await page.locator("body").innerText().catch(() => "");
    step("detalle policy", detailText.replace(/\s+/g, " ").slice(-400));
    await shot("policy-detail");
    const linked = page.getByText(/linked access keys/i).first();
    if (await linked.count()) {
        await linked.click({ timeout: 10000 }).catch(() => {});
        await page.waitForTimeout(2500);
        const linkButton = page.getByRole("button", { name: /link/i }).first();
        if (await linkButton.count()) {
            await linkButton.click({ timeout: 10000 });
            await page.waitForTimeout(2500);
            const row = page.getByText(account.accessKeyId.slice(0, 16), { exact: false }).first();
            if (await row.count()) {
                await row.click({ timeout: 10000 }).catch(() => {});
            }
            await shot("link-dialog");
            const confirm = page.getByRole("button", { name: /link|attach|confirm|save|add/i }).last();
            await confirm.click({ timeout: 10000 }).catch(() => {});
            await page.waitForTimeout(4000);
            step("vinculación enviada", "revisar captura");
        } else {
            step("vinculación", "no encontré botón Link");
        }
    } else {
        step("vinculación", "no encontré 'Linked Access Keys'");
    }
    await shot("linked");
    markAccount(account.email, { iamPolicy: policyName });
} catch (error) {
    step("error", error.message);
    markAccount(account.email, { lastError: `IAM: ${error.message}` });
} finally {
    writeFileSync(join(outDir, `policy-${stamp}.json`), JSON.stringify(report, null, 2));
    await browser.close();
}
