import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getActiveWorkshopFolder } from "../utils/workshopFoldersStore.js";
import { useNotifications } from "./NotificationsContext.jsx";
import { downloadCategory, downloadEventIds } from "../utils/notifications.js";
import { buildModOrigin } from "../utils/modOrigin.js";
import { resetModAssetsInStore } from "../utils/modAssetsStore.js";
import { loadActiveServer } from "../utils/serverConnection.js";

const DownloadsContext = createContext(null);

function formatEta(seconds)
{
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
        return "--:--";
    }
    if (seconds <= 0) {
        return "00:00";
    }
    const total = Math.ceil(seconds);
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

// Errores de descarga que sí merecen reintento automático (§2): fallos
// de red y HTTP 5xx. Los de integridad/formato (hash, tamaño, zip
// inseguro) no se resuelven reintentando.
function isRetryableDownloadError(message) {
    if (message.startsWith("http_")) {
        const code = Number(message.slice(5));
        return code >= 500;
    }
    const permanent = ["hash_mismatch", "size_mismatch", "size_exceeded", "invalid_download_url", "missing_install_path", "archive_too_large", "unsafe_entry", "disk_full", "install_path_not_writable", "install_path_missing", "install_path_invalid"];
    return !permanent.some((code) => message.includes(code));
}

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Traducción de los códigos de error de instalación (§2) a texto claro
// para el toast; null cuando no hay código conocido.
function friendlyDownloadError(message) {
    if (message.includes("disk_full")) return "sin espacio suficiente en el disco de destino";
    if (message.includes("install_path_not_writable")) return "la carpeta de instalación no es escribible (permisos)";
    if (message.includes("install_path_invalid")) return "la ruta de instalación no es válida";
    if (message.includes("install_path_missing")) return "la carpeta de instalación ya no existe";
    if (message.includes("hash_mismatch")) return "la descarga no coincide con el checksum publicado";
    if (message.includes("size_mismatch") || message.includes("size_exceeded")) return "el tamaño descargado no coincide con el publicado";
    if (message.startsWith("http_")) return `el servidor respondió HTTP ${message.slice(5)}`;
    return null;
}

function DownloadsProvider({ children })
{
    const { notify, updateNotification } = useNotifications();
    const [downloads, setDownloads] = useState([]);
    const [library, setLibrary] = useState([]);
    const [unseenCount, setUnseenCount] = useState(0);

    const unseenRef = useRef(0);
    const toastStateRef = useRef(new Map());
    const toastCreatedRef = useRef(new Set());
    const downloadsRef = useRef(downloads);
    downloadsRef.current = downloads;

    // Progreso real de la descarga (lo emite install_mod en Rust).
    useEffect(() => {
        let unlisten = null;
        let cancelled = false;
        listen("install-progress", (event) => {
            const { id, received, total } = event.payload || {};
            if (id == null || !total) return;
            setDownloads((previous) => previous.map((item) => {
                if (String(item.id) !== String(id) || item.status !== "downloading") return item;
                const progress = Math.min(100, Math.round((received / total) * 100));
                const startedAt = item._startedAt || Date.now();
                const elapsed = Math.max(1, (Date.now() - startedAt) / 1000);
                const etaSeconds = received > 0 ? Math.round(((total - received) / received) * elapsed) : item.etaSeconds;
                return { ...item, progress, etaSeconds };
            }));
        }).then((cleanup) => {
            if (cancelled) cleanup();
            else unlisten = cleanup;
        }).catch(() => {
            // event API no disponible fuera de Tauri
        });
        return () => {
            cancelled = true;
            if (unlisten) unlisten();
        };
    }, []);

    // Un Toast por descarga: nace con el inicio, sigue el progreso (con
    // throttle de 2 puntos para no repintar en cada tick) y se cierra como
    // éxito al completar. Nunca se crea un aviso por cambio de porcentaje.
    useEffect(() => {
        const states = toastStateRef.current;

        downloads.forEach((item) => {
            const key = String(item.id);
            const toastId = `download-${key}`;
            const kind = item.kind || "mod";
            const events = downloadEventIds(kind);
            const category = downloadCategory(kind);
            const kindLabel = kind === "update" ? "actualización" : kind === "dlc" ? "DLC" : "mod";
            const name = item.mod?.m_name || item.libraryItem?.name || "Contenido";
            const progressInt = Math.round(item.progress || 0);
            const previous = states.get(key);

            if (item.status === "downloading" || item.status === "paused") {
                if (!previous) {
                    const created = notify({
                        id: toastId,
                        type: "progress",
                        progress: progressInt,
                        category,
                        eventId: events.started,
                        title: `Descargando ${kindLabel}`,
                        description: name
                    });
                    if (created) {
                        toastCreatedRef.current.add(toastId);
                    }
                } else if (Math.abs(progressInt - previous.progress) >= 2 || previous.status !== item.status) {
                    updateNotification(toastId, {
                        progress: progressInt,
                        title: item.status === "paused" ? "Descarga en pausa" : `Descargando ${kindLabel}`,
                        description: name
                    });
                }
            }

            if (item.status === "completed" && previous?.status !== "completed") {
                if (toastCreatedRef.current.has(toastId)) {
                    updateNotification(toastId, {
                        type: "success",
                        progress: 100,
                        title: kind === "mod" ? "Descarga completa" : `${kindLabel[0].toUpperCase()}${kindLabel.slice(1)} listo`,
                        description: name
                    });
                } else {
                    notify({
                        id: toastId,
                        type: "success",
                        progress: 100,
                        category,
                        eventId: events.completed,
                        title: kind === "mod" ? "Descarga completa" : `${kindLabel[0].toUpperCase()}${kindLabel.slice(1)} listo`,
                        description: name
                    });
                }
            }

            states.set(key, { status: item.status, progress: progressInt });
        });
    }, [downloads, notify, updateNotification]);

    const refreshLibrary = useCallback(async () => {
        const mods = await invoke("get_installed_mods");
        if (!Array.isArray(mods)) {
            return;
        }
        setLibrary((current) => {
            const byId = new Map();
            mods.forEach((item) => byId.set(String(item.id), item));
            current.forEach((item) => byId.set(String(item.id), { ...(byId.get(String(item.id)) || {}), ...item }));
            return Array.from(byId.values());
        });
    }, []);

    useEffect(() => {
        refreshLibrary().catch(() => {
            // sin manifest de mods instalados
        });
    }, [refreshLibrary]);

    // Rust acumula las horas jugadas cuando el proceso del mod termina. Al
    // recibir el evento se relee el manifiesto para refrescar las cards y las
    // reseñas sin reiniciar el launcher.
    useEffect(() => {
        let unlisten = null;
        let cancelled = false;

        listen("prisma-mod-exited", () => {
            refreshLibrary().catch(() => {});
        }).then((cleanup) => {
            if (cancelled) {
                cleanup();
                return;
            }
            unlisten = cleanup;
        }).catch(() => {
            // event API no disponible fuera de Tauri
        });

        return () => {
            cancelled = true;
            if (unlisten) {
                unlisten();
            }
        };
    }, [refreshLibrary]);



    const markDownloadsSeen = useCallback(() => {
        unseenRef.current = 0;
        setUnseenCount(0);
    }, []);

    const addToLibrary = useCallback((item) => {
        const libraryItem = {
            ...item.libraryItem,
            source: item.libraryItem.source || "downloaded"
        };

        setLibrary((current) => {
            if (current.some((entry) => entry.id === libraryItem.id)) {
                return current;
            }
            return [libraryItem, ...current];
        });

        invoke("save_installed_mod", { installedMod: libraryItem })
            .then((stored) => {
                setLibrary((current) => current.map((entry) =>
                    entry.id === libraryItem.id ? { ...entry, ...stored } : entry
                ));
            })
            .catch((error) => {
                console.error("No se pudo registrar el mod en assets:", error);
            });
    }, []);

    const removeFromLibrary = useCallback((id) => {
        setLibrary((current) => current.filter((entry) => String(entry.id) !== String(id)));
    }, []);

    // Desinstalación real (§2): Rust borra la carpeta instalada del
    // Workshop (con guardias) y el manifiesto; aquí se limpia la
    // biblioteca en memoria, los assets personalizados y las entradas
    // de descarga del ítem. Con descarga en curso se rechaza.
    const uninstallInstalledMod = useCallback(async (id) => {
        const active = downloadsRef.current.find((item) =>
            String(item.id) === String(id) && (item.status === "downloading" || item.status === "paused"));
        if (active) {
            throw new Error("download_in_progress");
        }
        const result = await invoke("uninstall_mod", { modId: String(id) });
        resetModAssetsInStore(id);
        setDownloads((previous) => previous.filter((item) => String(item.id) !== String(id)));
        removeFromLibrary(id);
        return result;
    }, [removeFromLibrary]);

    // Actualización aplicada (§2): reemplaza el ítem ya instalado por
    // la versión nueva en memoria y en su manifiesto, conservando el
    // resto de campos (ejecutable, fecha original no: installedAt se
    // renueva porque es la fecha de esta instalación del parche).
    const updateInstalledMod = useCallback((item) => {
        const libraryItem = {
            ...item.libraryItem,
            source: item.libraryItem.source || "downloaded",
            installedAt: new Date().toISOString()
        };

        setLibrary((current) => current.map((entry) =>
            String(entry.id) === String(libraryItem.id) ? { ...entry, ...libraryItem } : entry
        ));

        invoke("save_installed_mod", { installedMod: libraryItem })
            .then((stored) => {
                setLibrary((current) => current.map((entry) =>
                    String(entry.id) === String(libraryItem.id) ? { ...entry, ...stored } : entry
                ));
            })
            .catch((error) => {
                console.error("No se pudo registrar la actualización en assets:", error);
            });
    }, []);

    // Descarga e instalación reales (§2): Rust baja el zip, verifica
    // tamaño/SHA-256 cuando el catálogo los publica, lo extrae en la
    // Carpeta Workshop elegida y emite progreso. Pausar conserva el
    // .part y reanudar continúa por rangos; los fallos transitorios se
    // reintentan solos (3 intentos, backoff 1s/2s) sobre ese mismo .part.
    const runRealInstall = useCallback(async (entry, options = {}) => {
        const startedEntry = { ...entry, _startedAt: Date.now() };
        setDownloads((previous) => previous.map((item) =>
            String(item.id) === String(entry.id) ? { ...item, _startedAt: startedEntry._startedAt } : item
        ));
        let resume = options.resume === true;
        for (let attempt = 0; attempt < 3; attempt++) {
            if (attempt > 0) {
                const current = downloadsRef.current.find((item) => String(item.id) === String(entry.id));
                if (!current || current.status !== "downloading") {
                    return;
                }
            }
            try {
                const result = await invoke("install_mod", {
                    downloadId: String(entry.id),
                    name: entry.libraryItem?.name || "mod",
                    downloadUrl: entry.libraryItem?.link || entry.mod?.m_link || "",
                    expectedSha256: entry.libraryItem?.checksum || null,
                    expectedSize: entry.libraryItem?.fileSize || null,
                    installPath: entry.libraryItem?.installPath || "",
                    resume
                });
                const completed = {
                    ...entry,
                    libraryItem: { ...entry.libraryItem, installPath: result?.installedPath || entry.libraryItem?.installPath }
                };
                if (entry.kind === "update") {
                    updateInstalledMod(completed);
                } else {
                    addToLibrary(completed);
                }
                setDownloads((previous) => previous.map((item) =>
                    String(item.id) === String(entry.id)
                        ? { ...item, progress: 100, etaSeconds: 0, status: "completed" }
                        : item
                ));
                return;
            } catch (error) {
                const message = String(error?.message || error);
                if (message.includes("cancelled") || message.includes("paused")) {
                    return;
                }
                if (isRetryableDownloadError(message) && attempt < 2) {
                    resume = true;
                    await sleepMs(1000 * (attempt + 1));
                    continue;
                }
                setDownloads((previous) => previous.map((item) =>
                    String(item.id) === String(entry.id)
                        ? { ...item, status: "failed", error: message }
                        : item
                ));
                const friendly = friendlyDownloadError(message);
                const errorName = entry.libraryItem?.name || entry.mod?.m_name || message;
                notify({
                    id: `download-error-${String(entry.id)}`,
                    type: "error",
                    category: downloadCategory(entry.kind || "mod"),
                    title: "No se pudo descargar",
                    description: friendly ? `${errorName} — ${friendly}` : errorName
                });
                return;
            }
        }
    }, [addToLibrary, updateInstalledMod, notify]);

    // Actualización real de un mod instalado (§2): descarga el parche
    // del catálogo por el mismo camino verificado de install_mod
    // (Rust lo aplica como overlay sobre la carpeta instalada) y al
    // completar vuelca la versión nueva con updateInstalledMod. Si
    // falla en cualquier punto, la versión instalada no cambia.
    // Devuelve false sin iniciar cuando falta URL, carpeta o ya hay
    // otra descarga de este mod en curso.
    const startDownloadUpdate = useCallback((installedMod, update) => {
        if (!installedMod?.id || !update?.download_url) {
            return false;
        }
        if (downloadsRef.current.some((item) => String(item.id) === String(installedMod.id))) {
            return false;
        }
        // Destino en disco: installPath es la carpeta Workshop instalada
        // (completa tras §213, o el padre en ítems antiguos); `folder`
        // es el almacén de manifiestos (.prisma/assets) y sólo sirve de
        // último recurso cuando no apunta a ese almacén.
        const safeNameOf = (name) => Array.from(String(name || "mod")).map((ch) => (ch.codePointAt(0) < 32 || "<>:\"/\\|?*".includes(ch)) ? "_" : ch).join("").trim().replace(/^\.+/, "").replace(/\.+$/, "") || "mod";
        let rawPath = String(installedMod.installPath || "");
        if (!rawPath) {
            const folderPath = String(installedMod.folder || "");
            const folderSegments = folderPath.split(/[\\/]+/).filter(Boolean);
            const inManifestStore = folderSegments.some((segment, index) => segment === ".prisma" && folderSegments[index + 1] === "assets");
            if (!inManifestStore) {
                rawPath = folderPath;
            }
        }
        const lastSegment = rawPath.split(/[\\/]+/).filter(Boolean).pop() || "";
        const isFullDest = lastSegment === installedMod.name || lastSegment === safeNameOf(installedMod.name);
        const parentPath = isFullDest ? rawPath.replace(/[\\/]+[^\\/]+$/, "") : rawPath;
        if (!parentPath) {
            return false;
        }

        const libraryItem = {
            ...installedMod,
            checksum: update.checksum || update.m_checksum || installedMod.checksum || null,
            fileSize: update.file_size || update.fileSize || installedMod.fileSize || null,
            version: update.version || installedMod.version,
            updateLink: null,
            installPath: parentPath
        };
        const entry = {
            id: installedMod.id,
            kind: "update",
            libraryItem,
            progress: 0,
            etaSeconds: null,
            status: "downloading",
            mod: installedMod
        };
        setDownloads((previous) => [entry, ...previous]);

        unseenRef.current += 1;
        setUnseenCount(unseenRef.current);
        runRealInstall(entry);
        return true;
    }, [runRealInstall]);

    const startDownload = useCallback((mod, kind = "mod", options = {}) => {
        const id = mod.ID;

        if (downloadsRef.current.some((item) => item.id === id)) {
            return;
        }

        {
            const workshop = getActiveWorkshopFolder();
            const libraryItem = {
                id: mod.ID,
                name: mod.m_name,
                description: mod.m_desc,
                category: mod.m_cover ? "Mod" : "Mod",
                cover: mod.m_cover || null,
                publisher: mod.m_devgroupname || null,
                producer: mod.m_producername || null,
                producerLogo: mod.m_producerlogo || null,
                devgroupLogo: mod.m_devgrouplogo || null,
                accentcolor: mod.m_accentcolor || null,
                hoverImage: mod.m_hoverimage || null,
                hoverMusic: mod.m_hovermusic || null,
                shadowColor: mod.m_shadowcolor || null,
                version: mod.m_version || mod.m_update?.version || "1.0.0",
                downloads: mod.m_downloads || 0,
                rating: mod.m_ratingAverage || 0,
                tags: mod.m_tags || [],
                link: mod.m_link || null,
                checksum: mod.m_checksum || mod.checksum || null,
                fileSize: mod.m_file_size || mod.fileSize || null,
                updateLink: mod.m_update?.download_url || null,
                installPath: options.installPath !== undefined ? options.installPath : (workshop ? workshop.path : null),
                workshopFolder: options.workshopFolderId !== undefined ? options.workshopFolderId : (workshop ? workshop.id : null),
                // Procedencia (small_notes Library): servidor de origen + id
                // original en ese reino. Viaja en el manifiesto (mod.json).
                origin: buildModOrigin(mod, loadActiveServer(), mod.m_version || mod.m_update?.version || "1.0.0"),
                // DLC independiente (§2): identidad propia desacoplada del mod.
                ...(kind === "dlc" ? { dlcId: mod.m_dlcId || null, dlcModId: mod.m_modId || null } : {}),
                installedAt: new Date().toISOString()
            };

            const entry = {
                id,
                kind,
                libraryItem,
                progress: 0,
                etaSeconds: null,
                status: "downloading",
                mod
            };
            setDownloads((previous) => [entry, ...previous]);

            unseenRef.current += 1;
            setUnseenCount(unseenRef.current);
            runRealInstall(entry);
        }
    }, [runRealInstall]);

    const pauseDownload = useCallback((id) => {
        invoke("cancel_install", { downloadId: String(id), keepPartial: true }).catch(() => {});
        setDownloads((previous) => previous.map((item) =>
            item.id === id && item.status === "downloading"
                ? { ...item, status: "paused" }
                : item
        ));
    }, []);

    const resumeDownload = useCallback((id) => {
        const entry = downloadsRef.current.find((item) => String(item.id) === String(id));
        setDownloads((previous) => previous.map((item) =>
            item.id === id && item.status === "paused"
                ? { ...item, status: "downloading", etaSeconds: null }
                : item
        ));
        if (entry) {
            runRealInstall({ ...entry, status: "downloading" }, { resume: true });
        }
    }, [runRealInstall]);

    const cancelDownload = useCallback((id) => {
        invoke("cancel_install", { downloadId: String(id), keepPartial: false }).catch(() => {});
        const item = downloadsRef.current.find((entry) => String(entry.id) === String(id));
        if (item) {
            const kind = item.kind || "mod";
            const events = downloadEventIds(kind);
            const category = downloadCategory(kind);
            const toastId = `download-${String(id)}`;
            const name = item.mod?.m_name || item.libraryItem?.name || "Contenido";
            if (toastCreatedRef.current.has(toastId)) {
                updateNotification(toastId, {
                    type: "warning",
                    progress: null,
                    title: "Descarga cancelada",
                    description: name
                });
            } else {
                notify({
                    id: toastId,
                    type: "warning",
                    progress: null,
                    category,
                    eventId: events.cancelled,
                    title: "Descarga cancelada",
                    description: name
                });
            }
            toastCreatedRef.current.delete(toastId);
            toastStateRef.current.delete(String(id));
        }
        setDownloads((previous) => previous.filter((item) => item.id !== id));
    }, [notify, updateNotification]);

    const clearCompleted = useCallback(() => {
        setDownloads((previous) => previous.filter((item) => item.status !== "completed"));
    }, []);

    const getDownload = useCallback((id) => {
        return downloads.find((item) => item.id === id) || null;
    }, [downloads]);

    const isInLibrary = useCallback((id) => {
        return library.some((item) => item.id === id);
    }, [library]);

    const value = useMemo(() => ({
        downloads,
        library,
        unseenCount,
        formatEta,
        startDownload,
        startDownloadUpdate,
        pauseDownload,
        resumeDownload,
        cancelDownload,
        clearCompleted,
        getDownload,
        isInLibrary,
        markDownloadsSeen,
        addToLibrary,
        removeFromLibrary,
        uninstallInstalledMod,
        refreshLibrary
    }), [downloads, library, unseenCount, startDownload, startDownloadUpdate, pauseDownload, resumeDownload, cancelDownload, clearCompleted, getDownload, isInLibrary, markDownloadsSeen, addToLibrary, removeFromLibrary, uninstallInstalledMod, refreshLibrary]);

    return (
        <DownloadsContext.Provider value={value}>
            {children}
        </DownloadsContext.Provider>
    );
}

function useDownloads()
{
    const context = useContext(DownloadsContext);
    if (!context) {
        throw new Error("useDownloads debe usarse dentro de DownloadsProvider");
    }
    return context;
}

export { DownloadsProvider, useDownloads };
