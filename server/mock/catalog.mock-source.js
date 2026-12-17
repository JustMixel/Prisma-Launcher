// Catálogo mock del launcher. Vive fuera de las rutas para que el detalle de
// mod, las versiones y el resumen de reseñas compartan una única fuente.
//
// Todo esto es en memoria: se pierde al reiniciar el server. La persistencia
// real entra en la fase P0 (base de datos + repositorios).

const producers = {
    7: {
        id: 7,
        name: 'Mixel',
        avatar_url: null,
        profile_url: null,
        pcn_username: 'dev'
    },
    12: {
        id: 12,
        name: 'Marcelo',
        avatar_url: null,
        profile_url: null,
        pcn_username: 'tester2'
    }
};

const devgroups = {
    3: {
        id: 3,
        name: 'Prisma Interactive',
        logo_url: 'http://localhost:3000/static/placeholders/logo-96.svg',
        profile_url: null
    }
};

const assets = {
    101: {
        id: 101,
        owner_type: 'mod',
        owner_id: 1,
        type: 'cover',
        url: 'http://localhost:3000/static/placeholders/cover-mod-1.svg',
        width: 700,
        height: 1024,
        mime_type: 'image/jpeg',
        checksum: 'sha256:abc101',
        cache_key: 'mod-1-cover-v51'
    },
    102: {
        id: 102,
        owner_type: 'mod',
        owner_id: 1,
        type: 'icon',
        url: 'http://localhost:3000/static/placeholders/icon-32.svg',
        width: 32,
        height: 32,
        mime_type: 'image/png',
        checksum: 'sha256:abc102',
        cache_key: 'mod-1-icon-v51'
    },
    103: {
        id: 103,
        owner_type: 'mod',
        owner_id: 1,
        type: 'hover_background',
        url: 'http://localhost:3000/static/stranded.png',
        width: 1920,
        height: 1080,
        mime_type: 'image/jpeg',
        checksum: 'sha256:abc103',
        cache_key: 'mod-1-hover-bg-v51'
    },
    105: {
        id: 105,
        owner_type: 'mod',
        owner_id: 2,
        type: 'cover',
        url: 'http://localhost:3000/static/placeholders/cover-mod-2.svg',
        width: 700,
        height: 1024,
        mime_type: 'image/jpeg',
        checksum: 'sha256:def105',
        cache_key: 'mod-2-cover-v88'
    },
    106: {
        id: 106,
        owner_type: 'mod',
        owner_id: 2,
        type: 'icon',
        url: 'http://localhost:3000/static/placeholders/icon-32.svg',
        width: 32,
        height: 32,
        mime_type: 'image/png',
        checksum: 'sha256:def106',
        cache_key: 'mod-2-icon-v88'
    },
    107: {
        id: 107,
        owner_type: 'mod',
        owner_id: 2,
        type: 'hover_background',
        url: 'http://localhost:3000/static/stranded.png',
        width: 1920,
        height: 1080,
        mime_type: 'image/jpeg',
        checksum: 'sha256:def107',
        cache_key: 'mod-2-hover-bg-v88'
    }
};

const versions = {
    51: {
        id: 51,
        mod_id: 1,
        version: '1.2.0',
        summary: 'Balance changes and new missions.',
        changelog: 'Balance changes and new missions.\n\n- Ajuste de daño de las torretas pesadas.\n- Tres misiones secundarias nuevas en el sector Korva.\n- Corrección de la ruta de IA en los pasillos angostos.',
        released_at: '2026-11-18T19:00:00.000Z',
        download_url: 'https://prisma.example/downloads/syndicate/v1.2.0-full.zip',
        checksum: 'sha256:zip501',
        file_size: 524288000,
        dependencies: [],
        is_current: true,
        launch_config: {
            type: 'exe',
            relativePath: 'bin/Syndicate.exe',
            args: ['-windowed'],
            workingDir: '.'
        }
    },
    52: {
        id: 52,
        mod_id: 1,
        version: '1.4.0',
        name: 'The November Update',
        summary: 'Nueva campaña, mejoras de IA y balance general.',
        changelog: 'Nueva campaña, mejoras de IA y balance general.\n\nNueva campaña\n- Cinco misiones principales encadenadas con cinemáticas nuevas.\n- Dos rutas de flanqueo en el mapa galáctico.\n\nIA\n- Los escoltas ya no se quedan trabados en pasillos angostos.\n- Los enemigos de retaguardia priorizan cobertura.\n\nBalance\n- Daño de torretas pesadas reducido un 12 %.\n- La endgame ahora escala por oleadas en vez de por nivel único.',
        released_at: '2026-11-19T18:00:00.000Z',
        download_url: 'https://prisma.example/downloads/syndicate/v1.4.0-patch.zip',
        checksum: 'sha256:zip520',
        file_size: 576716800,
        dependencies: [],
        is_current: false,
        is_update: true,
        launch_config: {
            type: 'exe',
            relativePath: 'bin/Syndicate.exe',
            args: ['-windowed'],
            workingDir: '.'
        }
    },
    88: {
        id: 88,
        mod_id: 2,
        version: '2.0.1',
        summary: 'Initial release.',
        changelog: 'Initial release.\n\n- Seis circuitos nocturnos.\n- Modo carrera y contrarreloj.',
        released_at: null,
        download_url: 'https://prisma.example/downloads/neondrift/v2.0.1-full.zip',
        checksum: 'sha256:zip881',
        file_size: 268435456,
        dependencies: [],
        is_current: true,
        launch_config: {
            type: 'exe',
            relativePath: 'game/NeonDrift.exe',
            args: [],
            workingDir: 'game'
        }
    },
    89: {
        id: 89,
        mod_id: 2,
        version: '2.1.0',
        name: 'Neon Nights Update',
        summary: 'Nuevos circuitos nocturnos, autos y sistema de clima.',
        changelog: 'Nuevos circuitos nocturnos, autos y sistema de clima.\n\nCircuitos\n- Cuatro trazados nuevos con lluvia dinámica.\n\nVehículos\n- Dos autos eléctricos con frenada regenerativa.\n\nSistemas\n- El clima modifica la adherencia por tramo.\n- Corrección del temporizador en modo contrarreloj.',
        released_at: '2026-11-19T20:00:00.000Z',
        download_url: 'https://prisma.example/downloads/neondrift/v2.1.0-patch.zip',
        checksum: 'sha256:zip890',
        file_size: 314572800,
        dependencies: [],
        is_current: false,
        is_update: true,
        launch_config: {
            type: 'exe',
            relativePath: 'game/NeonDrift.exe',
            args: [],
            workingDir: 'game'
        }
    }
};

// El mock fija el lanzamiento 3 h 34 min en el futuro al arrancar. El extra de
// 59 s evita que el minuto baje a 33 durante el primer render del launcher.
const COUNTDOWN_SEED_TARGET = '2026-12-18T19:00:00.000Z';

const mods = [
    {
        m_id: 1,
        m_name: 'Syndicate: The Empire',
        m_desc: 'Un mod de estrategia espacial.',
        m_producerid: 7,
        m_devgroupid: 3,
        m_currentversionid: 51,
        m_assetids: {
            cover: 101,
            icon: 102,
            hover_background: 103,
            hover_music: null
        },
        m_releasedate: COUNTDOWN_SEED_TARGET,
        m_countdownbadge: true,
        m_status: 'published',
        m_downloads: 1200,
        m_ratingAverage: 7.5,
        m_ratingCount: 8,
        m_accentcolor: '#3a2b25',
        m_shadowcolor: '#d9cd00',
        m_tags: ['estrategia', 'espacial', 'misiones'],
        m_update: {
            version: '1.4.0',
            name: 'The November Update',
            display: 'version',
            download_url: 'https://prisma.example/downloads/syndicate/v1.4.0-patch.zip'
        }
    },
    {
        m_id: 2,
        m_name: 'Neon Drift',
        m_desc: 'Carreras nocturnas.',
        m_producerid: 12,
        m_devgroupid: null,
        m_currentversionid: 88,
        m_assetids: {
            cover: 105,
            icon: 106,
            hover_background: 107,
            hover_music: null
        },
        m_releasedate: null,
        m_countdownbadge: false,
        m_status: 'published',
        m_downloads: 340,
        m_ratingAverage: 6.0,
        m_ratingCount: 4,
        m_accentcolor: '#2b3a3a',
        m_shadowcolor: '#d9cd00',
        m_tags: ['carreras', 'arcade', 'nocturno'],
        m_update: {
            version: '2.1.0',
            name: 'Neon Nights Update',
            display: 'name',
            download_url: 'https://prisma.example/downloads/neondrift/v2.1.0-patch.zip'
        }
    }
];

// Galería y videos del detalle. Los posters y capturas son placeholders SVG locales
// que el launcher no dependa de archivos locales del server.
const media = {
    1: {
        screenshots: [
            {
                id: 901,
                mod_id: 1,
                url: 'http://localhost:3000/static/placeholders/shot-syndicate-01.svg',
                width: 1280,
                height: 720,
                caption: 'Campaña principal'
            },
            {
                id: 902,
                mod_id: 1,
                url: 'http://localhost:3000/static/placeholders/shot-syndicate-02.svg',
                width: 1280,
                height: 720,
                caption: 'Mapa galáctico'
            },
            {
                id: 903,
                mod_id: 1,
                url: 'http://localhost:3000/static/placeholders/shot-syndicate-03.svg',
                width: 1280,
                height: 720,
                caption: 'Combate táctico'
            }
        ],
        videos: [
            {
                id: 951,
                mod_id: 1,
                title: 'Trailer de lanzamiento',
                provider: 'youtube',
                url: 'https://www.youtube.com/watch?v=lyghtQ84Q-8',
                thumbnail: 'https://img.youtube.com/vi/lyghtQ84Q-8/hqdefault.jpg'
            }
        ]
    },
    2: {
        screenshots: [
            {
                id: 911,
                mod_id: 2,
                url: 'http://localhost:3000/static/placeholders/shot-neon-01.svg',
                width: 1280,
                height: 720,
                caption: 'Circuito nocturno'
            },
            {
                id: 912,
                mod_id: 2,
                url: 'http://localhost:3000/static/placeholders/shot-neon-02.svg',
                width: 1280,
                height: 720,
                caption: 'Garage'
            }
        ],
        videos: []
    }
};

function findMod(id) {
    return mods.find((mod) => mod.m_id === Number(id)) || null;
}

// Solo los mods publicados son visibles en la Store; draft/hidden se ocultan,
// igual que los ocultos por moderación administrativa.
function storeVisible(modsList = mods) {
    return modsList.filter((mod) => mod.m_status === 'published' && !mod.adminHidden);
}

function listMods() {
    return storeVisible(mods);
}

function versionsFor(modId) {
    return Object.values(versions).filter((version) => version.mod_id === Number(modId));
}

function mediaFor(modId) {
    const entry = media[Number(modId)];
    return {
        screenshots: entry ? [...entry.screenshots] : [],
        videos: entry ? [...entry.videos] : []
    };
}

function buildIncludes(modsList) {
    const producerIds = new Set();
    const devgroupIds = new Set();
    const versionIds = new Set();
    const assetIds = new Set();

    for (const mod of modsList) {
        if (mod.m_producerid !== null) {
            producerIds.add(mod.m_producerid);
        }

        if (mod.m_devgroupid !== null) {
            devgroupIds.add(mod.m_devgroupid);
        }

        versionIds.add(mod.m_currentversionid);

        for (const assetId of Object.values(mod.m_assetids)) {
            if (assetId !== null) {
                assetIds.add(assetId);
            }
        }
    }

    return {
        producers: Object.fromEntries(
            [...producerIds].map((id) => [id, producers[id]])
        ),
        devgroups: Object.fromEntries(
            [...devgroupIds].map((id) => [id, devgroups[id]])
        ),
        versions: Object.fromEntries(
            [...versionIds].map((id) => [id, versions[id]])
        ),
        assets: Object.fromEntries(
            [...assetIds].map((id) => [id, assets[id]])
        )
    };
}

function buildLegacyMod(mod) {
    const version = versions[mod.m_currentversionid];

    return {
        ID: mod.m_id,
        ...mod,
        m_cover: assets[mod.m_assetids.cover]?.url || null,
        m_hoverimage: assets[mod.m_assetids.hover_background]?.url || null,
        m_hovermusic: assets[mod.m_assetids.hover_music]?.url || null,
        m_shadowcolor: mod.m_shadowcolor || '#d9cd00',
        m_countdownbadge: mod.m_countdownbadge !== false,
        m_devgroupname: devgroups[mod.m_devgroupid]?.name || null,
        m_devgrouplogo: devgroups[mod.m_devgroupid]?.logo_url || null,
        m_producername: producers[mod.m_producerid]?.name || null,
        m_producerlogo: producers[mod.m_producerid]?.avatar_url || null,
        m_creatorusername: producers[mod.m_producerid]?.pcn_username || null,
        m_adminhidden: Boolean(mod.adminHidden),
        m_version: version?.version || null,
        m_update: mod.m_update || null,
        m_link: version?.download_url || null
    };
}

// Resumen de reseñas. El mock hereda el promedio histórico (escala 0-10) y lo
// expone en estrellas (0-5) para que el detalle no mezcle escalas.
function reviewsSummary(mod) {
    const count = Number(mod.m_ratingCount) || 0;
    const legacyAverage = Number(mod.m_ratingAverage) || 0;
    const average = count > 0 ? Math.round((legacyAverage / 2) * 10) / 10 : 0;

    return { average, count };
}

function detailFor(id) {
    const mod = findMod(id);
    if (!mod) {
        return null;
    }

    return {
        item: buildLegacyMod(mod),
        includes: buildIncludes([mod]),
        versions: versionsFor(mod.m_id),
        media: mediaFor(mod.m_id),
        reviews: reviewsSummary(mod)
    };
}

export {
    assets,
    buildIncludes,
    buildLegacyMod,
    detailFor,
    devgroups,
    findMod,
    listMods,
    media,
    mediaFor,
    mods,
    producers,
    reviewsSummary,
    storeVisible,
    versions,
    versionsFor
};
