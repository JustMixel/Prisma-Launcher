// Host externo provisional de imágenes (imgbb) mientras se define el storage
// propio (Worker/Tigris o R2). Recibe un data URL y devuelve la URL pública.
// La API key vive sólo en el entorno del servidor (IMGBB_API_KEY).
export async function hostImageDataUrl(dataUrl, { name = "" } = {}) {
    const key = String(process.env.IMGBB_API_KEY || "").trim();
    if (!key) return null;
    const match = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(String(dataUrl || ""));
    if (!match) return null;
    try {
        const body = new URLSearchParams({ image: match[2].replace(/\s+/g, "") });
        // imgbb es plano: el nombre es la única jerarquía que se puede guardar.
        if (name) body.set("name", name);
        const response = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(key)}`, {
            method: 'POST',
            body
        });
        if (!response.ok) {
            console.error('[images] imgbb respondió', response.status);
            return null;
        }
        const data = await response.json().catch(() => null);
        return data?.data?.display_url || data?.data?.url || null;
    } catch (error) {
        console.error('[images] no se pudo hospedar la imagen:', error.message);
        return null;
    }
}

// Clasifica una URL ya hospedada: el fileserver propio sirve /assets/<id>;
// cualquier otro host es externo.
export function storageKindOfUrl(value) {
    const text = String(value || '');
    if (!text) return 'external';
    if (text.startsWith('data:')) return 'dataurl-legacy';
    return /\/assets\/[A-Za-z0-9-]+\/?$/.test(text) ? 'fileserver' : 'external';
}
