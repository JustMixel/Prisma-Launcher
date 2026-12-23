// Buscador de GIFs y favoritos del compositor del Newswire.
import { CREATOR_API, fetchJson, jsonOptions } from "./creatorApi.js";

export function searchGifs(query = "") {
    return fetchJson(`${CREATOR_API}/gifs/search?q=${encodeURIComponent(query)}`);
}

export function fetchGifCategories() {
    return fetchJson(`${CREATOR_API}/gifs/categories`);
}

export function fetchFavoriteGifs() {
    return fetchJson(`${CREATOR_API}/gifs/favorites`);
}

export function addFavoriteGif(gif) {
    return fetchJson(`${CREATOR_API}/gifs/favorites`, jsonOptions("POST", { url: gif.url, title: gif.title }));
}

export function removeFavoriteGif(url) {
    return fetchJson(`${CREATOR_API}/gifs/favorites?url=${encodeURIComponent(url)}`, { method: "DELETE" });
}
