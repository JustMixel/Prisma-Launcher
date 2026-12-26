// Chequeo de seguridad de imágenes subidas por usuarios (perfil, mods, media,
// DLCs). Verifica que el data URL sea una imagen real y no un archivo disfrazado:
// los magic numbers tienen que coincidir con el tipo declarado, el tipo debe ser
// uno permitido (nunca SVG, que puede llevar scripts) y el tamaño y las
// dimensiones quedan acotados.
//
// No juzga el *contenido* (desnudos, gore, etc.): eso lo cubre la moderación
// humana del reino (revisión, retiro y sanciones), que es lo único que hoy
// puede aplicarse sin un clasificador externo.

const MAX_BYTES = 9 * 1024 * 1024;
const MAX_DIMENSION = 8192;

const SIGNATURES = {
    png: (bytes) => bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
    jpg: (bytes) => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
    gif: (bytes) => bytes.length > 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46,
    webp: (bytes) => bytes.length > 12
        && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
        && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
};

// Dimensiones desde la cabecera, sin decodificar la imagen completa.
function dimensionsOf(subtype, bytes) {
    try {
        if (subtype === 'png' && bytes.length >= 24) {
            return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
        }
        if (subtype === 'gif' && bytes.length >= 10) {
            return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
        }
        if (subtype === 'jpg') {
            let offset = 2;
            while (offset + 9 < bytes.length) {
                if (bytes[offset] !== 0xff) {
                    offset += 1;
                    continue;
                }
                const marker = bytes[offset + 1];
                const length = bytes.readUInt16BE(offset + 2);
                const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
                if (isFrame) {
                    return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
                }
                offset += 2 + length;
            }
        }
    } catch {
        return null;
    }
    return null;
}

export function inspectImageDataUrl(dataUrl) {
    const match = /^data:(image\/([a-z+.-]+));base64,([a-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
    if (!match) {
        return { ok: false, reason: 'invalid_image' };
    }
    const subtype = match[2].toLowerCase() === 'jpeg' ? 'jpg' : match[2].toLowerCase();
    if (!SIGNATURES[subtype]) {
        // Incluye SVG y cualquier tipo no listado.
        return { ok: false, reason: 'invalid_image' };
    }
    const bytes = Buffer.from(match[3], 'base64');
    if (!bytes.length) {
        return { ok: false, reason: 'invalid_image' };
    }
    if (bytes.length > MAX_BYTES) {
        return { ok: false, reason: 'image_too_large' };
    }
    if (!SIGNATURES[subtype](bytes)) {
        // Los bytes reales no son del tipo declarado: archivo disfrazado.
        return { ok: false, reason: 'invalid_image' };
    }
    const size = dimensionsOf(subtype, bytes);
    if (size && (size.width > MAX_DIMENSION || size.height > MAX_DIMENSION)) {
        return { ok: false, reason: 'image_too_large' };
    }
    return { ok: true, subtype, bytes: bytes.length, ...(size || {}) };
}
