// Validación de reseñas del catálogo (copia de la regla del servicio
// mock `modReviews.js` al mover el backend a MySQL en §223: una reseña
// por usuario y producto, estrellas 1-5, texto de 10 a 2000 caracteres).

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

function cleanText(value) {
    return String(value ?? '').trim();
}

function countCharacters(value) {
    return [...value].length;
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
