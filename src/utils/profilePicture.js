const PICTURE_KEY = "prisma-profile-picture";

export function readStoredPicture()
{
    try {
        return localStorage.getItem(PICTURE_KEY) || "";
    } catch {
        return "";
    }
}

export function writeStoredPicture(dataUrl)
{
    try {
        if (dataUrl) {
            localStorage.setItem(PICTURE_KEY, dataUrl);
        } else {
            localStorage.removeItem(PICTURE_KEY);
        }
    } catch {
        // almacenamiento no disponible
    }
}
