// Backfill idempotente desde las semillas mock actuales (Etapa 6,
// primera pasada): usuarios, grupos, proyecto semilla y catálogo.
// No borra ni modifica las fuentes mock; se puede correr N veces.
//
// Perfiles (§231, PRISMA_SEED_PROFILE):
// - dev (default fuera de producción): usuarios semilla con claves
//   conocidas, grupos, prj-1 con código/tester y catálogo con métricas.
// - prod: SOLO el fundador desde PRISMA_FOUNDER_USERNAME
//   (sin usuarios semilla, sin grupos, sin prj-1) y el catálogo con
//   descargas/ratings en cero. En NODE_ENV=production el perfil debe
//   declararse explícito o el script se niega a correr.
//   Sin PRISMA_FOUNDER_PASSWORD el fundador nace INACTIVO con una clave
//   aleatoria que nadie conoce: se activa al entrar (POST
//   /auth/founder-activate con la aserción firmada del reino principal) o
//   desde el host con scripts/set-founder-password.mjs.
//
// Uso (con el MySQL de desarrollo levantado):
//   $env:PRISMA_DATA_BACKEND="mysql"; node server/db/mysql/seedFromMock.mjs
import { randomBytes } from 'node:crypto';
import { query, getPool } from './pool.js';
import { runMigrations } from './runMigrations.js';
import { hashPassword } from '../../services/authService.js';
import * as catalog from '../../mock/catalog.mock-source.js';

const SLUG = process.env.PRISMA_SERVER_SLUG || 'prisma-main';
const PROFILE = (process.env.PRISMA_SEED_PROFILE
    || (process.env.NODE_ENV === 'production' ? '' : 'dev')).trim().toLowerCase();
const FOUNDER_USERNAME = (process.env.PRISMA_FOUNDER_USERNAME || '').trim();
const FOUNDER_PASSWORD = process.env.PRISMA_FOUNDER_PASSWORD || '';
// Sin contraseña explícita el fundador queda pendiente de activación.
const FOUNDER_ACTIVATION_PENDING = PROFILE === 'prod' && FOUNDER_PASSWORD.length < 8;

// MySQL DATETIME no acepta el ISO con 'T'/'Z' tal cual: se formatea en UTC.
function toSqlDateTime(value) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().replace('T', ' ').replace('Z', '');
}

function validateProfile() {
    if (PROFILE !== 'dev' && PROFILE !== 'prod') {
        throw new Error('PRISMA_SEED_PROFILE debe ser "dev" o "prod" (en producción es obligatorio declararlo).');
    }
    if (PROFILE === 'prod' && !FOUNDER_USERNAME) {
        throw new Error('Perfil prod: define PRISMA_FOUNDER_USERNAME. Nada quedó sembrado.');
    }
}

async function ensureServer() {
    const rows = await query('SELECT * FROM servers WHERE slug = ? LIMIT 1', [SLUG]);
    if (rows.length) return rows[0];
    await query(
        'INSERT INTO servers (slug, name, subtitle, protocol_version) VALUES (?, ?, ?, 1)',
        [SLUG, process.env.PRISMA_SERVER_NAME || 'Servidor Principal', process.env.PRISMA_SERVER_SUBTITLE || 'Created by Prisma']
    );
    return (await query('SELECT * FROM servers WHERE slug = ? LIMIT 1', [SLUG]))[0];
}

const SEED_USERS = [
    { username: 'dev', password: 'dev123', displayName: 'Prisma Dev', role: 'Founder' },
    { username: 'tester', password: 'tester123', displayName: 'Tester Uno', role: 'tester' },
    { username: 'tester2', password: 'tester123', displayName: 'Tester Dos', role: 'tester' },
    { username: 'admin', password: 'admin123', displayName: 'Administración', role: 'administrator' }
];

async function seedUsers(serverId, profile) {
    const seeds = profile === 'prod'
        ? [{
            username: FOUNDER_USERNAME,
            // Pendiente de activación: clave aleatoria imposible de adivinar
            // (no se imprime ni se guarda en ningún lado).
            password: FOUNDER_ACTIVATION_PENDING ? randomBytes(32).toString('base64url') : FOUNDER_PASSWORD,
            displayName: (process.env.PRISMA_FOUNDER_DISPLAY_NAME || '').trim() || FOUNDER_USERNAME,
            role: 'Founder',
            pendingActivation: FOUNDER_ACTIVATION_PENDING
        }]
        : SEED_USERS;
    const ids = new Map();
    for (const seed of seeds) {
        const passwordHash = await hashPassword(seed.password);
        if (seed.pendingActivation) {
            await query(
                `INSERT IGNORE INTO users
                 (server_id, public_id, username, password_hash, display_name, role, status)
                 VALUES (?, ?, ?, ?, ?, ?, 'inactive')`,
                [serverId, `pcn-user-${seed.username}`, seed.username,
                    passwordHash, seed.displayName, seed.role]
            );
        } else {
            await query(
                `INSERT IGNORE INTO users
                 (server_id, public_id, username, password_hash, display_name, role, email_verified_at, activated_at)
                 VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
                [serverId, `pcn-user-${seed.username}`, seed.username,
                    passwordHash, seed.displayName, seed.role]
            );
        }
        const rows = await query(
            'SELECT id FROM users WHERE server_id = ? AND username = ? LIMIT 1',
            [serverId, seed.username]
        );
        ids.set(seed.username, rows[0].id);
    }
    // La cuenta fundadora de este reino nace protegida (§236): la fila
    // del fundador del perfil no puede eliminarse ni bajar de rol/estado
    // por API ni por SQL directo (triggers de la migración 018). Otros
    // fundadores locales no llevan la marca: el rol no es único.
    const founderUsername = profile === 'prod' ? FOUNDER_USERNAME : 'dev';
    const founderId = ids.get(founderUsername);
    if (founderId) {
        await query('UPDATE users SET is_protected_founder = 1 WHERE id = ?', [founderId]);
    }
    return ids;
}

async function seedGroups(serverId, userIds) {
    const dev = userIds.get('dev');
    const tester = userIds.get('tester');
    const tester2 = userIds.get('tester2');
    const groups = [
        { publicId: 'grp-1', name: 'Prisma Studios', handle: 'prisma-studios', owner: dev, members: [dev, tester2], inviteCode: 'GRP-PRISMA01', description: 'Estudio de desarrollo de Prisma Launcher.' },
        { publicId: 'grp-2', name: 'Nebula Works', handle: 'nebula-works', owner: tester2, members: [tester2, tester], inviteCode: 'GRP-NEBULA01', description: 'Proyectos colaborativos de la comunidad.' }
    ];
    for (const g of groups) {
        await query(
            `INSERT IGNORE INTO creator_groups
             (server_id, public_id, name, handle, description, owner_id, invite_code)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [serverId, g.publicId, g.name, g.handle, g.description, g.owner, g.inviteCode]
        );
        const rows = await query(
            'SELECT id FROM creator_groups WHERE server_id = ? AND public_id = ? LIMIT 1',
            [serverId, g.publicId]
        );
        for (const memberId of g.members) {
            await query(
                'INSERT IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)',
                [rows[0].id, memberId]
            );
        }
    }
}

async function seedCatalog(serverId, userIds, profile) {
    const zeroDemoMetrics = profile === 'prod';
    const producerMap = new Map();
    for (const legacy of Object.values(catalog.producers || {})) {
        await query(
            `INSERT IGNORE INTO producers (server_id, name, avatar_url, profile_url, pcn_user_id)
             VALUES (?, ?, ?, ?, ?)`,
            [serverId, legacy.name, legacy.avatar_url || null, legacy.profile_url || null,
                legacy.pcn_username ? (userIds.get(legacy.pcn_username) ?? null) : null]
        );
        const rows = await query(
            'SELECT id FROM producers WHERE server_id = ? AND name = ? LIMIT 1',
            [serverId, legacy.name]
        );
        await query('UPDATE producers SET legacy_id = ? WHERE id = ?', [legacy.id, rows[0].id]);
        producerMap.set(legacy.id, rows[0].id);
    }

    const groupMap = new Map();
    for (const legacy of Object.values(catalog.devgroups || {})) {
        await query(
            `INSERT IGNORE INTO devgroups (server_id, name, logo_url, logo_storage, profile_url)
             VALUES (?, ?, ?, 'external', ?)`,
            [serverId, legacy.name, legacy.logo_url || null, legacy.profile_url || null]
        );
        const rows = await query(
            'SELECT id FROM devgroups WHERE server_id = ? AND name = ? LIMIT 1',
            [serverId, legacy.name]
        );
        await query('UPDATE devgroups SET legacy_id = ? WHERE id = ?', [legacy.id, rows[0].id]);
        groupMap.set(legacy.id, rows[0].id);
    }

    const devId = userIds.get('dev') ?? userIds.get(FOUNDER_USERNAME);
    for (const mod of catalog.mods || []) {
        // Proyecto sintético por mod del catálogo (puente hasta la
        // unificación proyecto↔mod de la Etapa 6 completa). El dueño es el
        // usuario real del productor (producers.pcn_user_id); sin él queda
        // sin dueño y no aparece en «Tus Mods» de nadie (§6 small_notes).
        const producerLegacy = catalog.producers?.[mod.m_producerid];
        const ownerId = producerLegacy?.pcn_username
            ? (userIds.get(producerLegacy.pcn_username) ?? null)
            : null;
        await query(
            `INSERT IGNORE INTO projects
             (server_id, public_id, creator_id, name, description, visibility, legacy_version)
             VALUES (?, ?, ?, ?, ?, 'published', ?)`,
            [serverId, `prj-cat-${mod.m_id}`, ownerId, mod.m_name, mod.m_desc || null, mod.m_currentversionid ? null : null]
        );
        const [project] = await query(
            'SELECT id FROM projects WHERE server_id = ? AND public_id = ? LIMIT 1',
            [serverId, `prj-cat-${mod.m_id}`]
        );
        // Corrección idempotente para reinos ya sembrados con el dueño viejo.
        await query('UPDATE projects SET creator_id = ? WHERE id = ?', [ownerId, project.id]);

        let currentVersionDbId = null;
        for (const version of Object.values(catalog.versions || {}).filter((v) => String(v.mod_id) === String(mod.m_id))) {
            await query(
                `INSERT IGNORE INTO project_versions
                 (project_id, version, changelog, release_at, download_url, checksum, file_size, launch_config, created_by, legacy_id, summary, dependencies)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [project.id, version.version || '0.0.0', version.changelog || version.summary || null,
                    toSqlDateTime(version.released_at), version.download_url || null, version.checksum || null,
                    version.file_size || null, version.launch_config ? JSON.stringify(version.launch_config) : null, devId,
                    version.id || null, version.summary || null,
                    version.dependencies ? JSON.stringify(version.dependencies) : null]
            );
            const [row] = await query(
                'SELECT id FROM project_versions WHERE project_id = ? AND version = ? LIMIT 1',
                [project.id, version.version]
            );
            await query(
                'UPDATE project_versions SET legacy_id = ?, summary = ?, dependencies = ? WHERE id = ?',
                [version.id || null, version.summary || null,
                    version.dependencies ? JSON.stringify(version.dependencies) : null, row.id]
            );
            if (version.is_current) currentVersionDbId = row.id;
        }

        const downloadsValue = zeroDemoMetrics ? 0 : (mod.m_downloads || 0);
        const ratingAvgValue = zeroDemoMetrics ? null : (mod.m_ratingAverage ?? null);
        const ratingCountValue = zeroDemoMetrics ? 0 : (mod.m_ratingCount || 0);
        await query(
            `INSERT IGNORE INTO mods
             (server_id, legacy_id, project_id, producer_id, devgroup_id, name, description,
              current_version_id, countdown_badge, accent_color, shadow_color, downloads_count,
              release_date, legacy_rating_avg, legacy_rating_count, update_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [serverId, mod.m_id, project.id, producerMap.get(mod.m_producerid) ?? null,
                groupMap.get(mod.m_devgroupid) ?? null, mod.m_name, mod.m_desc || null,
                currentVersionDbId, mod.m_countdownbadge === false ? 0 : 1,
                mod.m_accentcolor || null, mod.m_shadowcolor || null, downloadsValue,
                toSqlDateTime(mod.m_releasedate), ratingAvgValue, ratingCountValue,
                mod.m_update ? JSON.stringify(mod.m_update) : null]
        );
        const [modRow] = await query(
            'SELECT id FROM mods WHERE server_id = ? AND legacy_id = ? LIMIT 1',
            [serverId, mod.m_id]
        );
        await query(
            `UPDATE mods SET current_version_id = ?, release_date = ?, legacy_rating_avg = ?,
             legacy_rating_count = ?, update_json = ? WHERE id = ?`,
            [currentVersionDbId, toSqlDateTime(mod.m_releasedate), ratingAvgValue,
                ratingCountValue, mod.m_update ? JSON.stringify(mod.m_update) : null, modRow.id]
        );

        const assetIds = mod.m_assetids || {};
        for (const [slot, legacyAssetId] of Object.entries(assetIds)) {
            const asset = (catalog.assets || {})[legacyAssetId];
            if (!asset) continue;
            const typeMap = { cover: 'cover', icon: 'icon', hover_background: 'hover_background', hover_music: 'hover_music' };
            const type = typeMap[slot] || 'cover';
            await query(
                `INSERT IGNORE INTO mod_assets
                 (mod_id, type, url, storage, mime_type, checksum, width, height, cache_key, legacy_id)
                 VALUES (?, ?, ?, 'external', ?, ?, ?, ?, ?, ?)`,
                [modRow.id, type, asset.url, asset.mime_type || null, asset.checksum || null,
                    asset.width || null, asset.height || null, asset.cache_key || null, legacyAssetId]
            );
            await query(
                'UPDATE mod_assets SET legacy_id = ? WHERE mod_id = ? AND type = ? AND cache_key <=> ?',
                [legacyAssetId, modRow.id, type, asset.cache_key || null]
            );
        }
    }
}

async function main() {
    validateProfile();
    await runMigrations();
    const server = await ensureServer();
    const userIds = await seedUsers(server.id, PROFILE);
    if (PROFILE === 'dev') {
        await seedGroups(server.id, userIds);
        // Proyecto semilla del PCN (prj-1) mínimo viable.
        const devId = userIds.get('dev');
        await query(
            `INSERT IGNORE INTO projects
             (server_id, public_id, creator_id, name, description, category, visibility, legacy_version)
             VALUES (?, 'prj-1', ?, 'Proyecto Prisma: Testeo', 'Proyecto oculto de prueba para el flujo de códigos de la Creator Network.', 'Total Conversion', 'hidden', '0.9.0')`,
            [server.id, devId]
        );
        const [prj] = await query(
            'SELECT id FROM projects WHERE server_id = ? AND public_id = ? LIMIT 1',
            [server.id, 'prj-1']
        );
        if (prj) {
            await query(
                `INSERT IGNORE INTO redeem_codes (project_id, code, max_uses, used_count, created_by)
                 VALUES (?, 'PRISMA-TEST', 100, 1, ?)`,
                [prj.id, devId]
            );
            if (userIds.get('tester')) {
                await query(
                    `INSERT IGNORE INTO project_testers (project_id, user_id, added_by) VALUES (?, ?, ?)`,
                    [prj.id, userIds.get('tester'), devId]
                );
            }
        }
    }
    await seedCatalog(server.id, userIds, PROFILE);

    const [users] = await getPool().query('SELECT COUNT(*) AS n FROM users WHERE server_id = ?', [server.id]);
    const [mods] = await getPool().query('SELECT COUNT(*) AS n FROM mods WHERE server_id = ?', [server.id]);
    console.log(`[seed] tenant ${SLUG} perfil=${PROFILE}: usuarios=${users[0].n} mods=${mods[0].n} (idempotente, fuentes mock intactas)`);
}

main()
    .then(async () => {
        await getPool().end();
        process.exit(0);
    })
    .catch(async (error) => {
        console.error('[seed] error:', error.message);
        try { await getPool().end(); } catch {}
        process.exit(1);
    });
