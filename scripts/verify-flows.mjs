// Verificación de flujos críticos contra un servidor REAL (§229).
// Protocolo mantenido de comportamiento para auth + publicación:
//   1. Registro -> cuenta pendiente (correo real en server/outbox/).
//   2. Pendiente: NO crea en el PCN (403 not_activated), SÍ sigue (200).
//   3. Verificación por código del outbox -> activado (token de un solo uso).
//   4. Suplantación bloqueada (401 sin sesión, 403 declarando a otro).
//   5. Publicar un proyecto con versión (URL/checksum) -> mod visible
//      en /mods -> despublicar lo oculta.
// Precondiciones: servidor en modo MySQL escuchando (default :3400) y
// el usuario semilla dev/dev123. Uso:
//   node scripts/verify-flows.mjs [baseUrl]   (default http://localhost:3400/api)
// Deja datos con prefijo provtest-*/"Proyecto VerifyFlow": limpiar con
// SQL (delete por nombre, usuario y sus filas dependientes).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const BASE = (process.argv[2] || "http://localhost:3400/api").replace(/\/$/, "");
const OUTBOX = join(process.cwd(), "server", "outbox");
let failures = 0;

function check(name, ok, detail = "") {
    console.log(`${ok ? "ok" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`);
    if (!ok) failures += 1;
}

async function call(method, path, body, token) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
}

function tokenFromOutbox(username) {
    const files = readdirSync(OUTBOX).filter((f) => f.endsWith(".txt")).sort();
    for (let i = files.length - 1; i >= 0; i--) {
        const content = readFileSync(join(OUTBOX, files[i]), "utf8");
        if (content.includes(username)) {
            const match = content.match(/es:\n\n([A-Za-z0-9_-]{20,})/);
            if (match) return match[1];
        }
    }
    return null;
}

const stamp = Date.now().toString(36);
const username = `provtest-${stamp}`;
const email = `${username}@prisma.test`;
const FIXTURE_URL = "http://localhost:3000/static/fixtures/test-mod.zip";
const FIXTURE_SHA = "b83514d3aa08148e703954c119d909d95f3191f26c06e173941f05ff20b7ca65";

const devLogin = await call("POST", "/auth/login", { username: "dev", password: "dev123" });
check("login semilla dev", devLogin.status === 200 && devLogin.data.user?.role === "Founder", `status=${devLogin.status}`);
const devToken = devLogin.data.token;

const reg = await call("POST", "/auth/register", { username, email, password: "secreto123", displayName: "Prov Test" });
check("registro nace pendiente", reg.status === 201 && reg.data.user?.activated === false, `status=${reg.status}`);
const token1 = tokenFromOutbox(username);
check("correo de verificación en outbox", Boolean(token1));

const loginPending = await call("POST", "/auth/login", { username, password: "secreto123" });
check("login pendiente entra sin activar", loginPending.status === 200 && loginPending.data.user?.activated === false);
const pendingToken = loginPending.data.token;

const blocked = await call("POST", "/creator/projects", { creator: username, name: "Proyecto Bloqueado", version: "1.0.0" }, pendingToken);
check("pendiente NO crea en el PCN", blocked.status === 403 && blocked.data.error === "not_activated", `status=${blocked.status}`);

const users = await call("GET", "/users");
const devUser = (users.data || []).find((u) => u.username === "dev");
const follow = await call("POST", `/users/${devUser.id}/follow`, { creator: username }, pendingToken);
check("pendiente SÍ puede seguir", follow.status === 200, `status=${follow.status}`);

const noAuth = await call("POST", "/creator/projects", { creator: "dev", name: "Proyecto VerifyFlow", version: "1.0.0" });
check("sin sesión no crea (401)", noAuth.status === 401, `status=${noAuth.status}`);

const spoof = await call("POST", "/creator/projects", { creator: "dev", name: "Proyecto VerifyFlow", version: "1.0.0" }, pendingToken);
check("suplantar a otro con sesión (403)", spoof.status === 403, `status=${spoof.status}`);

const verify = await call("POST", "/auth/verify-email", { token: token1 });
check("verificar activa la cuenta", verify.status === 200 && verify.data.user?.activated === true, `status=${verify.status}`);
const verifyAgain = await call("POST", "/auth/verify-email", { token: token1 });
check("token de un solo uso", verifyAgain.status === 400 && verifyAgain.data.error === "invalid_token", `status=${verifyAgain.status}`);

const activated = await call("POST", "/auth/login", { username, password: "secreto123" });
const userToken = activated.data.token;
const created = await call("POST", "/creator/projects", {
    creator: username,
    name: "Proyecto VerifyFlow",
    description: "verificación de flujos",
    version: "1.0.0",
    downloadMain: FIXTURE_URL
}, userToken);
const projectId = created.data.project?.id;
check("activado crea proyecto", created.status === 201 && Boolean(projectId), `status=${created.status} id=${projectId}`);

const version = await call("POST", `/creator/projects/${projectId}/versions`, {
    creator: username,
    version: "1.0.0",
    changelog: "primera",
    downloadUrl: FIXTURE_URL,
    checksum: FIXTURE_SHA,
    fileSize: 316
}, userToken);
const v0 = (version.data.versions || [])[0];
check("versión guarda URL/checksum/tamaño", version.status === 201 && v0?.downloadUrl === FIXTURE_URL && v0?.checksum === FIXTURE_SHA && v0?.fileSize === 316,
    `status=${version.status} url=${v0?.downloadUrl} size=${v0?.fileSize}`);

const published = await call("POST", `/creator/projects/${projectId}/visibility`, { creator: username, visibility: "published" }, userToken);
check("publicar proyecto", published.status === 200 && published.data.project?.visibility === "published", `status=${published.status}`);

const mods = await call("GET", "/mods");
const modItems = mods.data.items || mods.data.mods || mods.data || [];
const linked = (Array.isArray(modItems) ? modItems : []).find((m) => m.m_name === "Proyecto VerifyFlow");
check("mod aparece en la Store al publicar", Boolean(linked) && linked.m_link === FIXTURE_URL,
    linked ? `legacy=${linked.m_id ?? linked.id} link=${linked.m_link}` : "no encontrado");

const hidden = await call("POST", `/creator/projects/${projectId}/visibility`, { creator: username, visibility: "hidden" }, userToken);
const modsAfter = await call("GET", "/mods");
const afterItems = modsAfter.data.items || modsAfter.data.mods || modsAfter.data || [];
const stillThere = (Array.isArray(afterItems) ? afterItems : []).some((m) => m.m_name === "Proyecto VerifyFlow");
check("despublicar oculta el mod", hidden.status === 200 && !stillThere, `status=${hidden.status}`);

console.log(failures === 0 ? "\nverify-flows: TODO OK" : `\nverify-flows: ${failures} FALLOS`);
console.log(`datos creados: usuario=${username} proyecto=${projectId} (limpiar por SQL)`);
process.exit(failures === 0 ? 0 : 1);
