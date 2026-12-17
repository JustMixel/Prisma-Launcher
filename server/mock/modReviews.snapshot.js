// Reseñas del catálogo. El mock las persiste en `server/data/mod-reviews.json`
// (ignorado por git) y las siembra la primera vez para que el detalle de
// ModView no arranque vacío.
//
// Reglas: una reseña por usuario y mod (se actualiza, no se duplica), estrellas
// enteras de 1 a 5, texto de 10 a 2000 caracteres y horas jugadas tomadas del
// registro local del launcher.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REVIEW_LIMITS = {
    minText: 10,
    maxText: 2000,
    minRating: 1,
    maxRating: 5,
    maxPlaytimeSeconds: 60 * 60 * 24 * 365 * 10
};

const MAX_AUTHOR = 48;
const MAX_USER_ID = 64;
const MAX_AVATAR = 9_000_000;

// Avatares de las reseñas sembradas. Si el archivo persistido ya existía sin
// avatar, `normalizeReview` lo completa por userId y la lista no queda vacía.
const SEED_AVATARS = {
    'seed-player-1': 'https://i.pravatar.cc/160?img=11',
    'seed-player-2': 'https://i.pravatar.cc/160?img=12',
    'seed-player-3': 'https://i.pravatar.cc/160?img=13',
    'seed-player-4': 'https://i.pravatar.cc/160?img=14',
    'seed-player-5': 'https://i.pravatar.cc/160?img=15',
    'seed-player-6': 'https://i.pravatar.cc/160?img=16',
    'seed-player-7': 'https://i.pravatar.cc/160?img=17',
    'seed-player-8': 'https://i.pravatar.cc/160?img=18',
    'seed-player-9': 'https://i.pravatar.cc/160?img=19',
    'seed-player-10': 'https://i.pravatar.cc/160?img=20',
    'seed-player-11': 'https://i.pravatar.cc/160?img=21',
    'seed-player-12': 'https://i.pravatar.cc/160?img=22'
};

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = process.env.MOD_REVIEWS_PATH
    || path.resolve(MODULE_DIR, '..', 'data', 'mod-reviews.json');

// Ocho reseñas para Syndicate (promedio 3.75 → 3.8, igual que el promedio
// histórico del catálogo) y cuatro para Neon Drift (promedio 3.0).
const SEED_REVIEWS = [
    {
        id: 'review-seed-1',
        modId: 1,
        userId: 'seed-player-1',
        author: 'Vega',
        rating: 4,
        text: 'La campaña nueva se siente mucho más trabajada que la anterior. El mapa galáctico sigue siendo el punto más fuerte, aunque la IA todavía se queda trabada en los pasillos angostos.',
        playtimeSeconds: 44640,
        createdAt: '2026-11-20T18:12:00.000Z',
        updatedAt: '2026-11-20T18:12:00.000Z'
    },
    {
        id: 'review-seed-2',
        modId: 1,
        userId: 'seed-player-2',
        author: 'Nico',
        rating: 4,
        text: 'Muy sólido para ser un mod de estrategia. Las misiones secundarias valen la pena y el balance del parche de noviembre mejoró bastante.',
        playtimeSeconds: 11520,
        createdAt: '2026-11-21T02:45:00.000Z',
        updatedAt: '2026-11-21T02:45:00.000Z'
    },
    {
        id: 'review-seed-3',
        modId: 1,
        userId: 'seed-player-3',
        author: 'Luz',
        rating: 3,
        text: 'Me gustó la presentación pero el tutorial es demasiado largo. Después de la primera hora recién empieza lo bueno.',
        playtimeSeconds: 2160,
        createdAt: '2026-11-23T21:30:00.000Z',
        updatedAt: '2026-11-23T21:30:00.000Z'
    },
    {
        id: 'review-seed-4',
        modId: 1,
        userId: 'seed-player-4',
        author: 'Tano',
        rating: 4,
        text: 'Le metí casi cincuenta horas y todavía encuentro rutas nuevas. El combate táctico premia flanquear en vez de tirar unidades al frente.',
        playtimeSeconds: 173160,
        createdAt: '2026-11-25T14:08:00.000Z',
        updatedAt: '2026-11-25T14:08:00.000Z'
    },
    {
        id: 'review-seed-5',
        modId: 1,
        userId: 'seed-player-5',
        author: 'Mora',
        rating: 4,
        text: 'El apartado visual es increíble para un proyecto hecho con tanto cariño. La música del mapa se repite un poco, pero por lo demás impecable.',
        playtimeSeconds: 28080,
        createdAt: '2026-11-28T10:20:00.000Z',
        updatedAt: '2026-11-28T10:20:00.000Z'
    },
    {
        id: 'review-seed-6',
        modId: 1,
        userId: 'seed-player-6',
        author: 'Bruno',
        rating: 3,
        text: 'Buen mod, pero la actualización de noviembre me rompió una partida guardada. Ojalá agreguen migración de saves.',
        playtimeSeconds: 5040,
        createdAt: '2026-12-01T16:55:00.000Z',
        updatedAt: '2026-12-01T16:55:00.000Z'
    },
    {
        id: 'review-seed-7',
        modId: 1,
        userId: 'seed-player-7',
        author: 'Iris',
        rating: 4,
        text: 'La nueva campaña tiene un ritmo mucho mejor. Se nota el trabajo en las misiones de escolta y en los diálogos del cuartel.',
        playtimeSeconds: 79200,
        createdAt: '2026-12-04T19:40:00.000Z',
        updatedAt: '2026-12-04T19:40:00.000Z'
    },
    {
        id: 'review-seed-8',
        modId: 1,
        userId: 'seed-player-8',
        author: 'Kai',
        rating: 4,
        text: 'Después de noventa horas puedo decir que es el mejor mod de estrategia espacial que probé en el launcher. El endgame necesita más contenido, eso sí.',
        playtimeSeconds: 325800,
        createdAt: '2026-12-07T23:05:00.000Z',
        updatedAt: '2026-12-07T23:05:00.000Z'
    },
    {
        id: 'review-seed-9',
        modId: 2,
        userId: 'seed-player-9',
        author: 'Dani',
        rating: 3,
        text: 'Los circuitos nocturnos están buenos y el sistema de clima cambia bastante la conducción. El modo carrera se siente corto.',
        playtimeSeconds: 7560,
        createdAt: '2026-11-22T20:10:00.000Z',
        updatedAt: '2026-11-22T20:10:00.000Z'
    },
    {
        id: 'review-seed-10',
        modId: 2,
        userId: 'seed-player-10',
        author: 'Sofi',
        rating: 3,
        text: 'Divertido para partidas cortas. El auto tarda un poco en responder y los menús podrían ser más claros.',
        playtimeSeconds: 1440,
        createdAt: '2026-11-26T01:35:00.000Z',
        updatedAt: '2026-11-26T01:35:00.000Z'
    },
    {
        id: 'review-seed-11',
        modId: 2,
        userId: 'seed-player-11',
        author: 'Ramiro',
        rating: 3,
        text: 'La actualización Neon Nights suma variedad, aunque la progresión sigue siendo lenta. Con amigos se disfruta mucho más.',
        playtimeSeconds: 34560,
        createdAt: '2026-12-02T13:25:00.000Z',
        updatedAt: '2026-12-02T13:25:00.000Z'
    },
    {
        id: 'review-seed-12',
        modId: 2,
        userId: 'seed-player-12',
        author: 'Lena',
        rating: 3,
        text: 'Cumple para lo que propone. El apartado visual nocturno es lo mejor y la música encaja perfecto con las carreras.',
        playtimeSeconds: 51120,
        createdAt: '2026-12-06T22:00:00.000Z',
        updatedAt: '2026-12-06T22:00:00.000Z'
    }
];

function cleanText(value) {
    return String(value ?? '').trim();
}

function countCharacters(value) {
    return [...value].length;
}

function roundAverage(total, count) {
    if (count <= 0) {
        return 0;
    }
    return Math.round((total / count) * 10) / 10;
}

function normalizeAvatar(value) {
    const avatar = cleanText(value);
    if (!avatar || avatar.length > MAX_AVATAR) {
        return '';
    }
    return /^(data:image\/(?:png|jpe?g|webp|gif);base64,|https?:\/\/)/i.test(avatar)
        ? avatar
        : '';
}

function cleanProductKey(value, modId) {
    const key = cleanText(value);
    if (/^(mod|dlc):[a-zA-Z0-9_-]+$/.test(key)) {
        return key;
    }
    return Number.isInteger(modId) && modId > 0 ? `mod:${modId}` : '';
}

function normalizeReview(value) {
    if (!value || typeof value !== 'object') {
        return null;
    }

    const modId = Number(value.modId);
    const productKey = cleanProductKey(value.productKey, modId);
    const rating = Number(value.rating);
    const playtimeSeconds = Number(value.playtimeSeconds) || 0;

    // Las reseñas de DLC viven bajo su propia clave de producto; un DLC nunca
    // comparte identidad con el mod principal.
    if (!productKey) {
        return null;
    }
    if (productKey.startsWith('mod:') && (!Number.isInteger(modId) || modId <= 0)) {
        return null;
    }
    if (!Number.isInteger(rating) || rating < REVIEW_LIMITS.minRating || rating > REVIEW_LIMITS.maxRating) {
        return null;
    }

    const text = cleanText(value.text);
    const author = cleanText(value.author);
    const userId = cleanText(value.userId);

    if (countCharacters(text) < REVIEW_LIMITS.minText || countCharacters(text) > REVIEW_LIMITS.maxText) {
        return null;
    }
    if (!author || !userId) {
        return null;
    }

    return {
        id: cleanText(value.id) || `review-${productKey.replace(':', '-')}-${userId}`,
        modId: productKey.startsWith('mod:') ? modId : 0,
        productKey,
        userId,
        author,
        avatar: normalizeAvatar(value.avatar) || SEED_AVATARS[userId] || '',
        rating,
        text,
        playtimeSeconds: Math.min(
            Math.max(0, Math.trunc(playtimeSeconds)),
            REVIEW_LIMITS.maxPlaytimeSeconds
        ),
        createdAt: cleanText(value.createdAt) || new Date().toISOString(),
        updatedAt: cleanText(value.updatedAt) || cleanText(value.createdAt) || new Date().toISOString()
    };
}

function normalizeState(value) {
    const reviews = Array.isArray(value?.reviews)
        ? value.reviews.map(normalizeReview).filter(Boolean)
        : [];
    return { reviews };
}

function loadFile(file) {
    if (!existsSync(file)) {
        return normalizeState({ reviews: SEED_REVIEWS });
    }
    try {
        return normalizeState(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
        return normalizeState({ reviews: SEED_REVIEWS });
    }
}

export function validateReviewInput(input) {
    const source = input && typeof input === 'object' ? input : {};
    const rating = Number(source.rating);
    const text = cleanText(source.text);
    const author = cleanText(source.author);
    const userId = cleanText(source.userId);
    const avatar = normalizeAvatar(source.avatar);
    const rawPlaytime = Number(source.playtimeSeconds);

    if (!userId || countCharacters(userId) > MAX_USER_ID) {
        return { ok: false, error: 'invalid_author', field: 'userId' };
    }
    if (!author || countCharacters(author) > MAX_AUTHOR) {
        return { ok: false, error: 'invalid_author', field: 'author' };
    }
    if (!Number.isInteger(rating) || rating < REVIEW_LIMITS.minRating || rating > REVIEW_LIMITS.maxRating) {
        return { ok: false, error: 'invalid_rating', field: 'rating' };
    }
    const textLength = countCharacters(text);
    if (textLength < REVIEW_LIMITS.minText || textLength > REVIEW_LIMITS.maxText) {
        return { ok: false, error: 'invalid_review_text', field: 'text' };
    }

    const playtimeSeconds = Number.isFinite(rawPlaytime) && rawPlaytime > 0
        ? Math.min(Math.trunc(rawPlaytime), REVIEW_LIMITS.maxPlaytimeSeconds)
        : 0;

    return {
        ok: true,
        value: { userId, author, avatar, rating, text, playtimeSeconds }
    };
}

export function createModReviewService(file = DEFAULT_FILE) {
    let state = loadFile(file);

    function persist() {
        const directory = path.dirname(file);
        mkdirSync(directory, { recursive: true });
        const temporary = `${file}.tmp`;
        writeFileSync(temporary, JSON.stringify(state, null, 2), 'utf8');
        renameSync(temporary, file);
    }

    function listFor(modId) {
        const id = Number(modId);
        return state.reviews
            .filter((review) => review.modId === id)
            .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
            .map((review) => ({ ...review }));
    }

    function summaryFor(modId) {
        const reviews = listFor(modId);
        const count = reviews.length;
        const total = reviews.reduce((sum, review) => sum + review.rating, 0);
        return { average: roundAverage(total, count), count };
    }

    function reviewByUser(modId, userId) {
        const id = Number(modId);
        const target = cleanText(userId);
        if (!target) {
            return null;
        }
        const found = state.reviews.find(
            (review) => review.modId === id && review.userId === target
        );
        return found ? { ...found } : null;
    }

    function upsert(modId, input) {
        const id = Number(modId);
        if (!Number.isInteger(id) || id <= 0) {
            return { ok: false, error: 'mod_not_found' };
        }

        const validation = validateReviewInput(input);
        if (!validation.ok) {
            return validation;
        }

        const existing = state.reviews.find(
            (review) => review.modId === id && review.userId === validation.value.userId
        );
        const now = new Date().toISOString();

        if (existing) {
            Object.assign(existing, validation.value, { updatedAt: now });
            persist();
            return { ok: true, created: false, review: { ...existing } };
        }

        const review = {
            id: `review-${id}-${validation.value.userId}-${Date.now().toString(36)}`,
            modId: id,
            ...validation.value,
            createdAt: now,
            updatedAt: now
        };
        state.reviews.push(review);
        persist();
        return { ok: true, created: true, review: { ...review } };
    }

    function listForKey(productKey) {
        const key = cleanProductKey(productKey, 0);
        if (!key) {
            return [];
        }
        return state.reviews
            .filter((review) => (review.productKey || `mod:${review.modId}`) === key)
            .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
            .map((review) => ({ ...review }));
    }

    function summaryForKey(productKey) {
        const reviews = listForKey(productKey);
        const count = reviews.length;
        const total = reviews.reduce((sum, review) => sum + review.rating, 0);
        return { average: roundAverage(total, count), count };
    }

    function upsertKey(productKey, input) {
        const key = cleanProductKey(productKey, 0);
        if (!key) {
            return { ok: false, error: 'mod_not_found' };
        }

        const validation = validateReviewInput(input);
        if (!validation.ok) {
            return validation;
        }

        const existing = state.reviews.find(
            (review) => (review.productKey || `mod:${review.modId}`) === key
                && review.userId === validation.value.userId
        );
        const now = new Date().toISOString();

        if (existing) {
            Object.assign(existing, validation.value, { updatedAt: now });
            persist();
            return { ok: true, created: false, review: { ...existing } };
        }

        const review = {
            id: `review-${key.replace(':', '-')}-${validation.value.userId}-${Date.now().toString(36)}`,
            modId: key.startsWith('mod:') ? Number(key.slice(4)) || 0 : 0,
            productKey: key,
            ...validation.value,
            createdAt: now,
            updatedAt: now
        };
        state.reviews.push(review);
        persist();
        return { ok: true, created: true, review: { ...review } };
    }

    return {
        file,
        listFor,
        summaryFor,
        reviewByUser,
        upsert,
        listForKey,
        summaryForKey,
        upsertKey
    };
}

export const modReviews = createModReviewService();
