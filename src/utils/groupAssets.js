export const GROUP_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];
export const GROUP_LOGO_EXTENSIONS = ["png", "gif"];
export const GROUP_LOGO_MIN_SIZE = 512;
export const GROUP_BANNER_MIN_RATIO = 1.3;
export const GROUP_BANNER_MAX_RATIO = 2.4;

export const GROUP_IMAGE_FILTERS = [
    { label: "Imágenes (*.png, *.jpg, *.jpeg, *.webp, *.gif)", extensions: GROUP_IMAGE_EXTENSIONS },
    { label: "Todos los archivos (*.*)", extensions: [] }
];

export const GROUP_LOGO_FORMAT_ERROR = "El logo debe ser una imagen PNG o GIF.";
export const GROUP_BANNER_FORMAT_ERROR = "El banner debe ser una imagen PNG, JPG, WEBP o GIF.";
export const GROUP_LOGO_SQUARE_ERROR = "El logo debe ser cuadrado (1:1).";
export const GROUP_LOGO_SIZE_ERROR = "El logo debe medir al menos 512 × 512 px.";
export const GROUP_BANNER_RATIO_ERROR = "El banner debe ser horizontal, con proporción 16:9 o similar.";
export const GROUP_IMAGE_READ_ERROR = "No se pudo leer la imagen seleccionada.";
export const GROUP_IMAGE_INVALID_ERROR = "La imagen seleccionada no es válida.";

export function getExtension(path)
{
    const match = String(path || "").trim().match(/\.([A-Za-z0-9]+)$/);
    return match ? match[1].toLowerCase() : "";
}

export function isGroupImagePath(path)
{
    return GROUP_IMAGE_EXTENSIONS.includes(getExtension(path));
}

export function readImageFile(file)
{
    return new Promise((resolve, reject) => {
        if (!file || typeof FileReader === "undefined") {
            reject(new Error("reader unavailable"));
            return;
        }

        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("read failed"));
        reader.readAsDataURL(file);
    });
}

export function readImageDimensions(dataUrl, timeoutMs = 5000)
{
    return new Promise((resolve, reject) => {
        if (typeof Image === "undefined") {
            reject(new Error("image unavailable"));
            return;
        }

        const image = new Image();
        let settled = false;

        function finish(error, dimensions)
        {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            image.onload = null;
            image.onerror = null;
            if (error) {
                reject(error);
            } else {
                resolve(dimensions);
            }
        }

        const timer = setTimeout(() => finish(new Error("timeout")), timeoutMs);
        image.onload = () => finish(null, {
            width: Number(image.naturalWidth || image.width || 0),
            height: Number(image.naturalHeight || image.height || 0)
        });
        image.onerror = () => finish(new Error("invalid image"));
        image.src = dataUrl;
    });
}

export async function validateGroupImage(path, dataUrl, kind)
{
    if (!dataUrl || !String(dataUrl).startsWith("data:image/")) {
        return GROUP_IMAGE_READ_ERROR;
    }

    const extension = getExtension(path);
    if (kind === "logo") {
        const validDataUrl = /^data:image\/(?:png|gif);base64,/i.test(dataUrl);
        if (!validDataUrl || (extension && !GROUP_LOGO_EXTENSIONS.includes(extension))) {
            return GROUP_LOGO_FORMAT_ERROR;
        }
    } else if (extension && !isGroupImagePath(path)) {
        return GROUP_BANNER_FORMAT_ERROR;
    }

    let dimensions;
    try {
        dimensions = await readImageDimensions(dataUrl);
    } catch {
        return GROUP_IMAGE_INVALID_ERROR;
    }

    if (!dimensions.width || !dimensions.height) {
        return GROUP_IMAGE_INVALID_ERROR;
    }

    if (kind === "logo") {
        if (Math.abs(dimensions.width - dimensions.height) > 1) {
            return GROUP_LOGO_SQUARE_ERROR;
        }
        if (dimensions.width < GROUP_LOGO_MIN_SIZE || dimensions.height < GROUP_LOGO_MIN_SIZE) {
            return GROUP_LOGO_SIZE_ERROR;
        }
        return "";
    }

    const ratio = dimensions.width / dimensions.height;
    if (ratio < GROUP_BANNER_MIN_RATIO || ratio > GROUP_BANNER_MAX_RATIO) {
        return GROUP_BANNER_RATIO_ERROR;
    }
    return "";
}
