// Login compartido de la consola de Tigris con reintentos: el envío sólo vale
// cuando Turnstile ya emitió su token, y a veces el primer intento no navega.
export async function loginToConsole(page, account, { attempts = 3 } = {}) {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        await page.goto("https://console.storage.dev", { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(4000);
        if (/console\.storage\.dev/.test(page.url()) && !/auth\./.test(page.url())) {
            return true;
        }
        await page.locator("#username").fill(account.email);
        await page.locator("#password").fill(account.password);
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
            const token = await page.evaluate(() => document.querySelector('input[name="captcha"], input[name="cf-turnstile-response"]')?.value || "").catch(() => "");
            if (token) break;
            await page.waitForTimeout(1000);
        }
        await page.locator("#password").press("Enter");
        try {
            await page.waitForURL((url) => /console\.storage\.dev/.test(String(url)) && !/auth\./.test(String(url)), { timeout: 45000 });
            return true;
        } catch {
            console.log(`login: intento ${attempt} sin navegar, reintento`);
        }
    }
    throw new Error("no se pudo iniciar sesión en la consola");
}
