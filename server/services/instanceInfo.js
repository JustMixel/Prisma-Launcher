import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Metadatos de la instancia (contrato de reinos, small_notes §3.6/§4).
// En el backend real esto es una fila de la tabla `server_info` de la
// propia instancia; en el mock es `server/data/instance-info.json`
// (sobrescribible con PRISMA_INSTANCE_INFO_FILE). El nombre y el
// subtítulo los provee la instancia misma desde su almacén: las
// variables PRISMA_SERVER_* sólo siembran el valor inicial cuando el
// almacén todavía no existe.
const DEFAULT_INFO = {
    id: 'prisma-main',
    name: 'Servidor Principal',
    subtitle: 'Created by Prisma',
    protocolVersion: 1,
    launcherVersion: '0.1.0'
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function instanceInfoPath() {
    return process.env.PRISMA_INSTANCE_INFO_FILE
        || path.join(__dirname, '..', 'data', 'instance-info.json');
}

function cleanText(value, maxLength) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, maxLength) : '';
}

function sanitizeInfo(raw) {
    const info = raw && typeof raw === 'object' ? raw : {};
    return {
        id: cleanText(info.id, 80) || DEFAULT_INFO.id,
        name: cleanText(info.name, 80) || DEFAULT_INFO.name,
        subtitle: cleanText(info.subtitle, 120),
        protocolVersion: Number(info.protocolVersion) || DEFAULT_INFO.protocolVersion,
        launcherVersion: cleanText(info.launcherVersion, 40) || DEFAULT_INFO.launcherVersion
    };
}

function envSeed() {
    return sanitizeInfo({
        id: process.env.PRISMA_SERVER_ID,
        name: process.env.PRISMA_SERVER_NAME,
        subtitle: process.env.PRISMA_SERVER_SUBTITLE
    });
}

export function getInstanceInfo() {
    const file = instanceInfoPath();
    try {
        if (existsSync(file)) {
            return sanitizeInfo({ ...envSeed(), ...JSON.parse(readFileSync(file, 'utf8')) });
        }
    } catch {
        // almacén ilegible: cae a la semilla por entorno/defecto
    }
    return sanitizeInfo({ ...DEFAULT_INFO, ...envSeed() });
}

// Actualiza la fila de metadatos de la instancia (en producción real esto
// lo ejecuta la administración del reino, con sesión autorizada).
export function setInstanceInfo(patch) {
    const next = sanitizeInfo({ ...getInstanceInfo(), ...(patch || {}) });
    const file = instanceInfoPath();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    return next;
}
