// Mapeo del formulario de alta por correo: qué campos y qué captcha pide
// antes de crear la cuenta. No envía el formulario todavía.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--disable-blink-features=AutomationControlled"] });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "es-DO" });
const page = await context.newPage();
const requests = [];
page.on("request", (request) => {
    if (["script", "stylesheet", "font", "image"].includes(request.resourceType())) return;
    requests.push({ method: request.method(), url: request.url(), postData: request.postData()?.slice(0, 300) || null });
});

await page.goto("https://console.storage.dev", { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(4000);
await page.getByRole("link", { name: /sign up/i }).first().click({ timeout: 15000 });
await page.waitForTimeout(4000);
await page.getByRole("button", { name: /sign up with email/i }).first().click({ timeout: 15000 });
await page.waitForTimeout(3000);

const text = await page.locator("body").innerText().catch(() => "");
const frames = page.frames().map((frame) => frame.url());
const captchaHints = await page.evaluate(() => {
    const html = document.documentElement.outerHTML;
    return ["recaptcha", "hcaptcha", "turnstile", "arkose", "funcaptcha", "datadome", "captcha-delivery", "auth0-captcha"]
        .filter((hint) => html.toLowerCase().includes(hint));
});
const fields = await page.locator("input, button, iframe").evaluateAll((nodes) => nodes.map((node) => ({
    tag: node.tagName.toLowerCase(),
    type: node.getAttribute("type") || "",
    name: node.getAttribute("name") || "",
    id: node.id || "",
    src: node.getAttribute("src") ? node.getAttribute("src").slice(0, 160) : "",
    text: (node.innerText || "").trim().slice(0, 60)
})).filter((entry) => entry.text || entry.name || entry.src));

await page.screenshot({ path: join(outDir, "email-signup.png"), fullPage: true }).catch(() => {});
writeFileSync(join(outDir, "email-signup-probe.json"), JSON.stringify({
    url: page.url(),
    capturedAt: new Date().toISOString(),
    text,
    frames,
    captchaHints,
    fields,
    requests
}, null, 2));
console.log("url:", page.url());
console.log("texto:", text.replace(/\s+/g, " ").slice(0, 500));
console.log("captcha:", captchaHints.join(", ") || "ninguno detectado en HTML");
console.log("frames:", frames.join(" | "));
await browser.close();
