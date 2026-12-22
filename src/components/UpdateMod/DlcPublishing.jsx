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
import { localDateTimeInput } from "../../utils/timezones.js";
import { uploadImageAsset } from "../../utils/creatorApi.js";
import { uploadPackage } from "../../utils/fileserver/storageManager.js";
import { ARCHIVE_EXTENSIONS, isArchivePath } from "../../utils/archiveFiles.js";
import { shrinkImageDataUrl } from "../../utils/imageResize.js";
import DlcView from "../DlcView.jsx";
import { useLanguage } from "../../hooks/useLanguage.js";
import styles from "./DlcPublishing.module.css";

function basename(path) {
    return String(path || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(path || "");
}

function formatDate(value, language) {
    const time = new Date(value ?? "").getTime();
    if (!Number.isFinite(time)) {
        return "";
    }
    return new Date(time).toLocaleString(language || undefined, {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}

const STATUS_KEYS = {
    published: "dlcPublish.statusPublished",
    scheduled: "dlcPublish.statusScheduled",
    draft: "dlcPublish.statusDraft"
};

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
    const { t, language } = useLanguage();
    const archiveExtensions = ARCHIVE_EXTENSIONS.map((extension) => `.${extension}`).join(", ");
    const packageFilters = [
        {
            label: t("dlcPublish.packageFilter", { exts: ARCHIVE_EXTENSIONS.map((extension) => `*.${extension}`).join(", ") }),
            extensions: ARCHIVE_EXTENSIONS
        },
        { label: t("dlcPublish.allFilesFilter"), extensions: [] }
    ];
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
        setCoverName(normalized.cover && !normalized.cover.startsWith("http") ? t("dlcPublish.localFile") : "");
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
                    title: t("dlcPublish.videoItemTitle", { n: index + 1 }),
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
            title: title.trim() || t("dlcPublish.untitled"),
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
            setError(t("dlcPublish.needsTitle"));
            return;
        }

        // Las imágenes se hospedan una sola vez: el JSON guarda URLs, nunca base64.
        async function hostIfNeeded(value) {
            return typeof value === "string" && value.startsWith("data:image/")
                ? (await uploadImageAsset(value)).url
                : value;
        }
        const rawItems = buildSaveItems("img");
        const items = await Promise.all(rawItems.map(async (item) => {
            if (item.kind !== "image" || !String(item.url || "").startsWith("data:image/")) return item;
            const hostedUrl = await hostIfNeeded(item.url);
            return { ...item, url: hostedUrl, thumb: item.thumb === item.url ? hostedUrl : await hostIfNeeded(item.thumb) };
        }));
        const hostedCover = await hostIfNeeded(cover);

        // El archivo del DLC va al fileserver: en la BD queda sólo su URL.
        let dlcDownloadUrl = null;
        if (downloadFile?.path) {
            const hosted = await uploadPackage(downloadFile.path, { title: `${title.trim()} (DLC)` });
            dlcDownloadUrl = hosted?.downloadUrl || null;
        }

        // Guard check: una fecha programada en el pasado no se guarda, con la
        // precisión que sea (hora, día, semana, mes o año).
        if (releaseMode === "scheduled" && releaseDate && Date.parse(releaseDate) <= Date.now()) {
            setError(t("common.scheduledInPast"));
            return;
        }
        const releaseAt = releaseMode === "scheduled" && releaseDate
            ? new Date(releaseDate).toISOString()
            : new Date().toISOString();

        try {
            await onSave?.({
                id: editingId || undefined,
                modId: editingModId || modId,
                title: title.trim(),
                description,
                cover: hostedCover,
                items,
                placement,
                downloadFile: downloadFile ? { name: downloadFile.name, url: dlcDownloadUrl } : null,
                releaseAt,
                showDates
            });
            resetForm();
            setNotice(editingId ? t("dlcPublish.updatedNotice") : t("dlcPublish.createdNotice"));
        } catch (saveError) {
            setError(String(saveError?.message || saveError));
        }
    }

    return (
        <div className={styles["dlc"]}>
            <p className={styles["lead"]}>
                {t("dlcPublish.lead")}
            </p>

            <div className={styles["toolbar"]}>
                <button className={styles["submit"]} type="button" onClick={openCreate}>
                    {t("dlcPublish.newDlc")}
                </button>
            </div>

            {formOpen && (
            <div className={styles["overlay"]}>
              <div className={styles["panel"]} role="dialog" aria-modal="true" aria-labelledby="dlc-form-title">
                <div className={styles["panelHead"]}>
                    <h3 id="dlc-form-title" className={styles["panelTitle"]}>{editingId ? t("dlcPublish.editDlc") : t("dlcPublish.newDlc")}</h3>
                    <button
                        type="button"
                        className={styles["closeBtn"]}
                        onClick={resetForm}
                        aria-label={t("dlcPublish.closeForm")}
                    >
                        ✕
                    </button>
                </div>

            <span className={styles["group-title"]}>{t("dlcPublish.information")}</span>

            <label className={styles["label"]}>
                {t("dlcPublish.title")}
                <input
                    className={styles["input"]}
                    type="text"
                    maxLength={120}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder={t("dlcPublish.titlePlaceholder")}
                />
            </label>

            <label className={styles["label"]}>
                {t("dlcPublish.description")}
                <textarea
                    className={styles["textarea"]}
                    rows={3}
                    maxLength={2000}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder={t("dlcPublish.descriptionPlaceholder")}
                />
            </label>

            <div className={styles["label"]}>
                {t("dlcPublish.coverLabel")}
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
                        {t("dlcPublish.browse")}
                    </button>
                    {cover && (
                        <button
                            type="button"
                            className={styles["clear-btn"]}
                            title={t("dlcPublish.removeCover")}
                            aria-label={t("dlcPublish.removeCover")}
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
                <p className={styles["field-hint"]}>{t("dlcPublish.coverHint")}</p>
            </div>

            <label className={styles["label"]}>
                {t("dlcPublish.placementLabel")}
                <select
                    className={styles["input"]}
                    value={placement}
                    onChange={(event) => setPlacement(event.target.value)}
                >
                    {DLC_PLACEMENTS.map((value) => (
                        <option key={value} value={value}>{t(`dlcPublish.placement${{ own: "Own", mod: "Mod", both: "Both" }[value]}`)}</option>
                    ))}
                </select>
                <span className={styles["field-hint"]}>
                    {t("dlcPublish.placementHint")}
                </span>
            </label>

            <span className={styles["group-title"]}>{t("dlcPublish.downloads")}</span>

            <div className={styles["label"]}>
                {t("dlcPublish.dlcFileLabel")}
                <div className={styles["row-inline"]}>
                    <input
                        className={styles["input"]}
                        type="text"
                        value={downloadFile ? (downloadFile.path || downloadFile.name) : ""}
                        placeholder={t("dlcPublish.dlcFilePlaceholder")}
                        readOnly
                    />
                    <button type="button" className={styles["browse-btn"]} onClick={() => setDialog("downloadFile")}>
                        {t("dlcPublish.browse")}
                    </button>
                    {downloadFile && (
                        <button
                            type="button"
                            className={styles["clear-btn"]}
                            title={t("dlcPublish.removeDlcFile")}
                            aria-label={t("dlcPublish.removeDlcFile")}
                            onClick={() => setDownloadFile(null)}
                        >
                            ✕
                        </button>
                    )}
                </div>
                <p className={styles["field-hint"]}>
                    {t("dlcPublish.archiveHint", { exts: archiveExtensions })}
                </p>
            </div>

            <span className={styles["group-title"]}>{t("dlcPublish.releaseGroup")}</span>

            <div className={styles["radio-row"]}>
                <label className={styles["radio-label"]}>
                    <input
                        type="radio"
                        name="dlcReleaseMode"
                        checked={releaseMode === "today"}
                        onChange={() => setReleaseMode("today")}
                    />
                    {t("dlcPublish.publishNow")}
                </label>
                <label className={styles["radio-label"]}>
                    <input
                        type="radio"
                        name="dlcReleaseMode"
                        checked={releaseMode === "scheduled"}
                        onChange={() => setReleaseMode("scheduled")}
                    />
                    {t("dlcPublish.scheduledDate")}
                </label>
            </div>

            {releaseMode === "scheduled" && (
                <>
                    <label className={styles["label"]}>
                        {t("dlcPublish.releaseDateTime")}
                        <input
                            className={styles["input"]}
                            type="datetime-local"
                            min={localDateTimeInput()}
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
                            {t("dlcPublish.showDateStore")}
                        </label>
                        <label className={styles["radio-label"]}>
                            <input
                                type="radio"
                                name="dlcShowDates"
                                checked={!showDates}
                                onChange={() => setShowDates(false)}
                            />
                            {t("dlcPublish.hideDate")}
                        </label>
                    </div>
                </>
            )}
            {releaseMode === "today" && (
                <p className={styles["field-hint"]}>
                    {t("dlcPublish.hiddenDateHint")}
                </p>
            )}

            <span className={styles["group-title"]}>{t("dlcPublish.videosImages")}</span>

            <h3 className={styles["mediaGroupTitle"]}>{t("dlcPublish.imagesTitle")}</h3>
            <p className={styles["field-hint"]}>
                {t("dlcPublish.imagesHint")}
            </p>
            <div className={styles["shots-grid"]} aria-label={t("dlcPublish.imagesAria")}>
                {displayImages.map((item, index) => {
                    const isActive = selectedShotKey === item.key;
                    const isDragging = tileGhost?.kind === "shot" && tileGhost.key === item.key;
                    const imgSrc = item.pending ? item.image.dataUrl : item.entry.url;
                    const imgAlt = item.pending
                        ? (item.image.caption || item.image.name || t("dlcPublish.screenshotAlt", { n: index + 1 }))
                        : (item.entry.title || item.entry.caption || t("dlcPublish.screenshotAlt", { n: index + 1 }));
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
                            title={t("dlcPublish.tileTitle")}
                        >
                            <img src={imgSrc} alt={imgAlt} draggable={false} />
                            <span className={styles["shot-index"]}>{index + 1}</span>
                            <span className={`${styles["mediaBadge"]} ${item.pending ? styles["mediaBadgePending"] : ""}`}>
                                {item.pending ? t("dlcPublish.newBadge") : t("dlcPublish.publishedBadge")}
                            </span>
                            <button
                                type="button"
                                className={styles["shot-remove"]}
                                title={t("dlcPublish.removeScreenshot")}
                                aria-label={t("dlcPublish.removeNamed", { name: imgAlt })}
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
                    {t("dlcPublish.newImageTile")}
                </button>
            </div>

            {selectedShotItem && (
                <div className={styles["shot-editor"]}>
                    <p className={styles["shot-editor-title"]}>
                        {t("dlcPublish.screenshotNamed", { n: displayImages.indexOf(selectedShotItem) + 1 })}
                        {selectedShotItem.pending ? t("dlcPublish.pendingSuffix") : t("dlcPublish.publishedSuffix")}
                    </p>
                    <label className={styles["label"]}>
                        {t("dlcPublish.nameOptional")}
                        <input
                            className={styles["input"]}
                            type="text"
                            maxLength={120}
                            value={selectedShotItem.pending
                                ? selectedShotItem.image.name
                                : (selectedShotItem.entry.title || "")}
                            placeholder={t("dlcPublish.namePlaceholder")}
                            aria-label={t("dlcPublish.imageNameAria")}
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
                        {t("dlcPublish.descriptionOptional")}
                        <textarea
                            className={styles["textarea"]}
                            rows={2}
                            maxLength={200}
                            value={selectedShotItem.pending
                                ? (selectedShotItem.image.caption || "")
                                : (selectedShotItem.entry.caption || "")}
                            placeholder={t("dlcPublish.descriptionPlaceholder")}
                            aria-label={t("dlcPublish.imageDescriptionAria")}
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

            <h3 className={styles["mediaGroupTitle"]}>{t("dlcPublish.videosTitle")}</h3>
            <p className={styles["field-hint"]}>
                {t("dlcPublish.videosHint")}
            </p>
            <div className={styles["shots-grid"]} aria-label={t("dlcPublish.videosAria")}>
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
                                    setMediaPreview({ kind: "video", src: playingUrl, title: item.pending ? t("dlcPublish.newVideoPreview") : t("dlcPublish.publishedVideoPreview") });
                                }
                            }}
                            title={t("dlcPublish.tileTitle")}
                        >
                            <img src={youtubeThumb(playingUrl)} alt="" draggable={false} />
                            <span className={styles["shot-index"]}>{index + 1}</span>
                            <span className={`${styles["mediaBadge"]} ${item.pending ? styles["mediaBadgePending"] : ""}`}>
                                {item.pending ? t("dlcPublish.newBadge") : t("dlcPublish.publishedBadge")}
                            </span>
                            <button
                                type="button"
                                className={styles["shot-remove"]}
                                title={t("dlcPublish.removeVideo")}
                                aria-label={item.pending ? t("dlcPublish.removeNewVideo") : t("dlcPublish.removePublishedVideo")}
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
                    {t("dlcPublish.newVideoTile")}
                </button>
            </div>

            {videoInputOpen && (
                <div className={styles["mediaVideoInputRow"]}>
                    <input
                        type="url"
                        value={videoDraft}
                        placeholder="https://www.youtube.com/watch?v=..."
                        aria-label={t("dlcPublish.newVideoUrlAria")}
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
                        {t("dlcPublish.add")}
                    </button>
                    <button type="button" className={styles["browse-btn"]} onClick={() => setVideoInputOpen(false)}>
                        {t("common.cancel")}
                    </button>
                </div>
            )}

            {selectedVideoItem && (
                <div className={styles["shot-editor"]}>
                    <p className={styles["shot-editor-title"]}>
                        {t("dlcPublish.videoNamed", { n: displayVideos.indexOf(selectedVideoItem) + 1 })}
                        {selectedVideoItem.pending ? t("dlcPublish.pendingSuffix") : t("dlcPublish.publishedSuffix")}
                    </p>
                    <label className={styles["label"]}>
                        {t("dlcPublish.videoUrlLabel")}
                        <input
                            type="url"
                            className={styles["input"]}
                            value={selectedVideoItem.pending ? selectedVideoItem.url : selectedVideoItem.entry.url}
                            placeholder="https://www.youtube.com/watch?v=..."
                            aria-label={t("dlcPublish.videoUrlAria")}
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
                    {t("dlcPublish.preview")}
                </button>
                <button className={styles["cancel-btn"]} type="button" onClick={resetForm}>
                    {t("common.cancel")}
                </button>
                <button
                    className={styles["submit-btn"]}
                    type="button"
                    onClick={handleSave}
                    disabled={busy || !title.trim()}
                >
                    {busy ? t("dlcPublish.saving") : editingId ? t("dlcPublish.saveChanges") : t("dlcPublish.createDlc")}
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
                <h3 className={styles["blockTitle"]}>{t("dlcPublish.createdListTitle")}</h3>
                {dlcs.length === 0 ? (
                    <p className={styles["hint"]}>{t("dlcPublish.emptyList")}</p>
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
                                            {t(STATUS_KEYS[status])}
                                            {status === "scheduled" && dlc.releaseAt
                                                ? ` · ${t("dlcPublish.scheduledIn", { time: formatTimeLeft(dlc.releaseAt) || t("dlcPublish.soon") })}`
                                                : ""}
                                            {status === "published" && dlc.releaseAt && dlc.showDates
                                                ? ` · ${formatDate(dlc.releaseAt, language)}`
                                                : ""}
                                            {` · ${t(`dlcPublish.placement${{ own: "Own", mod: "Mod", both: "Both" }[dlc.placement]}`)}`}
                                        </span>
                                    </div>
                                    <div className={styles["pubActions"]}>
                                        <button className={styles["mini"]} type="button" onClick={() => startEdit(dlc)}>
                                            {t("dlcPublish.edit")}
                                        </button>
                                        {confirmId === dlc.id ? (
                                            <span className={styles["confirm"]}>
                                                {t("dlcPublish.deleteConfirm")}
                                                <button
                                                    className={styles["miniDanger"]}
                                                    type="button"
                                                    onClick={async () => {
                                                        setConfirmId(null);
                                                        await onDelete(dlc.id);
                                                    }}
                                                >
                                                    {t("dlcPublish.yes")}
                                                </button>
                                                <button
                                                    className={styles["mini"]}
                                                    type="button"
                                                    onClick={() => setConfirmId(null)}
                                                >
                                                    {t("dlcPublish.no")}
                                                </button>
                                            </span>
                                        ) : (
                                            <button
                                                className={styles["miniDanger"]}
                                                type="button"
                                                onClick={() => setConfirmId(dlc.id)}
                                            >
                                                {t("common.delete")}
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
                    title={t("dlcPublish.coverDialogTitle")}
                    filters={IMAGE_FILTERS}
                    onSelect={handleSelectCover}
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog === "images" && (
                <CustomFileDialog
                    title={t("dlcPublish.imagesDialogTitle")}
                    filters={IMAGE_FILTERS}
                    multiple
                    onSelect={handleSelectImages}
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog === "downloadFile" && (
                <CustomFileDialog
                    title={t("dlcPublish.downloadDialogTitle")}
                    filters={packageFilters}
                    validateSelection={(path) => (isArchivePath(path)
                        ? ""
                        : t("dlcPublish.formatNotSupported", { exts: archiveExtensions }))}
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
                    <button type="button" className={styles["mediaLightboxClose"]} aria-label={t("dlcPublish.closePreview")}>✕</button>
                    {mediaPreview.kind === "video" ? (
                        <iframe
                            className={styles["mediaLightboxFrame"]}
                            src={youtubeEmbed(mediaPreview.src)}
                            title={mediaPreview.title || t("dlcPublish.videoFallbackTitle")}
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
