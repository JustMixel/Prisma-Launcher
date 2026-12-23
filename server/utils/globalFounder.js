import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Fundador global firmado (§1): a diferencia del flag `globalFounder` que
// cualquier reino puede afirmar sobre su propia fila, la aserción la firma
// SÓLO el emisor oficial (el reino principal operado por Prisma) con una
// clave Ed25519 cuya privada nunca sale de ese servidor. El núcleo del
// launcher verifica la firma con la clave pública embebida, y cada backend
// puede verificarla server-side con verifyGlobalFounderAssertion() antes
// de conceder cualquier privilegio entre reinos.
//
// Configuración (sólo en el emisor oficial):
//   PRISMA_GLOBAL_FOUNDER_SUBJECT   sujeto confiado (hoy el username "dev")
//   PRISMA_FOUNDER_SIGNING_KEY_PATH ruta a la PEM privada (o
//   PRISMA_FOUNDER_SIGNING_PRIVATE_KEY_PEM con el contenido, \n escapado)
// Generación: scripts/generate-founder-key.mjs (imprime sólo la pública).
// En los demás reinos: PRISMA_FOUNDER_PUBLIC_KEY_X=<x base64url> basta
// para verificar; sin clave privada jamás pueden acuñar una aserción.

export const GLOBAL_FOUNDER_ISSUER = 'prisma-official';
export const GLOBAL_FOUNDER_SCOPE = 'global-founder';
export const GLOBAL_FOUNDER_TTL_SECONDS = 7 * 24 * 60 * 60;

function base64url(data) {
    return Buffer.from(data).toString('base64url');
}

function fromBase64url(text) {
    return Buffer.from(String(text || ''), 'base64url');
}

export function trustedFounderSubject(env = process.env) {
    return String(env.PRISMA_GLOBAL_FOUNDER_SUBJECT || '').trim();
}

export function isTrustedFounderSubject(username, env = process.env) {
    const subject = trustedFounderSubject(env);
    return Boolean(subject) && String(username || '').trim() === subject;
}

// El rol Founder del reino también concede la identidad global: así cambiar
// el username no le quita el acceso a quien ya tiene el rol.
export function hasFounderRole(user) {
    return String(user?.role || '').trim().toLowerCase() === 'founder';
}

function loadPrivateKey(env = process.env) {
    const pem = String(env.PRISMA_FOUNDER_SIGNING_PRIVATE_KEY_PEM || '')
        .replace(/\\n/g, '\n').trim();
    if (pem) return createPrivateKey(pem);
    const path = String(env.PRISMA_FOUNDER_SIGNING_KEY_PATH || '').trim();
    if (path) return createPrivateKey(readFileSync(path, 'utf8'));
    return null;
}

function loadPublicKey(env = process.env, overrideX = null) {
    const x = String(overrideX || env.PRISMA_FOUNDER_PUBLIC_KEY_X || '').trim();
    if (!x) return null;
    return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
}

// Acuña la aserción sólo si `user` es el sujeto confiado configurado y hay
// clave privada en este servidor. Devuelve null en cualquier otro caso:
// un reino externo (sin la privada del emisor) nunca puede emitirla.
export function mintGlobalFounderAssertion(user, options = {}) {
    const env = options.env || process.env;
    const username = String(user?.username || '').trim();
    const subject = options.subject !== undefined
        ? String(options.subject || '').trim()
        : hasFounderRole(user)
            ? username
            : trustedFounderSubject(env);
    if (!subject || username !== subject) return null;
    let privateKey = options.privateKey || null;
    if (!privateKey) {
        try { privateKey = loadPrivateKey(env); } catch { return null; }
    }
    if (!privateKey) return null;
    const now = Math.floor((options.now ?? Date.now()) / 1000);
    const header = base64url(JSON.stringify({ alg: 'EdDSA', typ: 'prisma-founder' }));
    const payload = base64url(JSON.stringify({
        iss: options.issuer || GLOBAL_FOUNDER_ISSUER,
        sub: subject,
        scope: GLOBAL_FOUNDER_SCOPE,
        iat: now,
        exp: now + (options.ttlSeconds || GLOBAL_FOUNDER_TTL_SECONDS)
    }));
    const signingInput = `${header}.${payload}`;
    const signature = sign(null, Buffer.from(signingInput), privateKey);
    return `${signingInput}.${base64url(signature)}`;
}

// Decodifica los claims sin verificar la firma (sólo para inspección/UI;
// la autoridad es verifyGlobalFounderAssertion).
export function parseAssertionClaims(assertion) {
    const parts = String(assertion || '').split('.');
    if (parts.length !== 3) return null;
    try {
        const claims = JSON.parse(fromBase64url(parts[1]).toString('utf8'));
        return claims && typeof claims === 'object' ? claims : null;
    } catch {
        return null;
    }
}

// Lee la aserción de la cabecera x-prisma-founder-assertion y la
// verifica server-side (§236). La usa la protección de la cuenta
// fundadora: sin aserción válida (o sin pública configurada en este
// reino), la cuenta protegida no se toca por API.
export function validFounderAssertionFromRequest(req, options = {}) {
    const header = typeof req?.get === 'function'
        ? req.get('x-prisma-founder-assertion')
        : req?.headers?.['x-prisma-founder-assertion'];
    if (!header) return null;
    return verifyGlobalFounderAssertion(String(header).trim(), options);
}

// Verifica firma, emisor, alcance y expiración. Devuelve los claims o null.
export function verifyGlobalFounderAssertion(assertion, options = {}) {
    const env = options.env || process.env;
    const claims = parseAssertionClaims(assertion);
    if (!claims) return null;
    if (claims.iss !== (options.issuer || GLOBAL_FOUNDER_ISSUER)) return null;
    if (claims.scope !== GLOBAL_FOUNDER_SCOPE) return null;
    const now = Math.floor((options.now ?? Date.now()) / 1000);
    if (typeof claims.exp !== 'number' || claims.exp <= now) return null;
    if (typeof claims.iat === 'number' && claims.iat > now + 60) return null;
    let publicKey = options.publicKey || null;
    if (!publicKey) {
        try { publicKey = loadPublicKey(env, options.publicKeyX); } catch { return null; }
    }
    if (!publicKey) return null;
    const parts = String(assertion).split('.');
    let ok = false;
    try {
        ok = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, fromBase64url(parts[2]));
    } catch {
        return null;
    }
    return ok ? claims : null;
}
