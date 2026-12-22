// Login compartido de la consola de Tigris con reintentos: el envío sólo vale
// cuando Turnstile ya emitió su token, y a veces el primer intento no navega.
// La raíz de la consola NO es prueba de sesión: sin organización el authorize
// vuelve a pedir autenticación y, si se reanuda como alta, responde "An account
// for this email already exists". Sólo `/to_<org>` (o el login completo) cuenta.

const CONSOLE = "https://console.storage.dev";
const ORG_ROUTE = /\/to_[A-Za-z0-9]+/;

async function openLoginForm(page) {
    // Un authorize reanudado como alta deja el error de cuenta existente: la
    // salida válida es el login, no otro alta. Limpiar la sesión y reentrar.
    const body = await page.locator("body").innerText().catch(() => "");
    if (/already exists|sign in instead|something went wrong/i.test(body)) {
        await page.context().clearCookies().catch(() => {});
        await page.evaluate(() => {
            try { localStorage.clear(); sessionStorage.clear(); } catch {}
        }).catch(() => {});
        await page.goto(CONSOLE, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(4000);
    }
    if (/\/u\/signup/.test(page.url())) {
        const link = page.locator('a[href^="/u/login"]').first();
        if (await link.count().catch(() => 0)) {
            await link.click().catch(() => {});
            await page.waitForTimeout(2500);
        }
    }
    if (!/\/u\/login/.test(page.url())) {
        await page.goto(CONSOLE, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(4000);
    }
    return /\/u\/login/.test(page.url());
}

export async function loginToConsole(page, account, { attempts = 3 } = {}) {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        await page.goto(CONSOLE, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(4000);
        if (ORG_ROUTE.test(page.url())) {
            return true;
        }
        if (!await openLoginForm(page)) {
            console.log(`login: intento ${attempt} sin formulario (${page.url()}), reintento`);
            continue;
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
            await page.waitForURL((url) => ORG_ROUTE.test(String(url)), { timeout: 60000 });
            return true;
        } catch {
            console.log(`login: intento ${attempt} sin llegar a /to_<org> (${page.url()}), reintento`);
        }
    }
    throw new Error("no se pudo iniciar sesión en la consola");
}
