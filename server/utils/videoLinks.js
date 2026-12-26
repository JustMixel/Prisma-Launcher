// Validación de enlaces de video publicados en el PCN: el embed de la Store
// los abre en un iframe, así que sólo se aceptan proveedores conocidos y
// http(s). Un video explícito no se detecta por URL: se retira por moderación.
const ALLOWED_HOSTS = [
    'youtube.com',
    'youtu.be',
    'vimeo.com',
    'dailymotion.com',
    'twitch.tv'
];

export function normalizeVideoUrl(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
        const url = new URL(text);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
        const host = url.hostname.toLowerCase();
        const allowed = ALLOWED_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
        return allowed ? text : '';
    } catch {
        return '';
    }
}
