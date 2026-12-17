// Reduce una imagen a un data URL acotado antes de guardarla en localStorage.
// Se usa para iconos de carpeta, personalizaciones de mods y avatares locales.
// Acota imágenes pesadas al agregarlas: un dataURL de varios MB en memoria
// rompe el arrastre y cualquier guardado posterior. Las normales pasan
// intactas; las enormes se reducen a máx. 1920px conservando el tipo.
export const OVERSIZED_DATA_URL = 8000000;

export async function boundedImageDataUrl(dataUrl)
{
    if (!dataUrl || dataUrl.length <= OVERSIZED_DATA_URL) {
        return dataUrl;
    }
    const type = dataUrl.startsWith("data:image/png") ? "image/png" : "image/jpeg";
    const shrunk = await shrinkImageDataUrl(dataUrl, { max: 1920, quality: 0.88, type });
    return shrunk || dataUrl;
}

export function shrinkImageDataUrl(source, { max = 256, quality = 0.85, type = "image/jpeg" } = {})
{
    return new Promise((resolve) => {
        const image = new Image();
        image.onload = () => {
            const largest = Math.max(image.width, image.height) || 1;
            const scale = Math.min(1, max / largest);
            const width = Math.max(1, Math.round(image.width * scale));
            const height = Math.max(1, Math.round(image.height * scale));
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d");
            if (!context) {
                resolve(source || null);
                return;
            }
            context.drawImage(image, 0, 0, width, height);
            try {
                resolve(canvas.toDataURL(type, quality));
            } catch {
                resolve(source || null);
            }
        };
        image.onerror = () => resolve(source || null);
        image.src = source;
    });
}
