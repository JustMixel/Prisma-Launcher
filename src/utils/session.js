const SESSION_KEY = "prisma-session";
const FOUNDER_ASSERTION_KEY = "prisma-founder-assertion";
const SESSION_EVENT = "prisma-session-changed";

function notifySessionChange()
{
    if (typeof window === "undefined") {
        return;
    }
    window.dispatchEvent(new Event(SESSION_EVENT));
}

export function onSessionChange(handler)
{
    if (typeof window === "undefined") {
        return () => {};
    }
    window.addEventListener(SESSION_EVENT, handler);
    return () => window.removeEventListener(SESSION_EVENT, handler);
}

export function getSession()
{
    try {
        const parsed = JSON.parse(localStorage.getItem(SESSION_KEY));
        if (!parsed || typeof parsed !== "object" || typeof parsed.username !== "string") {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export function saveSession(user, token)
{
    try {
        const existing = getSession();
        const session = {
            id: user.id,
            username: user.username,
            displayName: user.displayName || user.username,
            avatar: user.avatar || "",
            role: user.role || "member",
            activated: user.activated === true,
            globalFounder: user.globalFounder === true,
            // Aserción de fundador global firmada (§1) y su verificación
            // local contra la clave pública del núcleo (roles.js). Un
            // reino externo no puede acuñarla: sin emisor oficial, null.
            globalFounderAssertion: typeof user.globalFounderAssertion === "string"
                ? user.globalFounderAssertion
                : (existing?.globalFounderAssertion ?? null),
            globalFounderVerified: user.globalFounderVerified === true,
            // Token de sesión opaco (§221): sólo lo emite el backend
            // MySQL; en modo mock queda null y la API no lo adjunta.
            token: token ?? existing?.token ?? null
        };
        localStorage.setItem(SESSION_KEY, JSON.stringify(session));
        if (session.globalFounderAssertion) {
            saveFounderAssertion(session.globalFounderAssertion);
        }
        notifySessionChange();
        return session;
    } catch {
        return null;
    }
}

export function getSessionToken()
{
    return getSession()?.token || null;
}

// Aserción de fundador global firmada (§1): se guarda APARTE de la sesión
// para que sobreviva al logout y al cambio de reino. Es la prueba que
// permite activar la cuenta fundadora en otro reino
// (POST /auth/founder-activate); el emisor le pone vencimiento propio.
export function saveFounderAssertion(assertion)
{
    try {
        if (typeof assertion === "string" && assertion) {
            localStorage.setItem(FOUNDER_ASSERTION_KEY, assertion);
        }
    } catch {
        // almacenamiento no disponible
    }
}

export function getFounderAssertion()
{
    try {
        return localStorage.getItem(FOUNDER_ASSERTION_KEY) || null;
    } catch {
        return null;
    }
}

export function clearSession()
{
    try {
        localStorage.removeItem(SESSION_KEY);
        notifySessionChange();
    } catch {
        // almacenamiento no disponible
    }
}
