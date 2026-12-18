// Mapeo del buzón temporal (temp.tf): genera una dirección, la lee y
// registra la red de la bandeja. No usa datos personales.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--disable-blink-features=AutomationControlled"] });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
const requests = [];
page.on("request", (request) => {
    if (["script", "stylesheet", "font", "image"].includes(request.resourceType())) return;
    requests.push({ method: request.method(), url: request.url(), postData: request.postData()?.slice(0, 300) || null });
});

await page.goto("https://temp.tf/", { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(3000);
await page.getByRole("button", { name: /new address/i }).first().click({ timeout: 15000 }).catch((error) => console.log("new address:", error.message));
await page.waitForTimeout(2500);

const address = await page.locator("body").innerText().then((text) => text.match(/[\w.+-]+@[\w.-]+\.\w+/)?.[0] || "").catch(() => "");
const text = await page.locator("body").innerText().catch(() => "");
await page.screenshot({ path: join(outDir, "temp-mail.png"), fullPage: true }).catch(() => {});
writeFileSync(join(outDir, "temp-mail-probe.json"), JSON.stringify({
    url: page.url(),
    capturedAt: new Date().toISOString(),
    address,
    text,
    requests
}, null, 2));
console.log("dirección generada:", address || "(no detectada)");
console.log("peticiones:", requests.map((entry) => `${entry.method} ${entry.url}`).slice(0, 15).join("\n  "));
await browser.close();
