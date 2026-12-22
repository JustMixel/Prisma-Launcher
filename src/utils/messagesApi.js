// Cliente de la mensajería unidireccional del reino.
import { CREATOR_API, fetchJson, jsonOptions } from "./creatorApi.js";

export function fetchMessages() {
    return fetchJson(`${CREATOR_API}/messages`);
}

export function fetchSentMessages() {
    return fetchJson(`${CREATOR_API}/messages/sent`);
}

export function sendRealmMessage(payload) {
    return fetchJson(`${CREATOR_API}/messages`, jsonOptions("POST", payload));
}

export function markRealmMessageRead(publicId) {
    return fetchJson(
        `${CREATOR_API}/messages/${encodeURIComponent(publicId)}/read`,
        jsonOptions("POST", {})
    );
}

export function deleteRealmMessage(publicId) {
    return fetchJson(`${CREATOR_API}/messages/${encodeURIComponent(publicId)}`, { method: "DELETE" });
}
