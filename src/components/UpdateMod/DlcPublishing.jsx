import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import CustomFileDialog, { IMAGE_FILTERS } from "../CustomFileDialog.jsx";
import {
    DLC_PLACEMENT_LABELS,
    DLC_PLACEMENTS,
    normalizeDlc,
    resolveDlcStatus
} from "../../utils/dlc.js";
import { formatTimeLeft } from "../../utils/mediaPublishing.js";
import { ARCHIVE_EXTENSIONS, isArchivePath } from "../../utils/archiveFiles.js";
import { shrinkImageDataUrl } from "../../utils/imageResize.js";
import DlcView from "../DlcView.jsx";
import styles from "./DlcPublishing.module.css";

function basename(path) {
    return String(path || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(path || "");
}

function formatDate(value) {
    const time = new Date(value ?? "").getTime();
    if (!Number.isFinite(time)) {
        return "";
    }
    return new Date(time).toLocaleString("es-AR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}

const STATUS_LABELS = {
    published: "Publicado",
    scheduled: "Programado",
    draft: "Borrador"
};

const PACKAGE_FILTERS = [
    {
        label: `Paquetes de mod (${ARCHIVE_EXTENSIONS.map((extension) => `*.${extension}`).join(", ")})`,
        extensions: ARCHIVE_EXTENSIONS
    },
    { label: "Todos los archivos (*.*)", extensions: [] }
];

const OVERSIZED_DATA_URL = 8_000_000;

function pendingShotKey(image) {
    return `new:${image?.id || image?.dataUrl || ""}`;
}

function findPendingImageIndex(list, key) {
    return (Array.isArray(list) ? list : []).findIndex((image) => pendingShotKey(image) === key);
}

async function boundedImageDataUrl(dataUrl) {
    if (!dataUrl || dataUrl.length <= OVERSIZED_DATA_URL) {
        return dataUrl;
    }
    const type = dataUrl.startsWith("data:image/png") ? "image/png" : "image/jpeg";
    const shrunk = await shrinkImageDataUrl(dataUrl, { max: 1920, quality: 0.88, type });
    return shrunk || dataUrl;
}

function mergeOrdered(order, items) {
    if (!order?.length) {
        return items;
    }
    const byKey = new Map(items.map((item) => [item.key, item]));
    const placed = order.map((key) => byKey.get(key)).filter(Boolean);
    const placedKeys = new Set(placed.map((item) => item.key));
    return [...placed, ...items.filter((item) => !placedKeys.has(item.key))];
}

function youtubeThumb(url) {
    const raw = String(url || "");
    const id = raw.match(/[?&]v=([^&]+)/)?.[1] || raw.split("/").pop() || "";
    return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : "";
}

function youtubeEmbed(url) {
    const raw = String(url || "");
    const id = raw.match(/[?&]v=([^&]+)/)?.[1] || raw.split("/").pop() || "";
    return id ? `https://www.youtube.com/embed/${id}` : raw;
}

function DlcPublishing({
    modId = "",
    modName = "",
    dlcs = [],
    busy = false,
    onSave,
    onDelete = () => {}
}) {
    const [title, setTitle] = useState("");
    const [description, setDescription] = useState("");
    const [cover, setCover] = useState("");
    const [images, setImages] = useState([]);
    const [existingItems, setExistingItems] = useState([]);
    const [pendingVideos, setPendingVideos] = useState([]);
    const [downloadFile, setDownloadFile] = useState(null);
    const [videoInputOpen, setVideoInputOpen] = useState(false);
    const [videoDraft, setVideoDraft] = useState("");
    const [placement, setPlacement] = useState("own");
    const [releaseMode, setReleaseMode] = useState("today");
    const [releaseDate, setReleaseDate] = useState("");
    const [showDates, setShowDates] = useState(true);
    const [editingId, setEditingId] = useState(null);
    const [editingModId, setEditingModId] = useState("");
    const [formOpen, setFormOpen] = useState(false);
    const [coverName, setCoverName] = useState("");
    const [selectedShotKey, setSelectedShotKey] = useState(null);
    const [selectedVideoKey, setSelectedVideoKey] = useState(null);
    const [shotsOrder, setShotsOrder] = useState(null);
    const [videoOrder, setVideoOrder] = useState(null);
    const [tileGhost, setTileGhost] = useState(null);
    const [mediaPreview, setMediaPreview] = useState(null);
    const tileDragRef = useRef(null);
    const suppressTileClickRef = useRef(0);
    const mediaStateRef = useRef({ existingItems: [], images: [], pendingVideos: [] });
    const shotsOrderRef = useRef(null);
    const videoOrderRef = useRef(null);
    const [previewOpen, setPreviewOpen] = useState(false);
    const [dialog, setDialog] = useState(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [confirmId, setConfirmId] = useState(null);

    function resetForm() {
        setTitle("");
        setDescription("");
        setCover("");
        setImages([]);
        setExistingItems([]);
        setPendingVideos([]);
        setDownloadFile(null);
        setVideoInputOpen(false);
        setVideoDraft("");
        setPlacement("own");
        setReleaseMode("today");
        setReleaseDate("");
        setShowDates(true);
        setEditingId(null);
        setEditingModId("");
        setCoverName("");
        setSelectedShotKey(null);
        setSelectedVideoKey(null);
        setShotsOrder(null);
        setVideoOrder(null);
        setTileGhost(null);
        setFormOpen(false);
    }

    function openCreate() {
        resetForm();
        setError("");
        setNotice("");
        setFormOpen(true);
    }

    function startEdit(dlc) {
        const normalized = normalizeDlc(dlc, dlc.id);
        setEditingModId(normalized.modId || modId);
        setTitle(normalized.title);
        setDescription(normalized.description);
        setCover(normalized.cover || "");
        setExistingItems(Array.isArray(normalized.items) ? normalized.items : []);
        setImages([]);
        setPendingVideos([]);
        setDownloadFile(normalized.downloadFileName
            ? { name: normalized.downloadFileName, path: normalized.downloadPath || normalized.downloadFileName }
            : null);
        setShotsOrder(null);
        setVideoOrder(null);
        setSelectedShotKey(null);
        setSelectedVideoKey(null);
        setPlacement(normalized.placement);
        setShowDates(normalized.showDates);
        setCoverName(normalized.cover && !normalized.cover.startsWith("http") ? "Archivo local" : "");
        // La fecha existente se carga tal cual: sin esto, guardar una edición
        // reseteaba releaseAt a "hoy" y publicaba un DLC programado.
        const releaseTime = Date.parse(normalized.releaseAt || "");
        if (Number.isFinite(releaseTime)) {
            const release = new Date(releaseTime);
            setReleaseMode("scheduled");
            setReleaseDate(new Date(release.getTime() - release.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
        } else {
            setReleaseMode("today");
            setReleaseDate("");
        }
        setEditingId(normalized.id);
        setFormOpen(true);
        setError("");
        setNotice("");
    }

    async function handleSelectCover(path) {
        setDialog(null);
        try {
            setCover(await boundedImageDataUrl(await invoke("read_file_as_data_url", { path })));
            setCoverName(basename(path));
        } catch (readError) {
            setError(String(readError?.message || readError));
        }
    }

    async function handleSelectImages(paths) {
        const selection = Array.isArray(paths) ? paths : [paths];
        setDialog(null);
        try {
            const next = await Promise.all(selection.filter(Boolean).map(async (path, index) => ({
                id: `img-${Date.now()}-${index}`,
                path,
                name: basename(path),
                dataUrl: await boundedImageDataUrl(await invoke("read_file_as_data_url", { path }))
            })));
            setImages((previous) => [...previous, ...next]);
        } catch (readError) {
            setError(String(readError?.message || readError));
        }
    }

    // Secuencia única (publicados + nuevos) con arrastre por puntero, igual
    // que la sección Videos e imágenes de Nueva Versión en Actualizar Mod.
    mediaStateRef.current = { existingItems, images, pendingVideos };
    shotsOrderRef.current = shotsOrder;
    videoOrderRef.current = videoOrder;

    const existingImages = existingItems.filter((item) => item.kind !== "video");
    const existingVideos = existingItems.filter((item) => item.kind === "video");
    const displayImages = mergeOrdered(shotsOrder, [
        ...existingImages.map((entry) => ({ key: `pub:${entry.url}`, pending: false, entry })),
        ...images.map((image) => ({ key: pendingShotKey(image), pending: true, image }))
    ]);
    const displayVideos = mergeOrdered(videoOrder, [
        ...existingVideos.map((entry) => ({ key: `pub:${entry.url}`, pending: false, entry })),
        ...pendingVideos.map((url) => ({ key: `new:${url}`, pending: true, url }))
    ]);
    const selectedShotItem = displayImages.find((item) => item.key === selectedShotKey) || null;
    const selectedVideoItem = displayVideos.find((item) => item.key === selectedVideoKey) || null;

    function beginTileDrag(event, kind, key, ghostSrc) {
        if (event.button !== 0) {
            return;
        }
        if (event.target.closest && event.target.closest("button, input, textarea, select")) {
            return;
        }
        event.preventDefault();
        tileDragRef.current = { kind, key, startX: event.clientX, startY: event.clientY, active: false, ghostSrc };
        window.addEventListener("pointermove", handleTilePointerMove);
        window.addEventListener("pointerup", handleTilePointerUp);
        window.addEventListener("pointercancel", handleTilePointerUp);
    }

    function applyTileReorder(drag, targetKey) {
        if (drag.kind === "shot") {
            const state = mediaStateRef.current;
            const baseItems = [
                ...state.existingItems.filter((item) => item.kind !== "video").map((entry) => `pub:${entry.url}`),
                ...state.images.map((image) => pendingShotKey(image))
            ];
            const current = mergeOrdered(shotsOrderRef.current, baseItems.map((key) => ({ key }))).map((item) => item.key);
            const from = current.indexOf(drag.key);
            const to = current.indexOf(targetKey);
            if (from < 0 || to < 0 || from === to) {
                return;
            }
            const [moved] = current.splice(from, 1);
            current.splice(to, 0, moved);
            shotsOrderRef.current = current;
            setShotsOrder(current);
        } else {
            const state = mediaStateRef.current;
            const existingVideoUrls = state.existingItems.filter((item) => item.kind === "video").map((entry) => entry.url);
            const baseItems = [
                ...existingVideoUrls.map((url) => `pub:${url}`),
                ...state.pendingVideos.filter((url) => !existingVideoUrls.includes(url)).map((url) => `new:${url}`)
            ];
            const current = mergeOrdered(videoOrderRef.current, baseItems.map((key) => ({ key }))).map((item) => item.key);
            const from = current.indexOf(drag.key);
            const to = current.indexOf(targetKey);
            if (from < 0 || to < 0 || from === to) {
                return;
            }
            const [moved] = current.splice(from, 1);
            current.splice(to, 0, moved);
            videoOrderRef.current = current;
            setVideoOrder(current);
        }
    }

    function handleTilePointerMove(event) {
        const drag = tileDragRef.current;
        if (!drag) {
            return;
        }
        if (!drag.active) {
            if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) {
                return;
            }
            drag.active = true;
        }
        event.preventDefault();
        setTileGhost((previous) => (previous
            ? { ...previous, x: event.clientX, y: event.clientY }
            : { kind: drag.kind, key: drag.key, src: drag.ghostSrc, x: event.clientX, y: event.clientY }));
        const target = document.elementFromPoint(event.clientX, event.clientY);
        const tileEl = target?.closest ? target.closest("[data-media-tile]") : null;
        if (!tileEl || tileEl.dataset.mediaKind !== drag.kind || tileEl.dataset.mediaKey === drag.key) {
            return;
        }
        applyTileReorder(drag, tileEl.dataset.mediaKey);
    }

    function handleTilePointerUp(event) {
        const drag = tileDragRef.current;
        window.removeEventListener("pointermove", handleTilePointerMove);
        window.removeEventListener("pointerup", handleTilePointerUp);
        window.removeEventListener("pointercancel", handleTilePointerUp);
        tileDragRef.current = null;
        setTileGhost(null);
        if (drag?.active) {
            suppressTileClickRef.current = Date.now() + 250;
            if (event?.clientX !== undefined) {
                const target = document.elementFromPoint(event.clientX, event.clientY);
                const tileEl = target?.closest ? target.closest("[data-media-tile]") : null;
                if (tileEl && tileEl.dataset.mediaKind === drag.kind && tileEl.dataset.mediaKey !== drag.key) {
                    applyTileReorder(drag, tileEl.dataset.mediaKey);
                }
            }
        }
    }

    function tileClickSuppressed() {
        return Date.now() < suppressTileClickRef.current;
    }

    function removePendingVideoAt(index) {
        setPendingVideos((previous) => previous.filter((_, i) => i !== index));
        setSelectedVideoKey(null);
    }

    function removeExistingItem(entry) {
        setExistingItems((previous) => previous.filter((item) => item !== entry));
        setSelectedShotKey(null);
        setSelectedVideoKey(null);
    }

    function buildSaveItems(prefix) {
        const stamp = Date.now();
        return [
            ...displayImages.map((item, index) => (item.pending
                ? {
                    id: `${prefix}-img-${stamp}-${index}`,
                    kind: "image",
                    url: item.image.dataUrl,
                    thumb: item.image.dataUrl,
                    title: item.image.name,
                    caption: item.image.caption || item.image.name
                }
                : { ...item.entry, kind: "image" })),
            ...displayVideos.map((item, index) => (item.pending
                ? {
                    id: `${prefix}-vid-${stamp}-${index}`,
                    kind: "video",
                    url: item.url,
                    thumb: item.url,
                    title: `Video ${index + 1}`,
                    provider: "youtube"
                }
                : { ...item.entry, kind: "video" }))
        ];
    }

    function removePendingVideoAt(index) {
        setPendingVideos((previous) => previous.filter((_, i) => i !== index));
        setSelectedVideoKey(null);
    }

    function removeExistingItem(entry) {
        setExistingItems((previous) => previous.filter((item) => item !== entry));
        setSelectedShotKey(null);
        setSelectedVideoKey(null);
    }

    function updateExistingItem(entry, patch) {
        setExistingItems((previous) => previous.map((item) => (item === entry ? { ...item, ...patch } : item)));
    }

    // Vista previa con los datos actuales del formulario, sin guardar nada.
    function buildPreviewDlc() {
        return normalizeDlc({
            id: "preview-dlc",
            modId: editingModId || modId,
            title: title.trim() || "Sin título",
            description,
            cover,
            items: buildSaveItems("preview"),
            placement,
            origin: "update",
            releaseAt: releaseMode === "scheduled" && releaseDate ? new Date(releaseDate).toISOString() : "",
            showDates
        }, "preview-dlc");
    }

    async function handleSave() {
        setError("");
        setNotice("");
        if (!title.trim()) {
            setError("El DLC necesita un título.");
            return;
        }

        const items = buildSaveItems("img");

        const releaseAt = releaseMode === "scheduled" && releaseDate
            ? new Date(releaseDate).toISOString()
            : new Date().toISOString();

        try {
            await onSave?.({
                id: editingId || undefined,
                modId: editingModId || modId,
                title: title.trim(),
                description,
                cover,
                items,
                placement,
                downloadFile: downloadFile ? { name: downloadFile.name, path: downloadFile.path } : null,
                releaseAt,
                showDates
            });
            resetForm();
            setNotice(editingId ? "DLC actualizado." : "DLC creado. No modifica la versión del mod.");
        } catch (saveError) {
            setError(String(saveError?.message || saveError));
        }
    }

    return (
        <div className={styles["dlc"]}>
            <p className={styles["lead"]}>
                Los DLCs se publican de forma independiente: crear uno no cambia la versión
                del mod principal, y puede salir junto a una actualización si así lo elegís.
            </p>

            <div className={styles["toolbar"]}>
                <button className={styles["submit"]} type="button" onClick={openCreate}>
                    + Nuevo DLC
                </button>
            </div>

            {formOpen && (
            <div className={styles["overlay"]}>
              <div className={styles["panel"]} role="dialog" aria-modal="true" aria-labelledby="dlc-form-title">
                <div className={styles["panelHead"]}>
                    <h3 id="dlc-form-title" className={styles["panelTitle"]}>{editingId ? "Editar DLC" : "Nuevo DLC"}</h3>
                    <button
                        type="button"
                        className={styles["closeBtn"]}
                        onClick={resetForm}
                        aria-label="Cerrar formulario"
                    >
                        ✕
                    </button>
                </div>

            <span className={styles["group-title"]}>Información</span>

            <label className={styles["label"]}>
                Título
                <input
                    className={styles["input"]}
                    type="text"
                    maxLength={120}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="Operación Korva"
                />
            </label>

            <label className={styles["label"]}>
                Descripción
                <textarea
                    className={styles["textarea"]}
                    rows={3}
                    maxLength={2000}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="Qué incluye el contenido adicional…"
                />
            </label>

            <div className={styles["label"]}>
                Portada (URL o archivo local)
                <div className={styles["row-inline"]}>
                    <input
                        className={styles["input"]}
                        type="url"
                        value={cover.startsWith("http") ? cover : ""}
                        placeholder="https://..."
                        onChange={(event) => {
                            setCover(event.target.value);
                            setCoverName("");
                        }}
                    />
                    <button type="button" className={styles["browse-btn"]} onClick={() => setDialog("cover")}>
                        Examinar
                    </button>
                    {cover && (
                        <button
                            type="button"
                            className={styles["clear-btn"]}
                            title="Quitar portada"
                            aria-label="Quitar portada"
                            onClick={() => {
                                setCover("");
                                setCoverName("");
                            }}
                        >
                            ✕
                        </button>
                    )}
                </div>
                {coverName && <p className={styles["field-hint"]}>{coverName}</p>}
                <p className={styles["field-hint"]}>Recomendado: 1280 × 720 px (16:9)</p>
            </div>

            <label className={styles["label"]}>
                Dónde aparece su multimedia
                <select
                    className={styles["input"]}
                    value={placement}
                    onChange={(event) => setPlacement(event.target.value)}
                >
                    {DLC_PLACEMENTS.map((value) => (
                        <option key={value} value={value}>{DLC_PLACEMENT_LABELS[value]}</option>
                    ))}
                </select>
                <span className={styles["field-hint"]}>
                    Las referencias a los archivos se reutilizan: no se duplican.
                </span>
            </label>

            <span className={styles["group-title"]}>Descargas</span>

            <div className={styles["label"]}>
                Archivo del DLC
                <div className={styles["row-inline"]}>
                    <input
                        className={styles["input"]}
                        type="text"
                        value={downloadFile ? (downloadFile.path || downloadFile.name) : ""}
                        placeholder="Selecciona el paquete del DLC..."
                        readOnly
                    />
                    <button type="button" className={styles["browse-btn"]} onClick={() => setDialog("downloadFile")}>
                        Examinar
                    </button>
                    {downloadFile && (
                        <button
                            type="button"
                            className={styles["clear-btn"]}
                            title="Quitar archivo del DLC"
                            aria-label="Quitar archivo del DLC"
                            onClick={() => setDownloadFile(null)}
                        >
                            ✕
                        </button>
                    )}
                </div>
                <p className={styles["field-hint"]}>
                    El launcher acepta solo archivos comprimidos (
                    {ARCHIVE_EXTENSIONS.map((extension) => `.${extension}`).join(", ")}).
                    Este es el paquete que descargan los demás usuarios.
                </p>
            </div>

            <span className={styles["group-title"]}>Lanzamiento</span>

            <div className={styles["radio-row"]}>
                <label className={styles["radio-label"]}>
                    <input
                        type="radio"
                        name="dlcReleaseMode"
                        checked={releaseMode === "today"}
                        onChange={() => setReleaseMode("today")}
                    />
                    Publicar ahora
                </label>
                <label className={styles["radio-label"]}>
                    <input
                        type="radio"
                        name="dlcReleaseMode"
                        checked={releaseMode === "scheduled"}
                        onChange={() => setReleaseMode("scheduled")}
                    />
                    Fecha programada
                </label>
            </div>

            {releaseMode === "scheduled" && (
                <>
                    <label className={styles["label"]}>
                        Fecha y hora de lanzamiento
                        <input
                            className={styles["input"]}
                            type="datetime-local"
                            value={releaseDate}
                            onChange={(event) => setReleaseDate(event.target.value)}
                        />
                    </label>
                    <div className={styles["radio-row"]}>
                        <label className={styles["radio-label"]}>
                            <input
                                type="radio"
                                name="dlcShowDates"
                                checked={showDates}
                                onChange={() => setShowDates(true)}
                            />
                            Mostrar la fecha en la Store
                        </label>
                        <label className={styles["radio-label"]}>
                            <input
                                type="radio"
                                name="dlcShowDates"
                                checked={!showDates}
                                onChange={() => setShowDates(false)}
                            />
                            Sin fecha visible
                        </label>
                    </div>
                </>
            )}
            {releaseMode === "today" && (
                <p className={styles["field-hint"]}>
                    Con la fecha oculta, el DLC aparece sin fecha ni cuenta regresiva.
                </p>
            )}

            <span className={styles["group-title"]}>Videos e imágenes</span>

            <h3 className={styles["mediaGroupTitle"]}>Imágenes</h3>
            <p className={styles["field-hint"]}>
                Arrastrá las imágenes para reordenarlas. Clic en una imagen para ponerle
                nombre y descripción; doble clic para vista previa.
            </p>
            <div className={styles["shots-grid"]} aria-label="Imágenes del DLC">
                {displayImages.map((item, index) => {
                    const isActive = selectedShotKey === item.key;
                    const isDragging = tileGhost?.kind === "shot" && tileGhost.key === item.key;
                    const imgSrc = item.pending ? item.image.dataUrl : item.entry.url;
                    const imgAlt = item.pending
                        ? (item.image.caption || item.image.name || `Screenshot ${index + 1}`)
                        : (item.entry.title || item.entry.caption || `Screenshot ${index + 1}`);
                    const pendingIndex = item.pending ? findPendingImageIndex(images, item.key) : -1;
                    return (
                        <div
                            className={`${styles["shot-item"]} ${item.pending ? styles["shot-item-pending"] : ""} ${isActive ? styles["shot-active"] : ""} ${isDragging ? styles["shot-dragging"] : ""}`}
                            key={item.key}
                            data-media-tile
                            data-media-kind="shot"
                            data-media-key={item.key}
                            onPointerDown={(event) => beginTileDrag(event, "shot", item.key, imgSrc)}
                            onDragStart={(event) => event.preventDefault()}
                            onClick={() => {
                                if (tileClickSuppressed()) {
                                    return;
                                }
                                setSelectedShotKey((previous) => (previous === item.key ? null : item.key));
                            }}
                            onDoubleClick={() => {
                                if (!tileClickSuppressed()) {
                                    setMediaPreview({ kind: "image", src: imgSrc, title: imgAlt });
                                }
                            }}
                            title="Clic para editar · arrastrar para reordenar · doble clic para vista previa"
                        >
                            <img src={imgSrc} alt={imgAlt} draggable={false} />
                            <span className={styles["shot-index"]}>{index + 1}</span>
                            <span className={`${styles["mediaBadge"]} ${item.pending ? styles["mediaBadgePending"] : ""}`}>
                                {item.pending ? "Nuevo" : "Publicado"}
                            </span>
                            <button
                                type="button"
                                className={styles["shot-remove"]}
                                title="Quitar screenshot"
                                aria-label={`Quitar ${imgAlt}`}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    if (item.pending) {
                                        if (pendingIndex >= 0) {
                                            setImages((previous) => previous.filter((_, i) => i !== pendingIndex));
                                        }
                                    } else {
                                        removeExistingItem(item.entry);
                                    }
                                    setSelectedShotKey(null);
                                }}
                            >
                                ✕
                            </button>
                        </div>
                    );
                })}

                <button type="button" className={styles["mediaAddTile"]} onClick={() => setDialog("images")}>
                    + Nueva Imagen
                </button>
            </div>

            {selectedShotItem && (
                <div className={styles["shot-editor"]}>
                    <p className={styles["shot-editor-title"]}>
                        Screenshot {displayImages.indexOf(selectedShotItem) + 1}
                        {selectedShotItem.pending ? " · Nuevo, pendiente de publicación" : " · Publicado"}
                    </p>
                    <label className={styles["label"]}>
                        Nombre (opcional)
                        <input
                            className={styles["input"]}
                            type="text"
                            maxLength={120}
                            value={selectedShotItem.pending
                                ? selectedShotItem.image.name
                                : (selectedShotItem.entry.title || "")}
                            placeholder="Ej: Gameplay en el centro"
                            aria-label="Nombre de la imagen"
                            onChange={(event) => {
                                if (selectedShotItem.pending) {
                                    const pendingIndex = findPendingImageIndex(images, selectedShotItem.key);
                                    setImages((previous) => previous.map((entry, i) => (i === pendingIndex ? { ...entry, name: event.target.value } : entry)));
                                } else {
                                    updateExistingItem(selectedShotItem.entry, { title: event.target.value });
                                }
                            }}
                        />
                    </label>
                    <label className={styles["label"]}>
                        Descripción (opcional)
                        <textarea
                            className={styles["textarea"]}
                            rows={2}
                            maxLength={200}
                            value={selectedShotItem.pending
                                ? (selectedShotItem.image.caption || "")
                                : (selectedShotItem.entry.caption || "")}
                            placeholder="Ej: Vista del mapa durante la misión 3"
                            aria-label="Descripción de la imagen"
                            onChange={(event) => {
                                if (selectedShotItem.pending) {
                                    const pendingIndex = findPendingImageIndex(images, selectedShotItem.key);
                                    setImages((previous) => previous.map((entry, i) => (i === pendingIndex ? { ...entry, caption: event.target.value } : entry)));
                                } else {
                                    updateExistingItem(selectedShotItem.entry, { caption: event.target.value });
                                }
                            }}
                        />
                    </label>
                </div>
            )}

            <h3 className={styles["mediaGroupTitle"]}>Vídeos</h3>
            <p className={styles["field-hint"]}>
                Arrastrá los videos para reordenarlos. Clic para editar la URL; doble clic para vista previa.
            </p>
            <div className={styles["shots-grid"]} aria-label="Videos del DLC">
                {displayVideos.map((item, index) => {
                    const isActive = selectedVideoKey === item.key;
                    const isDragging = tileGhost?.kind === "video" && tileGhost.key === item.key;
                    const playingUrl = item.pending ? item.url : item.entry.url;
                    const pendingIndex = item.pending ? pendingVideos.indexOf(item.url) : -1;
                    return (
                        <div
                            className={`${styles["shot-item"]} ${item.pending ? styles["shot-item-pending"] : ""} ${isActive ? styles["shot-active"] : ""} ${isDragging ? styles["shot-dragging"] : ""}`}
                            key={item.key}
                            data-media-tile
                            data-media-kind="video"
                            data-media-key={item.key}
                            onPointerDown={(event) => beginTileDrag(event, "video", item.key, youtubeThumb(playingUrl))}
                            onDragStart={(event) => event.preventDefault()}
                            onClick={() => {
                                if (tileClickSuppressed()) {
                                    return;
                                }
                                setSelectedVideoKey((previous) => (previous === item.key ? null : item.key));
                            }}
                            onDoubleClick={() => {
                                if (!tileClickSuppressed()) {
                                    setMediaPreview({ kind: "video", src: playingUrl, title: item.pending ? "Video nuevo" : "Video publicado" });
                                }
                            }}
                            title="Clic para editar · arrastrar para reordenar · doble clic para vista previa"
                        >
                            <img src={youtubeThumb(playingUrl)} alt="" draggable={false} />
                            <span className={styles["shot-index"]}>{index + 1}</span>
                            <span className={`${styles["mediaBadge"]} ${item.pending ? styles["mediaBadgePending"] : ""}`}>
                                {item.pending ? "Nuevo" : "Publicado"}
                            </span>
                            <button
                                type="button"
                                className={styles["shot-remove"]}
                                title="Quitar video"
                                aria-label={item.pending ? "Quitar video nuevo" : "Quitar video publicado"}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    if (item.pending) {
                                        if (pendingIndex >= 0) {
                                            removePendingVideoAt(pendingIndex);
                                        }
                                    } else {
                                        removeExistingItem(item.entry);
                                    }
                                }}
                            >
                                ✕
                            </button>
                        </div>
                    );
                })}

                <button type="button" className={styles["mediaAddTile"]} onClick={() => setVideoInputOpen(true)}>
                    + Nuevo Vídeo
                </button>
            </div>

            {videoInputOpen && (
                <div className={styles["mediaVideoInputRow"]}>
                    <input
                        type="url"
                        value={videoDraft}
                        placeholder="https://www.youtube.com/watch?v=..."
                        aria-label="URL del video nuevo"
                        onChange={(event) => setVideoDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.preventDefault();
                                const url = videoDraft.trim();
                                if (url) {
                                    setPendingVideos((previous) => [...previous, url]);
                                }
                                setVideoDraft("");
                                setVideoInputOpen(false);
                            }
                        }}
                    />
                    <button
                        type="button"
                        className={styles["browse-btn"]}
                        onClick={() => {
                            const url = videoDraft.trim();
                            if (url) {
                                setPendingVideos((previous) => [...previous, url]);
                            }
                            setVideoDraft("");
                            setVideoInputOpen(false);
                        }}
                    >
                        Agregar
                    </button>
                    <button type="button" className={styles["browse-btn"]} onClick={() => setVideoInputOpen(false)}>
                        Cancelar
                    </button>
                </div>
            )}

            {selectedVideoItem && (
                <div className={styles["shot-editor"]}>
                    <p className={styles["shot-editor-title"]}>
                        Video {displayVideos.indexOf(selectedVideoItem) + 1}
                        {selectedVideoItem.pending ? " · Nuevo, pendiente de publicación" : " · Publicado"}
                    </p>
                    <label className={styles["label"]}>
                        URL del video
                        <input
                            type="url"
                            className={styles["input"]}
                            value={selectedVideoItem.pending ? selectedVideoItem.url : selectedVideoItem.entry.url}
                            placeholder="https://www.youtube.com/watch?v=..."
                            aria-label="URL del video"
                            onChange={(event) => {
                                if (selectedVideoItem.pending) {
                                    const pendingIndex = pendingVideos.indexOf(selectedVideoItem.url);
                                    setPendingVideos((previous) => previous.map((url, i) => (i === pendingIndex ? event.target.value : url)));
                                } else {
                                    updateExistingItem(selectedVideoItem.entry, { url: event.target.value });
                                }
                            }}
                        />
                    </label>
                </div>
            )}

            <div className={styles["actions"]}>
                <button
                    className={styles["preview-toggle"]}
                    type="button"
                    onClick={() => setPreviewOpen(true)}
                    style={{ marginRight: "auto", height: "42px", padding: "0 18px", fontSize: "14px" }}
                >
                    Previsualizar
                </button>
                <button className={styles["cancel-btn"]} type="button" onClick={resetForm}>
                    Cancelar
                </button>
                <button
                    className={styles["submit-btn"]}
                    type="button"
                    onClick={handleSave}
                    disabled={busy || !title.trim()}
                >
                    {busy ? "Guardando…" : editingId ? "Guardar cambios" : "Crear DLC"}
                </button>
            </div>

            {error && <p className={styles["error"]} role="alert">{error}</p>}
            {notice && <p className={styles["notice"]} role="status">{notice}</p>}

              </div>
            </div>
            )}

            {previewOpen && (
                <div className={styles["previewOverlay"]}>
                    <DlcView
                        dlc={buildPreviewDlc()}
                        modName={modName}
                        preview
                        onBack={() => setPreviewOpen(false)}
                    />
                </div>
            )}

            <section className={styles["block"]}>
                <h3 className={styles["blockTitle"]}>DLCs creados</h3>
                {dlcs.length === 0 ? (
                    <p className={styles["hint"]}>Todavía no hay DLCs. El primero se crea arriba.</p>
                ) : (
                    <ul className={styles["pubList"]}>
                        {dlcs.map((raw) => {
                            const dlc = normalizeDlc(raw, raw.id);
                            const status = resolveDlcStatus(dlc);
                            return (
                                <li className={styles["pubRow"]} key={dlc.id}>
                                    {dlc.cover && <img className={styles["pubThumb"]} src={dlc.cover} alt="" />}
                                    <div className={styles["pubInfo"]}>
                                        <strong>{dlc.title || `DLC ${dlc.id}`}</strong>
                                        <span className={styles["pubMeta"]}>
                                            {STATUS_LABELS[status]}
                                            {status === "scheduled" && dlc.releaseAt
                                                ? ` · sale en ${formatTimeLeft(dlc.releaseAt) || "breve"}`
                                                : ""}
                                            {status === "published" && dlc.releaseAt && dlc.showDates
                                                ? ` · ${formatDate(dlc.releaseAt)}`
                                                : ""}
                                            {` · ${DLC_PLACEMENT_LABELS[dlc.placement]}`}
                                        </span>
                                    </div>
                                    <div className={styles["pubActions"]}>
                                        <button className={styles["mini"]} type="button" onClick={() => startEdit(dlc)}>
                                            Editar
                                        </button>
                                        {confirmId === dlc.id ? (
                                            <span className={styles["confirm"]}>
                                                ¿Eliminar?
                                                <button
                                                    className={styles["miniDanger"]}
                                                    type="button"
                                                    onClick={async () => {
                                                        setConfirmId(null);
                                                        await onDelete(dlc.id);
                                                    }}
                                                >
                                                    Sí
                                                </button>
                                                <button
                                                    className={styles["mini"]}
                                                    type="button"
                                                    onClick={() => setConfirmId(null)}
                                                >
                                                    No
                                                </button>
                                            </span>
                                        ) : (
                                            <button
                                                className={styles["miniDanger"]}
                                                type="button"
                                                onClick={() => setConfirmId(dlc.id)}
                                            >
                                                Eliminar
                                            </button>
                                        )}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </section>

            {dialog === "cover" && (
                <CustomFileDialog
                    title="Selecciona la portada del DLC"
                    filters={IMAGE_FILTERS}
                    onSelect={handleSelectCover}
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog === "images" && (
                <CustomFileDialog
                    title="Selecciona las imágenes del DLC"
                    filters={IMAGE_FILTERS}
                    multiple
                    onSelect={handleSelectImages}
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog === "downloadFile" && (
                <CustomFileDialog
                    title="Selecciona el archivo del DLC"
                    filters={PACKAGE_FILTERS}
                    validateSelection={(path) => (isArchivePath(path)
                        ? ""
                        : `Formato no admitido. Usa un archivo comprimido (${ARCHIVE_EXTENSIONS.map((extension) => `.${extension}`).join(", ")}).`)}
                    onSelect={(path) => {
                        setDownloadFile({ name: basename(path), path: String(path || "") });
                        setDialog(null);
                    }}
                    onCancel={() => setDialog(null)}
                />
            )}

            {tileGhost && (
                <img
                    className={styles["media-drag-ghost"]}
                    src={tileGhost.src}
                    alt=""
                    style={{ left: tileGhost.x, top: tileGhost.y }}
                    draggable={false}
                />
            )}

            {mediaPreview && (
                <div className={styles["mediaLightbox"]} role="dialog" aria-modal="true" onClick={() => setMediaPreview(null)}>
                    <button type="button" className={styles["mediaLightboxClose"]} aria-label="Cerrar vista previa">✕</button>
                    {mediaPreview.kind === "video" ? (
                        <iframe
                            className={styles["mediaLightboxFrame"]}
                            src={youtubeEmbed(mediaPreview.src)}
                            title={mediaPreview.title || "Video"}
                            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                            allowFullScreen
                            onClick={(event) => event.stopPropagation()}
                        />
                    ) : (
                        <img src={mediaPreview.src} alt={mediaPreview.title || ""} onClick={(event) => event.stopPropagation()} />
                    )}
                </div>
            )}
        </div>
    );
}

export default DlcPublishing;
