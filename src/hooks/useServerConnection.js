import { useCallback, useEffect, useState } from "react";
import {
    loadActiveServer,
    loadServers,
    notifyServersChanged,
    removeServer,
    saveServers,
    setActiveServer,
    SERVER_CHANGED_EVENT,
    upsertServer
} from "../utils/serverConnection.js";

// Registro de reinos del launcher: servidores guardados + reino activo,
// reactivo a los cambios de la pestaña Conexión (y a otras ventanas).
export function useServerConnection() {
    const [servers, setServers] = useState(() => loadServers());
    const [activeServer, setActive] = useState(() => loadActiveServer());

    const sync = useCallback(() => {
        setServers(loadServers());
        setActive(loadActiveServer());
    }, []);

    useEffect(() => {
        window.addEventListener(SERVER_CHANGED_EVENT, sync);
        window.addEventListener("storage", sync);
        return () => {
            window.removeEventListener(SERVER_CHANGED_EVENT, sync);
            window.removeEventListener("storage", sync);
        };
    }, [sync]);

    const persistServers = useCallback((next) => {
        setServers(saveServers(next));
    }, []);

    const addServer = useCallback((server) => {
        setServers((previous) => saveServers(upsertServer(previous, server)));
    }, []);

    const deleteServer = useCallback((id) => {
        setServers((previous) => saveServers(removeServer(previous, id)));
        notifyServersChanged();
    }, []);

    const connectTo = useCallback((server) => {
        const active = setActiveServer(server);
        setActive(active);
        return active;
    }, []);

    return { servers, activeServer, addServer, deleteServer, connectTo, refresh: sync };
}
