// Genera el par Ed25519 del fundador global firmado (§1).
// La privada queda SOLO en un archivo local gitignoreado
// (server/.secrets/founder-signing-private.pem); nunca se imprime.
// La pública (x en base64url) sí se imprime: es la que se embebe en el
// núcleo (src/utils/roles.js GLOBAL_FOUNDER_PUBLIC_KEY_X) y la que los
// demás reinos reciben por PRISMA_FOUNDER_PUBLIC_KEY_X para verificar.
//
// Uso (sólo en la máquina del emisor oficial, una vez):
//   node scripts/generate-founder-key.mjs           # se niega si ya existe
//   node scripts/generate-founder-key.mjs --force   # reemplaza la clave
// Entorno del emisor oficial: PRISMA_GLOBAL_FOUNDER_SUBJECT=dev y
// PRISMA_FOUNDER_SIGNING_KEY_PATH=<ruta a la PEM> (ver server/.env.example).
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const force = process.argv.includes('--force');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const privatePath = process.env.PRISMA_FOUNDER_SIGNING_KEY_PATH
    || join(root, 'server', '.secrets', 'founder-signing-private.pem');

if (existsSync(privatePath) && !force) {
    console.error(`Ya existe una clave en ${privatePath}. Nada se generó.`);
    console.error('Si realmente quieres rotarla (toda aserción emitida deja de servir), repite con --force.');
    process.exit(1);
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const jwk = publicKey.export({ format: 'jwk' });

mkdirSync(dirname(privatePath), { recursive: true });
writeFileSync(privatePath, String(pem), { mode: 0o600 });

console.log('Clave del emisor oficial generada.');
console.log(`Privada (local, gitignoreada, respaldar fuera del repo): ${privatePath}`);
console.log('Pública (x base64url) para embeber en src/utils/roles.js como GLOBAL_FOUNDER_PUBLIC_KEY_X:');
console.log(jwk.x);
console.log('Entorno del emisor oficial: PRISMA_GLOBAL_FOUNDER_SUBJECT=dev y PRISMA_FOUNDER_SIGNING_KEY_PATH=<la ruta de arriba>.');
console.log('Entorno de los demás reinos (sólo verifican): PRISMA_FOUNDER_PUBLIC_KEY_X=<la x de arriba>.');
