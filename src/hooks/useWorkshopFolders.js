import { useSyncExternalStore } from "react";
import { getWorkshopSnapshot, subscribeWorkshopState } from "../utils/workshopFoldersStore.js";

// Devuelve { folders, activeId } y se vuelve a renderizar cuando cambia.
export function useWorkshopFolders()
{
    return useSyncExternalStore(subscribeWorkshopState, getWorkshopSnapshot, getWorkshopSnapshot);
}
