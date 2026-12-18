// Mapeo del registro: desde el login, abre «Sign up» y vuelca etiquetas,
// inputs y la red resultante. No completa ni envía credenciales.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ["--disable-blink-features=AutomationControlled"]
});
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "es-DO" });
const page = await context.newPage();
const requests = [];
page.on("request", (request) => {
    if (["script", "stylesheet", "font", "image"].includes(request.resourceType())) {
        return;
    }
    requests.push({ method: request.method(), url: request.url(), postData: request.postData()?.slice(0, 300) || null });
});

await page.goto("https://console.storage.dev", { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(4000);
console.log("login url:", page.url());

const signupLink = page.getByRole("link", { name: /sign up/i }).first();
console.log("signup link visible:", await signupLink.isVisible().catch(() => false));
await signupLink.click({ timeout: 15000 });
await page.waitForTimeout(5000);
console.log("signup url:", page.url());

const fields = await page.locator("input, select, button, a").evaluateAll((nodes) => nodes.map((node) => ({
    tag: node.tagName.toLowerCase(),
    type: node.getAttribute("type") || "",
    name: node.getAttribute("name") || "",
    id: node.id || "",
    placeholder: node.getAttribute("placeholder") || "",
    text: (node.innerText || "").trim().slice(0, 80)
})).filter((entry) => entry.text || entry.name || entry.placeholder));

const text = await page.locator("body").innerText().catch(() => "");
await page.screenshot({ path: join(outDir, "signup.png"), fullPage: true }).catch(() => {});
writeFileSync(join(outDir, "signup-probe.json"), JSON.stringify({
    signupUrl: page.url(),
    capturedAt: new Date().toISOString(),
    text,
    fields,
    requests
}, null, 2));
console.log("texto:", text.replace(/\s+/g, " ").slice(0, 600));
console.log("campos:", JSON.stringify(fields.filter((entry) => entry.tag !== "a").slice(0, 15)));
await browser.close();
