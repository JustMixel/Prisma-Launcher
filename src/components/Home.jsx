import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useDownloads } from "../context/DownloadsContext.jsx";
import { useNotifications } from "../context/NotificationsContext.jsx";
import CustomFileDialog, { IMAGE_FILTERS } from "./CustomFileDialog.jsx";
import strandedHoverImage from "../assets/stranded.png";
import demoHoverMusic from "../assets/prestart.ogg";
import { DESKTOP_TEXT_SHADOW, desktopShadowGradient } from "../utils/shadowColor.js";
import { shrinkImageDataUrl } from "../utils/imageResize.js";
import { CREATOR_API } from "../utils/creatorApi.js";
import { useModAssetsMap } from "../hooks/useModAssets.js";
import { getModAsset } from "../utils/modAssets.js";
import {
    LIBRARY_FOLDERS_KEY,
    FOLDER_COLOR_PRESETS,
    isValidFolderColor,
    parseStoredLibraryFolders,
    serializeLibraryFolders,
    createFolder,
    normalizeFolder,
    normalizeFolderName,
    folderById,
    setModFolder,
    removeModFolder,
    removeFolderFromState,
    collectFolderSubtree,
    folderChildren,
    modsInFolderSubtree,
    moveFolderToParent as applyFolderParent,
    deleteFolderFromState,
    setFolderColor as applyFolderColor,
    setFolderIcon as applyFolderIcon,
    resetFolderAppearance
} from "../utils/libraryFolders.js";
import styles from "./Home.module.css";

// Tiempo de espera antes de activar la vista previa (estilo PS5).
const DWELL_MS = 1000;
// Margen al salir del grid para no cortar la preview en un roce.
const LEAVE_GRACE_MS = 150;
// Duración del fundido de salida (imagen + audio).
const EXIT_MS = 480;
const DEFAULT_BOUNDS = { top: 0, left: 0, width: 1280, height: 720 };

function loadStoredFolders()
{
    try {
        return localStorage.getItem(LIBRARY_FOLDERS_KEY);
    } catch {
        return null;
    }
}

// Clave de orden para el escritorio. Mods y carpetas comparten un único
// espacio de orden para poder intercalarse en el mismo grid.
function entryKey(type, id)
{
    return `${type}:${String(id)}`;
}

function orderDesktopEntries(entries, order)
{
    if (!order || order.length === 0) {
        return entries;
    }
    const rank = new Map();
    order.forEach((key, index) => rank.set(String(key), index));
    const known = entries.filter((entry) => rank.has(entry.key));
    const rest = entries.filter((entry) => !rank.has(entry.key));
    known.sort((a, b) => rank.get(a.key) - rank.get(b.key));
    return known.concat(rest);
}

// Convierte la imagen elegida en un data URL acotado. Se reduce a 256 px de
// lado para no inflar localStorage con la portada de la carpeta.
const FOLDER_ICON_MAX_BYTES = 16 * 1024 * 1024;

function shrinkFolderIcon(source)
{
    return shrinkImageDataUrl(source, { max: 256, quality: 0.85 });
}

function PlayIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" stroke="none">
            <path d="M8 5v14l11-7z" />
        </svg>
    );
}

// Icono de carpeta para las tarjetas de carpetas del escritorio. Las
// carpetas pobladas (con mods) se renderizan con el fill activo para
// diferenciarlas de las vacías.
function FolderGlyph({ filled, size = 14 })
{
    return (
        <svg
            viewBox="0 0 24 24"
            width={size}
            height={size}
            fill={filled ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
        </svg>
    );
}

function Home({ hoverImageEnabled = true, hoverMusicEnabled = true })
{
    const { library } = useDownloads();
    const { notify } = useNotifications();
    const [installedMods, setInstalledMods] = useState([]);
    const [catalog, setCatalog] = useState({});
    const [runningId, setRunningId] = useState(null);
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");
    const [preview, setPreview] = useState(null);
    const [previewBounds, setPreviewBounds] = useState(DEFAULT_BOUNDS);
    const [previewImage, setPreviewImage] = useState(null);
    const [closing, setClosing] = useState(false);
    const [folderState, setFolderState] = useState(() => parseStoredLibraryFolders(loadStoredFolders()));
    const [renamingFolderId, setRenamingFolderId] = useState(null);
    const [renameValue, setRenameValue] = useState("");
    const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState(null);
    const [contextMenu, setContextMenu] = useState(null);
    const [dragOverKey, setDragOverKey] = useState(null);
    const [dragGhost, setDragGhost] = useState(null);
    const [activeFolderId, setActiveFolderId] = useState(null);
    const [iconFolderId, setIconFolderId] = useState(null);
    const [folderComposer, setFolderComposer] = useState(null);
    const [newFolderName, setNewFolderName] = useState("");
    const [dropPreview, setDropPreview] = useState(null);
    const [draggingKey, setDraggingKey] = useState(null);
    const [renamedModNames, setRenamedModNames] = useState({});
    const [renamingModId, setRenamingModId] = useState(null);
    const [renameModValue, setRenameModValue] = useState("");
    const [removedModIds, setRemovedModIds] = useState([]);
    const modAssets = useModAssetsMap();

    const dwellTimer = useRef(null);
    const leaveTimer = useRef(null);
    const closeTimer = useRef(null);
    const audioFadeRef = useRef(null);
    const audioRef = useRef(null);
    const musicSourceRef = useRef(null);
    const musicFallbackRef = useRef(false);
    const gridRef = useRef(null);
    const homeRef = useRef(null);
    const dragRef = useRef(null);
    const suppressClickRef = useRef(false);

    useEffect(() => {
        let cancelled = false;

        invoke("get_installed_mods")
            .then((mods) => {
                if (!cancelled) {
                    setInstalledMods(Array.isArray(mods) ? mods : []);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setInstalledMods([]);
                }
            });

        return () => { cancelled = true; };
    }, [library.length]);

    // El catálogo completa los datos de hover de mods instalados antes de que
    // existieran esos campos en el manifiesto local.
    useEffect(() => {
        let cancelled = false;

        async function loadCatalog()
        {
            try {
                const response = await fetch(`${CREATOR_API}/mods`);
                if (!response.ok) {
                    return;
                }
                const data = await response.json();
                if (cancelled || !Array.isArray(data)) {
                    return;
                }
                const byId = {};
                data.forEach((mod) => {
                    byId[String(mod.ID)] = {
                        name: mod.m_name || null,
                        description: mod.m_desc || null,
                        cover: mod.m_cover || null,
                        accentcolor: mod.m_accentcolor || null,
                        hoverImage: mod.m_hoverimage || null,
                        hoverMusic: mod.m_hovermusic || null,
                        shadowColor: mod.m_shadowcolor || null
                    };
                });
                setCatalog(byId);
            } catch {
                // Sin servidor: los mods ya instalados siguen funcionando.
            }
        }

        loadCatalog();
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        return () => {
            [dwellTimer, leaveTimer, closeTimer].forEach((timer) => {
                if (timer.current) {
                    clearTimeout(timer.current);
                    timer.current = null;
                }
            });
            if (audioFadeRef.current) {
                cancelAnimationFrame(audioFadeRef.current);
                audioFadeRef.current = null;
            }
            const audio = audioRef.current;
            if (audio) {
                audio.pause();
            }
        };
    }, []);

    useEffect(() => {
        try {
            localStorage.setItem(LIBRARY_FOLDERS_KEY, serializeLibraryFolders(folderState));
        } catch {
            // Sin almacenamiento: las carpetas viven en memoria.
        }
    }, [folderState]);

    useEffect(() => {
        function handleKeyDown(event) {
            if (event.key === "Escape") {
                setContextMenu(null);
            }
        }
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, []);

    const desktopItems = useMemo(() => {
        const byId = new Map();
        library.forEach((item) => byId.set(String(item.id), item));
        installedMods.forEach((item) => {
            const key = String(item.id);
            byId.set(key, { ...(byId.get(key) || {}), ...item });
        });

        const removed = new Set(removedModIds);
        const items = Array.from(byId.values())
            .filter((item) => !removed.has(String(item.id)))
            .map((item) => {
                const remote = catalog[String(item.id)];
                const merged = !remote ? item : {
                    ...item,
                    name: renamedModNames[String(item.id)] || item.name || remote.name,
                    description: item.description || remote.description,
                    cover: item.cover || remote.cover,
                    accentcolor: item.accentcolor || remote.accentcolor,
                    hoverImage: item.hoverImage || remote.hoverImage,
                    hoverMusic: item.hoverMusic || remote.hoverMusic,
                    shadowColor: item.shadowColor || remote.shadowColor
                };
                // La personalización del usuario gana sobre el asset publicado.
                return {
                    ...merged,
                    hoverImage: getModAsset(modAssets, item.id, "hoverImage") || merged.hoverImage
                };
            });
        return items;
    }, [library, installedMods, catalog, removedModIds, renamedModNames, modAssets]);

    // Escritorio raíz: solo mods sin carpeta + carpetas raíz (parentId null),
    // mezclados y ordenados por el orden persistido. Los mods asignados y las
    // subcarpetas viven dentro de su carpeta.
    const desktopEntries = useMemo(() => {
        const mods = desktopItems
            .filter((item) => !folderState.modFolders[String(item.id)])
            .map((item) => ({
                type: "mod",
                id: String(item.id),
                key: entryKey("mod", item.id),
                item
            }));
        const folders = folderChildren(folderState.folders, null).map((folder) => ({
            type: "folder",
            id: String(folder.id),
            key: entryKey("folder", folder.id),
            folder
        }));
        return orderDesktopEntries([...mods, ...folders], folderState.order);
    }, [desktopItems, folderState.folders, folderState.modFolders, folderState.order]);

    // Contenido de la carpeta abierta: sus mods y sus subcarpetas, en el orden
    // persistido de esa carpeta.
    const folderEntries = useMemo(() => {
        if (!activeFolderId) {
            return [];
        }
        const parent = String(activeFolderId);
        const mods = desktopItems
            .filter((item) => String(folderState.modFolders[String(item.id)]) === parent)
            .map((item) => ({
                type: "mod",
                id: String(item.id),
                key: entryKey("mod", item.id),
                item
            }));
        const subfolders = folderChildren(folderState.folders, parent).map((folder) => ({
            type: "folder",
            id: String(folder.id),
            key: entryKey("folder", folder.id),
            folder
        }));
        return orderDesktopEntries(
            [...mods, ...subfolders],
            folderState.folderOrders[parent]
        );
    }, [desktopItems, folderState.folders, folderState.modFolders, folderState.folderOrders, activeFolderId]);

    const activeFolder = activeFolderId ? folderById(folderState.folders, activeFolderId) : null;

    // Ruta de la carpeta abierta (raíz → actual) para el encabezado.
    const activeFolderPath = useMemo(() => {
        const names = [];
        const seen = new Set();
        let cursor = activeFolder;
        while (cursor && !seen.has(String(cursor.id))) {
            seen.add(String(cursor.id));
            names.unshift(cursor.name);
            cursor = cursor.parentId ? folderById(folderState.folders, cursor.parentId) : null;
        }
        return names.join(" / ");
    }, [activeFolder, folderState.folders]);

    useEffect(() => {
        if (activeFolderId && !activeFolder) {
            setActiveFolderId(null);
        }
    }, [activeFolderId, activeFolder]);

    useEffect(() => {
        setDropPreview(null);
    }, [activeFolderId]);

    useEffect(() => {
        if (preview) {
            setPreviewBounds(measurePreviewBounds());
        }
    }, [preview]);

    useEffect(() => {
        if (!preview) {
            return undefined;
        }

        function handleResize()
        {
            setPreviewBounds(measurePreviewBounds());
        }

        window.addEventListener("resize", handleResize);
        return () => window.removeEventListener("resize", handleResize);
    }, [preview]);

    useEffect(() => {
        if (!preview) {
            setPreviewImage(null);
            return undefined;
        }

        if (!hoverImageEnabled) {
            setPreviewImage(null);
            return undefined;
        }

        const preferred = preview.item.hoverImage || strandedHoverImage;
        setPreviewImage(preferred);

        if (!preferred || preferred === strandedHoverImage) {
            return undefined;
        }

        let cancelled = false;
        const probe = new Image();
        probe.onerror = () => {
            if (!cancelled) {
                setPreviewImage(strandedHoverImage);
            }
        };
        probe.src = preferred;

        return () => {
            cancelled = true;
            probe.onerror = null;
        };
    }, [preview, hoverImageEnabled]);

    // Al desactivar la música de hover se corta la que esté sonando.
    useEffect(() => {
        if (!hoverMusicEnabled) {
            const audio = audioRef.current;
            if (audio) {
                audio.pause();
            }
        }
    }, [hoverMusicEnabled]);

    useEffect(() => {
        function resumePreviewMusic()
        {
            const audio = audioRef.current;
            if (!audio || !preview) {
                return;
            }
            playAudio();
        }

        window.addEventListener("pointerdown", resumePreviewMusic);
        return () => window.removeEventListener("pointerdown", resumePreviewMusic);
    }, [preview]);

    function measurePreviewBounds()
    {
        const grid = gridRef.current;
        const main = grid ? grid.closest(".main-content") : null;
        const element = main || grid;
        if (!element) {
            return { ...DEFAULT_BOUNDS, width: window.innerWidth, height: window.innerHeight };
        }
        const rect = element.getBoundingClientRect();
        return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
    }

    function clearTimers()
    {
        [dwellTimer, leaveTimer, closeTimer].forEach((timer) => {
            if (timer.current) {
                clearTimeout(timer.current);
                timer.current = null;
            }
        });
    }

    function cancelAudioFade(restoreVolume = true)
    {
        if (audioFadeRef.current) {
            cancelAnimationFrame(audioFadeRef.current);
            audioFadeRef.current = null;
        }
        if (restoreVolume) {
            const audio = audioRef.current;
            if (audio) {
                audio.volume = 0.5;
            }
        }
    }

    function fadeAudioTo(targetVolume, duration, stopAtEnd = false)
    {
        const audio = audioRef.current;
        if (!audio) {
            return;
        }

        cancelAudioFade(false);

        if (audio.paused) {
            audio.volume = stopAtEnd ? 0.5 : targetVolume;
            return;
        }

        const from = audio.volume;
        const startedAt = performance.now();

        function step(now)
        {
            const progress = Math.min(1, (now - startedAt) / duration);
            audio.volume = from + (targetVolume - from) * progress;

            if (progress < 1) {
                audioFadeRef.current = requestAnimationFrame(step);
                return;
            }

            audioFadeRef.current = null;
            if (stopAtEnd) {
                audio.pause();
                audio.currentTime = 0;
            }
            audio.volume = 0.5;
        }

        audioFadeRef.current = requestAnimationFrame(step);
    }

    function fadeAudioOut(duration)
    {
        fadeAudioTo(0, duration, true);
    }

    // Fundido de salida: la imagen se desvanece, el audio baja y recién al
    // final se desmonta la preview.
    function beginClose()
    {
        if (closeTimer.current) {
            return;
        }

        clearTimers();

        if (!preview) {
            return;
        }

        setClosing(true);
        fadeAudioOut(EXIT_MS);

        closeTimer.current = setTimeout(() => {
            closeTimer.current = null;
            setPreview(null);
            setClosing(false);
            setPreviewImage(null);
        }, EXIT_MS);
    }

    function scheduleStop()
    {
        if (!preview || closeTimer.current) {
            return;
        }

        if (leaveTimer.current) {
            clearTimeout(leaveTimer.current);
        }

        leaveTimer.current = setTimeout(() => {
            leaveTimer.current = null;
            beginClose();
        }, LEAVE_GRACE_MS);
    }

    function cancelScheduledStop()
    {
        if (leaveTimer.current) {
            clearTimeout(leaveTimer.current);
            leaveTimer.current = null;
        }
    }

    function playAudio()
    {
        const audio = audioRef.current;
        if (!audio) {
            return;
        }

        cancelAudioFade();
        audio.volume = 0.5;

        try {
            audio.currentTime = 0;
        } catch {
            // El audio todavía no tiene metadatos.
        }

        const playback = audio.play();
        if (playback && typeof playback.catch === "function") {
            playback.catch(() => {});
        }
    }

    function startPreviewMusic(item)
    {
        if (!hoverMusicEnabled) {
            return;
        }
        const audio = audioRef.current;
        if (!audio) {
            return;
        }

        const preferred = item.hoverMusic || demoHoverMusic;
        musicFallbackRef.current = !item.hoverMusic;

        if (musicSourceRef.current !== preferred) {
            audio.src = preferred;
            musicSourceRef.current = preferred;
        }

        audio.loop = true;
        audio.volume = 0.5;
        playAudio();
    }

    function handleAudioError()
    {
        const audio = audioRef.current;
        if (!audio || musicFallbackRef.current) {
            return;
        }

        musicFallbackRef.current = true;
        musicSourceRef.current = demoHoverMusic;
        audio.src = demoHoverMusic;
        playAudio();
    }

    function handleHoverStart(mod, event)
    {
        if (dragRef.current && dragRef.current.active) {
            return;
        }
        if (!hoverImageEnabled && !hoverMusicEnabled) {
            return;
        }
        cancelScheduledStop();

        const id = String(mod.id);
        // Si ya se está desvaneciendo, dejar que termine: volver a mostrarla
        // a mitad del fundido produciría un parpadeo.
        if (preview && preview.id === id && !closeTimer.current) {
            return;
        }

        if (dwellTimer.current) {
            clearTimeout(dwellTimer.current);
        }

        const tileRect = event.currentTarget.getBoundingClientRect();
        const gridRect = gridRef.current ? gridRef.current.getBoundingClientRect() : null;
        const referenceWidth = gridRect ? gridRect.width : window.innerWidth;
        const centerX = gridRect
            ? tileRect.left - gridRect.left + tileRect.width / 2
            : tileRect.left + tileRect.width / 2;
        const side = centerX > referenceWidth * 0.66 ? "left" : "right";

        dwellTimer.current = setTimeout(() => {
            dwellTimer.current = null;
            setPreviewBounds(measurePreviewBounds());
            setPreview({ id, side, item: mod });
            startPreviewMusic(mod);
        }, DWELL_MS);
    }

    function handleHoverEnd()
    {
        if (dwellTimer.current) {
            clearTimeout(dwellTimer.current);
            dwellTimer.current = null;
        }
    }

    async function handleRun(mod)
    {
        beginClose();
        setError("");
        setNotice("");
        setRunningId(String(mod.id));

        try {
            if (mod.executablePath) {
                await invoke("launch_mod", { path: mod.executablePath, modId: String(mod.id) });
                setNotice(`Ejecutando ${mod.name}.`);
                return;
            }

            if (mod.link) {
                await openUrl(mod.link);
                setNotice(`Abriendo el enlace de ${mod.name}.`);
                return;
            }

            setError(`${mod.name} no tiene un ejecutable registrado.`);
        } catch (runError) {
            setError(String(runError));
        } finally {
            setRunningId(null);
        }
    }

    function handleCreateFolder(name)
    {
        const requestedParent = folderComposer ? folderComposer.parentId : null;
        const parentId = requestedParent && folderById(folderState.folders, requestedParent)
            ? String(requestedParent)
            : null;
        const folder = createFolder(name, folderState.folders.map((item) => item.id), parentId);
        if (!folder) {
            return false;
        }
        setFolderState((previous) => {
            const key = entryKey("folder", folder.id);
            if (parentId) {
                const target = String(parentId);
                return {
                    ...previous,
                    folders: [...previous.folders, folder],
                    folderOrders: {
                        ...previous.folderOrders,
                        [target]: [
                            ...(previous.folderOrders[target] || []).filter((item) => item !== key),
                            key
                        ]
                    }
                };
            }
            return {
                ...previous,
                folders: [...previous.folders, folder],
                order: [...previous.order.filter((item) => item !== key), key]
            };
        });
        notify({
            type: "success",
            category: "desktop",
            eventId: "folder_created",
            title: "Carpeta creada",
            description: folder.name
        });
        return true;
    }

    function startRenameFolder(id)
    {
        setRenamingFolderId(id);
        setRenameValue(String((folderById(folderState.folders, id) || {}).name || ""));
    }

    function commitRenameFolder()
    {
        if (renamingFolderId === null) {
            return;
        }
        const next = normalizeFolderName(renameValue);
        if (next) {
            setFolderState((previous) => ({
                ...previous,
                folders: previous.folders.map((folder) => (
                    String(folder.id) === String(renamingFolderId)
                        ? normalizeFolder({ ...folder, name: next })
                        : folder
                ))
            }));
        }
        setRenamingFolderId(null);
    }

    function requestDeleteFolder(id)
    {
        setConfirmDeleteFolderId(id);
    }

    function confirmDeleteFolder()
    {
        if (confirmDeleteFolderId === null) {
            return;
        }
        const target = folderById(folderState.folders, confirmDeleteFolderId);
        const parentId = target && target.parentId ? String(target.parentId) : null;
        const doomed = collectFolderSubtree(folderState.folders, confirmDeleteFolderId);
        const doomedMods = modsInFolderSubtree(
            folderState.folders,
            folderState.modFolders,
            confirmDeleteFolderId
        );
        if (activeFolderId && doomed.has(String(activeFolderId))) {
            setActiveFolderId(parentId);
        }
        if (doomedMods.length > 0) {
            setRemovedModIds((previous) => Array.from(new Set([
                ...previous,
                ...doomedMods.map((modId) => String(modId))
            ])));
        }
        setFolderState((previous) => deleteFolderFromState(previous, confirmDeleteFolderId));
        setConfirmDeleteFolderId(null);
        setContextMenu(null);
        notify({
            type: "info",
            category: "desktop",
            eventId: "folder_deleted",
            title: "Carpeta eliminada",
            description: target ? target.name : ""
        });
    }

    // Mueve una carpeta a otro nivel: al padre indicado o a la raíz (null).
    // Si el destino está dentro de su propio subárbol, el modelo lo rechaza.
    function moveFolderBetweenParents(folderId, parentId)
    {
        setFolderState((previous) => {
            const folder = folderById(previous.folders, folderId);
            if (!folder) {
                return previous;
            }
            const target = parentId ? String(parentId) : null;
            const nextFolders = applyFolderParent(previous.folders, folderId, target);
            if (nextFolders === previous.folders) {
                return previous;
            }
            const current = folder.parentId ? String(folder.parentId) : null;
            if (current === target) {
                return previous;
            }
            const key = entryKey("folder", folderId);
            const order = previous.order.filter((item) => item !== key);
            const folderOrders = { ...previous.folderOrders };
            if (current) {
                folderOrders[current] = (folderOrders[current] || []).filter((item) => item !== key);
            }
            if (target) {
                folderOrders[target] = [
                    ...(folderOrders[target] || []).filter((item) => item !== key),
                    key
                ];
            } else {
                order.push(key);
            }
            return { ...previous, folders: nextFolders, order, folderOrders };
        });
    }

    // Asigna un mod a una carpeta: sale del orden raíz y entra al de la
    // carpeta. Quitar (folderId null) lo devuelve al final del escritorio.
    function assignModToFolder(modId, folderId)
    {
        setFolderState((previous) => {
            const key = entryKey("mod", modId);
            const previousFolderId = previous.modFolders[String(modId)];
            const modFolders = setModFolder(previous.modFolders, modId, folderId || null);
            const order = previous.order.filter((item) => String(item) !== key);
            const folderOrders = { ...previous.folderOrders };

            if (previousFolderId) {
                folderOrders[previousFolderId] = (folderOrders[previousFolderId] || [])
                    .filter((item) => String(item) !== key);
            }
            if (folderId) {
                const target = String(folderId);
                folderOrders[target] = [
                    ...(folderOrders[target] || []).filter((item) => String(item) !== key),
                    key
                ];
            } else {
                order.push(key);
            }
            return { ...previous, modFolders, order, folderOrders };
        });
    }

    function removeMod(modId)
    {
        const key = entryKey("mod", modId);
        setRemovedModIds((previous) => [...previous, String(modId)]);
        setFolderState((previous) => {
            const previousFolderId = previous.modFolders[String(modId)];
            const folderOrders = { ...previous.folderOrders };
            if (previousFolderId) {
                folderOrders[previousFolderId] = (folderOrders[previousFolderId] || [])
                    .filter((item) => String(item) !== key);
            }
            return {
                ...previous,
                modFolders: removeModFolder(previous.modFolders, modId),
                order: previous.order.filter((item) => String(item) !== key),
                folderOrders
            };
        });
    }

    function changeFolderColor(folderId, color)
    {
        setFolderState((previous) => ({
            ...previous,
            folders: applyFolderColor(previous.folders, folderId, color)
        }));
    }

    function folderColorOf(folderId)
    {
        const folder = folderById(folderState.folders, folderId);
        return folder && isValidFolderColor(folder.color) ? folder.color : FOLDER_COLOR_PRESETS[0];
    }

    function changeFolderIcon(folderId, icon)
    {
        setFolderState((previous) => ({
            ...previous,
            folders: applyFolderIcon(previous.folders, folderId, icon)
        }));
    }

    function resetFolderLook(folderId)
    {
        setFolderState((previous) => ({
            ...previous,
            folders: resetFolderAppearance(previous.folders, folderId)
        }));
    }

    function pickFolderIcon(folderId)
    {
        setError("");
        setIconFolderId(folderId);
    }

    // El explorador propio filtra por imagen; si el archivo es enorme conviene
    // frenarlo antes de leerlo entero y decodificarlo en el webview.
    async function validateFolderIcon(path)
    {
        try {
            const normalized = String(path).replace(/[\\/]+$/, "");
            const index = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
            if (index <= 0) {
                return null;
            }
            const entries = await invoke("list_directory", { path: normalized.slice(0, index) });
            const entry = entries.find((item) => String(item.path).toLowerCase() === normalized.toLowerCase());
            if (entry && entry.size > FOLDER_ICON_MAX_BYTES) {
                return "La imagen supera los 16 MB. Elegí una más liviana.";
            }
        } catch {
            // Sin tamaño disponible, el lector decide.
        }
        return null;
    }

    async function handleFolderIconSelect(path)
    {
        const folderId = iconFolderId;
        setIconFolderId(null);
        if (!path || folderId === null) {
            return;
        }
        try {
            const dataUrl = await invoke("read_file_as_data_url", { path });
            const icon = await shrinkFolderIcon(dataUrl);
            if (icon) {
                changeFolderIcon(folderId, icon);
            } else {
                setError("No se pudo procesar la imagen de la carpeta.");
            }
        } catch (readError) {
            setError(String(readError));
        }
    }

    // --- Drag con puntero (mouse) ---
    function currentEntries()
    {
        return activeFolderId ? folderEntries : desktopEntries;
    }

    function saveOrder(keys)
    {
        if (activeFolderId) {
            setFolderState((previous) => ({
                ...previous,
                folderOrders: { ...previous.folderOrders, [String(activeFolderId)]: keys }
            }));
            return;
        }
        setFolderState((previous) => ({ ...previous, order: keys }));
    }

    // Intercambia dos posiciones ocupadas.
    function swapEntries(sourceKey, targetKey)
    {
        const keys = currentEntries().map((entry) => entry.key);
        const from = keys.indexOf(sourceKey);
        const to = keys.indexOf(targetKey);
        if (from === -1 || to === -1 || from === to) {
            return;
        }
        const next = [...keys];
        [next[from], next[to]] = [next[to], next[from]];
        saveOrder(next);
    }

    // Inserta en una posición libre junto a targetKey (antes/después).
    function insertEntry(sourceKey, targetKey, position)
    {
        const keys = currentEntries().map((entry) => entry.key).filter((key) => key !== sourceKey);
        if (!targetKey) {
            keys.push(sourceKey);
            saveOrder(keys);
            return;
        }
        const index = keys.indexOf(targetKey);
        if (index === -1) {
            keys.push(sourceKey);
            saveOrder(keys);
            return;
        }
        keys.splice(position === "after" ? index + 1 : index, 0, sourceKey);
        saveOrder(keys);
    }

    function nearestInsertion(x, y, sourceKey)
    {
        const grid = gridRef.current;
        if (!grid) {
            return { key: "", position: "after" };
        }
        let bestKey = "";
        let bestPosition = "after";
        let bestDistance = Infinity;
        grid.querySelectorAll("[data-entry-key]").forEach((element) => {
            const key = element.getAttribute("data-entry-key");
            if (!key || key === sourceKey) {
                return;
            }
            const rect = element.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;
            const distance = Math.hypot(x - centerX, y - centerY);
            if (distance < bestDistance) {
                bestDistance = distance;
                bestKey = key;
                bestPosition = x > centerX ? "after" : "before";
            }
        });
        return { key: bestKey, position: bestPosition };
    }

    // Resuelve qué hará el drop en el punto actual. La previsualización y la
    // acción final comparten esta resolución para no divergir:
    //   into   → mod/carpeta entra en una carpeta (centro del tile)
    //   swap   → intercambia posición con el elemento bajo el puntero
    //   insert → hueco entre dos elementos del grid
    //   parent → sale al nivel superior (header / botón volver)
    function resolveDrop(x, y, drag)
    {
        if (!drag) {
            return null;
        }
        const element = document.elementFromPoint(x, y);
        if (!element || !element.closest) {
            return null;
        }
        if (element.closest("[data-drop-parent]")) {
            return { kind: "parent", targetKey: "" };
        }
        const grid = gridRef.current;
        const surface = homeRef.current || grid;
        if (!surface) {
            return null;
        }
        const area = surface.getBoundingClientRect();
        const insideSurface = x >= area.left && x <= area.right && y >= area.top && y <= area.bottom;
        if (!insideSurface) {
            return null;
        }
        const gridRect = grid ? grid.getBoundingClientRect() : null;
        const insideGrid = gridRect
            && x >= gridRect.left && x <= gridRect.right
            && y >= gridRect.top && y <= gridRect.bottom;
        const tile = element.closest("[data-entry-key]");
        if (!tile || !insideGrid) {
            const nearest = nearestInsertion(x, y, drag.key);
            return nearest.key
                ? { kind: "insert", targetKey: nearest.key, position: nearest.position }
                : { kind: "end", targetKey: "" };
        }
        const key = String(tile.getAttribute("data-entry-key") || "");
        if (!key) {
            return null;
        }
        if (key === drag.key) {
            return { kind: "self", targetKey: key };
        }
        if (key.startsWith("folder:")) {
            const folderId = key.slice("folder:".length);
            if (drag.type === "mod") {
                return { kind: "into", targetKey: key };
            }
            if (collectFolderSubtree(folderState.folders, drag.id).has(folderId)) {
                return { kind: "invalid", targetKey: key };
            }
            const box = tile.getBoundingClientRect();
            // Centro y parte alta del tile = entrar en la carpeta; los
            // bordes laterales y la franja inferior = intercambiar posición.
            const nearEdge = x < box.left + box.width * 0.22
                || x > box.right - box.width * 0.22
                || y > box.bottom - box.height * 0.22;
            return nearEdge
                ? { kind: "swap", targetKey: key }
                : { kind: "into", targetKey: key };
        }
        return { kind: "swap", targetKey: key };
    }

    function beginPointerDrag(event, entry)
    {
        if (event.button !== 0) {
            return;
        }
        const target = event.target;
        if (target && target.closest && target.closest("input, textarea")) {
            return;
        }
        dragRef.current = {
            key: entry.key,
            type: entry.type,
            id: entry.id,
            startX: event.clientX,
            startY: event.clientY,
            active: false,
            ghost: entry.ghost
        };
        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", handlePointerUp);
    }

    function handlePointerMove(event)
    {
        const drag = dragRef.current;
        if (!drag) {
            return;
        }
        if (!drag.active) {
            if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) {
                return;
            }
            drag.active = true;
            setDraggingKey(drag.key);
            beginClose();
        }
        event.preventDefault();
        setDragGhost({ ...drag.ghost, x: event.clientX, y: event.clientY });
        const preview = resolveDrop(event.clientX, event.clientY, drag);
        setDropPreview(preview);
        setDragOverKey(preview && preview.targetKey ? preview.targetKey : null);
    }

    function handlePointerUp(event)
    {
        const drag = dragRef.current;
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerUp);
        dragRef.current = null;
        setDragGhost(null);
        setDropPreview(null);
        setDragOverKey(null);
        setDraggingKey(null);
        if (!drag || !drag.active) {
            return;
        }
        // Un arrastre real no debe disparar el clic de "ejecutar" ni abrir.
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);

        const preview = resolveDrop(event.clientX, event.clientY, drag);
        if (!preview || preview.kind === "self" || preview.kind === "invalid") {
            return;
        }
        const parentId = activeFolder && activeFolder.parentId
            ? String(activeFolder.parentId)
            : null;

        if (preview.kind === "into") {
            const folderId = preview.targetKey.slice("folder:".length);
            if (drag.type === "mod") {
                assignModToFolder(drag.id, folderId);
            } else {
                moveFolderBetweenParents(drag.id, folderId);
            }
            return;
        }
        if (preview.kind === "parent") {
            if (drag.type === "mod") {
                assignModToFolder(drag.id, parentId);
            } else {
                moveFolderBetweenParents(drag.id, parentId);
            }
            return;
        }
        if (preview.kind === "swap") {
            swapEntries(drag.key, preview.targetKey);
            return;
        }
        if (preview.kind === "insert") {
            insertEntry(drag.key, preview.targetKey, preview.position);
            return;
        }
        if (preview.kind === "end") {
            insertEntry(drag.key, "", "after");
        }
    }

    function openModContextMenu(event, mod)
    {
        if (event.button !== 2) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        setContextMenu({ x: event.clientX, y: event.clientY, modId: String(mod.id) });
    }

    function openFolderContextMenu(event, folder)
    {
        if (event.button !== 2) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        setContextMenu({ x: event.clientX, y: event.clientY, modId: String(folder.id) });
    }

    function openBackgroundContextMenu(event)
    {
        if (event.button !== 2) {
            return;
        }
        event.preventDefault();
        setContextMenu({ x: event.clientX, y: event.clientY, modId: null });
    }

    function handleModKeyDown(event, modId)
    {
        if (event.key === "Delete" && event.target && event.target.tagName !== "INPUT") {
            removeMod(modId);
        }
    }

    function folderNameFor(modId)
    {
        const folderId = folderState.modFolders[String(modId)];
        if (!folderId) {
            return null;
        }
        const folder = folderById(folderState.folders, folderId);
        return folder ? folder.name : null;
    }

    // Ruta legible de una carpeta (raíz → carpeta) para desambiguar destinos
    // con el mismo nombre en niveles distintos.
    function folderPathFor(folderId)
    {
        const names = [];
        const seen = new Set();
        let cursor = folderById(folderState.folders, folderId);
        while (cursor && !seen.has(String(cursor.id))) {
            seen.add(String(cursor.id));
            names.unshift(cursor.name);
            cursor = cursor.parentId ? folderById(folderState.folders, cursor.parentId) : null;
        }
        return names.join(" / ");
    }

    function startRenameMod(id)
    {
        const mod = desktopItems.find((item) => String(item.id) === String(id));
        setRenamingModId(id);
        setRenameModValue(String((mod && mod.name) || ""));
    }

    function commitRenameMod()
    {
        if (renamingModId === null) {
            return;
        }
        const next = normalizeFolderName(renameModValue);
        if (next) {
            setRenamedModNames((previous) => ({ ...previous, [String(renamingModId)]: next }));
        }
        setRenamingModId(null);
    }

    function renderFolderGlyph(count, size = 14, color = null, filled = null)
    {
        const populated = filled === null ? count > 0 : filled;
        return (
            <span
                className={`${styles["folder-icon"]} ${populated ? styles["folder-icon-populated"] : ""}`}
                style={color ? { color } : undefined}
                title={populated
                    ? `${count} mod${count === 1 ? "" : "s"} en la carpeta`
                    : "Carpeta sin mods"}
            >
                <FolderGlyph filled={populated} size={size} />
            </span>
        );
    }

    function countModsInFolder(folderId)
    {
        const subtree = collectFolderSubtree(folderState.folders, folderId);
        return Object.values(folderState.modFolders)
            .filter((value) => subtree.has(String(value)))
            .length;
    }

    function countSubfolders(folderId)
    {
        return folderChildren(folderState.folders, folderId).length;
    }

    function openFolder(folderId)
    {
        beginClose();
        setFolderComposer(null);
        setNewFolderName("");
        setActiveFolderId(String(folderId));
        setContextMenu(null);
    }

    // Vuelve al nivel superior: al padre de la carpeta abierta o al
    // escritorio si ya estamos en la raíz.
    function closeFolder()
    {
        beginClose();
        setFolderComposer(null);
        setNewFolderName("");
        setContextMenu(null);
        setActiveFolderId(activeFolder && activeFolder.parentId ? String(activeFolder.parentId) : null);
    }

    function goDesktop()
    {
        beginClose();
        setFolderComposer(null);
        setNewFolderName("");
        setContextMenu(null);
        setActiveFolderId(null);
    }

    function previewKindFor(key)
    {
        if (!dropPreview || !key) {
            return "";
        }
        if (dropPreview.targetKey !== key) {
            return "";
        }
        return dropPreview.kind || "";
    }

    // Posición del placeholder de inserción dentro de la lista visible.
    function previewInsertIndex()
    {
        if (!dropPreview) {
            return -1;
        }
        if (dropPreview.kind === "end") {
            return currentEntries().length;
        }
        if (dropPreview.kind !== "insert") {
            return -1;
        }
        const keys = currentEntries().map((entry) => entry.key);
        const index = keys.indexOf(dropPreview.targetKey);
        if (index === -1) {
            return -1;
        }
        return dropPreview.position === "after" ? index + 1 : index;
    }

    function renderDropPlaceholder()
    {
        return (
            <div
                key="drop-placeholder"
                className={styles["drop-placeholder"]}
                aria-hidden="true"
            />
        );
    }

    // Carpeta como tile cuadrado del escritorio: arrastrable con puntero,
    // zona de soltado y abrible con clic.
    function renderFolderTile(folder)
    {
        const count = countModsInFolder(folder.id);
        const subfolders = countSubfolders(folder.id);
        const isRenaming = String(renamingFolderId) === String(folder.id);
        const key = entryKey("folder", folder.id);
        const previewKind = previewKindFor(key);
        const isDropTarget = previewKind === "into" || previewKind === "swap";
        const tileClass = [
            styles["folder-tile"],
            isDropTarget ? styles["folder-tile-drop"] : "",
            previewKind === "into" ? styles["drop-into"] : "",
            previewKind === "swap" ? styles["drop-swap"] : "",
            previewKind === "invalid" ? styles["drop-invalid"] : "",
            draggingKey === key ? styles["tile-dragging"] : ""
        ].filter(Boolean).join(" ");
        const ghost = {
            name: folder.name,
            kind: "folder",
            cover: folder.icon,
            color: folder.color
        };
        return (
            <div
                key={key}
                className={tileClass}
                tabIndex={0}
                data-folder-id={folder.id}
                data-entry-key={key}
                onPointerDown={(event) => {
                    if (isRenaming) {
                        return;
                    }
                    beginPointerDrag(event, {
                        key,
                        type: "folder",
                        id: String(folder.id),
                        ghost
                    });
                }}
                onClick={(event) => {
                    if (suppressClickRef.current || isRenaming) {
                        return;
                    }
                    if (event.target && event.target.closest("input, textarea")) {
                        return;
                    }
                    openFolder(folder.id);
                }}
                onContextMenu={(event) => openFolderContextMenu(event, folder)}
                onKeyDown={(event) => {
                    if (event.key === "Delete" && event.target && event.target.tagName !== "INPUT") {
                        requestDeleteFolder(folder.id);
                    }
                }}
            >
                <div className={styles["folder-art"]} style={{ borderColor: folder.color }}>
                    {folder.icon ? (
                        <img className={styles["folder-art-img"]} src={folder.icon} alt="" draggable={false} />
                    ) : (
                        renderFolderGlyph(count, 30, folder.color, count > 0 || subfolders > 0)
                    )}
                </div>
                {isRenaming ? (
                    <input
                        className={styles["folder-rename-input"]}
                        value={renameValue}
                        autoFocus
                        onChange={(event) => setRenameValue(event.target.value)}
                        onBlur={commitRenameFolder}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                commitRenameFolder();
                            }
                            if (event.key === "Escape") {
                                setRenamingFolderId(null);
                            }
                        }}
                    />
                ) : (
                    <span className={styles["folder-tile-label"]} title={folder.name}>{folder.name}</span>
                )}
                <span className={styles["folder-tile-count"]}>
                    {count} mod{count === 1 ? "" : "s"}
                    {subfolders > 0 ? ` · ${subfolders} carpeta${subfolders === 1 ? "" : "s"}` : ""}
                </span>
            </div>
        );
    }

    function renderFolderCreateComposer()
    {
        const closeComposer = () => {
            setFolderComposer(null);
            setNewFolderName("");
        };
        const submit = () => {
            if (handleCreateFolder(newFolderName)) {
                closeComposer();
            }
        };
        return (
            <div className={styles["folder-tile"]} key="folder-create">
                <div className={styles["folder-art"]}>
                    <FolderGlyph size={30} />
                </div>
                <input
                    className={styles["folder-rename-input"]}
                    value={newFolderName}
                    autoFocus
                    placeholder={folderComposer && folderComposer.parentId ? "Carpeta dentro" : "Nombre de la carpeta"}
                    onChange={(event) => setNewFolderName(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            submit();
                        }
                        if (event.key === "Escape") {
                            closeComposer();
                        }
                    }}
                />
                <button
                    type="button"
                    className={styles["folder-create-btn"]}
                    onClick={submit}
                >
                    Crear
                </button>
            </div>
        );
    }

    function renderContextMenu()
    {
        if (!contextMenu) {
            return null;
        }
        return (
            <>
                <div
                    className={styles["context-menu-backdrop"]}
                    onClick={() => setContextMenu(null)}
                />
                <div
                    className={styles["context-menu"]}
                    style={{ left: contextMenu.x, top: contextMenu.y }}
                >
                    {contextMenu.modId === null ? (
                        <>
                            <button
                                type="button"
                                className={styles["context-menu-item"]}
                                onClick={() => {
                                    setFolderComposer({
                                        parentId: activeFolderId ? String(activeFolderId) : null
                                    });
                                    setNewFolderName("");
                                    setContextMenu(null);
                                }}
                            >
                                Crear nueva carpeta
                            </button>
                            {activeFolder ? (
                                <button
                                    type="button"
                                    className={styles["context-menu-item"]}
                                    onClick={closeFolder}
                                >
                                    {activeFolder.parentId ? "Volver a la carpeta anterior" : "Volver al escritorio"}
                                </button>
                            ) : null}
                            {activeFolder && activeFolder.parentId ? (
                                <button
                                    type="button"
                                    className={styles["context-menu-item"]}
                                    onClick={goDesktop}
                                >
                                    Volver al escritorio
                                </button>
                            ) : null}
                        </>
                    ) : folderState.folders.some((folder) => String(folder.id) === String(contextMenu.modId)) ? (
                        <>
                            <button
                                type="button"
                                className={styles["context-menu-item"]}
                                onClick={() => {
                                    openFolder(contextMenu.modId);
                                }}
                            >
                                Abrir
                            </button>
                            <button
                                type="button"
                                className={styles["context-menu-item"]}
                                onClick={() => {
                                    openFolder(contextMenu.modId);
                                    setFolderComposer({ parentId: String(contextMenu.modId) });
                                    setNewFolderName("");
                                }}
                            >
                                Nueva subcarpeta
                            </button>
                            <button
                                type="button"
                                className={styles["context-menu-item"]}
                                onClick={() => {
                                    startRenameFolder(contextMenu.modId);
                                    setContextMenu(null);
                                }}
                            >
                                Renombrar
                            </button>
                            <div className={styles["context-menu-label"]}>Color</div>
                            <div className={styles["context-menu-palette"]}>
                                {FOLDER_COLOR_PRESETS.map((color) => {
                                    const active = String(folderColorOf(contextMenu.modId)).toLowerCase() === color.toLowerCase();
                                    return (
                                        <button
                                            key={color}
                                            type="button"
                                            className={`${styles["context-menu-swatch"]} ${active ? styles["context-menu-swatch-active"] : ""}`}
                                            style={{ backgroundColor: color }}
                                            title={color}
                                            aria-label={`Color ${color}`}
                                            aria-pressed={active}
                                            onClick={() => {
                                                changeFolderColor(contextMenu.modId, color);
                                                setContextMenu(null);
                                            }}
                                        />
                                    );
                                })}
                            </div>
                            <label className={styles["context-menu-custom"]} title="Elegir un color personalizado">
                                <input
                                    type="color"
                                    className={styles["context-menu-color-input"]}
                                    value={folderColorOf(contextMenu.modId)}
                                    aria-label="Elegir un color personalizado"
                                    onChange={(event) => changeFolderColor(contextMenu.modId, event.target.value)}
                                />
                                <span>Color personalizado</span>
                            </label>
                            <button
                                type="button"
                                className={styles["context-menu-item"]}
                                onClick={() => {
                                    pickFolderIcon(contextMenu.modId);
                                    setContextMenu(null);
                                }}
                            >
                                {(folderById(folderState.folders, contextMenu.modId) || {}).icon
                                    ? "Cambiar imagen"
                                    : "Usar imagen"}
                            </button>
                            <button
                                type="button"
                                className={styles["context-menu-item"]}
                                onClick={() => {
                                    resetFolderLook(contextMenu.modId);
                                    setContextMenu(null);
                                }}
                            >
                                Restablecer apariencia
                            </button>
                            <button
                                type="button"
                                className={styles["context-menu-item"]}
                                onClick={() => {
                                    requestDeleteFolder(contextMenu.modId);
                                    setContextMenu(null);
                                }}
                            >
                                Eliminar
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                type="button"
                                className={styles["context-menu-item"]}
                                onClick={() => {
                                    startRenameMod(contextMenu.modId);
                                    setContextMenu(null);
                                }}
                            >
                                Renombrar
                            </button>
                            {folderState.folders
                                .filter((folder) => String(folder.id) !== String(folderState.modFolders[String(contextMenu.modId)] || ""))
                                .map((folder) => (
                                    <button
                                        key={folder.id}
                                        type="button"
                                        className={styles["context-menu-item"]}
                                        onClick={() => {
                                            assignModToFolder(contextMenu.modId, folder.id);
                                            setContextMenu(null);
                                        }}
                                    >
                                        Mover a {folderPathFor(folder.id)}
                                    </button>
                                ))}
                            {folderNameFor(contextMenu.modId) ? (
                                <button
                                    type="button"
                                    className={styles["context-menu-item"]}
                                    onClick={() => {
                                        assignModToFolder(contextMenu.modId, null);
                                        setContextMenu(null);
                                    }}
                                >
                                    Quitar de carpeta
                                </button>
                            ) : null}
                            <button
                                type="button"
                                className={styles["context-menu-item"]}
                                onClick={() => {
                                    removeMod(contextMenu.modId);
                                    setContextMenu(null);
                                }}
                            >
                                Eliminar mod
                            </button>
                        </>
                    )}
                </div>
            </>
        );
    }

    const previewItem = preview ? preview.item : null;

    const previewActive = Boolean(preview) && !closing;

    function renderModTile(entry)
    {
        const mod = entry.item;
        const key = entry.id;
        const running = runningId === key;
        const runnable = Boolean(mod.executablePath || mod.link);
        const dimmed = previewActive && preview.id !== key;
        const previewKind = previewKindFor(entry.key);
        const ghost = { name: mod.name, kind: "mod", cover: mod.cover };
        const tileClass = [
            styles["tile"],
            dimmed ? styles["dimmed"] : "",
            previewKind === "swap" ? styles["tile-drop"] : "",
            previewKind === "swap" ? styles["drop-swap"] : "",
            previewKind === "invalid" ? styles["drop-invalid"] : "",
            draggingKey === entry.key ? styles["tile-dragging"] : ""
        ].filter(Boolean).join(" ");
        return (
            <div
                key={entry.key}
                className={tileClass}
                tabIndex={0}
                data-entry-key={entry.key}
                onPointerDown={(event) => beginPointerDrag(event, {
                    key: entry.key,
                    type: "mod",
                    id: String(mod.id),
                    ghost
                })}
                onContextMenu={(event) => openModContextMenu(event, mod)}
                onKeyDown={(event) => handleModKeyDown(event, key)}
                onMouseEnter={(event) => handleHoverStart(mod, event)}
                onMouseLeave={handleHoverEnd}
            >
                <button
                    className={`${styles["icon"]} ${running ? styles["running"] : ""}`}
                    type="button"
                    disabled={running}
                    title={runnable ? `Ejecutar ${mod.name}` : `${mod.name} sin ejecutable`}
                    onClick={() => {
                        if (suppressClickRef.current) {
                            return;
                        }
                        handleRun(mod);
                    }}
                >
                    <span className={styles["icon-art"]}>
                        {mod.cover ? (
                            <img src={mod.cover} alt="" draggable={false} />
                        ) : (
                            <span className={styles["icon-fallback"]}>{(mod.name || "?").slice(0, 1).toUpperCase()}</span>
                        )}
                        <span className={styles["icon-play"]}>
                            <PlayIcon />
                        </span>
                    </span>
                    {renamingModId === key ? (
                        <input
                            className={styles["icon-label-input"]}
                            value={renameModValue}
                            autoFocus
                            onChange={(event) => setRenameModValue(event.target.value)}
                            onBlur={commitRenameMod}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                    commitRenameMod();
                                }
                                if (event.key === "Escape") {
                                    setRenamingModId(null);
                                }
                            }}
                        />
                    ) : (
                        <span className={styles["icon-label"]}>{mod.name}</span>
                    )}
                </button>
            </div>
        );
    }

    // Construye el grid visible e inyecta el placeholder de inserción en la
    // posición que ocuparía el elemento al soltar.
    function renderGridEntries()
    {
        const entries = activeFolder ? folderEntries : desktopEntries;
        const insertAt = previewInsertIndex();
        const nodes = [];
        entries.forEach((entry, index) => {
            if (index === insertAt) {
                nodes.push(renderDropPlaceholder());
            }
            nodes.push(entry.type === "folder" ? renderFolderTile(entry.folder) : renderModTile(entry));
        });
        if (insertAt === entries.length) {
            nodes.push(renderDropPlaceholder());
        }
        if (folderComposer) {
            nodes.push(renderFolderCreateComposer());
        }
        return nodes;
    }

    const confirmDeleteFolderTarget = confirmDeleteFolderId === null
        ? null
        : folderById(folderState.folders, confirmDeleteFolderId);
    const confirmDeleteMods = confirmDeleteFolderTarget
        ? modsInFolderSubtree(folderState.folders, folderState.modFolders, confirmDeleteFolderId)
        : [];
    const confirmDeleteSubfolders = confirmDeleteFolderTarget
        ? Math.max(0, collectFolderSubtree(folderState.folders, confirmDeleteFolderId).size - 1)
        : 0;

    return (
        <div
            ref={homeRef}
            className={`${styles["home"]} ${previewActive ? styles["previewing"] : ""} ${activeFolder ? styles["folder-open"] : ""}`}
            onContextMenu={(event) => openBackgroundContextMenu(event)}
        >
            <audio ref={audioRef} preload="auto" loop onError={handleAudioError} />

            {activeFolder ? (
                <div className={styles["folder-watermark"]} style={{ color: activeFolder.color }} aria-hidden="true">
                    {activeFolder.icon ? (
                        <img src={activeFolder.icon} alt="" draggable={false} />
                    ) : (
                        <FolderGlyph filled size={74} />
                    )}
                </div>
            ) : null}

            {previewItem && (
                <div
                    className={`${styles["preview"]} ${closing ? styles["preview-closing"] : ""}`}
                    style={{
                        top: `${previewBounds.top}px`,
                        left: `${previewBounds.left}px`,
                        width: `${previewBounds.width}px`,
                        height: `${previewBounds.height}px`
                    }}
                    aria-hidden="true"
                >
                    <img
                        className={styles["preview-media"]}
                        src={previewImage || strandedHoverImage}
                        alt=""
                        onError={() => setPreviewImage(strandedHoverImage)}
                    />
                    <div className={styles["preview-shade"]} />
                    <div
                        className={styles["preview-accent"]}
                        style={{ background: desktopShadowGradient(previewItem.shadowColor) }}
                    />
                    <div
                        className={`${styles["preview-info"]} ${preview.side === "left" ? styles["preview-info-left"] : styles["preview-info-right"]}`}
                        style={{ background: "transparent", textShadow: DESKTOP_TEXT_SHADOW }}
                    >
                        <h2 className={styles["preview-title"]}>{previewItem.name}</h2>
                        <p className={styles["preview-desc"]}>{previewItem.description || "Sin descripción."}</p>
                    </div>
                </div>
            )}

            <header
                className={styles["header"]}
                data-drop-parent={activeFolder ? "" : undefined}
            >
                {activeFolder ? (
                    <button
                        type="button"
                        className={`${styles["back-btn"]} ${dropPreview && dropPreview.kind === "parent" ? styles["drop-parent"] : ""}`}
                        onClick={closeFolder}
                    >
                        {activeFolder.parentId
                            ? `← ${(folderById(folderState.folders, activeFolder.parentId) || {}).name || "Atrás"}`
                            : "← Escritorio"}
                    </button>
                ) : null}
                <h1>{activeFolder ? `CARPETA ${activeFolder.name}` : "ESCRITORIO"}</h1>
                <p>
                    {activeFolder
                        ? `${folderEntries.length} elemento${folderEntries.length === 1 ? "" : "s"} en esta carpeta${activeFolder.parentId ? ` · ${activeFolderPath}` : ""}.`
                        : "Tus mods instalados. Haz clic para ejecutarlos."}
                </p>
            </header>
            {renderContextMenu()}
            {iconFolderId !== null && (
                <CustomFileDialog
                    title="Elegir imagen de la carpeta"
                    filters={IMAGE_FILTERS}
                    validateSelection={validateFolderIcon}
                    onSelect={handleFolderIconSelect}
                    onCancel={() => setIconFolderId(null)}
                />
            )}
            {confirmDeleteFolderTarget && (
                <div
                    className={styles["confirm-overlay"]}
                    onClick={() => setConfirmDeleteFolderId(null)}
                >
                    <div
                        className={styles["confirm-panel"]}
                        onClick={(event) => event.stopPropagation()}
                    >
                        <p>¿Eliminar la carpeta {confirmDeleteFolderTarget.name}?</p>
                        <p className={styles["confirm-note"]}>
                            {confirmDeleteMods.length > 0
                                ? `Al eliminar esta carpeta se eliminarán los ${confirmDeleteMods.length} ejecutable${confirmDeleteMods.length === 1 ? "" : "s"} que contiene${confirmDeleteSubfolders > 0 ? ", incluidas sus subcarpetas" : ""}.`
                                : confirmDeleteSubfolders > 0
                                    ? `También se eliminarán ${confirmDeleteSubfolders} subcarpeta${confirmDeleteSubfolders === 1 ? "" : "s"}.`
                                    : "La carpeta está vacía."}
                            {" "}Esta acción no se puede deshacer.
                        </p>
                        <div>
                            <button
                                type="button"
                                className={styles["confirm-btn"]}
                                onClick={confirmDeleteFolder}
                            >
                                Eliminar
                            </button>
                            <button
                                type="button"
                                className={styles["confirm-btn"]}
                                onClick={() => setConfirmDeleteFolderId(null)}
                            >
                                Cancelar
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {error && <p className={styles["error"]}>{error}</p>}
            {notice && <p className={styles["notice"]}>{notice}</p>}

            {(activeFolder ? folderEntries.length : desktopEntries.length) > 0
                || folderComposer ? (
                <div
                    className={`${styles["grid"]} ${draggingKey ? styles["grid-drop-active"] : ""}`}
                    ref={gridRef}
                    onMouseEnter={cancelScheduledStop}
                    onMouseLeave={scheduleStop}
                >
                    {renderGridEntries()}
                </div>
            ) : (
                <div className={styles["empty"]}>
                    <div className={styles["empty-mark"]}></div>
                    <p className={styles["empty-title"]}>
                        {activeFolder ? "Esta carpeta está vacía" : "Tu escritorio está vacío"}
                    </p>
                    <p className={styles["empty-text"]}>
                        {activeFolder
                            ? "Vuelve al nivel superior y suelta mods o carpetas sobre esta carpeta para llenarla."
                            : "Los mods que instales aparecerán aquí como accesos directos, listos para ejecutarse."}
                    </p>
                </div>
            )}

            {dragGhost && (
                <div
                    className={styles["drag-ghost"]}
                    style={{ left: `${dragGhost.x}px`, top: `${dragGhost.y}px` }}
                    aria-hidden="true"
                >
                    <span
                        className={styles["drag-ghost-art"]}
                        style={dragGhost.color ? { color: dragGhost.color } : undefined}
                    >
                        {dragGhost.cover ? (
                            <img src={dragGhost.cover} alt="" draggable={false} />
                        ) : dragGhost.kind === "folder" ? (
                            <FolderGlyph filled size={26} />
                        ) : (
                            (dragGhost.name || "?").slice(0, 1).toUpperCase()
                        )}
                    </span>
                    <span className={styles["drag-ghost-label"]}>{dragGhost.name}</span>
                </div>
            )}
        </div>
    );
}

export default Home;
