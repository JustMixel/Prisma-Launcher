// Miniatura de un video para las tiles de media (YouTube con id reconocible,
// vacío si no hay miniatura disponible).
export function videoThumbnail(url) {
    const match = String(url || "").match(/(?:[?&]v=|youtu\.be\/|\/embed\/|\/shorts\/)([\w-]{6,})/);
    return match ? `https://img.youtube.com/vi/${match[1]}/hqdefault.jpg` : "";
}
