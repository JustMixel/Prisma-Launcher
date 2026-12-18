import { chromium } from "playwright-core";
import fs from "node:fs";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { rankCandidates } from "./click-candidates.mjs";

const execFileAsync = promisify(execFile);

const ROOT = "F:\\Games\\Zelda Remake\\Triforce\\Temp\\yeap-work";
const OUT = `${ROOT}\\register-auto`;
const API = "https://api.yeap.cloud";
const ORIGIN = "https://console.yeap.cloud";
const MAX_ATTEMPTS = Number(process.env.MAX_ATTEMPTS || 14);
fs.mkdirSync(OUT, { recursive: true });

const dumpedStates = new Set();

const log = [];
function say(line)
{
    console.log(line);
    log.push(`${line}\n`);
    fs.writeFileSync(`${OUT}\\log.txt`, log.join(""));
}
function short(value)
{
    return String(value || "").replace(/\s+/g, " ").slice(0, 300);
}
function randomId(bytes = 5)
{
    return crypto.randomBytes(bytes).toString("hex");
}
function deviceId()
{
    return crypto.randomBytes(32).toString("hex");
}
function wait(ms)
{
    return new Promise((resolve) => setTimeout(resolve, ms));
}
async function api(url, { method = "GET", body = null, token = null, did = null } = {})
{
    const headers = {
        Accept: "application/json",
        Origin: ORIGIN,
        Referer: `${ORIGIN}/`
    };
    if (did) headers["X-Device-Id"] = did;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers["Content-Type"] = "application/json";
    const res = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, ok: res.ok, data, text };
}

// ---------- visión del slider ----------

function grayAt(img, x, y)
{
    const i = (y * img.width + x) * 4;
    return 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
}

function edgeMap(img)
{
    const w = img.width, h = img.height;
    const g = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[y * w + x] = grayAt(img, x, y);
    const mag = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const gx =
                -g[(y - 1) * w + (x - 1)] - 2 * g[y * w + (x - 1)] - g[(y + 1) * w + (x - 1)] +
                g[(y - 1) * w + (x + 1)] + 2 * g[y * w + (x + 1)] + g[(y + 1) * w + (x + 1)];
            const gy =
                -g[(y - 1) * w + (x - 1)] - 2 * g[(y - 1) * w + x] - g[(y - 1) * w + (x + 1)] +
                g[(y + 1) * w + (x - 1)] + 2 * g[(y + 1) * w + x] + g[(y + 1) * w + (x + 1)];
            mag[y * w + x] = Math.sqrt(gx * gx + gy * gy);
        }
    }
    return mag;
}

function solveEdge(canvasBuf, pieceBuf, fixedY)
{
    const canvas = PNG.sync.read(canvasBuf);
    const piece = PNG.sync.read(pieceBuf);
    const W = canvas.width, H = canvas.height;
    const pw = piece.width, ph = piece.height;
    const mask = [], mset = new Set();
    for (let y = 0; y < ph; y++) {
        for (let x = 0; x < pw; x++) {
            if (piece.data[(y * pw + x) * 4 + 3] > 128) {
                mask.push([x, y]);
                mset.add(`${x},${y}`);
            }
        }
    }
    const boundary = mask.filter(([x, y]) =>
        !mset.has(`${x - 1},${y}`) || !mset.has(`${x + 1},${y}`) ||
        !mset.has(`${x},${y - 1}`) || !mset.has(`${x},${y + 1}`)
    );
    const cEdge = edgeMap(canvas);
    const oy = Math.max(0, Math.min(H - ph, Math.round(fixedY)));
    const candidates = [];
    for (let ox = 0; ox <= W - pw; ox++) {
        let sum = 0, n = 0;
        for (const [px, py] of boundary) {
            const cx = ox + px, cy = oy + py;
            if (cx < 1 || cy < 1 || cx >= W - 1 || cy >= H - 1) continue;
            let mx = 0;
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const v = cEdge[(cy + dy) * W + cx + dx];
                    if (v > mx) mx = v;
                }
            }
            sum += mx; n++;
        }
        if (n < boundary.length * 0.9) continue;
        candidates.push({ ox, oy, score: +(sum / n).toFixed(2), n });
    }
    candidates.sort((a, b) => b.score - a.score);
    return { best: candidates[0] || { ox: null }, top: candidates.slice(0, 6) };
}

// ---------- hooks de la página ----------

function installHooks()
{
    try { Object.defineProperty(navigator, "webdriver", { get: () => undefined }); } catch {}
    try { delete window.__playwright; delete window.__pw_manual; delete window.__puppeteer; } catch {}
    window.__captchaToken = null;
    window.__captchaAnswer = null;
    window.__captchaType = null;
    window.__passToken = null;
    window.__challenge = null;
    window.addEventListener("ratelimit:captcha", (event) => {
        const detail = event && event.detail;
        if (!detail || typeof detail.onSuccess !== "function") return;
        const original = detail.onSuccess;
        detail.onSuccess = function (token, answer, type)
        {
            window.__captchaToken = token;
            window.__captchaAnswer = answer;
            window.__captchaType = type;
            return original.call(this, token, answer, type);
        };
    }, true);
    try {
        const originalDecrypt = SubtleCrypto.prototype.decrypt;
        SubtleCrypto.prototype.decrypt = async function (algorithm, key, data)
        {
            const result = await originalDecrypt.call(this, algorithm, key, data);
            try {
                const bytes = new Uint8Array(result);
                if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
                    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
                    const parsed = JSON.parse(await new Response(stream).text());
                    window.__challenge = parsed;
                    if (parsed?.data?.pass_token) window.__passToken = parsed.data.pass_token;
                }
            } catch {}
            return result;
        };
    } catch {}
}

// ---------- buzones ----------

async function createTempMailbox(context)
{
    const page = await context.newPage();
    const fixedEmail = process.env.TEMP_MAIL_EMAIL || null;
    const fixedToken = process.env.TEMP_MAIL_TOKEN || null;
    let email = fixedEmail, token = fixedToken;
    page.on("response", async (res) => {
        if (!/web2\.temp-mail\.org\/mailbox/.test(res.url()) || res.status() !== 200) return;
        try {
            const data = JSON.parse(await res.text());
            if (data.mailbox) {
                email = data.mailbox;
                token = data.token || null;
            }
        } catch {}
    });
    const retryMs = Number(process.env.MAILBOX_RETRY_MS || 45000);
    const retries = Number(process.env.MAILBOX_RETRIES || 5);
    if (fixedEmail && fixedToken) {
        await page.goto("https://temp-mail.org/en/", { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(2500);
        return { kind: "temp-mail", email, token, page, reused: true };
    }
    for (let attempt = 0; attempt <= retries && !email; attempt++) {
        if (attempt === 0) {
            await page.goto("https://temp-mail.org/en/", { waitUntil: "domcontentloaded", timeout: 60000 });
        } else {
            say(`temp-mail sin buzón, reintento ${attempt}/${retries} en ${Math.round(retryMs / 1000)}s`);
            await wait(retryMs);
            await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
        }
        for (let i = 0; i < 50 && !email; i++) await page.waitForTimeout(400);
    }
    if (!email) throw new Error("temp-mail.org no entregó buzón");
    return { kind: "temp-mail", email, token, page };
}

async function createTempMailLolMailbox(context)
{
    const page = await context.newPage();
    const fixedEmail = process.env.TEMP_MAIL_EMAIL || null;
    const fixedToken = process.env.TEMP_MAIL_TOKEN || null;
    await page.goto("https://tempmail.lol/", { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(fixedEmail && fixedToken ? 1500 : 3500);
    if (fixedEmail && fixedToken) {
        return { kind: "tempmaillol", email: fixedEmail, token: fixedToken, page, reused: true };
    }
    const created = await page.evaluate(async () => {
        const res = await fetch("https://api.tempmail.lol/v2/inbox/create", { method: "POST" });
        return res.ok ? await res.json() : { error: res.status };
    });
    if (!created.address || !created.token) {
        throw new Error(`tempmail.lol sin buzón: ${created.error || "sin datos"}`);
    }
    return { kind: "tempmaillol", email: created.address, token: created.token, page };
}

async function createMailTmMailbox(attempt)
{
    const domainsRaw = await api("https://api.mail.tm/domains");
    const list = Array.isArray(domainsRaw.data)
        ? domainsRaw.data
        : domainsRaw.data?.["hydra:member"] || domainsRaw.data?.member || [];
    const domains = list
        .filter((d) => d.isActive !== false && !d.isPrivate && !/euploading/i.test(d.domain))
        .map((d) => String(d.domain));
    if (!domains.length) throw new Error("mail.tm sin dominios activos");
    const domain = domains[(attempt - 1) % domains.length];
    const address = `prisma${randomId(6)}@${domain}`;
    const password = `Mtm-${randomId(8)}!Aa1`;
    const account = await api("https://api.mail.tm/accounts", { method: "POST", body: { address, password } });
    if (account.status >= 400 && !/already|exists/i.test(short(account.text))) {
        throw new Error(`mail.tm accounts ${account.status}: ${short(account.text)}`);
    }
    const tokenRes = await api("https://api.mail.tm/token", {
        method: "POST",
        body: { address, password }
    });
    if (!tokenRes.data?.token) throw new Error(`mail.tm token ${tokenRes.status}: ${short(tokenRes.text)}`);
    return { kind: "mail-tm", email: address, token: tokenRes.data.token, page: null, domain };
}

function extractVerifyToken(link)
{
    if (!link) return null;
    try {
        const url = new URL(link);
        return url.searchParams.get("token") || url.searchParams.get("t") || null;
    } catch {
        const match = String(link).match(/[?&](?:token|t)=([^&]+)/);
        return match ? decodeURIComponent(match[1]) : null;
    }
}

function findYeapLink(text, links)
{
    const raw = [...(links || []), ...(String(text || "").match(/https?:\/\/[^\s"'<>\\]+/g) || [])];
    const all = raw.map((url) => String(url).replace(/&amp;/g, "&").replace(/\\\//g, "/"));
    return all.find((url) => /yeap\.cloud/i.test(url) && /verif|token|confirm/i.test(url)) ||
        all.find((url) => /yeap\.cloud/i.test(url)) || null;
}

function collectUrls(value, out = [])
{
    if (typeof value === "string") {
        out.push(...(value.match(/https?:\/\/[^\s"'<>\\]+/g) || []));
    } else if (Array.isArray(value)) {
        for (const item of value) collectUrls(item, out);
    } else if (value && typeof value === "object") {
        for (const item of Object.values(value)) collectUrls(item, out);
    }
    return out;
}

async function tempMailVerification(mailbox)
{
    const mailPage = mailbox.page;
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
        let link = null;
        try {
            const raw = await mailPage.evaluate(async (token) => {
                const res = await fetch("https://web2.temp-mail.org/messages", {
                    headers: { Authorization: `Bearer ${token}` }
                });
                return res.ok ? await res.text() : "";
            }, mailbox.token);
            link = findYeapLink("", collectUrls(raw));
        } catch {}
        if (!link) {
            await mailPage.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
            await mailPage.waitForTimeout(2200);
            const found = await mailPage.evaluate(() => ({
                text: document.body.innerText.slice(0, 8000),
                links: [...document.querySelectorAll("a")].map((a) => a.href)
            }));
            link = findYeapLink(found.text, found.links);
        }
        if (link) return link;
        await wait(3000);
    }
    return null;
}

async function tempMailLolVerification(mailbox)
{
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
        let link = null;
        try {
            const raw = await mailbox.page.evaluate(async (token) => {
                const res = await fetch(`https://api.tempmail.lol/v2/inbox?token=${encodeURIComponent(token)}`);
                return res.ok ? await res.text() : "";
            }, mailbox.token);
            link = findYeapLink("", collectUrls(raw));
        } catch {}
        if (link) return link;
        await wait(3000);
    }
    return null;
}

async function mailTmVerification(mailbox)
{
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
        const res = await api("https://api.mail.tm/messages", { token: mailbox.token });
        const list = Array.isArray(res.data)
            ? res.data
            : res.data?.["hydra:member"] || res.data?.member || [];
        for (const message of list) {
            const source = `${message.from?.address || ""} ${message.subject || ""}`;
            if (!/yeap|verif/i.test(source)) continue;
            const full = await api(`https://api.mail.tm/messages/${encodeURIComponent(message.id)}`, { token: mailbox.token });
            const body = [full.data?.html, full.data?.text].filter(Boolean).join("\n");
            const link = findYeapLink(body, []);
            if (link) return link;
        }
        await wait(4000);
    }
    return null;
}

// ---------- captcha ----------

async function probeCaptcha(page)
{
    return page.evaluate(() => {
        const hosts = [...document.querySelectorAll("*")].filter((e) => e.shadowRoot);
        const host = hosts.find((e) => {
            const root = e.shadowRoot;
            return root.querySelector("canvas.captchala-picture") ||
                root.querySelector(".captchala-drag-block") ||
                root.querySelector(".captchala-trigger-control");
        });
        const root = host?.shadowRoot;
        return {
            host: Boolean(host),
            trigger: Boolean(root?.querySelector(".captchala-trigger-control")),
            hasCanvas: Boolean(root?.querySelector("canvas.captchala-picture")),
            hasDrag: Boolean(root?.querySelector(".captchala-drag-block")),
            type: window.__challenge?.data?.display_type || window.__captchaType || null,
            token: Boolean(window.__captchaToken)
        };
    });
}

async function dumpCaptchaState(page, prefix)
{
    if (dumpedStates.has(prefix)) return;
    dumpedStates.add(prefix);
    const dump = await page.evaluate(() => {
        const safe = (value, depth = 0, seen = new WeakSet()) => {
            if (value == null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
                return typeof value === "string" && value.length > 400 ? `${value.slice(0, 400)}…` : value;
            }
            if (typeof value === "bigint") return String(value);
            if (typeof value === "function") return "[function]";
            if (typeof value !== "object") return String(value);
            if (seen.has(value)) return "[circular]";
            seen.add(value);
            if (depth > 3) return "[depth]";
            if (Array.isArray(value)) return value.slice(0, 30).map((item) => safe(item, depth + 1, seen));
            if (value instanceof Element || value instanceof Node || value instanceof Window) return "[dom]";
            if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return `[binary:${value.byteLength || value.length}]`;
            const out = {};
            let keys = [];
            try { keys = Object.keys(value).slice(0, 60); } catch { return "[keys-throw]"; }
            for (const key of keys) {
                try { out[key] = safe(value[key], depth + 1, seen); }
                catch { out[key] = "[throw]"; }
            }
            return out;
        };
        const host = [...document.querySelectorAll("*")].find(
            (e) => e.shadowRoot && e.shadowRoot.querySelector("canvas.captchala-picture")
        );
        const components = [];
        let vm = host?.__vueParentComponent || null;
        let level = 0;
        while (vm && level < 8) {
            let name = "";
            try { name = vm.type?.name || vm.type?.__name || vm.type?.__file || String(vm.type || "").slice(0, 80); }
            catch { name = "[type-throw]"; }
            components.push({
                level,
                name,
                setupState: safe(vm.setupState || {}),
                data: safe(vm.data || {}),
                props: safe(vm.props || {}),
                attrs: safe(vm.attrs || {}),
                ctxKeys: safe(Object.keys(vm.ctx || {}).slice(0, 60))
            });
            vm = vm.parent;
            level++;
        }
        return {
            challenge: safe(window.__challenge || {}),
            token: Boolean(window.__captchaToken),
            answer: window.__captchaAnswer || null,
            captchaType: window.__captchaType || null,
            passToken: Boolean(window.__passToken),
            hostTag: host ? host.tagName : null,
            shadowHtml: host?.shadowRoot?.innerHTML?.slice(0, 4000) || null,
            components
        };
    });
    fs.writeFileSync(`${OUT}\\${prefix}-vue-state.json`, JSON.stringify(dump, null, 2));
    say(`[${prefix}] vue-state guardado componentes=${dump.components.length}`);
}

async function hasToken(page)
{
    return page.evaluate(() => Boolean(window.__captchaToken));
}

async function solveSlider(page, prefix)
{
    const data = await page.evaluate(() => {
        const host = [...document.querySelectorAll("*")].find(
            (e) => e.shadowRoot && e.shadowRoot.querySelector("canvas.captchala-picture")
        );
        const root = host?.shadowRoot;
        const canvas = root?.querySelector("canvas.captchala-picture");
        const img = root?.querySelector(".captchala-drag-block img") || root?.querySelector("img");
        const handle = root?.querySelector(".captchala-drag-block");
        if (!canvas || !img || !handle) return null;
        return {
            canvas: canvas.toDataURL("image/png"),
            piece: img.src,
            canvasRect: canvas.getBoundingClientRect().toJSON(),
            imgRect: img.getBoundingClientRect().toJSON(),
            handleRect: handle.getBoundingClientRect().toJSON()
        };
    });
    if (!data) {
        say(`[${prefix}] slider sin elementos`);
        return false;
    }
    const canvasBuf = Buffer.from(data.canvas.split(",")[1], "base64");
    let pieceBuf;
    try {
        pieceBuf = Buffer.from(await (await fetch(data.piece)).arrayBuffer());
    } catch (error) {
        say(`[${prefix}] slider piece fetch falló: ${error.message}`);
        return false;
    }
    fs.writeFileSync(`${OUT}\\${prefix}-canvas.png`, canvasBuf);
    fs.writeFileSync(`${OUT}\\${prefix}-piece.png`, pieceBuf);
    await dumpCaptchaState(page, prefix);
    const initialPieceX = data.imgRect.x - data.canvasRect.x;
    const solution = solveEdge(canvasBuf, pieceBuf, data.imgRect.y - data.canvasRect.y);
    say(`[${prefix}] slider solution=${JSON.stringify(solution.best)} initialX=${initialPieceX}`);
    if (solution.best.ox == null) return false;

    const readState = () => page.evaluate(() => {
        const host = [...document.querySelectorAll("*")].find(
            (e) => e.shadowRoot && e.shadowRoot.querySelector("canvas.captchala-picture")
        );
        const root = host?.shadowRoot;
        const canvas = root?.querySelector("canvas.captchala-picture");
        const img = root?.querySelector(".captchala-drag-block img") || root?.querySelector("img");
        const handle = root?.querySelector(".captchala-drag-block");
        if (!canvas || !img || !handle) return null;
        return {
            pieceX: img.getBoundingClientRect().x - canvas.getBoundingClientRect().x,
            handle: handle.getBoundingClientRect().toJSON()
        };
    });

    for (let attempt = 1; attempt <= 4; attempt++) {
        const state = await readState();
        if (!state) { await page.waitForTimeout(600); continue; }
        const hx = state.handle.x + state.handle.width / 2;
        const hy = state.handle.y + state.handle.height / 2;
        await page.mouse.move(hx, hy);
        await page.waitForTimeout(130);
        await page.mouse.down();
        await page.waitForTimeout(130);
        for (let i = 1; i <= 8; i++) {
            await page.mouse.move(hx + (24 * i) / 8, hy + Math.sin(i) * 0.4);
            await page.waitForTimeout(20);
        }
        await page.waitForTimeout(180);
        const probe = await readState();
        const moved = probe ? probe.pieceX - state.pieceX : 0;
        const scale = moved / 24;
        say(`[${prefix}] slider probe=${attempt} moved=${moved} scale=${scale}`);
        if (moved <= 5) {
            await page.mouse.up();
            await page.waitForTimeout(600);
            continue;
        }
        const required = (solution.best.ox - state.pieceX) / (Math.abs(scale) > 0.2 ? scale : 1);
        const steps = 26;
        for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
            await page.mouse.move(hx + 24 + (required - 24) * eased, hy + Math.sin(i * 1.7) * 1.1);
            await page.waitForTimeout(16 + (i % 3) * 5);
        }
        await page.waitForTimeout(250);
        await page.mouse.up();
        for (let i = 0; i < 24 && !(await hasToken(page)); i++) await page.waitForTimeout(500);
        return hasToken(page);
    }
    return false;
}

function buildClickCombos(lists, limit = 4000)
{
    const combinations = [];
    const walk = (level, chosen, score, used) => {
        if (combinations.length >= limit) return;
        if (level === lists.length) {
            combinations.push({ points: chosen.slice(), score });
            return;
        }
        for (const point of lists[level]) {
            if (used.has(point.p)) continue;
            used.add(point.p);
            chosen.push(point);
            walk(level + 1, chosen, score + point.score, used);
            chosen.pop();
            used.delete(point.p);
        }
    };
    walk(0, [], 0, new Set());
    combinations.sort((a, b) => b.score - a.score);
    return combinations;
}

async function pythonClickCombos(prefix, count, canvasPath, thumbPath, outPath)
{
    const script = fileURLToPath(new URL("./click_solver.py", import.meta.url));
    const python = process.env.PYTHON || "python";
    try {
        await execFileAsync(python, [script, canvasPath, thumbPath, outPath], {
            timeout: 90000,
            maxBuffer: 16 * 1024 * 1024
        });
        const solver = JSON.parse(fs.readFileSync(outPath, "utf8"));
        const points = Array.isArray(solver.points) ? solver.points : [];
        const lists = solver.order.slice(0, count).map((entry) =>
            (entry.top || []).slice(0, 4).map((top) => {
                const index = top.p != null ? top.p : top.i;
                const point = points[index] || solver.candidates?.[index];
                if (!point) return null;
                return {
                    p: `py:${index}`,
                    x: Number(point.x),
                    y: Number(point.y),
                    score: Number(top.score ?? point.score ?? 0)
                };
            }).filter((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y))
        );
        if (lists.length < count || lists.some((list) => !list.length)) return [];
        say(`[${prefix}] click python thumbs=${solver.order.length} puntos=${count}`);
        return buildClickCombos(lists);
    } catch (error) {
        say(`[${prefix}] click python solver falló: ${error.message}`);
        return [];
    }
}

async function solveClick(page, prefix)
{
    const info = await page.evaluate(() => {
        const host = [...document.querySelectorAll("*")].find(
            (e) => e.shadowRoot && e.shadowRoot.querySelector("canvas.captchala-picture")
        );
        const root = host?.shadowRoot;
        const canvas = root?.querySelector("canvas.captchala-picture");
        const data = window.__challenge?.data;
        return {
            canvas: canvas?.toDataURL("image/png") || null,
            rect: canvas?.getBoundingClientRect().toJSON() || null,
            thumbUrl: data?.payload?.thumb_url || null,
            si: data?.payload?.si || null,
            challengeId: data?.challenge_id || null,
            dotCount: data?.payload?.dot_count || data?.payload?.dotCount || data?.payload?.dots ||
                data?.payload?.count || data?.dot_count || data?.dotCount || null,
            payloadKeys: data?.payload ? Object.keys(data.payload) : [],
            payloadSample: data?.payload ? JSON.stringify(data.payload).slice(0, 1200) : null
        };
    });
    if (!info.canvas || !info.thumbUrl || !info.si || !info.challengeId) {
        say(`[${prefix}] click sin datos`);
        return false;
    }
    const canvasBuf = Buffer.from(info.canvas.split(",")[1], "base64");
    const thumbBuf = Buffer.from(await (await fetch(info.thumbUrl)).arrayBuffer());
    const canvasPng = PNG.sync.read(canvasBuf);
    const scaleX = info.rect?.width > 0 ? info.rect.width / canvasPng.width : 1;
    const scaleY = info.rect?.height > 0 ? info.rect.height / canvasPng.height : 1;
    say(`[${prefix}] click canvas=${canvasPng.width}x${canvasPng.height} rect=${info.rect?.width}x${info.rect?.height} scale=${scaleX.toFixed(3)}x${scaleY.toFixed(3)} dot=${info.dotCount || "auto"}`);
    fs.writeFileSync(`${OUT}\\${prefix}-click-canvas.png`, canvasBuf);
    fs.writeFileSync(`${OUT}\\${prefix}-click-thumb.png`, thumbBuf);
    fs.writeFileSync(`${OUT}\\${prefix}-click-info.json`, JSON.stringify({
        rect: info.rect,
        canvasWidth: PNG.sync.read(canvasBuf).width,
        canvasHeight: PNG.sync.read(canvasBuf).height,
        thumbUrl: info.thumbUrl,
        dotCount: info.dotCount,
        payloadKeys: info.payloadKeys,
        payloadSample: info.payloadSample
    }, null, 2));
    await dumpCaptchaState(page, prefix);
    const canvasPath = `${OUT}\\${prefix}-click-canvas.png`;
    const thumbPath = `${OUT}\\${prefix}-click-thumb.png`;
    const solverPath = `${OUT}\\${prefix}-python-solver.json`;
    const combinations = await pythonClickCombos(prefix, Math.max(1, Number(info.dotCount) || 4), canvasPath, thumbPath, solverPath);
    if (!combinations.length) {
        const ranked = rankCandidates(canvasBuf, thumbBuf, {
            si: info.si,
            challenge_id: info.challengeId
        }, { out: OUT });
        const count = Math.max(1, Number(info.dotCount) || ranked.thumbComps.length);
        const lists = ranked.ranked.slice(0, count).map((list) => list.slice(0, 4).map((q) => ({
            p: `js:${q.oi}`,
            x: ranked.displayCenters[q.oi].x,
            y: ranked.displayCenters[q.oi].y,
            score: Number(q.ncc) || 0
        })));
        if (lists.length < count || lists.some((list) => !list.length)) {
            say(`[${prefix}] click sin suficientes candidatos count=${count}`);
            return false;
        }
        combinations.push(...buildClickCombos(lists));
    }
    say(`[${prefix}] click puntos=${Math.max(1, Number(info.dotCount) || 4)} combinaciones=${combinations.length}`);

    for (let attempt = 0; attempt < Math.min(combinations.length, 4); attempt++) {
        await page.evaluate(() => {
            const host = [...document.querySelectorAll("*")].find(
                (e) => e.shadowRoot && e.shadowRoot.querySelector("canvas.captchala-picture")
            );
            let vm = host?.__vueParentComponent;
            while (vm) {
                try { if (typeof vm.setupState?.clear === "function") { vm.setupState.clear(); return; } } catch {}
                vm = vm.parent;
            }
        });
        await page.waitForTimeout(220);
        const points = combinations[attempt].points;
        for (const point of points) {
            await page.mouse.click(info.rect.x + point.x * scaleX, info.rect.y + point.y * scaleY);
            await page.waitForTimeout(140);
        }
        // El SDK auto-confirma 300 ms después del último punto. Confirmar a mano
        // antes genera un doble envío y quema el challenge.
        for (let i = 0; i < 14 && !(await hasToken(page)); i++) await page.waitForTimeout(400);
        if (!(await hasToken(page))) {
            try { await page.locator(".captchala-confirm-btn").first().click({ timeout: 4000 }); } catch {}
            for (let i = 0; i < 10 && !(await hasToken(page)); i++) await page.waitForTimeout(400);
        }
        if (await hasToken(page)) {
            say(`[${prefix}] click resuelto puntos=${points.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(" ")}`);
            return true;
        }
    }
    return false;
}

// ---------- intento de registro ----------

async function registerAttempt(browser, attempt)
{
    const prefix = `a${attempt}`;
    const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "en-US",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
    });
    await context.addInitScript(installHooks);
    const username = `prisma${randomId(6)}`;
    const password = `Prisma-${randomId(8)}!Aa1`;
    const did = deviceId();
    let rateLimited = false;

    try {
        const provider = process.env.MAIL_PROVIDER || "tempmaillol";
        const mailbox = provider === "mailtm"
            ? await createMailTmMailbox(attempt)
            : provider === "temp-mail"
                ? await createTempMailbox(context)
                : await createTempMailLolMailbox(context);
        say(`[${prefix}] buzón ${mailbox.kind} ${mailbox.email}`);

        const page = await context.newPage();
        const registerResponses = [];
        let verifyResolve = null;
        const verifyDone = new Promise((resolve) => { verifyResolve = resolve; });

        page.on("response", async (res) => {
            const url = res.url();
            if (/challenge\/verify/i.test(url)) verifyResolve?.();
            if (!/auth\/register/i.test(url)) return;
            let text = "";
            try { text = (await res.text()).slice(0, 2000); } catch {}
            let data = null;
            try { data = JSON.parse(text); } catch {}
            registerResponses.push({ status: res.status(), data, text });
            say(`[${prefix}] register ${res.status()} ${short(text)}`);
        });
        page.on("request", (req) => {
            if (!/captcha\.la/i.test(req.url())) return;
            const post = req.postData() || "";
            if (!post) return;
            const safePost = post.replace(/pt_[a-z0-9_-]+/gi, "pt_***");
            fs.appendFileSync(`${OUT}\\${prefix}-captcha-requests.txt`, `${req.url()}\n${safePost.slice(0, 2000)}\n\n`);
        });
        page.on("console", (msg) => {
            const text = msg.text();
            if (/too_many_failures|too many requests/i.test(text)) rateLimited = true;
            if (/RateLimit|captcha|onSuccess|error/i.test(text)) say(`[${prefix}:${msg.type()}] ${short(text)}`);
        });

        await page.route("**/auth/register", async (route) => {
            const headers = route.request().headers();
            const captchaId = headers["x-captcha-id"] || "";
            if (captchaId.startsWith("pt_")) {
                await Promise.race([verifyDone, wait(12000)]);
                await wait(700);
            }
            return route.continue();
        });

        await page.goto("https://console.yeap.cloud/register", { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(3500);
        await page.getByPlaceholder("Username").fill(username);
        await page.getByPlaceholder("Email").fill(mailbox.email);
        await page.getByPlaceholder("Password", { exact: true }).fill(password);
        await page.getByPlaceholder("Confirm password").fill(password);
        await page.getByRole("button", { name: "Register" }).first().click();
        await page.waitForTimeout(4000);

        let triggerClicked = false;
        let mode = null;
        for (let i = 0; i < 70; i++) {
            const state = await probeCaptcha(page);
            if (state.token) { mode = state.type || "token"; break; }
            if (state.hasDrag) {
                mode = state.type || "slider";
                if (await solveSlider(page, prefix)) break;
            }
            if (state.hasCanvas) {
                mode = state.type || "click";
                if (await solveClick(page, prefix)) break;
            }
            if (state.trigger && !triggerClicked) {
                triggerClicked = true;
                try { await page.locator(".captchala-trigger-control").first().click({ timeout: 5000 }); } catch {}
            }
            await page.waitForTimeout(500);
        }

        await Promise.race([verifyDone, wait(12000)]);
        await page.waitForTimeout(3500);
        const token = await hasToken(page);
        const registered = registerResponses.some((r) => r.status === 200 && r.data?.success !== false);
        const disposable = registerResponses.some((r) => /disposable/i.test(r.text));
        say(`[${prefix}] resultado mode=${mode} token=${token ? "pt_yes" : "null"} registered=${registered} disposable=${disposable}`);
        if (!token || !registered) {
            return { ok: false, reason: disposable ? "disposable" : "captcha-o-registro", rateLimited, mailbox, username, password, registerResponses };
        }

        const link = mailbox.kind === "temp-mail"
            ? await tempMailVerification(mailbox)
            : mailbox.kind === "tempmaillol"
                ? await tempMailLolVerification(mailbox)
                : await mailTmVerification(mailbox);
        say(`[${prefix}] link verificación ${link ? "encontrado" : "no encontrado"}`);
        if (link) {
            const verifyRes = await api(`${API}/auth/verify-email`, {
                method: "POST",
                did,
                body: { token: extractVerifyToken(link) }
            });
            say(`[${prefix}] verify-email ${verifyRes.status} ${short(verifyRes.text)}`);
        }
        const loginRes = await api(`${API}/auth/login`, {
            method: "POST",
            did,
            body: { username, password, cfkey: null, remember: true }
        });
        const loginToken = loginRes.data?.token || loginRes.data?.data?.token || null;
        say(`[${prefix}] login ${loginRes.status} token=${loginToken ? "pt_yes" : "null"}`);
        if (!loginToken) {
            return { ok: false, reason: "login", rateLimited, mailbox, username, password, registerResponses, loginText: short(loginRes.text) };
        }

        const credentials = {
            provider: "yeap-cloud",
            email: mailbox.email,
            username,
            password,
            consoleToken: loginToken,
            deviceId: did,
            captchaType: mode,
            createdAt: new Date().toISOString()
        };
        fs.writeFileSync(`${OUT}\\credentials.json`, JSON.stringify(credentials, null, 2));
        fs.writeFileSync(`${OUT}\\mailbox.json`, JSON.stringify({
            kind: mailbox.kind,
            email: mailbox.email,
            token: mailbox.token ? "present" : null
        }, null, 2));
        say(`[${prefix}] CREDENCIALES GUARDADAS en ${OUT}\\credentials.json`);
        return { ok: true, rateLimited, credentials };
    } catch (error) {
        say(`[${prefix}] error: ${error.message}`);
        return {
            ok: false,
            reason: `error: ${error.message}`,
            rateLimited: rateLimited || /too_many|too many requests/i.test(error.message)
        };
    } finally {
        await context.close();
    }
}

// --- Orquestador de intentos ---
// Reglas para que la corrida nunca quede trabada:
// - navegador nuevo por intento (un cierre o cuelgue no arrastra al resto),
// - tope de tiempo por intento (ATTEMPT_TIMEOUT_MS),
// - espera clasificada por motivo (rate limit largo; buzón/captcha/red cortos),
// - historial JSONL de cada intento para diagnosticar después.
const ATTEMPT_TIMEOUT_MS = Number(process.env.ATTEMPT_TIMEOUT_MS || 15 * 60 * 1000);
const HISTORY_PATH = `${OUT}\\provision-history.jsonl`;

function history(entry)
{
    try {
        fs.appendFileSync(HISTORY_PATH, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
    } catch {}
}

function withTimeout(promise, ms)
{
    let timer;
    const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, reason: "timeout", rateLimited: false }), ms);
    });
    return Promise.race([
        promise.catch((error) => ({
            ok: false,
            reason: `error: ${error.message}`,
            rateLimited: /too_many|too many requests/i.test(error.message)
        })),
        timeout
    ]).finally(() => clearTimeout(timer));
}

function backoffFor(attempt, result)
{
    if (result?.rateLimited) {
        return Number(process.env.COOLDOWN_MS || 240000);
    }
    const reason = String(result?.reason || "");
    if (/timeout/i.test(reason)) return 30000;
    if (/mailbox|temp-mail|mail\.tm|tempmail/i.test(reason)) return 5000;
    if (/captcha/i.test(reason)) return 15000;
    if (/net|ECONN|fetch/i.test(reason)) return 20000;
    return Math.min(120000, 5000 * attempt);
}

let result = null;
for (let attempt = 1; attempt <= MAX_ATTEMPTS && !result?.ok; attempt++) {
    say(`=== intento ${attempt}/${MAX_ATTEMPTS} ===`);
    const browser = await chromium.launch({
        executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        headless: true,
        args: ["--disable-blink-features=AutomationControlled"]
    });
    try {
        result = await withTimeout(registerAttempt(browser, attempt), ATTEMPT_TIMEOUT_MS);
    } finally {
        await browser.close().catch(() => {});
    }
    history({ attempt, ok: Boolean(result?.ok), reason: result?.reason || null, rateLimited: Boolean(result?.rateLimited) });
    if (!result?.ok && attempt < MAX_ATTEMPTS) {
        const delay = backoffFor(attempt, result);
        say(`intento ${attempt} sin éxito (${result?.reason || "sin detalle"}): reintento en ${Math.round(delay / 1000)}s`);
        await wait(delay);
    }
}
if (!result?.ok) {
    say("REGISTRO AUTOMÁTICO AGOTADO");
    process.exitCode = 1;
}
