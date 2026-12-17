// Estado compartido de los Workshop Folders. Vive fuera de App para que la
// descarga, la configuración y el detalle del mod vean la misma lista sin
// pasar props por medio árbol. Persiste en localStorage y notifica cambios.
import { SETTINGS_KEYS } from "./settings.js";
import {
    addWorkshopFolder,
    activeWorkshopFolder,
    parseStoredWorkshopFolders,
    removeWorkshopFolder,
    resolveWorkshopState,
    serializeWorkshopFolders,
    updateWorkshopFolderPath
} from "./workshopFolders.js";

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
        return { folders: [], activeId: "" };
    }

    const folders = parseStoredWorkshopFolders(store.getItem(SETTINGS_KEYS.workshopFolders));
    const activeId = store.getItem(SETTINGS_KEYS.activeWorkshopFolder) || "";

    // Migración: la carpeta única de mods pasa a ser el primer Workshop Folder.
    if (folders.length === 0) {
        const legacy = String(store.getItem(SETTINGS_KEYS.modsPath) || "").trim();
        if (legacy) {
            try {
                const migrated = addWorkshopFolder([], legacy).folders;
                return resolveWorkshopState(migrated, "");
            } catch {
                return resolveWorkshopState([], "");
            }
        }
    }

    return resolveWorkshopState(folders, activeId);
}

function persist(state)
{
    const store = storage();
    if (!store) {
        return;
    }
    store.setItem(SETTINGS_KEYS.workshopFolders, serializeWorkshopFolders(state.folders));
    store.setItem(SETTINGS_KEYS.activeWorkshopFolder, state.activeId);
}

function commit(next)
{
    snapshot = resolveWorkshopState(next.folders, next.activeId);
    persist(snapshot);
    listeners.forEach((listener) => listener());
    return snapshot;
}

export function getWorkshopSnapshot()
{
    if (!snapshot) {
        snapshot = load();
    }
    return snapshot;
}

export function subscribeWorkshopState(listener)
{
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function addWorkshopFolderToStore(path)
{
    const current = getWorkshopSnapshot();
    const { folders, folder } = addWorkshopFolder(current.folders, path);
    commit({ folders, activeId: current.activeId || folder.id });
    return folder;
}

export function removeWorkshopFolderFromStore(id)
{
    const current = getWorkshopSnapshot();
    commit({ folders: removeWorkshopFolder(current.folders, id), activeId: current.activeId });
}

export function updateWorkshopFolderPathInStore(id, path)
{
    const current = getWorkshopSnapshot();
    commit({ folders: updateWorkshopFolderPath(current.folders, id, path), activeId: current.activeId });
}

export function setActiveWorkshopFolder(id)
{
    const current = getWorkshopSnapshot();
    if (!current.folders.some((folder) => folder.id === id)) {
        return;
    }
    commit({ folders: current.folders, activeId: id });
}

export function getActiveWorkshopFolder()
{
    const state = getWorkshopSnapshot();
    return activeWorkshopFolder(state.folders, state.activeId);
}
