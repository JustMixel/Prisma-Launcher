import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { CREATOR_API, fetchJson, jsonOptions } from "../utils/creatorApi.js";
import { uploadPackage } from "../utils/fileserver/storageManager.js";
import { useNotifications } from "./NotificationsContext.jsx";

const UploadsContext = createContext(null);

// Control de pausa de una subida: el orquestador espera entre partes mientras
// está en pausa; reanudar resuelve la espera y cancelar también la libera (el
// abort se detecta al retomar).
function createPauseControl() {
    let paused = false;
    const waiters = [];
    return {
        pause: () => { paused = true; },
        resume: () => {
            paused = false;
            waiters.splice(0).forEach((resolve) => resolve());
        },
        wait: () => (paused ? new Promise((resolve) => waiters.push(resolve)) : Promise.resolve())
    };
}

// Subidas de mods en segundo plano: sobreviven a cambiar de vista. Cada tarea
// crea su card pendiente en el PCN, actualiza progreso y estado, y avisa por
// toast (inicio, avance, fin, error o cancelación). El proyecto real se crea
// recién cuando el paquete terminó de subir.
function UploadsProvider({ children }) {
    const [uploads, setUploads] = useState([]);
    const { notify, updateNotification } = useNotifications();
    const controllersRef = useRef(new Map());
    const tasksRef = useRef(new Map());

    const patchUpload = useCallback((id, patch) => {
        setUploads((previous) => previous.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
    }, []);

    const startProjectUpload = useCallback(async ({ id, payload, filePath, title, onFinished }) => {
        const controller = new AbortController();
        const pauseControl = createPauseControl();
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
        tasksRef.current.set(id, { controller, pauseControl, toastId });
        try {
            const uploaded = await uploadPackage(filePath, {
                title,
                signal: controller.signal,
                waitIfPaused: pauseControl.wait,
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
            tasksRef.current.delete(id);
        }
    }, [notify, patchUpload, updateNotification]);

    const cancelUpload = useCallback((id) => {
        const task = tasksRef.current.get(id);
        // Si estaba en pausa, se libera para que el abort se procese.
        task?.pauseControl.resume();
        task?.controller.abort();
    }, []);

    const pauseUpload = useCallback((id) => {
        const task = tasksRef.current.get(id);
        if (!task) {
            return;
        }
        task.pauseControl.pause();
        patchUpload(id, { status: "paused" });
        updateNotification(task.toastId, { description: "Subida en pausa." });
    }, [patchUpload, updateNotification]);

    const resumeUpload = useCallback((id) => {
        const task = tasksRef.current.get(id);
        if (!task) {
            return;
        }
        task.pauseControl.resume();
        patchUpload(id, { status: "uploading" });
        updateNotification(task.toastId, { description: "Reanudando subida…" });
    }, [patchUpload, updateNotification]);

    const dismissUpload = useCallback((id) => {
        setUploads((previous) => previous.filter((entry) => entry.id !== id));
    }, []);

    const value = useMemo(() => ({ uploads, startProjectUpload, cancelUpload, pauseUpload, resumeUpload, dismissUpload }),
        [uploads, startProjectUpload, cancelUpload, pauseUpload, resumeUpload, dismissUpload]);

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
        pauseUpload: () => {},
        resumeUpload: () => {},
        dismissUpload: () => {}
    };
}

export { UploadsProvider, useUploads };
