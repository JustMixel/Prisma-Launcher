import { useSyncExternalStore } from "react";
import { getModAssetsSnapshot, subscribeModAssets } from "../utils/modAssetsStore.js";

const EMPTY = Object.freeze({});

export function useModAssets(modId)
{
    const map = useSyncExternalStore(subscribeModAssets, getModAssetsSnapshot, getModAssetsSnapshot);
    return map[String(modId)] || EMPTY;
}

export function useModAssetsMap()
{
    return useSyncExternalStore(subscribeModAssets, getModAssetsSnapshot, getModAssetsSnapshot);
}
