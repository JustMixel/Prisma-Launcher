import { useSyncExternalStore } from "react";
import { getDlcSeenSnapshot, subscribeDlcSeen } from "../utils/dlcSeenStore.js";

export function useDlcSeen() {
    return useSyncExternalStore(subscribeDlcSeen, getDlcSeenSnapshot, getDlcSeenSnapshot);
}
