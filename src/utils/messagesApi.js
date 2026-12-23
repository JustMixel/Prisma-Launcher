// Cliente de Prisma Newswire (canal unidireccional del reino).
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

export function toggleReaction(publicId, emoji) {
    return fetchJson(
        `${CREATOR_API}/messages/${encodeURIComponent(publicId)}/reactions`,
        jsonOptions("POST", { emoji })
    );
}

export function votePoll(publicId, optionIndex) {
    return fetchJson(
        `${CREATOR_API}/messages/${encodeURIComponent(publicId)}/poll-vote`,
        jsonOptions("POST", { optionIndex })
    );
}

export function deleteRealmMessage(publicId) {
    return fetchJson(`${CREATOR_API}/messages/${encodeURIComponent(publicId)}`, { method: "DELETE" });
}

export function editRealmMessage(publicId, payload) {
    return fetchJson(`${CREATOR_API}/messages/${encodeURIComponent(publicId)}`, {
        ...jsonOptions("PATCH", payload)
    });
}

export function fetchNewswireSettings() {
    return fetchJson(`${CREATOR_API}/messages/settings`);
}

export function saveNewswireSettings(settings) {
    return fetchJson(`${CREATOR_API}/messages/settings`, { ...jsonOptions("PUT", settings) });
}

export function fetchRealmUsers() {
    return fetchJson(`${CREATOR_API}/users`);
}

export function saveNewswireMember(payload) {
    return fetchJson(`${CREATOR_API}/messages/members`, { ...jsonOptions("PUT", payload) });
}

export function removeNewswireMember(userId) {
    return fetchJson(`${CREATOR_API}/messages/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
}
