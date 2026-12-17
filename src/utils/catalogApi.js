import { CREATOR_API, fetchJson, jsonOptions } from "./creatorApi.js";
import { normalizeDlc } from "./dlc.js";

// Base única para el catálogo. Sale de creatorApi para no duplicar la URL del
// backend; cuando el server deje de ser un mock se cambia en un solo lugar.
export const CATALOG_API = CREATOR_API;

export const CATALOG_ERRORS = {
    mod_not_found: "El mod ya no está disponible.",
    dlc_not_found: "Ese DLC ya no está disponible."
};

export const REVIEW_LIMITS = {
    minText: 10,
    maxText: 2000,
    minRating: 1,
    maxRating: 5
};

export const REVIEW_ERRORS = {
    invalid_rating: "Elegí una calificación de 1 a 5 estrellas.",
    invalid_review_text: "La reseña debe tener entre 10 y 2000 caracteres.",
    invalid_author: "No se pudo identificar al autor de la reseña.",
    mod_not_found: "El mod ya no está disponible."
};

export function normalizeReviewSummary(value) {    const count = Number(value?.count) || 0;
    const average = Number(value?.average) || 0;
    return {
        average: count > 0 ? average : 0,
        count
    };
}

function normalizeMedia(value) {
    const screenshots = Array.isArray(value?.screenshots) ? value.screenshots : [];
    const videos = Array.isArray(value?.videos) ? value.videos : [];
    return { screenshots, videos };
}

export function normalizeReview(value) {
    if (!value || typeof value !== "object") {
        return null;
    }

    const rating = Number(value.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return null;
    }

    return {
        id: String(value.id || ""),
        modId: Number(value.modId) || 0,
        userId: String(value.userId || ""),
        author: String(value.author || ""),
        avatar: String(value.avatar || ""),
        rating,
        text: String(value.text || ""),
        playtimeSeconds: Number(value.playtimeSeconds) || 0,
        createdAt: value.createdAt ? String(value.createdAt) : null,
        updatedAt: value.updatedAt ? String(value.updatedAt) : null
    };
}

// Contrato del detalle: item legacy + includes + versiones + media + reseñas.
// Devuelve siempre la misma forma para que ModView no tenga que defenderse.
export function normalizeModDetail(payload, expectedId = null) {
    const item = payload?.item;
    const id = item?.ID ?? item?.m_id;

    if (!item || id === null || id === undefined) {
        throw new Error("mod_not_found");
    }
    if (expectedId !== null && String(id) !== String(expectedId)) {
        throw new Error("mod_not_found");
    }

    return {
        item,
        includes: payload.includes && typeof payload.includes === "object" ? payload.includes : {},
        versions: Array.isArray(payload.versions) ? payload.versions : [],
        media: normalizeMedia(payload.media),
        reviews: normalizeReviewSummary(payload.reviews),
        dlcs: (Array.isArray(payload.dlcs) ? payload.dlcs : [])
            .map((entry) => normalizeDlc(entry, entry?.id))
            .filter((entry) => entry.id && entry.title)
    };
}

export async function fetchModDetail(modId) {
    if (modId === null || modId === undefined || modId === "") {
        throw new Error(CATALOG_ERRORS.mod_not_found);
    }

    try {
        const payload = await fetchJson(`${CATALOG_API}/mods/${encodeURIComponent(modId)}`);
        return normalizeModDetail(payload, modId);
    } catch (error) {
        const message = String(error?.message || error);
        throw new Error(CATALOG_ERRORS[message] || message);
    }
}

export function normalizeModReviews(payload) {
    const items = Array.isArray(payload?.items)
        ? payload.items.map(normalizeReview).filter(Boolean)
        : [];

    return {
        summary: normalizeReviewSummary(payload?.summary),
        items
    };
}

export async function fetchModReviews(modId) {
    if (modId === null || modId === undefined || modId === "") {
        throw new Error(CATALOG_ERRORS.mod_not_found);
    }

    try {
        const payload = await fetchJson(`${CATALOG_API}/mods/${encodeURIComponent(modId)}/reviews`);
        return normalizeModReviews(payload);
    } catch (error) {
        const message = String(error?.message || error);
        throw new Error(CATALOG_ERRORS[message] || message);
    }
}

export async function submitModReview(modId, input) {
    if (modId === null || modId === undefined || modId === "") {
        throw new Error(CATALOG_ERRORS.mod_not_found);
    }

    const body = {
        userId: String(input?.userId || ""),
        author: String(input?.author || ""),
        avatar: String(input?.avatar || ""),
        rating: Number(input?.rating) || 0,
        text: String(input?.text || ""),
        playtimeSeconds: Math.max(0, Math.floor(Number(input?.playtimeSeconds) || 0))
    };

    try {
        const payload = await fetchJson(
            `${CATALOG_API}/mods/${encodeURIComponent(modId)}/reviews`,
            jsonOptions("POST", body)
        );
        const review = normalizeReview(payload?.review);
        if (!review) {
            throw new Error("invalid_review_text");
        }
        return {
            review,
            summary: normalizeReviewSummary(payload?.summary)
        };
    } catch (error) {
        const message = String(error?.message || error);
        throw new Error(REVIEW_ERRORS[message] || CATALOG_ERRORS[message] || message);
    }
}

// ---------------------------------------------------------------------------
// DLCs — detalle y reseñas independientes del mod principal
// ---------------------------------------------------------------------------

export function normalizeDlcDetail(payload) {
    const item = payload?.item;
    if (!item || !item.id) {
        throw new Error("dlc_not_found");
    }
    return {
        item: normalizeDlc(item, item.id),
        rating: normalizeReviewSummary(payload.rating ?? item.rating)
    };
}

export async function fetchDlcDetail(dlcId) {
    if (dlcId === null || dlcId === undefined || dlcId === "") {
        throw new Error(CATALOG_ERRORS.dlc_not_found);
    }
    try {
        const payload = await fetchJson(`${CATALOG_API}/dlcs/${encodeURIComponent(dlcId)}`);
        return normalizeDlcDetail(payload);
    } catch (error) {
        const message = String(error?.message || error);
        throw new Error(CATALOG_ERRORS[message] || message);
    }
}

export async function fetchDlcReviews(dlcId) {
    if (dlcId === null || dlcId === undefined || dlcId === "") {
        throw new Error(CATALOG_ERRORS.dlc_not_found);
    }
    try {
        const payload = await fetchJson(`${CATALOG_API}/dlcs/${encodeURIComponent(dlcId)}/reviews`);
        return normalizeModReviews(payload);
    } catch (error) {
        const message = String(error?.message || error);
        throw new Error(CATALOG_ERRORS[message] || message);
    }
}

export async function submitDlcReview(dlcId, input) {
    if (dlcId === null || dlcId === undefined || dlcId === "") {
        throw new Error(CATALOG_ERRORS.dlc_not_found);
    }

    const body = {
        userId: String(input?.userId || ""),
        author: String(input?.author || ""),
        avatar: String(input?.avatar || ""),
        rating: Number(input?.rating) || 0,
        text: String(input?.text || ""),
        playtimeSeconds: Math.max(0, Math.floor(Number(input?.playtimeSeconds) || 0))
    };

    try {
        const payload = await fetchJson(
            `${CATALOG_API}/dlcs/${encodeURIComponent(dlcId)}/reviews`,
            jsonOptions("POST", body)
        );
        const review = normalizeReview(payload?.review);
        if (!review) {
            throw new Error("invalid_review_text");
        }
        return {
            review,
            summary: normalizeReviewSummary(payload?.summary)
        };
    } catch (error) {
        const message = String(error?.message || error);
        throw new Error(REVIEW_ERRORS[message] || CATALOG_ERRORS[message] || message);
    }
}
