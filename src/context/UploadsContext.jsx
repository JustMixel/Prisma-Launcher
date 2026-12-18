import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { CREATOR_API, fetchJson, jsonOptions } from "../utils/creatorApi.js";
import { uploadPackage } from "../utils/fileserver/storageManager.js";
import { useNotifications } from "./NotificationsContext.jsx";

const UploadsContext = createContext(null);

// Subidas de mods en segundo plano: sobreviven a cambiar de vista. Cada tarea
// crea su card pendiente en el PCN, actualiza progreso y estado, y avisa por
// toast (inicio, avance, fin, error o cancelación). El proyecto real se crea
// recién cuando el paquete terminó de subir.
function UploadsProvider({ children }) {
    const [uploads, setUploads] = useState([]);
    const { notify, updateNotification } = useNotifications();
    const controllersRef = useRef(new Map());

    const patchUpload = useCallback((id, patch) => {
        setUploads((previous) => previous.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
    }, []);

    const startProjectUpload = useCallback(async ({ id, payload, filePath, title, onFinished }) => {
        const controller = new AbortController();
        controllersRef.current.set(id, controller);
        setUploads((previous) => [{ id, title, status: "uploading", progress: 0, error: "" }, ...previous]);
        const toastId = notify({
            type: "progress",
            category: "mods",
            eventId: "mod_created",
            title,
            description: "Iniciando subida…",
            progress: 0
        });
        try {
            const uploaded = await uploadPackage(filePath, {
                title,
                signal: controller.signal,
                onProgress: (percent) => {
                    patchUpload(id, { progress: percent, status: "uploading" });
                    updateNotification(toastId, { progress: percent, description: `Subiendo… ${percent}%` });
                },
                onStep: (step) => patchUpload(id, { step })
            });
            patchUpload(id, { status: "saving", progress: 100 });
            updateNotification(toastId, { progress: null, description: "Guardando en el servidor…" });
            const data = await fetchJson(`${CREATOR_API}/creator/projects`, jsonOptions("POST", {
                ...payload,
                downloadMain: uploaded?.downloadUrl || payload.downloadMain || null
            }));
            patchUpload(id, { status: "done", project: data.project });
            updateNotification(toastId, { type: "success", progress: null, description: "Subida completa." });
            onFinished?.(data.project);
            // La card pendiente se retira: la real ya está en la lista.
            setTimeout(() => setUploads((previous) => previous.filter((entry) => entry.id !== id)), 4000);
        } catch (error) {
            const cancelled = controller.signal.aborted;
            patchUpload(id, { status: cancelled ? "cancelled" : "error", error: String(error?.message || error) });
            updateNotification(toastId, {
                type: cancelled ? "info" : "error",
                progress: null,
                description: cancelled ? "Subida cancelada." : String(error?.message || error)
            });
        } finally {
            controllersRef.current.delete(id);
        }
    }, [notify, patchUpload, updateNotification]);

    const cancelUpload = useCallback((id) => {
        controllersRef.current.get(id)?.abort();
    }, []);

    const dismissUpload = useCallback((id) => {
        setUploads((previous) => previous.filter((entry) => entry.id !== id));
    }, []);

    const value = useMemo(() => ({ uploads, startProjectUpload, cancelUpload, dismissUpload }),
        [uploads, startProjectUpload, cancelUpload, dismissUpload]);

    return <UploadsContext.Provider value={value}>{children}</UploadsContext.Provider>;
}

function useUploads() {
    const context = useContext(UploadsContext);
    if (context) {
        return context;
    }
    return {
        uploads: [],
        startProjectUpload: async () => {},
        cancelUpload: () => {},
        dismissUpload: () => {}
    };
}

export { UploadsProvider, useUploads };
