import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { CREATOR_API, fetchJson, jsonOptions } from "../utils/creatorApi.js";
import { readSetting, SETTINGS_KEYS } from "../utils/settings.js";
import { uploadPackage } from "../utils/fileserver/storageManager.js";
import { useNotifications } from "./NotificationsContext.jsx";

const UploadsContext = createContext(null);
const RESUME_KEY = "prisma-resumable-uploads";

// Subidas de mods en segundo plano: sobreviven a cambiar de vista y, con su
// punto de control persistido, a cerrar el launcher. Al volver a abrir se
// reanudan solas (salvo que el usuario lo desactive en PCN) o quedan como
// «interrumpidas» con Reanudar/Descartar.

function readResumeRecords() {
    try {
        const parsed = JSON.parse(localStorage.getItem(RESUME_KEY) || "[]");
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function writeResumeRecords(records) {
    try {
        localStorage.setItem(RESUME_KEY, JSON.stringify(records));
        return true;
    } catch {
        // sin espacio: la subida no sobrevive al cierre, pero sigue en curso
        return false;
    }
}

function progressOf(checkpoint) {
    if (!checkpoint?.size) {
        return 0;
    }
    const sent = (checkpoint.completedParts || []).reduce((sum, part) => sum + Number(part.sizeBytes || 0), 0);
    return Math.round((sent / Number(checkpoint.size)) * 100);
}

function interruptedEntry(record) {
    const error = String(record.lastError || "");
    return {
        id: record.id,
        title: record.title,
        status: error ? "error" : "interrupted",
        progress: progressOf(record.checkpoint),
        error
    };
}

// Control de pausa de una subida: el orquestador espera entre partes mientras
// está en pausa; reanudar resuelve la espera y cancelar también la libera (el
// abort se detecta al retomar).
function createPauseControl() {
    let paused = false;
    const waiters = [];
    return {
        pause: () => { paused = true; },
        isPaused: () => paused,
        resume: () => {
            paused = false;
            waiters.splice(0).forEach((resolve) => resolve());
        },
        wait: () => (paused ? new Promise((resolve) => waiters.push(resolve)) : Promise.resolve())
    };
}

function UploadsProvider({ children }) {
    const recordsRef = useRef(null);
    if (recordsRef.current === null) {
        recordsRef.current = new Map(readResumeRecords().map((record) => [record.id, record]));
    }
    const [uploads, setUploads] = useState(() => [...recordsRef.current.values()].map(interruptedEntry));
    const { notify, updateNotification } = useNotifications();
    const tasksRef = useRef(new Map());
    const startedRef = useRef(new Set());

    const persistRecords = useCallback(() => {
        writeResumeRecords([...recordsRef.current.values()]);
    }, []);

    const patchUpload = useCallback((id, patch) => {
        setUploads((previous) => previous.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
    }, []);

    const startProjectUpload = useCallback(async ({ id, payload, filePath, title, onFinished, resume = null }) => {
        const controller = new AbortController();
        const pauseControl = createPauseControl();
        tasksRef.current.set(id, { controller, pauseControl, toastId: null });
        setUploads((previous) => [
            { id, title, status: "uploading", progress: progressOf(resume), error: "" },
            ...previous.filter((entry) => entry.id !== id)
        ]);
        recordsRef.current.set(id, { id, title, filePath, payload, checkpoint: resume });
        persistRecords();
        const toastId = notify({
            type: "progress",
            category: "mods",
            eventId: "mod_created",
            title,
            description: resume ? "Reanudando subida…" : "Iniciando subida…",
            progress: progressOf(resume)
        });
        tasksRef.current.get(id).toastId = toastId;
        try {
            const uploaded = await uploadPackage(filePath, {
                title,
                signal: controller.signal,
                waitIfPaused: pauseControl.wait,
                resume,
                onCheckpoint: (checkpoint) => {
                    const record = recordsRef.current.get(id);
                    if (record) {
                        recordsRef.current.set(id, { ...record, checkpoint });
                        persistRecords();
                    }
                },
                onProgress: (percent) => {
                    // Una parte que termina no debe sacar la card de «pausada».
                    patchUpload(id, {
                        progress: percent,
                        ...(pauseControl.isPaused() ? {} : { status: "uploading" })
                    });
                    updateNotification(toastId, { progress: percent, description: `Subiendo… ${percent}%` });
                },
                onStep: (step) => patchUpload(id, { step })
            });
            patchUpload(id, { status: "saving", progress: 100 });
            updateNotification(toastId, { progress: null, description: "Guardando en el servidor…" });
            const data = await fetchJson(`${CREATOR_API}/creator/projects`, jsonOptions("POST", {
                ...(recordsRef.current.get(id)?.payload || payload),
                downloadMain: uploaded?.downloadUrl || payload.downloadMain || null
            }));
            patchUpload(id, { status: "done", project: data.project });
            updateNotification(toastId, { type: "success", progress: null, description: "Subida completa." });
            recordsRef.current.delete(id);
            persistRecords();
            onFinished?.(data.project);
            setTimeout(() => setUploads((previous) => previous.filter((entry) => entry.id !== id)), 4000);
        } catch (error) {
            const cancelled = controller.signal.aborted;
            const record = recordsRef.current.get(id);
            if (cancelled) {
                recordsRef.current.delete(id);
                persistRecords();
            } else if (record) {
                // No se descarta: queda para reintentar o editar desde la card.
                recordsRef.current.set(id, { ...record, lastError: String(error?.message || error) });
                persistRecords();
            }
            patchUpload(id, { status: cancelled ? "cancelled" : "error", error: String(error?.message || error) });
            updateNotification(toastId, {
                type: cancelled ? "info" : "error",
                progress: null,
                description: cancelled ? "Subida cancelada." : String(error?.message || error)
            });
        } finally {
            tasksRef.current.delete(id);
        }
    }, [notify, patchUpload, persistRecords, updateNotification]);

    // Al abrir el launcher: reanudar solas las subidas interrumpidas, salvo que
    // el usuario lo haya desactivado en PCN.
    useEffect(() => {
        if (readSetting(SETTINGS_KEYS.pcnAutoResumeUploads) === "false") {
            return;
        }
        for (const record of [...recordsRef.current.values()]) {
            if (startedRef.current.has(record.id) || record.lastError) {
                continue;
            }
            startedRef.current.add(record.id);
            startProjectUpload({
                id: record.id,
                title: record.title,
                filePath: record.filePath,
                payload: record.payload,
                resume: record.checkpoint || null
            });
        }
    }, [startProjectUpload]);

    const cancelUpload = useCallback((id) => {
        const task = tasksRef.current.get(id);
        // La fila se limpia ya: si la tarea está esperando una lectura local no
        // abortable, cancelar no puede quedar mudo hasta que esa lectura acabe.
        recordsRef.current.delete(id);
        persistRecords();
        if (!task) {
            setUploads((previous) => previous.filter((entry) => entry.id !== id));
            return;
        }
        if (task.toastId) {
            updateNotification(task.toastId, { type: "info", progress: null, description: "Subida cancelada." });
        }
        patchUpload(id, { status: "cancelled" });
        // Si estaba en pausa, se libera para que el abort se procese.
        task.pauseControl.resume();
        task.controller.abort();
    }, [patchUpload, persistRecords, updateNotification]);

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
        if (task) {
            task.pauseControl.resume();
            patchUpload(id, { status: "uploading" });
            updateNotification(task.toastId, { description: "Reanudando subida…" });
            return;
        }
        const record = recordsRef.current.get(id);
        if (!record) {
            return;
        }
        // Reintento manual: se limpia el error y se sigue desde el punto de control.
        recordsRef.current.set(id, { ...record, lastError: null });
        persistRecords();
        startedRef.current.add(id);
        startProjectUpload({
            id,
            title: record.title,
            filePath: record.filePath,
            payload: record.payload,
            resume: record.checkpoint || null
        });
    }, [patchUpload, startProjectUpload, updateNotification]);

    const discardUpload = useCallback((id) => {
        recordsRef.current.delete(id);
        persistRecords();
        setUploads((previous) => previous.filter((entry) => entry.id !== id));
    }, [persistRecords]);

    const getUploadRecord = useCallback((id) => recordsRef.current.get(id) || null, []);

    const value = useMemo(
        () => ({ uploads, startProjectUpload, cancelUpload, pauseUpload, resumeUpload, discardUpload, getUploadRecord }),
        [uploads, startProjectUpload, cancelUpload, pauseUpload, resumeUpload, discardUpload, getUploadRecord]
    );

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
        discardUpload: () => {},
        getUploadRecord: () => null
    };
}

export { UploadsProvider, useUploads };
