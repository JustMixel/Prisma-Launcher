const SESSION_KEY = "prisma-session";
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
            // Token de sesión opaco (§221): sólo lo emite el backend
            // MySQL; en modo mock queda null y la API no lo adjunta.
            token: token ?? existing?.token ?? null
        };
        localStorage.setItem(SESSION_KEY, JSON.stringify(session));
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

export function clearSession()
{
    try {
        localStorage.removeItem(SESSION_KEY);
        notifySessionChange();
    } catch {
        // almacenamiento no disponible
    }
}
