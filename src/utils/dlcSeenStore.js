// Estado de contenido visto para los indicadores de DLCs nuevos. Dos
// planos independientes, como en el resto del launcher con stores externos:
// qué DLCs se abrieron y qué DLCs ya existían al visitar la pestaña.
import { SETTINGS_KEYS } from "./settings.js";
import { parseDlcSeen, serializeDlcSeen } from "./dlc.js";

let snapshot = null;
const listeners = new Set();

function storage() {
    try {
        return typeof window !== "undefined" ? window.localStorage : null;
    } catch {
        return null;
    }
}

function load() {
    const store = storage();
    if (!store) {
        return { seen: [], tabSeen: {} };
    }
    return parseDlcSeen(store.getItem(SETTINGS_KEYS.dlcSeen));
}

export function getDlcSeenSnapshot() {
    if (!snapshot) {
        snapshot = load();
    }
    return snapshot;
}

export function subscribeDlcSeen(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function commit(next) {
    snapshot = parseDlcSeen(serializeDlcSeen(next));
    const store = storage();
    if (store) {
        try {
            store.setItem(SETTINGS_KEYS.dlcSeen, serializeDlcSeen(snapshot));
        } catch {
            // sin espacio: el estado en memoria sigue valiendo esta sesión
        }
    }
    listeners.forEach((listener) => listener());
    return snapshot;
}

export function markDlcSeen(dlcId) {
    const id = String(dlcId || "").trim();
    if (!id) {
        return getDlcSeenSnapshot();
    }
    const current = getDlcSeenSnapshot();
    if (current.seen.includes(id)) {
        return current;
    }
    return commit({ ...current, seen: [...current.seen, id] });
}

export function markDlcTabSeen(modId, dlcIds) {
    const key = String(modId || "").trim();
    if (!key) {
        return getDlcSeenSnapshot();
    }
    const current = getDlcSeenSnapshot();
    const merged = Array.from(new Set([...(current.tabSeen[key] || []), ...(dlcIds || []).map((id) => String(id))]));
    return commit({ ...current, tabSeen: { ...current.tabSeen, [key]: merged } });
}
