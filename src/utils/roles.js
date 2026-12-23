// Roles visibles en el launcher. El combobox pide al Worker un token firmado
// con el rol elegido; el Worker vuelve a verificar ese token en cada endpoint.
//
// CLEANUP: poner FEATURE_ROLE_COMBO_ENABLED en false restaura el gate anterior.
// Para borrar la feature, eliminar el combobox, selectStorageRole y
// /api/auth/select-role; el flag existe sólo para hacerlo en un paso reversible.
// Release: activo pero gateado — la pestaña Dev (y el selector) sólo la ve
// el Fundador, y el Worker exige token de Fundador para emitir el cambio.
export const FEATURE_ROLE_COMBO_ENABLED = true;

export const LAUNCHER_ROLES = [
    { value: "member", label: "Miembro" },
    { value: "activated", label: "Miembro activado" },
    { value: "tester", label: "Tester" },
    { value: "developer", label: "Desarrollador" },
    { value: "administrator", label: "Administrador" },
    { value: "Founder", label: "Founder" }
];

export const DASHBOARD_ROLES = ["Founder", "developer"];

export function normalizedRole(role)
{
    const value = String(role || "").trim().toLowerCase();
    const match = LAUNCHER_ROLES.find((entry) => entry.value.toLowerCase() === value);
    return match ? match.value : "member";
}

export function roleLabel(role)
{
    const value = normalizedRole(role);
    return LAUNCHER_ROLES.find((entry) => entry.value === value)?.label || "Miembro";
}

export function canOpenDashboard(role)
{
    return DASHBOARD_ROLES.includes(normalizedRole(role));
}

// Privilegios reales: se leen del rol autenticado de la sesión, nunca del rol
// visible/editable (settings.activeRole). Un fundador puede mostrarse como
// miembro y aun así conservar el tab Dev.
export function hasFounderPrivileges(session)
{
    return normalizedRole(session?.role) === "Founder";
}

// Identidad global de fundador de Prisma (small_notes §3.5, §1 release):
// a diferencia de hasFounderPrivileges (rol dentro de un reino), el
// fundador global lo es en todos los servidores. Ningún reino puede
// crearlo: la aserción la firma sólo el emisor oficial con su clave
// Ed25519 (server/utils/globalFounder.js) y este núcleo la verifica con
// la clave pública embebida antes de marcar globalFounderVerified en la
// sesión. La lista de sujetos dice QUÉ sujeto es el confiado; la firma
// prueba que quien lo presenta realmente lo es. El chequeo local sólo
// dibuja la UI: cualquier privilegio entre reinos debe verificar la
// aserción server-side con verifyGlobalFounderAssertion() del servidor.
// Transitional: sin clave pública embebida (GLOBAL_FOUNDER_PUBLIC_KEY_X
// vacío) bastan claims bien formados — sólo para desarrollo.
// El sujeto ya no se valida contra una lista hardcodeada: la firma del emisor
// oficial es la autoridad (ver isGlobalFounder). La lista queda sólo como
// sujeto por defecto de herramientas y tests.
export const GLOBAL_FOUNDER_SUBJECTS = Object.freeze(["dev"]);
export const GLOBAL_FOUNDER_SUBJECT = GLOBAL_FOUNDER_SUBJECTS[0];
export const GLOBAL_FOUNDER_ISSUER = "prisma-official";
export const GLOBAL_FOUNDER_PUBLIC_KEY_X = "Iau8vxDx3x_3t2OtVFvA9tYA5XkMazwu-Nqn-rIQZ2c";

function base64UrlBytes(text)
{
    const normalized = String(text || "").replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function parseFounderAssertionClaims(assertion)
{
    const parts = String(assertion || "").split(".");
    if (parts.length !== 3) {
        return null;
    }
    try {
        const claims = JSON.parse(new TextDecoder().decode(base64UrlBytes(parts[1])));
        return claims && typeof claims === "object" ? claims : null;
    } catch {
        return null;
    }
}

export async function verifyGlobalFounderAssertion(assertion, publicKeyX = GLOBAL_FOUNDER_PUBLIC_KEY_X)
{
    if (!publicKeyX || typeof globalThis.crypto?.subtle?.importKey !== "function") {
        return false;
    }
    const parts = String(assertion || "").split(".");
    if (parts.length !== 3) {
        return false;
    }
    try {
        const key = await globalThis.crypto.subtle.importKey(
            "raw", base64UrlBytes(publicKeyX), { name: "Ed25519" }, false, ["verify"]);
        return await globalThis.crypto.subtle.verify(
            { name: "Ed25519" }, key,
            base64UrlBytes(parts[2]),
            new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    } catch {
        return false;
    }
}

export function isGlobalFounder(session)
{
    if (!session || typeof session.username !== "string") {
        return false;
    }
    const claims = parseFounderAssertionClaims(session.globalFounderAssertion);
    if (!claims || claims.iss !== GLOBAL_FOUNDER_ISSUER || claims.scope !== "global-founder") {
        return false;
    }
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) {
        return false;
    }
    // El claim tiene que ser de la propia sesión; que el sujeto sea quien dice
    // ser lo prueba la firma del emisor, no un nombre hardcodeado.
    if (session.username !== claims.sub) {
        return false;
    }
    if (!GLOBAL_FOUNDER_PUBLIC_KEY_X) {
        return true;
    }
    return session.globalFounderVerified === true;
}

// Administradores: por debajo del Fundador (no ven los paneles propios del
// rol Fundador, como el tab Dev). El Fundador también queda habilitado.
export function hasAdminPrivileges(session)
{
    const role = normalizedRole(session?.role);
    return role === "administrator" || role === "Founder";
}

// Rol visible dinámico para la cuenta: Fundador y Administrador conservan su
// rol; el resto cuenta como Desarrollador sólo con un proyecto publicado,
// como Tester si está testeando algún mod, y si no como miembro (activado o
// no según la sesión). El rol guardado en la cuenta no manda en estos dos
// niveles: manda la actividad real en la PCN.
export function resolveDynamicRole(session, { hasPublishedProject = false, isTesting = false } = {})
{
    const role = normalizedRole(session?.role);
    if (role === "Founder") {
        return "Founder";
    }
    if (role === "administrator") {
        return "administrator";
    }
    if (hasPublishedProject) {
        return "developer";
    }
    if (isTesting || role === "tester") {
        return "tester";
    }
    return session?.activated ? "activated" : "member";
}

export function resolveEffectiveRole(selectedRole, authenticatedRole)
{
    const chosen = FEATURE_ROLE_COMBO_ENABLED
        ? authenticatedRole || selectedRole
        : authenticatedRole;
    return normalizedRole(chosen || "member");
}
