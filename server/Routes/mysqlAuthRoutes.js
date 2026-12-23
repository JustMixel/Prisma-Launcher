import express from 'express';
import { getPool, query } from '../db/mysql/pool.js';
import { createHash, randomBytes } from 'node:crypto';
import { createSession, hashPassword, resolveSession, revokeAllUserSessions, revokeSession, toPublicUser, verifyPassword } from '../services/authService.js';
import { sendPasswordResetEmail, sendUsernameRecoveryEmail, sendVerificationEmail } from '../services/mailer.js';
import { rateLimit } from '../utils/rateLimit.js';
import { mintGlobalFounderAssertion, validFounderAssertionFromRequest } from '../utils/globalFounder.js';
import { profilePrivacyOf, PROFILE_PRIVACY_COLUMNS } from '../utils/profilePrivacy.js';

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
    const forgotLimit = rateLimit({ limit: 3, windowMs: 600_000, keyPrefix: 'auth-forgot' });
    const resetLimit = rateLimit({ limit: 5, windowMs: 600_000, keyPrefix: 'auth-reset' });

    // Public ID/Tag (§2.4): identificador público único, estilo @pablito6667.
    const PUBLIC_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;
    const PUBLIC_ID_CHANGE_MS = 30 * 24 * 60 * 60 * 1000;

    // dateStrings:true devuelve DATETIME sin zona: se interpreta como UTC.
    function utcTime(value) {
        if (!value) return Number.NaN;
        const text = String(value);
        return Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
    }

    router.post('/auth/login', loginLimit, tenant, async (req, res) => {
        // Acepta correo o @tag (§2.4): el username interno ya no es el
        // identificador visible. `username` se mantiene por compatibilidad.
        const { username, identifier, password } = req.body || {};
        const loginId = typeof identifier === 'string'
            ? identifier
            : (typeof username === 'string' ? username : '');
        if (!loginId.trim() || typeof password !== 'string') {
            return res.status(400).json({ error: 'missing_fields' });
        }
        const cleanId = loginId.trim();
        const tag = cleanId.replace(/^@/, '');
        const rows = await query(
            `SELECT * FROM users WHERE server_id = ? AND deleted_at IS NULL
               AND (email = ? OR username = ? OR public_id = ?) LIMIT 1`,
            [req.tenant.id, cleanId.toLowerCase(), tag, tag]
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

    // Cambio de Public ID/Tag (§2.4): una vez por mes, validado acá (no sólo
    // en la UI). La clave única de la tabla corta la carrera por el mismo tag.
    router.patch('/auth/public-id', tenant, async (req, res) => {
        const session = await resolveSession(bearer(req));
        if (!session || session.server_id !== req.tenant.id) {
            return res.status(401).json({ error: 'unauthorized' });
        }
        const tag = typeof req.body?.publicId === 'string'
            ? req.body.publicId.trim().replace(/^@/, '').toLowerCase()
            : '';
        if (!PUBLIC_ID_PATTERN.test(tag)) {
            return res.status(400).json({ error: 'invalid_public_id' });
        }
        const rows = await query('SELECT * FROM users WHERE id = ? LIMIT 1', [session.id]);
        const user = rows[0];
        if (!user || user.deleted_at) {
            return res.status(404).json({ error: 'user_not_found' });
        }
        if (user.public_id === tag) {
            return res.json({ ok: true, publicId: tag, changedAt: user.public_id_changed_at });
        }
        const lastChange = utcTime(user.public_id_changed_at);
        if (Number.isFinite(lastChange) && lastChange + PUBLIC_ID_CHANGE_MS > Date.now()) {
            return res.status(429).json({
                error: 'public_id_change_too_soon',
                nextChangeAt: new Date(lastChange + PUBLIC_ID_CHANGE_MS).toISOString()
            });
        }
        try {
            // Si el username estaba sincronizado con el tag viejo, se mueve con él.
            await query(
                `UPDATE users SET public_id = ?, public_id_changed_at = UTC_TIMESTAMP(3),
                   username = IF(username = ?, ?, username) WHERE id = ?`,
                [tag, user.public_id, tag, user.id]
            );
        } catch (error) {
            if (error.code === 'ER_DUP_ENTRY') {
                return res.status(409).json({ error: 'public_id_taken' });
            }
            throw error;
        }
        return res.json({ ok: true, publicId: tag, changedAt: new Date().toISOString() });
    });

    // Registro de cuenta (modelo §156): nace pendiente (sin verificar,
    // sin activar) y el token de verificación queda hasheado con
    // expiración de 24 h. El correo sale por mailer.js (SMTP si
    // SMTP_HOST está configurado; bandeja local outbox/ en desarrollo);
    // el token sólo se expone en la respuesta con
    // PRISMA_EXPOSE_VERIFICATION_TOKEN=1.
    router.post('/auth/register', registerLimit, tenant, async (req, res) => {
        // Registro por identidad pública (§2.3/§2.4): correo, contraseña,
        // Display Name y Public ID/Tag, con privacidad inicial opcional. No se
        // pide un username tradicional: el handle interno se deriva del tag.
        const { email, password, displayName } = req.body || {};
        const legacyUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
        const rawTag = typeof req.body?.publicId === 'string' ? req.body.publicId : legacyUsername;
        const tag = rawTag.trim().replace(/^@/, '').toLowerCase();
        const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
            return res.status(400).json({ error: 'invalid_email', field: 'email' });
        }
        if (typeof password !== 'string' || password.length < 6) {
            return res.status(400).json({ error: 'invalid_password', field: 'password' });
        }
        if (!PUBLIC_ID_PATTERN.test(tag)) {
            return res.status(400).json({ error: 'invalid_public_id', field: 'publicId' });
        }
        const cleanName = typeof displayName === 'string' && displayName.trim()
            ? displayName.trim().slice(0, 120)
            : tag;

        const nextPrivacy = req.body?.privacy && typeof req.body.privacy === 'object' ? req.body.privacy : {};
        for (const key of Object.keys(PROFILE_PRIVACY_COLUMNS)) {
            if (nextPrivacy[key] !== undefined && typeof nextPrivacy[key] !== 'boolean') {
                return res.status(400).json({ error: 'invalid_privacy' });
            }
        }

        const existing = await query(
            'SELECT id, email FROM users WHERE server_id = ? AND (email = ? OR username = ? OR public_id = ?) LIMIT 1',
            [req.tenant.id, cleanEmail, tag, tag]
        );
        if (existing.length) {
            return res.status(409).json({
                error: existing[0].email === cleanEmail ? 'email_taken' : 'public_id_taken'
            });
        }

        const passwordHash = await hashPassword(password);
        const privacyColumns = Object.entries(PROFILE_PRIVACY_COLUMNS)
            .filter(([key]) => nextPrivacy[key] !== undefined);
        const columns = privacyColumns.map(([, column]) => column);
        const values = privacyColumns.map(([key]) => (nextPrivacy[key] ? 1 : 0));
        const [result] = await query(
            `INSERT INTO users (server_id, public_id, username, email, password_hash, display_name, role${columns.length ? `, ${columns.join(', ')}` : ''})
             VALUES (?, ?, ?, ?, ?, ?, 'member'${columns.length ? `, ${columns.map(() => '?').join(', ')}` : ''})`,
            [req.tenant.id, tag, tag, cleanEmail, passwordHash, cleanName, ...values]
        ).then((rows) => [rows]).catch((error) => {
            if (error.code === 'ER_DUP_ENTRY') return [{ duplicate: true }];
            throw error;
        });
        if (result.duplicate) {
            return res.status(409).json({ error: 'public_id_taken' });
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
            await sendVerificationEmail({ to: cleanEmail, username: cleanName, token });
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
        if (utcTime(found.expires_at) < Date.now()) {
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

    // Recuperación de contraseña: respuesta uniforme (no revela si la cuenta
    // existe). El código va hasheado a password_resets y vence en 1 hora.
    // La cuenta fundadora protegida entra igual: el dueño del reino demostró
    // control del buzón con el token, y el cambio corre por la conexión
    // habilitada para el trigger.
    router.post('/auth/forgot-password', forgotLimit, tenant, async (req, res) => {
        const { identifier, email } = req.body || {};
        const cleanId = typeof identifier === 'string'
            ? identifier.trim()
            : (typeof email === 'string' ? email.trim() : '');
        if (cleanId) {
            const tag = cleanId.replace(/^@/, '');
            const rows = await query(
                `SELECT * FROM users WHERE server_id = ? AND deleted_at IS NULL
                   AND (email = ? OR username = ? OR public_id = ?) LIMIT 1`,
                [req.tenant.id, cleanId.toLowerCase(), tag, tag]
            );
            const user = rows[0];
            if (user && user.email) {
                await query(
                    'UPDATE password_resets SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND used_at IS NULL',
                    [user.id]
                );
                const token = randomBytes(32).toString('base64url');
                const tokenHash = createHash('sha256').update(token).digest('hex');
                await query(
                    'INSERT INTO password_resets (server_id, user_id, token_hash, expires_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL 1 HOUR)',
                    [req.tenant.id, user.id, tokenHash]
                );
                try {
                    await sendPasswordResetEmail({
                        to: user.email,
                        username: user.display_name || user.username,
                        token,
                        link: recoverLink('pass', token)
                    });
                } catch (mailError) {
                    console.error('[mail] no se pudo enviar el restablecimiento:', mailError.message);
                }
                if (process.env.PRISMA_EXPOSE_VERIFICATION_TOKEN === '1') {
                    return res.json({ ok: true, resetToken: token });
                }
            }
        }
        return res.json({ ok: true });
    });

    // Enlace profundo del launcher para la vista de recuperación: el esquema
    // lo registra el sistema al instalar/abrir la app.
    function recoverLink(mode, token) {
        const base = String(process.env.APP_DEEP_LINK_BASE || 'prisma://recover').replace(/\/+$/, '');
        return `${base}?mode=${encodeURIComponent(mode)}&token=${encodeURIComponent(token)}`;
    }

    // Recuperación del usuario: misma respuesta exista o no la cuenta. Se
    // envía el @tag al correo registrado, nunca en la respuesta HTTP.
    router.post('/auth/recover-username', forgotLimit, tenant, async (req, res) => {
        const { identifier, email } = req.body || {};
        const cleanId = typeof identifier === 'string'
            ? identifier.trim()
            : (typeof email === 'string' ? email.trim() : '');
        if (cleanId) {
            const tag = cleanId.replace(/^@/, '');
            const rows = await query(
                `SELECT * FROM users WHERE server_id = ? AND deleted_at IS NULL
                   AND (email = ? OR username = ? OR public_id = ?) LIMIT 1`,
                [req.tenant.id, cleanId.toLowerCase(), tag, tag]
            );
            const user = rows[0];
            if (user && user.email) {
                await query(
                    'UPDATE password_resets SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND used_at IS NULL',
                    [user.id]
                );
                const token = randomBytes(32).toString('base64url');
                const tokenHash = createHash('sha256').update(token).digest('hex');
                await query(
                    'INSERT INTO password_resets (server_id, user_id, token_hash, expires_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL 1 HOUR)',
                    [req.tenant.id, user.id, tokenHash]
                );
                try {
                    await sendUsernameRecoveryEmail({
                        to: user.email,
                        username: user.display_name || user.username,
                        publicId: user.public_id,
                        token,
                        link: recoverLink('user', token)
                    });
                } catch (mailError) {
                    console.error('[mail] no se pudo enviar el usuario:', mailError.message);
                }
                if (process.env.PRISMA_EXPOSE_VERIFICATION_TOKEN === '1') {
                    return res.json({ ok: true, resetToken: token });
                }
            }
        }
        return res.json({ ok: true });
    });

    // Cambios sobre la cuenta protegida: el trigger de MySQL exige la
    // variable por conexión. La autorización la dio el token del correo.
    async function withFounderChange(user, run) {
        if (!user.is_protected_founder) {
            return run((sql, params) => query(sql, params));
        }
        const conn = await getPool().getConnection();
        try {
            await conn.query('SET @prisma_allow_protected_founder_change = 1');
            return await run(async (sql, params) => {
                const [rows] = await conn.query(sql, params);
                return rows;
            });
        } finally {
            conn.release();
        }
    }

    // Cambio de credenciales desde el enlace del correo: el token demuestra
    // control del buzón y sirve una sola vez. `username` cambia el @tag y
    // `password` la clave; si vienen los dos, cambian ambos.
    router.post('/auth/recover-credentials', resetLimit, tenant, async (req, res) => {
        const { token, username, password } = req.body || {};
        if (typeof token !== 'string' || !token.trim()) {
            return res.status(400).json({ error: 'missing_token' });
        }
        if (username === undefined && password === undefined) {
            return res.status(400).json({ error: 'missing_fields' });
        }
        let tag = '';
        if (username !== undefined) {
            tag = String(username || '').trim().replace(/^@/, '').toLowerCase();
            if (!PUBLIC_ID_PATTERN.test(tag)) {
                return res.status(400).json({ error: 'invalid_public_id', field: 'username' });
            }
        }
        if (password !== undefined && (typeof password !== 'string' || password.length < 6)) {
            return res.status(400).json({ error: 'invalid_password', field: 'password' });
        }
        const tokenHash = createHash('sha256').update(token.trim()).digest('hex');
        const rows = await query(
            `SELECT id, user_id, expires_at FROM password_resets
              WHERE server_id = ? AND token_hash = ? AND used_at IS NULL LIMIT 1`,
            [req.tenant.id, tokenHash]
        );
        const found = rows[0];
        if (!found) return res.status(400).json({ error: 'invalid_token' });
        if (utcTime(found.expires_at) < Date.now()) {
            return res.status(400).json({ error: 'expired_token' });
        }
        const user = (await query('SELECT * FROM users WHERE id = ? LIMIT 1', [found.user_id]))[0];
        if (!user || user.deleted_at) {
            return res.status(400).json({ error: 'invalid_token' });
        }
        try {
            await withFounderChange(user, async (run) => {
                if (tag) {
                    await run(
                        `UPDATE users SET public_id = ?, username = ?, public_id_changed_at = UTC_TIMESTAMP(3) WHERE id = ?`,
                        [tag, tag, user.id]
                    );
                }
                if (password !== undefined) {
                    await run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(password), user.id]);
                }
            });
        } catch (error) {
            if (error.code === 'ER_DUP_ENTRY') {
                return res.status(409).json({ error: 'public_id_taken' });
            }
            throw error;
        }
        await query('UPDATE password_resets SET used_at = UTC_TIMESTAMP(3) WHERE id = ?', [found.id]);
        await revokeAllUserSessions(user.id);
        return res.json({ ok: true, changed: { username: Boolean(tag), password: password !== undefined } });
    });

    router.post('/auth/reset-password', resetLimit, tenant, async (req, res) => {
        const { token, password } = req.body || {};
        if (typeof token !== 'string' || !token.trim()) {
            return res.status(400).json({ error: 'missing_token' });
        }
        if (typeof password !== 'string' || password.length < 6) {
            return res.status(400).json({ error: 'invalid_password', field: 'password' });
        }
        const tokenHash = createHash('sha256').update(token.trim()).digest('hex');
        const rows = await query(
            `SELECT id, user_id, expires_at FROM password_resets
              WHERE server_id = ? AND token_hash = ? AND used_at IS NULL LIMIT 1`,
            [req.tenant.id, tokenHash]
        );
        const found = rows[0];
        if (!found) return res.status(400).json({ error: 'invalid_token' });
        if (utcTime(found.expires_at) < Date.now()) {
            return res.status(400).json({ error: 'expired_token' });
        }
        const newHash = await hashPassword(password);
        const targetUser = (await query('SELECT id, is_protected_founder FROM users WHERE id = ? LIMIT 1', [found.user_id]))[0] || {};
        await withFounderChange(targetUser, (run) => run('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, found.user_id]));
        await query('UPDATE password_resets SET used_at = UTC_TIMESTAMP(3) WHERE id = ?', [found.id]);
        // Las sesiones abiertas con la clave vieja dejan de valer.
        await revokeAllUserSessions(found.user_id);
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
        const [[followers], [following], [receivedComments], [madeComments]] = await Promise.all([
            query('SELECT COUNT(*) AS n FROM user_follows WHERE followee_id = ?', [user.id]),
            query('SELECT COUNT(*) AS n FROM user_follows WHERE follower_id = ?', [user.id]),
            query('SELECT COUNT(*) AS n FROM user_profile_comments WHERE profile_user_id = ? AND deleted_at IS NULL', [user.id]),
            query('SELECT COUNT(*) AS n FROM user_profile_comments WHERE author_id = ? AND deleted_at IS NULL', [user.id])
        ]);
        return res.json({
            profile: { ...toPublicUser(user), publicId: user.public_id, privacy: profilePrivacyOf(user), publicIdChangedAt: user.public_id_changed_at },
            stats: {
                followers: followers.n,
                following: following.n,
                mods: 0,
                comments: receivedComments.n,
                // Total de comentarios que este usuario dejó en cualquier perfil.
                commentsMade: madeComments.n
            },
            following: false
        });
    });

    return router;
}
