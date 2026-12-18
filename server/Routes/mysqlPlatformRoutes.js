import express from 'express';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { query } from '../db/mysql/pool.js';
import { getInstanceInfo, setInstanceInfo } from '../services/instanceInfo.js';
import { sessionAuth, requireSession, isPrivilegedRole } from '../utils/sessionAuth.js';

// Plataforma migrada del router mock (§223): metadatos de la instancia
// (/server/info, contrato de reinos), auto-updater del launcher
// (manifiesto + payload) y el listado de idiomas del PCN. Mismas formas
// de respuesta que el mock para no tocar el frontend.
const LANGUAGES = [
    'Español', 'English', 'Português', 'Français', 'Deutsch', 'Italiano',
    'Nederlands', 'Русский', 'Українська', 'Polski', 'Türkçe', 'Svenska',
    'Norsk', 'Dansk', 'Suomi', 'Íslenska', 'Čeština', 'Slovenčina',
    'Magyar', 'Română', 'Български', 'Ελληνικά', 'Srpski', 'Hrvatski',
    'Slovenščina', 'Lietuvių', 'Latviešu', 'Eesti', '日本語', '中文 (简体)',
    '한국어', 'العربية', 'فارسی', 'עברית', 'हिन्दी', 'বাংলা',
    'ไทย', 'Tiếng Việt', 'Bahasa Indonesia', 'Bahasa Melayu', 'Filipino',
    'Català', 'Galego', 'Euskara', 'Gaeilge', 'Cymraeg', 'Gàidhlig',
    'Esperanto'
];

function updatePayload() {
    const file = process.env.PRISMA_UPDATE_FILE || '';
    if (file && existsSync(file)) {
        return readFileSync(file);
    }
    return Buffer.from('Prisma Launcher update stub (payload de prueba del updater)\n');
}

function updateManifest(req, channel) {
    const payload = updatePayload();
    const version = channel === 'beta'
        ? (process.env.PRISMA_UPDATE_BETA_VERSION || '0.2.0')
        : (process.env.PRISMA_UPDATE_VERSION || '0.1.1');
    const host = req.get('host') || 'localhost:3000';
    return {
        version,
        notes: 'Versión de prueba del auto-updater del mock.',
        url: `${req.protocol}://${host}/api/updater/download`,
        sha256: createHash('sha256').update(payload).digest('hex'),
        mandatory: false,
        channel: channel === 'beta' ? 'beta' : 'stable'
    };
}

export default function createMysqlPlatformRouter(getTenant) {
    const router = express.Router();
    const authenticate = sessionAuth(getTenant);

    async function tenant(req, res, next) {
        try {
            req.tenant = await getTenant();
            next();
        } catch (error) {
            res.status(503).json({ error: 'tenant_unavailable', message: error.message });
        }
    }

    // Contrato de reinos: lo que el launcher sondea para saber si la
    // instancia responde y con qué nombre/protocolo.
    router.get('/server/info', tenant, (req, res) => {
        res.json(getInstanceInfo());
    });

    // Renombrar la instancia: sólo sesión con rol administrador/fundador.
    router.post('/server/info', tenant, authenticate, requireSession, (req, res) => {
        if (!isPrivilegedRole(req.sessionUser.role)) {
            return res.status(403).json({ error: 'forbidden' });
        }
        return res.json(setInstanceInfo(req.body || {}));
    });

    router.get('/updater/latest', tenant, (req, res) => {
        res.json(updateManifest(req, String(req.query.channel || 'stable')));
    });

    router.get('/updater/download', tenant, (req, res) => {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', 'attachment; filename="prisma-launcher.new.exe"');
        res.send(updatePayload());
    });

    router.get('/languages', tenant, (req, res) => {
        res.json([...LANGUAGES].sort((a, b) => a.localeCompare(b, 'es')));
    });

    // «Ignorar actualización» (§4.2 small_notes): preferencia del usuario por
    // mod (clave con reino de origen) y versión. El INSERT IGNORE con la clave
    // única evita duplicados por condiciones de carrera.
    function cleanIgnoredEntry(body) {
        const modKey = typeof body?.modKey === 'string' ? body.modKey.trim().slice(0, 255) : '';
        const version = typeof body?.version === 'string' ? body.version.trim().slice(0, 80) : '';
        return modKey && version ? { modKey, version } : null;
    }

    router.get('/library/ignored-updates', tenant, authenticate, requireSession, async (req, res) => {
        const rows = await query(
            'SELECT mod_key, mod_version FROM ignored_mod_updates WHERE server_id = ? AND user_id = ?',
            [req.tenant.id, req.sessionUser.id]
        );
        return res.json(rows.map((row) => ({ modKey: row.mod_key, version: row.mod_version })));
    });

    router.post('/library/ignored-updates', tenant, authenticate, requireSession, async (req, res) => {
        const entry = cleanIgnoredEntry(req.body);
        if (!entry) {
            return res.status(400).json({ error: 'missing_fields' });
        }
        await query(
            'INSERT IGNORE INTO ignored_mod_updates (server_id, user_id, mod_key, mod_version) VALUES (?, ?, ?, ?)',
            [req.tenant.id, req.sessionUser.id, entry.modKey, entry.version]
        );
        return res.status(201).json({ ok: true });
    });

    router.delete('/library/ignored-updates', tenant, authenticate, requireSession, async (req, res) => {
        const entry = cleanIgnoredEntry(req.body);
        if (!entry) {
            return res.status(400).json({ error: 'missing_fields' });
        }
        await query(
            'DELETE FROM ignored_mod_updates WHERE server_id = ? AND user_id = ? AND mod_key = ? AND mod_version = ?',
            [req.tenant.id, req.sessionUser.id, entry.modKey, entry.version]
        );
        return res.json({ ok: true });
    });

    return router;
}
