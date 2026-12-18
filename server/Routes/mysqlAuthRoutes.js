import express from 'express';
import { getPool, query } from '../db/mysql/pool.js';
import { createHash, randomBytes } from 'node:crypto';
import { createSession, hashPassword, resolveSession, revokeSession, toPublicUser, verifyPassword } from '../services/authService.js';
import { sendVerificationEmail } from '../services/mailer.js';
import { rateLimit } from '../utils/rateLimit.js';
import { mintGlobalFounderAssertion, validFounderAssertionFromRequest } from '../utils/globalFounder.js';
import { profilePrivacyOf } from '../utils/profilePrivacy.js';

// Rutas de autenticación y usuarios sobre MySQL (Etapa 5). Sólo se montan
// con PRISMA_DATA_BACKEND=mysql; el resto de rutas siguen en el router
// mock hasta migrarlas por módulo. El tenant (server_id) sale de la
// instancia que atiende (slug de su server_info), nunca del body.
export default function createMysqlAuthRouter(getTenant) {
    const router = express.Router();

    async function tenant(req, res, next) {
        try {
            req.tenant = await getTenant();
            next();
        } catch (error) {
            res.status(503).json({ error: 'tenant_unavailable', message: error.message });
        }
    }

    function bearer(req) {
        const header = req.get('authorization') || '';
        return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : null;
    }

    // Límites por IP (§3): login y verificación cerrables por fuerza
    // bruta; registro y reenvío más estrictos contra alta masiva.
    const loginLimit = rateLimit({ limit: 10, windowMs: 60_000, keyPrefix: 'auth-login' });
    const founderActivateLimit = rateLimit({ limit: 5, windowMs: 600_000, keyPrefix: 'auth-founder-activate' });
    const registerLimit = rateLimit({ limit: 5, windowMs: 600_000, keyPrefix: 'auth-register' });
    const verifyLimit = rateLimit({ limit: 10, windowMs: 60_000, keyPrefix: 'auth-verify' });
    const resendLimit = rateLimit({ limit: 3, windowMs: 600_000, keyPrefix: 'auth-resend' });

    router.post('/auth/login', loginLimit, tenant, async (req, res) => {
        const { username, password } = req.body || {};
        if (typeof username !== 'string' || typeof password !== 'string') {
            return res.status(400).json({ error: 'missing_fields' });
        }
        const rows = await query(
            'SELECT * FROM users WHERE server_id = ? AND username = ? AND deleted_at IS NULL LIMIT 1',
            [req.tenant.id, username.trim()]
        );
        const user = rows[0];
        // Fundador sembrado sin contraseña: la cuenta existe pero todavía
        // no puede usarse. El cliente pide activarla con
        // POST /auth/founder-activate (aserción firmada del reino principal).
        if (user && user.is_protected_founder && user.status === 'inactive' && !user.activated_at) {
            return res.status(403).json({ error: 'founder_activation_required' });
        }
        if (!user || !(await verifyPassword(password, user.password_hash))) {
            return res.status(401).json({ error: 'invalid' });
        }
        if (user.status !== 'active') {
            return res.status(403).json({ error: 'account_suspended' });
        }
        const { token } = await createSession({
            serverId: req.tenant.id,
            userId: user.id,
            ip: req.ip,
            userAgent: req.get('user-agent')
        });
        // Aserción de fundador global (§1): sólo el emisor oficial con la
        // clave privada puede acuñarla; los demás reinos devuelven null y
        // el cliente nunca marca fundador global desde un reino externo.
        const globalFounderAssertion = mintGlobalFounderAssertion(user);
        return res.json({
            token,
            user: toPublicUser(user),
            ...(globalFounderAssertion ? { globalFounderAssertion } : {})
        });
    });

    // Activación del fundador local (§253): el reino principal ya inició
    // sesión y su aserción firmada viaja en la cabecera; este reino sólo
    // tiene la pública, así que no puede acuñarla. Sin aserción válida no
    // se toca la cuenta protegida (nunca por "conozco el username").
    router.post('/auth/founder-activate', founderActivateLimit, tenant, async (req, res) => {
        const { username, newPassword } = req.body || {};
        if (typeof username !== 'string' || typeof newPassword !== 'string') {
            return res.status(400).json({ error: 'missing_fields' });
        }
        if (newPassword.length < 8) {
            return res.status(400).json({ error: 'invalid_new_password' });
        }
        const rows = await query(
            'SELECT * FROM users WHERE server_id = ? AND username = ? AND deleted_at IS NULL LIMIT 1',
            [req.tenant.id, username.trim()]
        );
        const user = rows[0];
        if (!user || !user.is_protected_founder || user.status !== 'inactive' || user.activated_at) {
            return res.status(400).json({ error: 'invalid' });
        }
        const claims = validFounderAssertionFromRequest(req);
        if (!claims || String(claims.sub || '') !== user.username) {
            return res.status(403).json({ error: 'founder_assertion_required' });
        }
        const newHash = await hashPassword(newPassword);
        const conn = await getPool().getConnection();
        try {
            // El trigger de MySQL exige la variable por conexión; aquí ya se
            // verificó la aserción firmada del reino principal.
            await conn.query('SET @prisma_allow_protected_founder_change = 1');
            await conn.query(
                `UPDATE users SET password_hash = ?, status = 'active',
                 activated_at = UTC_TIMESTAMP(3),
                 email_verified_at = COALESCE(email_verified_at, UTC_TIMESTAMP(3))
                 WHERE id = ?`,
                [newHash, user.id]
            );
        } finally {
            conn.release();
        }
        return res.json({ ok: true });
    });

    // Registro de cuenta (modelo §156): nace pendiente (sin verificar,
    // sin activar) y el token de verificación queda hasheado con
    // expiración de 24 h. El correo sale por mailer.js (SMTP si
    // SMTP_HOST está configurado; bandeja local outbox/ en desarrollo);
    // el token sólo se expone en la respuesta con
    // PRISMA_EXPOSE_VERIFICATION_TOKEN=1.
    router.post('/auth/register', registerLimit, tenant, async (req, res) => {
        const { username, email, password, displayName } = req.body || {};
        const cleanUsername = typeof username === 'string' ? username.trim() : '';
        const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!cleanUsername || cleanUsername.length < 3 || cleanUsername.length > 64) {
            return res.status(400).json({ error: 'invalid_username', field: 'username' });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
            return res.status(400).json({ error: 'invalid_email', field: 'email' });
        }
        if (typeof password !== 'string' || password.length < 6) {
            return res.status(400).json({ error: 'invalid_password', field: 'password' });
        }
        const existing = await query(
            'SELECT id FROM users WHERE server_id = ? AND (username = ? OR email = ?) LIMIT 1',
            [req.tenant.id, cleanUsername, cleanEmail]
        );
        if (existing.length) {
            return res.status(409).json({ error: 'username_taken' });
        }

        const passwordHash = await hashPassword(password);
        const [result] = await query(
            `INSERT INTO users (server_id, public_id, username, email, password_hash, display_name, role)
             VALUES (?, ?, ?, ?, ?, ?, 'member')`,
            [
                req.tenant.id,
                `usr-${randomBytes(9).toString('base64url')}`,
                cleanUsername,
                cleanEmail,
                passwordHash,
                typeof displayName === 'string' && displayName.trim() ? displayName.trim().slice(0, 120) : cleanUsername
            ]
        ).then((rows) => [rows]).catch(async (error) => {
            if (error.code === 'ER_DUP_ENTRY') return [{ insertId: 0, duplicate: true }];
            throw error;
        });
        if (result.duplicate) {
            return res.status(409).json({ error: 'username_taken' });
        }
        const userId = result.insertId;

        const token = randomBytes(32).toString('base64url');
        const tokenHash = createHash('sha256').update(token).digest('hex');
        await query(
            'INSERT INTO email_verifications (server_id, user_id, token_hash, expires_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL 24 HOUR)',
            [req.tenant.id, userId, tokenHash]
        );

        // Envío real (§3): si falla se registra y la cuenta queda creada
        // (puede reenviar el código cuando el correo funcione).
        try {
            await sendVerificationEmail({ to: cleanEmail, username: cleanUsername, token });
        } catch (mailError) {
            console.error('[mail] no se pudo enviar la verificación:', mailError.message);
        }

        const rows = await query('SELECT * FROM users WHERE id = ? LIMIT 1', [userId]);
        const payload = { user: toPublicUser(rows[0]) };
        if (process.env.PRISMA_EXPOSE_VERIFICATION_TOKEN === '1') {
            payload.verificationToken = token;
        }
        return res.status(201).json(payload);
    });

    router.post('/auth/verify-email', verifyLimit, tenant, async (req, res) => {
        const { token } = req.body || {};
        if (typeof token !== 'string' || !token.trim()) {
            return res.status(400).json({ error: 'missing_token' });
        }
        const tokenHash = createHash('sha256').update(token.trim()).digest('hex');
        const rows = await query(
            `SELECT ev.id, ev.user_id, ev.expires_at
             FROM email_verifications ev
             WHERE ev.server_id = ? AND ev.token_hash = ? AND ev.used_at IS NULL LIMIT 1`,
            [req.tenant.id, tokenHash]
        );
        const found = rows[0];
        if (!found) return res.status(400).json({ error: 'invalid_token' });
        if (new Date(found.expires_at).getTime() < Date.now()) {
            return res.status(400).json({ error: 'expired_token' });
        }

        await query(
            `UPDATE users SET email_verified_at = UTC_TIMESTAMP(3),
             activated_at = COALESCE(activated_at, UTC_TIMESTAMP(3)) WHERE id = ?`,
            [found.user_id]
        );
        await query('UPDATE email_verifications SET used_at = UTC_TIMESTAMP(3) WHERE id = ?', [found.id]);

        const users = await query('SELECT * FROM users WHERE id = ? LIMIT 1', [found.user_id]);
        return res.json({ ok: true, user: toPublicUser(users[0]) });
    });

    // Reenvío del código: respuesta uniforme (no revela si la cuenta
    // existe ni si ya estaba verificada); sólo emite código nuevo para
    // cuentas pendientes reales.
    router.post('/auth/resend-verification', resendLimit, tenant, async (req, res) => {
        const { email, username } = req.body || {};
        const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const cleanUsername = typeof username === 'string' ? username.trim() : '';
        if (cleanEmail || cleanUsername) {
            const rows = await query(
                'SELECT * FROM users WHERE server_id = ? AND (email = ? OR username = ?) AND deleted_at IS NULL LIMIT 1',
                [req.tenant.id, cleanEmail, cleanUsername]
            );
            const user = rows[0];
            if (user && !user.email_verified_at) {
                await query(
                    'UPDATE email_verifications SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND used_at IS NULL',
                    [user.id]
                );
                const token = randomBytes(32).toString('base64url');
                const tokenHash = createHash('sha256').update(token).digest('hex');
                await query(
                    'INSERT INTO email_verifications (server_id, user_id, token_hash, expires_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL 24 HOUR)',
                    [req.tenant.id, user.id, tokenHash]
                );
                try {
                    await sendVerificationEmail({ to: user.email, username: user.username, token });
                } catch (mailError) {
                    console.error('[mail] no se pudo reenviar la verificación:', mailError.message);
                }
                if (process.env.PRISMA_EXPOSE_VERIFICATION_TOKEN === '1') {
                    return res.json({ ok: true, verificationToken: token });
                }
            }
        }
        return res.json({ ok: true });
    });

    router.get('/auth/me', tenant, async (req, res) => {
        const session = await resolveSession(bearer(req));
        if (!session || session.server_id !== req.tenant.id) {
            return res.status(401).json({ error: 'unauthorized' });
        }
        const globalFounderAssertion = mintGlobalFounderAssertion(session);
        return res.json({
            user: toPublicUser(session),
            ...(globalFounderAssertion ? { globalFounderAssertion } : {})
        });
    });

    router.post('/auth/logout', async (req, res) => {
        await revokeSession(bearer(req));
        return res.json({ ok: true });
    });

    router.get('/users', tenant, async (req, res) => {
        const rows = await query(
            'SELECT * FROM users WHERE server_id = ? AND status = ? AND deleted_at IS NULL ORDER BY username',
            [req.tenant.id, 'active']
        );
        return res.json(rows.map(toPublicUser));
    });

    router.get('/users/:userId/profile', tenant, async (req, res) => {
        const rows = await query(
            `SELECT * FROM users
             WHERE server_id = ? AND deleted_at IS NULL AND (id = ? OR public_id = ?) LIMIT 1`,
            [req.tenant.id, Number(req.params.userId) || 0, String(req.params.userId)]
        );
        const user = rows[0];
        if (!user) {
            return res.status(404).json({ error: 'user_not_found' });
        }
        const [[followers], [following]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM user_follows WHERE followee_id = ?', [user.id]),
            query('SELECT COUNT(*) AS n FROM user_follows WHERE follower_id = ?', [user.id])
        ]);
        return res.json({
            profile: { ...toPublicUser(user), privacy: profilePrivacyOf(user) },
            stats: { followers: followers.n, following: following.n, mods: 0 },
            following: false
        });
    });

    return router;
}
