// Enlaces profundos de recuperación: prisma://recover?mode=<both|user|pass>&token=<token>
// El esquema lo abre el sistema operativo; en desarrollo también se acepta el
// mismo enlace pasado como ?recover=<url codificada> en la URL del webview.

export function parseRecoverLink(raw) {
    const text = String(raw || "").trim();
    if (!text) return null;
    // ?recover=<url codificada>: formato usado en la URL del webview
    const recoverParam = /^[?&]recover=([^#\s&]+)/i.exec(text);
    if (recoverParam) {
        return parseRecoverLink(decodeURIComponent(recoverParam[1]));
    }
    // Windows normaliza prisma://recover?x a prisma://recover/?x: la barra
    // antes de la query es opcional.
    const match = /(?:prisma:\/\/recover|\/recover)\/?\?([^#\s]+)/i.exec(text);
    if (!match) return null;
    const params = new URLSearchParams(match[1]);
    const token = String(params.get("token") || "").trim();
    if (!token) return null;
    const requested = String(params.get("mode") || "both").toLowerCase();
    const mode = ["both", "user", "pass"].includes(requested) ? requested : "both";
    // scope=worker cuando el enlace es del storage Worker (sin @tag ni API de PCN).
    const scope = String(params.get("scope") || "pcn").toLowerCase() === "worker" ? "worker" : "pcn";
    return { mode, token, scope };
}

export function recoverLinkFromLocation(locationLike = typeof window === "undefined" ? null : window.location) {
    if (!locationLike) return null;
    try {
        const params = new URLSearchParams(locationLike.search || "");
        const direct = params.get("recover");
        if (direct) return parseRecoverLink(direct);
        return parseRecoverLink(locationLike.href);
    } catch {
        return null;
    }
}
