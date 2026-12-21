import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import prismaIcon from "../assets/prisma-icon.png";
import ResizeHandles from "./ResizeHandles.jsx";
import useFloatingWindow from "../hooks/useFloatingWindow.js";
import { shrinkImageDataUrl } from "../utils/imageResize.js";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./CustomFileDialog.module.css";

const DEFAULT_FILTERS = [
    { label: "Ejecutables (*.exe, *.bat, *.cmd)", extensions: ["exe", "bat", "cmd"] },
    { label: "Todos los archivos (*.*)", extensions: [] }
];

const IMAGE_FILTERS = [
    { label: "Imágenes (*.png, *.jpg, *.jpeg, *.webp, *.gif, *.bmp)", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] },
    { label: "Todos los archivos (*.*)", extensions: [] }
];

export { IMAGE_FILTERS };

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

// Tamaños de vista al estilo del Explorador de Windows. `thumb` es el lado de
// la miniatura en píxeles; «detalles» mantiene la lista de filas.
const VIEW_MODES = [
    { id: "details", labelKey: "fileDialog.viewDetails", thumb: 20 },
    { id: "small", labelKey: "fileDialog.viewSmall", thumb: 32 },
    { id: "medium", labelKey: "fileDialog.viewMedium", thumb: 48 },
    { id: "large", labelKey: "fileDialog.viewLarge", thumb: 72 },
    { id: "xlarge", labelKey: "fileDialog.viewXLarge", thumb: 112 }
];

// Los filtros integrados viajan como datos desde varios componentes: se
// traducen por su texto original sin tocar a los llamadores.
const FILTER_LABEL_KEYS = {
    "Ejecutables (*.exe, *.bat, *.cmd)": "fileDialog.filterExecutables",
    "Todos los archivos (*.*)": "fileDialog.filterAll",
    "Imágenes (*.png, *.jpg, *.jpeg, *.webp, *.gif, *.bmp)": "fileDialog.filterImages"
};

const THUMBNAIL_CACHE_LIMIT = 240;
// Los data URLs viajan completos al webview; por encima de este tamaño la
// miniatura cuesta más que el icono genérico.
const MAX_THUMBNAIL_BYTES = 12 * 1024 * 1024;
// Tope de entradas dibujadas: una carpeta gigante no debe congelar el diálogo.
const RENDER_LIMIT = 400;
const thumbnailCache = new Map();

function rememberThumbnail(key, dataUrl)
{
    if (thumbnailCache.size >= THUMBNAIL_CACHE_LIMIT) {
        const oldest = thumbnailCache.keys().next().value;
        if (oldest !== undefined) {
            thumbnailCache.delete(oldest);
        }
    }
    thumbnailCache.set(key, dataUrl);
}

// Lecturas de disco acotadas: con muchas miniaturas visibles a la vez, no se
// saturan los invokes del webview.
let activeReads = 0;
const readQueue = [];
function queueRead(task)
{
    return new Promise((resolve, reject) => {
        const run = () => {
            activeReads += 1;
            task()
                .then(resolve, reject)
                .finally(() => {
                    activeReads -= 1;
                    const next = readQueue.shift();
                    if (next) {
                        next();
                    }
                });
        };
        if (activeReads < 4) {
            run();
        } else {
            readQueue.push(run);
        }
    });
}

// Un único IntersectionObserver compartido por todas las miniaturas, en vez
// de uno por archivo.
let sharedObserver = null;
const visibilityCallbacks = new Map();
function observeVisibility(node, callback)
{
    if (typeof IntersectionObserver === "undefined") {
        callback();
        return () => {};
    }
    if (!sharedObserver) {
        sharedObserver = new IntersectionObserver((records) => {
            for (const record of records) {
                if (!record.isIntersecting) {
                    continue;
                }
                visibilityCallbacks.get(record.target)?.();
                visibilityCallbacks.delete(record.target);
                sharedObserver.unobserve(record.target);
            }
        }, { rootMargin: "160px" });
    }
    visibilityCallbacks.set(node, callback);
    sharedObserver.observe(node);
    return () => {
        visibilityCallbacks.delete(node);
        sharedObserver?.unobserve(node);
    };
}

function isImageEntry(entry)
{
    if (!entry || entry.is_dir) {
        return false;
    }
    return IMAGE_EXTENSIONS.includes(String(entry.extension || "").toLowerCase());
}

function canPreviewEntry(entry)
{
    if (!isImageEntry(entry)) {
        return false;
    }
    return !entry.size || entry.size <= MAX_THUMBNAIL_BYTES;
}

// Lee la imagen y la guarda YA reducida al tamaño en que se muestra: el
// webview nunca decodifica un archivo de 20 MB para una miniatura de 48 px.
function useImageSource(path, maxSize = 0)
{
    const cacheKey = path ? `${path}@${maxSize}` : null;
    const [src, setSrc] = useState(() => (cacheKey ? thumbnailCache.get(cacheKey) || null : null));
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (!cacheKey || thumbnailCache.has(cacheKey)) {
            return undefined;
        }
        let cancelled = false;
        queueRead(() => invoke("read_file_as_data_url", { path }))
            .then(async (dataUrl) => {
                const scaled = maxSize > 0
                    ? await shrinkImageDataUrl(dataUrl, {
                        max: maxSize,
                        quality: 0.85,
                        type: String(dataUrl).startsWith("data:image/png") ? "image/png" : "image/jpeg"
                    }) || dataUrl
                    : dataUrl;
                rememberThumbnail(cacheKey, scaled);
                if (!cancelled) {
                    setSrc(scaled);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setFailed(true);
                }
            });
        return () => { cancelled = true; };
    }, [cacheKey, maxSize, path]);

    return { src, failed };
}

function getParentPath(path)
{
    const normalized = path.replace(/[\\/]+$/, "");
    const index = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
    if (index <= 0) {
        return /^[A-Za-z]:$/.test(normalized) ? `${normalized}\\` : null;
    }
    return normalized.slice(0, index);
}

function getBasename(path)
{
    return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

function FolderIcon({ size = 20 })
{
    return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="var(--c-icono-boton-1, #ffffff)" stroke="none">
            <path d="M2 6a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6z"/>
        </svg>
    );
}

function FileIcon({ size = 18 })
{
    return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="var(--c-icono-boton-1, #ffffff)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
        </svg>
    );
}

// Miniatura de un archivo de imagen. La lectura del archivo se difiere hasta
// que la miniatura entra en pantalla, y el data URL se guarda en caché para no
// releerlo al volver a una carpeta.
function ImageThumbnail({ entry, size })
{
    const hostRef = useRef(null);
    const [visible, setVisible] = useState(false);
    const { src, failed } = useImageSource(visible ? entry.path : null, Math.max(64, Math.min(256, size * 2)));

    useEffect(() => {
        const node = hostRef.current;
        if (!node) {
            return undefined;
        }
        return observeVisibility(node, () => setVisible(true));
    }, []);

    return (
        <span
            ref={hostRef}
            className={styles["thumb-frame"]}
            style={{ width: size, height: size }}
        >
            {src && !failed
                ? <img className={styles["thumb-image"]} src={src} alt={entry.name} draggable={false} />
                : <FileIcon size={Math.min(size, 24)} />}
        </span>
    );
}

// Vista previa grande del archivo seleccionado, con sus dimensiones reales.
function ImagePreview({ entry })
{
    const { t } = useLanguage();
    const { src, failed } = useImageSource(entry.path, 900);
    const [dimensions, setDimensions] = useState(null);

    if (failed) {
        return <p className={styles["preview-state"]}>{t("fileDialog.previewFailed")}</p>;
    }
    if (!src) {
        return <p className={styles["preview-state"]}>{t("fileDialog.previewLoading")}</p>;
    }
    return (
        <>
            <img
                className={styles["preview-image"]}
                src={src}
                alt={entry.name}
                draggable={false}
                onLoad={(event) => setDimensions({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight
                })}
            />
            {dimensions && (
                <p className={styles["preview-meta"]}>{dimensions.width} × {dimensions.height} px</p>
            )}
        </>
    );
}

function SideIcon({ type })
{
    const paths = {
        desktop: <><rect x="2" y="4" width="20" height="13" rx="1"/><line x1="8" y="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></>,
        documents: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></>,
        downloads: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></>,
        pictures: <><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></>,
        music: <><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></>,
        videos: <><rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 8 16 12 10 16"/></>,
        pc: <><rect x="2" y="3" width="20" height="14" rx="2"/><rect x="6" y="21" width="12" height="1"/><line x1="12" y1="17" x2="12" y2="21"/></>,
        drive: <><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="18" cy="12" r="1"/><line x1="6" y1="10" x2="14" y2="10"/></>
    };
    return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            {paths[type] || paths.documents}
        </svg>
    );
}

function CustomFileDialog({ title, onSelect, onCancel, filters = DEFAULT_FILTERS, selectFolders = false, validateSelection = null, multiple = false })
{
    const { t } = useLanguage();
    const [currentPath, setCurrentPath] = useState("");
    const [addressDraft, setAddressDraft] = useState("");
    const [entries, setEntries] = useState([]);
    const [specialFolders, setSpecialFolders] = useState([]);
    const [drives, setDrives] = useState([]);
    const [selected, setSelected] = useState(null);
    const [selectedPaths, setSelectedPaths] = useState([]);
    const [fileName, setFileName] = useState("");
    const [filterIndex, setFilterIndex] = useState(0);
    const [history, setHistory] = useState([]);
    const [historyIndex, setHistoryIndex] = useState(-1);
    const [loading, setLoading] = useState(false);
    const [validating, setValidating] = useState(false);
    const [error, setError] = useState("");
    const [viewModeId, setViewModeId] = useState("medium");
    const floating = useFloatingWindow({ initialWidth: 760, initialHeight: 520, minWidth: 460, minHeight: 320, storageKey: "file-dialog" });
    const validatingRef = useRef(false);
    const listRef = useRef(null);

    const activeFilter = filters[filterIndex];
    const viewMode = VIEW_MODES.find((mode) => mode.id === viewModeId) || VIEW_MODES[2];
    const gridMode = viewMode.id !== "details";
    const previewEntry = selected && !selected.is_dir && canPreviewEntry(selected) ? selected : null;

    useEffect(() => {
        setAddressDraft(currentPath);
    }, [currentPath]);

    useEffect(() => {
        let cancelled = false;
        async function loadInitial() {
            try {
                const [folders, disks] = await Promise.all([
                    invoke("get_special_folders"),
                    invoke("get_drives")
                ]);
                if (!cancelled) {
                    setSpecialFolders(folders);
                    setDrives(disks);
                    const initial = folders[0]?.path || disks[0]?.path || "C:\\";
                    navigateTo(initial, false);
                }
            } catch (loadError) {
                if (!cancelled) {
                    setError(String(loadError));
                    setCurrentPath("C:\\");
                }
            }
        }
        loadInitial();
        return () => { cancelled = true; };
    }, []);

    async function navigateTo(path, addToHistory = true)
    {
        setLoading(true);
        setError("");
        try {
            const items = await invoke("list_directory", { path });
            setEntries(items);
            setCurrentPath(path);
            setSelected(null);
            setSelectedPaths([]);
            setFileName("");
            if (addToHistory) {
                setHistory((previous) => [...previous.slice(0, historyIndex + 1), path]);
                setHistoryIndex((previous) => previous + 1);
            } else if (historyIndex === -1) {
                setHistory([path]);
                setHistoryIndex(0);
            }
            return true;
        } catch (loadError) {
            setError(String(loadError));
            setEntries([]);
            return false;
        } finally {
            setLoading(false);
        }
    }

    function normalizePathInput(value)
    {
        const typed = value.trim();
        if (!typed) {
            return null;
        }
        if (/^[A-Za-z]:$/.test(typed)) {
            return `${typed}\\`;
        }
        return typed;
    }

    async function handleAddressKeyDown(event)
    {
        if (event.key !== "Enter") {
            return;
        }
        const target = normalizePathInput(addressDraft);
        if (!target) {
            return;
        }
        await navigateTo(target);
    }

    async function handleNameKeyDown(event)
    {
        if (event.key !== "Enter") {
            return;
        }
        const typed = fileName.trim();
        const looksLikePath = typed.includes("\\") || typed.includes("/") || /^[A-Za-z]:/.test(typed);
        if (looksLikePath) {
            const target = normalizePathInput(typed);
            const navigated = await navigateTo(target);
            if (!navigated && /\.[A-Za-z0-9]+$/.test(typed)) {
                await confirm(typed);
            }
            return;
        }
        await handleOpenClick();
    }

    function goBack()
    {
        if (historyIndex > 0) {
            const target = history[historyIndex - 1];
            setHistoryIndex(historyIndex - 1);
            navigateTo(target, false);
        }
    }

    function goForward()
    {
        if (historyIndex < history.length - 1) {
            const target = history[historyIndex + 1];
            setHistoryIndex(historyIndex + 1);
            navigateTo(target, false);
        }
    }

    function goUp()
    {
        const parent = getParentPath(currentPath);
        if (parent) {
            navigateTo(parent);
        }
    }

    function handleEntryClick(entry)
    {
        if (multiple) {
            if (entry.is_dir) {
                setSelected(entry);
                setFileName("");
                return;
            }
            if (!isAllowed(entry)) {
                return;
            }
            setSelectedPaths((previous) => previous.includes(entry.path)
                ? previous.filter((path) => path !== entry.path)
                : [...previous, entry.path]);
            return;
        }
        setSelected(entry);
        if (!entry.is_dir) {
            setFileName(entry.name);
        } else {
            setFileName("");
        }
    }

    function handleEntryDoubleClick(entry)
    {
        if (entry.is_dir) {
            navigateTo(entry.path);
        } else if (!multiple && isAllowed(entry)) {
            void confirm(entry.path);
        }
    }

    function isAllowed(entry)
    {
        if (entry.is_dir || activeFilter.extensions.length === 0) {
            return true;
        }
        return activeFilter.extensions.includes(entry.extension);
    }

    async function confirm(path)
    {
        const clean = path.trim();
        if (!clean || validatingRef.current) {
            return;
        }
        const fullPath = /^[A-Za-z]:[\\/]/.test(clean) ? clean : `${currentPath.replace(/[\\/]$/, "")}\\${clean}`;
        if (typeof validateSelection === "function") {
            validatingRef.current = true;
            setValidating(true);
            setError("");
            try {
                const validationError = await validateSelection(fullPath);
                if (validationError) {
                    setError(String(validationError));
                    return;
                }
            } catch (validationError) {
                setError(String(validationError));
                return;
            } finally {
                validatingRef.current = false;
                setValidating(false);
            }
        }
        setError("");
        onSelect(fullPath);
    }

    async function confirmMultiple()
    {
        if (selectedPaths.length === 0 || validatingRef.current) {
            return;
        }
        if (typeof validateSelection === "function") {
            validatingRef.current = true;
            setValidating(true);
            setError("");
            try {
                for (const path of selectedPaths) {
                    const validationError = await validateSelection(path);
                    if (validationError) {
                        setError(String(validationError));
                        return;
                    }
                }
            } catch (validationError) {
                setError(String(validationError));
                return;
            } finally {
                validatingRef.current = false;
                setValidating(false);
            }
        }
        setError("");
        onSelect([...selectedPaths]);
    }

    async function handleOpenClick()
    {
        if (multiple) {
            await confirmMultiple();
            return;
        }

        if (selectFolders) {
            const typed = fileName.trim();
            const target = selected?.is_dir ? selected.path : (typed || currentPath);
            await confirm(target);
            return;
        }

        if (selected && !selected.is_dir) {
            await confirm(selected.path);
            return;
        }
        await confirm(fileName);
    }

    const visibleEntries = entries.filter((entry) => isAllowed(entry) || entry.is_dir);
    const shownEntries = visibleEntries.slice(0, RENDER_LIMIT);
    const truncated = visibleEntries.length > RENDER_LIMIT;
    const isSelectedEntry = (entry) => (multiple
        ? selectedPaths.includes(entry.path)
        : selected?.path === entry.path);

    function renderEntryIcon(entry, size)
    {
        if (entry.is_dir) {
            return <FolderIcon size={size} />;
        }
        if (canPreviewEntry(entry)) {
            return <ImageThumbnail key={entry.path} entry={entry} size={size} />;
        }
        return <FileIcon size={size} />;
    }

    return (
        <div className={styles["overlay"]} onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
            <div
                ref={floating.panelRef}
                className={styles["dialog"]}
                role="dialog"
                aria-modal="true"
                style={floating.style}
            >
                <ResizeHandles onResizeStart={floating.startResize} />
                <div className={styles["title-bar"]} onPointerDown={floating.startDrag}>
                    <div className={styles["title-left"]}>
                        <div className={styles["app-logo"]}>
                            <img src={prismaIcon} alt="Prisma Studios" />
                        </div>
                        <span className={styles["title-text"]}>{title}</span>
                    </div>
                    <button className={styles["close-btn"]} onClick={onCancel} aria-label={t("common.close")}>✕</button>
                </div>

                <div className={styles["toolbar"]}>
                    <button className={styles["nav-btn"]} onClick={goBack} disabled={historyIndex <= 0} title={t("common.back")}>
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
                    </button>
                    <button className={styles["nav-btn"]} onClick={goForward} disabled={historyIndex >= history.length - 1} title={t("fileDialog.forward")}>
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>
                    </button>
                    <button className={styles["nav-btn"]} onClick={goUp} title={t("fileDialog.up")}>
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
                    </button>
                    <div className={styles["address-bar"]}>
                        <span className={styles["address-icon"]}><FolderIcon /></span>
                        <input
                            className={styles["address-input"]}
                            type="text"
                            value={addressDraft}
                            onChange={(event) => setAddressDraft(event.target.value)}
                            onKeyDown={handleAddressKeyDown}
                            onBlur={() => setAddressDraft(currentPath)}
                            placeholder={t("fileDialog.addressPlaceholder")}
                            aria-label={t("fileDialog.addressLabel")}
                        />
                    </div>
                    <label className={styles["view-control"]} title={t("fileDialog.itemSize")}>
                        <span>{t("fileDialog.view")}</span>
                        <select
                            value={viewModeId}
                            onChange={(event) => setViewModeId(event.target.value)}
                            aria-label={t("fileDialog.itemSize")}
                        >
                            {VIEW_MODES.map((mode) => (
                                <option key={mode.id} value={mode.id}>{t(mode.labelKey)}</option>
                            ))}
                        </select>
                    </label>
                </div>

                <div className={styles["body"]}>
                    <aside className={styles["sidebar"]}>
                        <div className={styles["sidebar-group"]}>
                            <p className={styles["sidebar-heading"]}>{t("fileDialog.quickAccess")}</p>
                            {specialFolders.map((folder) => (
                                <button
                                    key={folder.path}
                                    className={`${styles["sidebar-item"]} ${currentPath === folder.path ? styles["sidebar-active"] : ""}`}
                                    onClick={() => navigateTo(folder.path)}
                                >
                                    <SideIcon type={folder.icon} />
                                    <span>{folder.label}</span>
                                </button>
                            ))}
                        </div>
                        <div className={styles["sidebar-group"]}>
                            <p className={styles["sidebar-heading"]}>{t("fileDialog.thisPC")}</p>
                            <button className={styles["sidebar-item"]} onClick={() => navigateTo("")}>
                                <SideIcon type="pc" />
                                <span>{t("fileDialog.thisPC")}</span>
                            </button>
                            {drives.map((drive) => (
                                <button
                                    key={drive.path}
                                    className={`${styles["sidebar-item"]} ${currentPath === drive.path ? styles["sidebar-active"] : ""}`}
                                    onClick={() => navigateTo(drive.path)}
                                >
                                    <SideIcon type="drive" />
                                    <span>{drive.name}</span>
                                </button>
                            ))}
                        </div>
                    </aside>

                    <div
                        className={gridMode ? styles["file-grid"] : styles["file-list"]}
                        ref={listRef}
                        tabIndex={0}
                        style={gridMode ? { "--thumb-size": `${viewMode.thumb}px` } : undefined}
                    >
                        {loading && <p className={styles["list-state"]}>{t("common.loading")}</p>}
                        {!loading && error && <p className={styles["list-error"]}>{error}</p>}
                        {!loading && !error && visibleEntries.length === 0 && (
                            <p className={styles["list-state"]}>{t("fileDialog.emptyFolder")}</p>
                        )}
                        {!loading && !error && truncated && (
                            <p className={styles["list-state"]} style={{ gridColumn: "1 / -1" }}>
                                {t("fileDialog.renderLimit", { limit: RENDER_LIMIT, count: visibleEntries.length })}
                            </p>
                        )}
                        {!loading && !error && !gridMode && shownEntries.map((entry) => (
                            <button
                                key={entry.path}
                                className={`${styles["file-row"]} ${isSelectedEntry(entry) ? styles["file-selected"] : ""} ${!isAllowed(entry) ? styles["file-disabled"] : ""}`}
                                onClick={(event) => {
                                    if (event.detail > 1) {
                                        return;
                                    }
                                    handleEntryClick(entry);
                                }}
                                onDoubleClick={() => handleEntryDoubleClick(entry)}
                            >
                                <span className={styles["file-icon"]}>{renderEntryIcon(entry, 20)}</span>
                                <span className={styles["file-name"]}>{entry.name}</span>
                                {multiple && !entry.is_dir && (
                                    <span className={styles["file-check"]} aria-hidden="true">
                                        {selectedPaths.includes(entry.path) ? "✓" : ""}
                                    </span>
                                )}
                            </button>
                        ))}
                        {!loading && !error && gridMode && shownEntries.map((entry) => (
                            <button
                                key={entry.path}
                                className={`${styles["file-tile"]} ${isSelectedEntry(entry) ? styles["file-selected"] : ""} ${!isAllowed(entry) ? styles["file-disabled"] : ""}`}
                                title={entry.name}
                                onClick={(event) => {
                                    if (event.detail > 1) {
                                        return;
                                    }
                                    handleEntryClick(entry);
                                }}
                                onDoubleClick={() => handleEntryDoubleClick(entry)}
                            >
                                <span className={styles["file-thumb"]}>
                                    {renderEntryIcon(entry, viewMode.thumb)}
                                </span>
                                <span className={styles["file-tile-name"]}>{entry.name}</span>
                                {multiple && !entry.is_dir && (
                                    <span className={styles["file-tile-check"]} aria-hidden="true">
                                        {selectedPaths.includes(entry.path) ? "✓" : ""}
                                    </span>
                                )}
                            </button>
                        ))}
                    </div>

                    {previewEntry && (
                        <aside className={styles["preview-pane"]} aria-label={t("fileDialog.preview")}>
                            <p className={styles["preview-title"]}>{previewEntry.name}</p>
                            <ImagePreview key={previewEntry.path} entry={previewEntry} />
                        </aside>
                    )}
                </div>

                <div className={styles["bottom"]}>
                    {multiple ? (
                        <div className={styles["bottom-field"]}>
                            {t("fileDialog.files")}
                            <span className={styles["multi-count"]}>
                                {selectedPaths.length === 0
                                    ? t("fileDialog.selectFiles")
                                    : t("fileDialog.filesSelected", { count: selectedPaths.length })}
                            </span>
                        </div>
                    ) : (
                        <label className={styles["bottom-field"]}>
                            {selectFolders ? t("fileDialog.folder") : t("fileDialog.fileName")}
                            <input
                                type="text"
                                value={fileName}
                                onChange={(event) => setFileName(event.target.value)}
                                onKeyDown={handleNameKeyDown}
                                placeholder={selectFolders ? t("fileDialog.folderPlaceholder") : t("fileDialog.filePlaceholder")}
                            />
                        </label>
                    )}
                    {!selectFolders && (
                        <label className={styles["bottom-field"]}>
                            {t("fileDialog.type")}
                            <select value={filterIndex} onChange={(event) => setFilterIndex(Number(event.target.value))}>
                                {filters.map((filter, index) => (
                                    <option key={filter.label} value={index}>
                                        {FILTER_LABEL_KEYS[filter.label] ? t(FILTER_LABEL_KEYS[filter.label]) : filter.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}
                    <div className={styles["bottom-actions"]}>
                        <button className={styles["open-btn"]} onClick={handleOpenClick} disabled={validating || (multiple && selectedPaths.length === 0)}>
                            {validating
                                ? t("fileDialog.validating")
                                : multiple
                                    ? t("fileDialog.add")
                                    : selectFolders
                                        ? t("fileDialog.select")
                                        : t("fileDialog.open")}
                        </button>
                        <button className={styles["cancel-btn"]} onClick={onCancel}>{t("common.cancel")}</button>
                    </div>
                </div>
            </div>
        </div>
    );
}

export default CustomFileDialog;
