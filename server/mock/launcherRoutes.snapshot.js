import express from 'express';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
    buildIncludes,
    buildLegacyMod,
    detailFor,
    findMod,
    listMods,
    versionsFor
} from '../data/catalog.js';
import { modReviews } from '../services/modReviews.js';
import {
    dlcItemsFor,
    findDlc,
    modMediaItemsFromDlcs,
    storeDlcsFor
} from '../services/modDlcs.js';
import { applyToCatalog, scheduleFor } from '../services/modMedia.js';
import { getInstanceInfo, setInstanceInfo } from '../services/instanceInfo.js';

const router = express.Router();

// Auto-updater (mock): manifiesto + payload servidos por el backend local.
// En producción real esto lo sirve el hosting de releases (misma forma:
// {version, notes, url, sha256, mandatory}); con PRISMA_UPDATE_FILE seteado
// el payload es ese archivo (p. ej. un exe real para probar el reemplazo).
function updatePayload() {
    const file = process.env.PRISMA_UPDATE_FILE || '';
    if (file && existsSync(file)) {
        return readFileSync(file);
    }
    return Buffer.from('Prisma Launcher update stub (payload de prueba del updater)\n');
}

function updateManifest(channel) {
    const payload = updatePayload();
    const version = channel === 'beta'
        ? (process.env.PRISMA_UPDATE_BETA_VERSION || '0.2.0')
        : (process.env.PRISMA_UPDATE_VERSION || '0.1.1');
    return {
        version,
        notes: 'Versión de prueba del auto-updater del mock.',
        url: 'http://localhost:3000/api/updater/download',
        sha256: createHash('sha256').update(payload).digest('hex'),
        mandatory: false,
        channel: channel === 'beta' ? 'beta' : 'stable'
    };
}

// Metadatos de la instancia (contrato de reinos, small_notes §3.6): el
// launcher sondea este endpoint para saber si el servidor responde, cómo
// se llama y si su versión de protocolo es compatible. El nombre y el
// subtítulo viven en el almacén de la propia instancia (la futura fila
// `server_info`; en el mock, server/data/instance-info.json).
router.get('/server/info', (req, res) => {
    res.json(getInstanceInfo());
});

// Actualiza los metadatos de la instancia. Mock: sin auth (en producción
// real lo ejecuta la administración del reino con sesión autorizada).
router.post('/server/info', (req, res) => {
    res.json(setInstanceInfo(req.body || {}));
});

router.get('/updater/latest', (req, res) => {
    res.json(updateManifest(String(req.query.channel || 'stable')));
});

router.get('/updater/download', (req, res) => {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="prisma-launcher.new.exe"');
    res.send(updatePayload());
});

// GET /api/catalog — contrato nuevo (items crudos + includes)
router.get('/catalog', (req, res) => {
    const visibleMods = listMods();

    res.json({
        items: visibleMods,
        includes: buildIncludes(visibleMods),
        meta: {
            nextCursor: null,
            etag: 'W/"mods-page-1"',
            updatedAt: '2026-11-18T18:30:00.000Z'
        }
    });
});

// GET /api/mods — contrato legacy que consumen Store, Home y Library
router.get('/mods', (req, res) => {
    res.json(listMods().map(buildLegacyMod));
});

router.get('/mods/:id/versions', (req, res) => {
    const mod = findMod(req.params.id);

    if (!mod) {
        return res.status(404).json({ error: 'mod_not_found' });
    }

    res.json({ items: versionsFor(mod.m_id) });
});

// GET /api/mods/:id — detalle completo: item legacy, includes, versiones,
// galería/videos y resumen de reseñas.
router.get('/mods/:id', (req, res) => {
    // Libera primero lo que ya cumplió su fecha, así el detalle no necesita
    // ningún proceso en segundo plano.
    applyToCatalog(req.params.id);

    const detail = detailFor(req.params.id);

    if (!detail) {
        return res.status(404).json({ error: 'mod_not_found' });
    }

    detail.media.schedule = scheduleFor(req.params.id);

    // DLCs liberados del mod: alimentan la pestaña propia y la Media principal
    // según la ubicación elegida por el creador (referencias, sin duplicar).
    const dlcs = storeDlcsFor(req.params.id).map((dlc) => ({
        ...dlc,
        rating: modReviews.summaryForKey(`dlc:${dlc.id}`)
    }));
    detail.dlcs = dlcs;

    const fromDlcs = modMediaItemsFromDlcs(req.params.id);
    const seenUrls = new Set(detail.media.screenshots.map((shot) => shot.url));
    fromDlcs.screenshots.forEach((shot) => {
        if (!seenUrls.has(shot.url)) {
            detail.media.screenshots.push(shot);
            seenUrls.add(shot.url);
        }
    });
    const seenVideos = new Set(detail.media.videos.map((video) => video.url));
    fromDlcs.videos.forEach((video) => {
        if (!seenVideos.has(video.url)) {
            detail.media.videos.push(video);
            seenVideos.add(video.url);
        }
    });

    // Las reseñas escritas mandan sobre el promedio histórico del catálogo.
    const summary = modReviews.summaryFor(detail.item.ID);
    if (summary.count > 0) {
        detail.reviews = summary;
    }

    res.json(detail);
});

// GET /api/mods/:id/reviews — listado y resumen de reseñas del mod.
router.get('/mods/:id/reviews', (req, res) => {
    const mod = findMod(req.params.id);

    if (!mod) {
        return res.status(404).json({ error: 'mod_not_found' });
    }

    res.json({
        summary: modReviews.summaryFor(mod.m_id),
        items: modReviews.listFor(mod.m_id)
    });
});

// POST /api/mods/:id/reviews — alta o actualización de la reseña del usuario.
// En el mock la identidad viaja en el cuerpo; la autorización real entra con la
// base de datos en P0.
router.post('/mods/:id/reviews', (req, res) => {
    const mod = findMod(req.params.id);

    if (!mod) {
        return res.status(404).json({ error: 'mod_not_found' });
    }

    const result = modReviews.upsert(mod.m_id, req.body);

    if (!result.ok) {
        return res.status(400).json({ error: result.error, field: result.field || null });
    }

    res.status(result.created ? 201 : 200).json({
        review: result.review,
        summary: modReviews.summaryFor(mod.m_id)
    });
});

// GET /api/dlcs/:id — vista individual del DLC con su multimedia propia.
router.get('/dlcs/:id', (req, res) => {
    const dlc = findDlc(req.params.id);

    if (!dlc) {
        return res.status(404).json({ error: 'dlc_not_found' });
    }

    res.json({
        item: {
            ...dlc,
            releaseAt: dlc.showDates ? dlc.releaseAt : '',
            items: dlcItemsFor(dlc, 'own')
        },
        rating: modReviews.summaryForKey(`dlc:${dlc.id}`)
    });
});

// GET /api/dlcs/:id/reviews — reseñas independientes del mod principal.
router.get('/dlcs/:id/reviews', (req, res) => {
    const dlc = findDlc(req.params.id);

    if (!dlc) {
        return res.status(404).json({ error: 'dlc_not_found' });
    }

    res.json({
        summary: modReviews.summaryForKey(`dlc:${dlc.id}`),
        items: modReviews.listForKey(`dlc:${dlc.id}`)
    });
});

// POST /api/dlcs/:id/reviews — alta o actualización bajo la clave del DLC.
router.post('/dlcs/:id/reviews', (req, res) => {
    const dlc = findDlc(req.params.id);

    if (!dlc) {
        return res.status(404).json({ error: 'dlc_not_found' });
    }

    const result = modReviews.upsertKey(`dlc:${dlc.id}`, req.body);

    if (!result.ok) {
        return res.status(400).json({ error: result.error, field: result.field || null });
    }

    res.status(result.created ? 201 : 200).json({
        review: result.review,
        summary: modReviews.summaryForKey(`dlc:${dlc.id}`)
    });
});

export default router;
