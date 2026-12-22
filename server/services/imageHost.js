// Hosting de imágenes del launcher. Modo por entorno:
// - IMGBB_API_KEY presente: sube a imgbb (prueba / externo).
// - Sin key: guarda el archivo en disco del servidor y devuelve su URL.
// En ambos casos la base de datos guarda sólo la URL, nunca el base64.
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function assetsDir() {
    const configured = String(process.env.ASSETS_DIR || '').trim();
    return configured || path.join(__dirname, '..', 'data', 'assets');
}

export function assetsPublicBase() {
    const configured = String(process.env.ASSETS_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    return configured || 'http://localhost:3000';
}

function parseDataUrl(dataUrl) {
    const match = /^data:(image\/([a-z+.-]+));base64,(.+)$/i.exec(String(dataUrl || ''));
    if (!match) return null;
    return { mime: match[1], subtype: match[2].toLowerCase(), base64: match[3].replace(/\s+/g, '') };
}

async function hostOnImgbb(key, { base64 }, name) {
    try {
        const body = new URLSearchParams({ image: base64 });
        // imgbb es plano: el nombre es la única jerarquía que se puede guardar.
        if (name) body.set('name', name);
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

async function hostOnDisk({ subtype, base64 }) {
    const extension = subtype === 'jpeg' ? 'jpg' : (subtype.replace(/[^a-z0-9]/g, '') || 'bin');
    const id = randomUUID();
    const dir = assetsDir();
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${id}.${extension}`), Buffer.from(base64, 'base64'));
    return `${assetsPublicBase()}/assets/${id}.${extension}`;
}

export async function hostImageDataUrl(dataUrl, { name = '' } = {}) {
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return null;
    const key = String(process.env.IMGBB_API_KEY || '').trim();
    if (key) return hostOnImgbb(key, parsed, name);
    try {
        return await hostOnDisk(parsed);
    } catch (error) {
        console.error('[images] no se pudo guardar la imagen en disco:', error.message);
        return null;
    }
}

// Clasifica una URL ya hospedada: /assets/<id> es nuestro fileserver/disco;
// cualquier otro host es externo.
export function storageKindOfUrl(value) {
    const text = String(value || '');
    if (!text) return 'external';
    if (text.startsWith('data:')) return 'dataurl-legacy';
    return /\/assets\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9]+)?\/?$/.test(text) ? 'fileserver' : 'external';
}
