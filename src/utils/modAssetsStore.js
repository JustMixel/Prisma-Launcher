// Store de personalizaciones visuales por mod. Persiste el mapa completo en
// localStorage y comparte snapshot entre ModPlayView, Library y Home.
import { SETTINGS_KEYS } from "./settings.js";
import {
    clearModAsset,
    clearModAssets,
    parseStoredModAssets,
    serializeModAssets,
    setModAsset
} from "./modAssets.js";

let snapshot = null;
const listeners = new Set();

function storage()
{
    try {
        return typeof window !== "undefined" ? window.localStorage : null;
    } catch {
        return null;
    }
}

function load()
{
    const store = storage();
    if (!store) {
        return {};
    }
    return parseStoredModAssets(store.getItem(SETTINGS_KEYS.modAssets));
}

export function getModAssetsSnapshot()
{
    if (!snapshot) {
        snapshot = load();
    }
    return snapshot;
}

export function subscribeModAssets(listener)
{
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function commit(next)
{
    const store = storage();
    const previous = snapshot;
    snapshot = next;

    if (store) {
        try {
            store.setItem(SETTINGS_KEYS.modAssets, serializeModAssets(next));
        } catch {
            // Sin espacio: se revierte para no dejar estado a medias.
            snapshot = previous;
            throw new Error("No hay espacio para guardar las imágenes personalizadas.");
        }
    }

    listeners.forEach((listener) => listener());
    return snapshot;
}

export function setModAssetInStore(modId, slot, dataUrl)
{
    return commit(setModAsset(getModAssetsSnapshot(), modId, slot, dataUrl));
}

export function resetModAssetInStore(modId, slot)
{
    return commit(clearModAsset(getModAssetsSnapshot(), modId, slot));
}

export function resetModAssetsInStore(modId)
{
    return commit(clearModAssets(getModAssetsSnapshot(), modId));
}
