// Sonda de mapeo del alta de Tigris: abre la consola en Edge headless y
// registra peticiones/respuestas de red, texto visible, claves de
// almacenamiento (sin valores) y una captura. No envía credenciales.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const url = process.argv[2] || "https://console.storage.dev";

const browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ["--disable-blink-features=AutomationControlled"]
});
const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    locale: "es-DO"
});
const page = await context.newPage();

const requests = [];
page.on("request", (request) => {
    const type = request.resourceType();
    if (["script", "stylesheet", "font", "image"].includes(type)) {
        return;
    }
    requests.push({
        method: request.method(),
        url: request.url(),
        type,
        postData: request.postData()?.slice(0, 400) || null
    });
});
const responses = [];
page.on("response", (response) => {
    const resUrl = response.url();
    if (/_next\/static|\.woff2?|\.css|\.png|\.svg/.test(resUrl)) {
        return;
    }
    responses.push({ status: response.status(), method: response.request().method(), url: resUrl });
});

try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
} catch (error) {
    console.log("goto:", error.message);
}
await page.waitForTimeout(6000);

const text = await page.locator("body").innerText().catch(() => "");
const storageKeys = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage)
})).catch(() => ({ local: [], session: [] }));
await page.screenshot({ path: join(outDir, "console.png"), fullPage: true }).catch(() => {});

const report = {
    url,
    finalUrl: page.url(),
    capturedAt: new Date().toISOString(),
    text,
    requests,
    responses,
    storageKeys
};
writeFileSync(join(outDir, "console-probe.json"), JSON.stringify(report, null, 2));
console.log("finalUrl:", page.url());
console.log("texto:", text.replace(/\s+/g, " ").slice(0, 400));
console.log("peticiones:", requests.length, "respuestas:", responses.length);
await browser.close();
