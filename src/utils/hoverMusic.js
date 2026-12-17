export const HOVER_MUSIC_MAX_SECONDS = 60;

export const HOVER_MUSIC_FILTERS = [
    { label: "Hover music (*.ogg, máx. 60 s)", extensions: ["ogg"] },
    { label: "Todos los archivos (*.*)", extensions: [] }
];

export const HOVER_MUSIC_FORMAT_ERROR = "Hover music debe ser un archivo .ogg.";
export const HOVER_MUSIC_DURATION_ERROR = "Hover music no puede durar más de 60 segundos.";
export const HOVER_MUSIC_INVALID_ERROR = "El archivo .ogg de hover music no es válido.";
export const HOVER_MUSIC_READ_ERROR = "No se pudo leer el archivo de hover music.";

export function getExtension(path)
{
    const clean = String(path || "").trim();
    const match = clean.match(/\.([A-Za-z0-9]+)$/);
    return match ? match[1].toLowerCase() : "";
}

export function isOggPath(path)
{
    return getExtension(path) === "ogg";
}

export function readAudioDuration(dataUrl, timeoutMs = 4000)
{
    return new Promise((resolve, reject) => {
        if (typeof Audio === "undefined") {
            reject(new Error("Audio no disponible"));
            return;
        }

        const audio = new Audio();
        let settled = false;

        function finish(error, duration)
        {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            audio.onloadedmetadata = null;
            audio.onerror = null;
            try {
                audio.removeAttribute("src");
                audio.load();
            } catch {
                // El navegador ya liberó el recurso.
            }
            if (error) {
                reject(error);
            } else {
                resolve(duration);
            }
        }

        const timer = setTimeout(() => finish(new Error("Tiempo de espera agotado")), timeoutMs);
        audio.preload = "metadata";
        audio.onloadedmetadata = () => finish(null, audio.duration);
        audio.onerror = () => finish(new Error("Audio inválido"));
        audio.src = dataUrl;
    });
}

export async function validateHoverMusic(path, dataUrl)
{
    if (!isOggPath(path)) {
        return HOVER_MUSIC_FORMAT_ERROR;
    }
    if (!dataUrl) {
        return HOVER_MUSIC_READ_ERROR;
    }

    let duration;
    try {
        duration = await readAudioDuration(dataUrl);
    } catch {
        return HOVER_MUSIC_INVALID_ERROR;
    }

    if (!Number.isFinite(duration) || duration <= 0) {
        return HOVER_MUSIC_INVALID_ERROR;
    }
    if (duration > HOVER_MUSIC_MAX_SECONDS) {
        return HOVER_MUSIC_DURATION_ERROR;
    }
    return "";
}
