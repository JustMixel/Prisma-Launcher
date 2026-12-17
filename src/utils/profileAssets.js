import { getExtension, readImageDimensions, readImageFile } from "./groupAssets.js";

export const PROFILE_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];
export const PROFILE_IMAGE_MAX_LENGTH = 9_000_000;
export const PROFILE_AVATAR_MIN_SIZE = 128;
export const PROFILE_BANNER_MIN_RATIO = 1.3;
export const PROFILE_BANNER_MAX_RATIO = 2.4;

export const PROFILE_AVATAR_FORMAT_ERROR = "La foto de perfil debe ser PNG, JPG, WEBP o GIF.";
export const PROFILE_BANNER_FORMAT_ERROR = "El banner debe ser PNG, JPG, WEBP o GIF.";
export const PROFILE_AVATAR_SQUARE_ERROR = "La foto de perfil debe ser cuadrada (1:1).";
export const PROFILE_AVATAR_SIZE_ERROR = "La foto de perfil debe medir al menos 128 × 128 px.";
export const PROFILE_BANNER_RATIO_ERROR = "El banner debe ser horizontal, con proporción 16:9 o similar.";
export const PROFILE_IMAGE_READ_ERROR = "No se pudo leer la imagen seleccionada.";
export const PROFILE_IMAGE_INVALID_ERROR = "La imagen seleccionada no es válida.";
export const PROFILE_IMAGE_TOO_LARGE_ERROR = "La imagen es demasiado grande (máximo 9 MB).";

export { readImageFile };

export function isProfileImagePath(path) {
    return PROFILE_IMAGE_EXTENSIONS.includes(getExtension(path));
}

export async function validateProfileImage(path, dataUrl, kind) {
    if (!dataUrl || !String(dataUrl).startsWith("data:image/")) {
        return PROFILE_IMAGE_READ_ERROR;
    }

    const extension = getExtension(path);
    if (extension && !isProfileImagePath(path)) {
        return kind === "avatar" ? PROFILE_AVATAR_FORMAT_ERROR : PROFILE_BANNER_FORMAT_ERROR;
    }
    if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(dataUrl)) {
        return kind === "avatar" ? PROFILE_AVATAR_FORMAT_ERROR : PROFILE_BANNER_FORMAT_ERROR;
    }
    if (String(dataUrl).length > PROFILE_IMAGE_MAX_LENGTH) {
        return PROFILE_IMAGE_TOO_LARGE_ERROR;
    }

    let dimensions;
    try {
        dimensions = await readImageDimensions(dataUrl);
    } catch {
        return PROFILE_IMAGE_INVALID_ERROR;
    }

    if (!dimensions.width || !dimensions.height) {
        return PROFILE_IMAGE_INVALID_ERROR;
    }

    if (kind === "avatar") {
        if (Math.abs(dimensions.width - dimensions.height) > 1) {
            return PROFILE_AVATAR_SQUARE_ERROR;
        }
        if (dimensions.width < PROFILE_AVATAR_MIN_SIZE || dimensions.height < PROFILE_AVATAR_MIN_SIZE) {
            return PROFILE_AVATAR_SIZE_ERROR;
        }
        return "";
    }

    const ratio = dimensions.width / dimensions.height;
    if (ratio < PROFILE_BANNER_MIN_RATIO || ratio > PROFILE_BANNER_MAX_RATIO) {
        return PROFILE_BANNER_RATIO_ERROR;
    }
    return "";
}
