import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { query } from '../db/mysql/pool.js';
import { hasFounderRole, isTrustedFounderSubject } from '../utils/globalFounder.js';

// Autenticación del backend MySQL (Etapa 5):
// - Contraseñas con scrypt (KDF de Node, cero dependencias nuevas):
//   formato `scrypt$N$r$p$<sal b64>$<hash b64>`.
// - Sesiones opacas revocables: el cliente guarda el token; la DB sólo
//   guarda su SHA-256. El actor de cada operación sale de la sesión,
//   nunca del body (regla §5 del spec).

const scryptAsync = promisify(scrypt);
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const KEY_LENGTH = 64;
export const SESSION_TTL_DAYS = 30;

export async function hashPassword(password) {
    const salt = randomBytes(16);
    const derived = await scryptAsync(String(password), salt, KEY_LENGTH, SCRYPT_PARAMS);
    return ['scrypt', SCRYPT_PARAMS.N, SCRYPT_PARAMS.r, SCRYPT_PARAMS.p,
        salt.toString('base64'), Buffer.from(derived).toString('base64')].join('$');
}

export async function verifyPassword(password, stored) {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') {
        return false;
    }
    const params = { N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]) };
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    const derived = await scryptAsync(String(password), salt, expected.length, params);
    return derived.length === expected.length && timingSafeEqual(Buffer.from(derived), expected);
}

export function hashToken(token) {
    return createHash('sha256').update(String(token)).digest('hex');
}

export async function createSession({ serverId, userId, ip = null, userAgent = null }) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
    await query(
        `INSERT INTO sessions (server_id, user_id, token_hash, expires_at, ip, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [serverId, userId, hashToken(token), expiresAt, ip ? String(ip).slice(0, 64) : null,
            userAgent ? String(userAgent).slice(0, 512) : null]
    );
    return { token, expiresAt };
}

export async function resolveSession(token) {
    if (!token) return null;
    const rows = await query(
        `SELECT s.id AS session_id, s.server_id, s.expires_at,
                u.id, u.server_id AS user_server_id, u.public_id, u.username, u.display_name,
                u.alias, u.avatar_url, u.banner_url, u.bio, u.role, u.is_protected_founder,
                u.email_verified_at, u.activated_at, u.status, u.deleted_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP(3) LIMIT 1`,
        [hashToken(token)]
    );
    const row = rows[0];
    if (!row || row.status !== 'active' || row.deleted_at || row.user_server_id !== row.server_id) {
        return null;
    }
    // Último uso (best-effort, no bloquea la respuesta).
    query('UPDATE sessions SET last_seen_at = UTC_TIMESTAMP(3) WHERE id = ?', [row.session_id]).catch(() => {});
    return row;
}

export async function revokeSession(token) {
    if (!token) return;
    await query('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]);
}

export async function revokeAllUserSessions(userId) {
    await query('DELETE FROM sessions WHERE user_id = ?', [userId]);
}

// Forma pública de usuario alineada con el contrato del mock
// (saveSession del frontend lee id/username/displayName/avatar/role/activated).
export function toPublicUser(row) {
    if (!row) return null;
    return {
        id: row.public_id ?? row.id,
        numericId: row.id,
        username: row.username,
        displayName: row.display_name,
        alias: row.alias || row.display_name,
        avatar: row.avatar_url || null,
        avatarStorage: row.avatar_storage || null,
        banner: row.banner_url || null,
        bannerStorage: row.banner_storage || null,
        bio: row.bio || '',
        role: row.role,
        status: row.status || 'active',
        activated: Boolean(row.activated_at),
        emailVerified: Boolean(row.email_verified_at),
        // El flag local afirma el sujeto confiado configurado en ESTE servidor
        // (env PRISMA_GLOBAL_FOUNDER_SUBJECT) o, si el nombre cambió, el rol
        // Founder del reino; la autoridad entre reinos sigue siendo la aserción
        // firmada de globalFounder.js, que el login adjunta aparte.
        globalFounder: isTrustedFounderSubject(row.username) || hasFounderRole(row)
    };
}
