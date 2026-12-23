import { resolveSession } from '../services/authService.js';

// Autorización real (§3/§221): la identidad sale de la sesión opaca del
// servidor, nunca del cuerpo. Las rutas de escritura exigen sesión
// válida y, cuando declaran identidad (creator/author/actor en body o
// query), que coincida con la de la sesión — salvo rol
// administrador/fundador, que puede actuar en nombre de otro.
export function isPrivilegedRole(role) {
    const r = String(role || '').toLowerCase();
    return r === 'administrator' || r === 'founder';
}

// Dueño del reino: la cuenta fundadora marcada como protegida en esta
// instancia (is_protected_founder). Es la identidad que habilita las tareas
// administrativas de supremo nivel (configuración del reino, gestión del
// Newswire) más allá de un administrador común.
export function isRealmOwner(user) {
    if (!user) return false;
    const role = String(user.role || '').toLowerCase();
    if (role !== 'founder') return false;
    return user.is_protected_founder === 1 || user.is_protected_founder === true;
}

export function sessionAuth(getTenant) {
    return async (req, res, next) => {
        try {
            const header = req.get('authorization') || '';
            const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : null;
            if (!token) {
                req.sessionUser = null;
                return next();
            }
            if (!req.tenant) {
                req.tenant = await getTenant();
            }
            const session = await resolveSession(token);
            req.sessionUser = session && session.server_id === req.tenant.id ? session : null;
            return next();
        } catch (error) {
            return next(error);
        }
    };
}

export function requireSession(req, res, next) {
    if (!req.sessionUser) {
        return res.status(401).json({ error: 'unauthorized' });
    }
    return next();
}

export function claimedUsername(req) {
    const body = req.body || {};
    const value = body.creator || body.author || body.username || body.actor
        || (req.query || {}).creator || (req.query || {}).viewer || (req.query || {}).author || null;
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function requireClaimMatchesSession(req, res, next) {
    const user = req.sessionUser;
    if (!user) {
        return res.status(401).json({ error: 'unauthorized' });
    }
    const claimed = claimedUsername(req);
    if (claimed && claimed !== user.username && !isPrivilegedRole(user.role)) {
        return res.status(403).json({ error: 'forbidden' });
    }
    return next();
}
