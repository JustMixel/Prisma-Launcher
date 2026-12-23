import { useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import CreatorPreview from "../CreatorPreview.jsx";
import CustomFileDialog, { IMAGE_FILTERS } from "../CustomFileDialog.jsx";
import { ARCHIVE_EXTENSIONS } from "../../utils/archiveFiles.js";
import {
    HOVER_MUSIC_DURATION_ERROR,
    HOVER_MUSIC_FILTERS,
    HOVER_MUSIC_FORMAT_ERROR,
    HOVER_MUSIC_INVALID_ERROR,
    HOVER_MUSIC_READ_ERROR,
    validateHoverMusic
} from "../../utils/hoverMusic.js";
import { isDuplicateVersion, normalizeVersionEntry } from "../../utils/versionHistory.js";
import { localDateTimeInput } from "../../utils/timezones.js";
import { uploadImageAsset } from "../../utils/creatorApi.js";
import { boundedImageDataUrl } from "../../utils/imageResize.js";
import VersionHistory from "./VersionHistory.jsx";
import DlcPublishing from "./DlcPublishing.jsx";
import VersionInput from "../VersionInput.jsx";
import ColorPickerField from "../ColorPickerField.jsx";
import { useLanguage } from "../../hooks/useLanguage.js";
import styles from "./UpdateMod.module.css";

const DEFAULT_THUMBNAIL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 96'%3E%3Crect width='160' height='96' fill='%23121211'/%3E%3Cpath d='M32 68h96' stroke='%23d9cd00' stroke-width='4'/%3E%3C/svg%3E";

// Nombres nativos: la lista del backend (/languages) manda; esto es el fallback.
const LANGUAGE_OPTIONS = [
    "Español",
    "English",
    "Français",
    "Deutsch",
    "Italiano",
    "Português",
    "日本語",
    "한국어",
    "中文",
    "Русский"
];

const INITIAL_FORM = {
    version: "",
    updateName: "",
    cover: null,
    projectCardImage: null,
    banner: null,
    hoverImages: [],
    hoverMusic: null,
    shadowColor: "",
    releaseMode: "today",
    releaseDate: "",
    countdownMode: "visible",
    languages: [],
    changelogs: "",
    downloadFile: null,
    patchFile: null,
    trailerUrls: "",
    newImages: []
};

function basename(path)
{
    return String(path || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(path || "");
}

function normalizeLanguages(value)
{
    const languages = Array.isArray(value)
        ? value
        : (typeof value === "string" ? value.split(",") : []);

    return languages
        .map((language) => String(language).trim())
        .filter(Boolean)
        .filter((language, index, all) => all.findIndex((entry) => entry.toLowerCase() === language.toLowerCase()) === index);
}

function normalizeScreenshots(value)
{
    return Array.isArray(value)
        ? value.map((shot) => (typeof shot === "string"
            ? { src: shot, name: "", description: "" }
            : { src: String(shot?.src || ""), name: String(shot?.name || ""), description: String(shot?.description || "") }))
            .filter((shot) => shot.src)
        : [];
}

function normalizeVideos(value)
{
    return Array.isArray(value)
        ? value.map((video) => String(typeof video === "string" ? video : (video?.url || ""))).filter(Boolean)
        : [];
}

function parseTrailerLines(value)
{
    return String(value || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
}

function youtubeThumb(url)
{
    const raw = String(url || "");
    const id = raw.match(/[?&]v=([^&]+)/)?.[1] || raw.split("/").pop() || "";
    return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : "";
}

function youtubeEmbed(url)
{
    const raw = String(url || "");
    const id = raw.match(/[?&]v=([^&]+)/)?.[1] || raw.split("/").pop() || "";
    return id ? `https://www.youtube.com/embed/${id}` : raw;
}

// Clave corta para una imagen nueva: nunca el dataURL completo (puede medir
// megabytes y termina en atributos del DOM y comparaciones por arrastre).
function pendingShotKey(image)
{
    return `new:${image?.id || image?.dataUrl || ""}`;
}

function findPendingImageIndex(list, key)
{
    return (Array.isArray(list) ? list : []).findIndex((image) => pendingShotKey(image) === key);
}

function UpdateMod({
    projectName = "Proyecto Prisma",
    developer = "Prisma Dev",
    currentVersion = "1.0.0",
    thumbnail = DEFAULT_THUMBNAIL,
    description = "",
    assets = {},
    screenshots = [],
    videos = [],
    coverDataUrl = "",
    entityName = developer,
    entityAvatar = "",
    executablePath = "",
    languages = [],
    languageOptions = [],
    versions = [],
    mediaPublications = [],
    dlcs = [],
    dlcModId = "",
    modOptions = [],
    mediaSequence = [],
    busy = false,
    onCancel,
    onSubmit,
    onSubmitMedia,
    onDeleteMedia,
    onSaveDlc,
    onDeleteDlc,
    onDeleteVersion,
    editingVersionId = null,
    onEditLatestVersion,
    onOpenMedia
})
{
    const formId = useId();
    const { t } = useLanguage();
    const archiveExtensions = ARCHIVE_EXTENSIONS.map((extension) => `.${extension}`).join(", ");
    const packageFilters = [
        {
            label: t("dlcPublish.packageFilter", { exts: ARCHIVE_EXTENSIONS.map((extension) => `*.${extension}`).join(", ") }),
            extensions: ARCHIVE_EXTENSIONS
        },
        { label: t("dlcPublish.allFilesFilter"), extensions: [] }
    ];
    const [activeTab, setActiveTab] = useState("version");
    const [formOpen, setFormOpen] = useState(false);
    const [form, setForm] = useState(() => ({
        ...INITIAL_FORM,
        version: String(currentVersion),
        languages: normalizeLanguages(languages)
    }));
    const [languageSelection, setLanguageSelection] = useState("");
    const [assetError, setAssetError] = useState("");
    const [dialog, setDialog] = useState(null);
    const [previewOpen, setPreviewOpen] = useState(false);
    const [previewDescription, setPreviewDescription] = useState(String(description || ""));
    const [removedScreenshots, setRemovedScreenshots] = useState([]);
    const [removedVideos, setRemovedVideos] = useState([]);
    const [shotEdits, setShotEdits] = useState({});
    const [videoEdits, setVideoEdits] = useState({});
    const [selectedShotKey, setSelectedShotKey] = useState(null);
    const [selectedVideoKey, setSelectedVideoKey] = useState(null);
    const [tileGhost, setTileGhost] = useState(null);
    const tileDragRef = useRef(null);
    const suppressTileClickRef = useRef(0);
    const keptShotsRef = useRef([]);
    const keptVideosRef = useRef([]);
    const formRef = useRef(null);
    const shotsOrderRef = useRef(null);
    const videoOrderRef = useRef(null);
    const [shotsOrder, setShotsOrder] = useState(null);
    const [videoOrder, setVideoOrder] = useState(null);
    const [mediaPreview, setMediaPreview] = useState(null);
    const [videoInputOpen, setVideoInputOpen] = useState(false);
    const [videoDraft, setVideoDraft] = useState("");
    const [mediaModId, setMediaModId] = useState(() => String(modOptions.find((mod) => String(mod.id) === String(dlcModId))?.id || modOptions[0]?.id || ""));
    const [mediaReleaseMode, setMediaReleaseMode] = useState("today");
    const [mediaReleaseDate, setMediaReleaseDate] = useState("");
    const [mediaShowDates, setMediaShowDates] = useState(true);
    const [mediaBusy, setMediaBusy] = useState(false);
    const [mediaNotice, setMediaNotice] = useState("");

    const options = languageOptions.length > 0 ? languageOptions : LANGUAGE_OPTIONS;
    const availableLanguages = options
        .filter((language) => !form.languages.some((selected) => selected.toLowerCase() === String(language).toLowerCase()));
    const displayVersion = form.version.trim() || String(currentVersion);
    const updateTitle = form.updateName.trim() || displayVersion;
    const cardTitle = form.updateName.trim() ? `${updateTitle} (${displayVersion})` : displayVersion;
    const currentAssets = assets && typeof assets === "object" ? assets : {};
    const trailerUrls = parseTrailerLines(form.trailerUrls);
    const existingScreenshots = normalizeScreenshots(screenshots);
    const existingVideos = normalizeVideos(videos);
    // El trailer vive en assets.trailer: es el primer video publicado.
    const assetTrailer = typeof assets?.trailer === "string" ? assets.trailer.trim() : "";
    if (assetTrailer && !existingVideos.includes(assetTrailer)) {
        existingVideos.unshift(assetTrailer);
    }
    // Secuencia única ordenable: publicados y nuevos conviven en una sola fila
    // y se arrastran entre sí. El orden vive como lista de claves estables
    // (`pub:<src|url>` / `new:<dataUrl|url>`); sin orden manual, publicados
    // primero en su orden actual y nuevos al final.
    const keptExistingShots = existingScreenshots.filter((shot) => !removedScreenshots.includes(shot.src));
    const keptExistingVideos = existingVideos.filter((url) => !removedVideos.includes(url));
    keptShotsRef.current = keptExistingShots;
    keptVideosRef.current = keptExistingVideos;
    formRef.current = form;
    shotsOrderRef.current = shotsOrder;
    videoOrderRef.current = videoOrder;

    const mergeOrdered = (order, items) => {
        if (!order?.length) {
            return items;
        }
        const byKey = new Map(items.map((item) => [item.key, item]));
        const placed = order.map((key) => byKey.get(key)).filter(Boolean);
        const placedKeys = new Set(placed.map((item) => item.key));
        return [...placed, ...items.filter((item) => !placedKeys.has(item.key))];
    };

    const displayShots = mergeOrdered(shotsOrder, [
        ...keptExistingShots.map((shot) => ({ key: `pub:${shot.src}`, pending: false, shot })),
        ...form.newImages.map((image) => ({ key: pendingShotKey(image), pending: true, image }))
    ]);
    const displayVideos = mergeOrdered(videoOrder, [
        ...keptExistingVideos.map((url) => ({ key: `pub:${url}`, pending: false, url })),
        ...trailerUrls.filter((url) => !keptExistingVideos.includes(url)).map((url) => ({ key: `new:${url}`, pending: true, url }))
    ]);

    const selectedShotItem = displayShots.find((item) => item.key === selectedShotKey) || null;
    const selectedVideoItem = displayVideos.find((item) => item.key === selectedVideoKey) || null;
    const previewScreenshots = displayShots.map((item) => (item.pending
        ? { src: item.image.dataUrl, name: item.image.name, description: item.image.caption || "" }
        : item.shot));
    const previewVideos = displayVideos.map((item) => item.url);

    const languagesKey = (list) => normalizeLanguages(list).join("|").toLowerCase();
    const isUpdateFormEmpty = form.version.trim() === String(currentVersion).trim()
        && !form.updateName.trim()
        && !form.changelogs.trim()
        && !form.cover
        && !form.banner
        && !form.projectCardImage
        && form.hoverImages.length === 0
        && !form.hoverMusic
        && !form.shadowColor
        && !form.downloadFile
        && !form.patchFile
        && form.releaseMode === "today"
        && languagesKey(form.languages) === languagesKey(languages)
        && removedScreenshots.length === 0
        && removedVideos.length === 0
        && Object.keys(shotEdits).length === 0
        && !shotsOrder
        && !videoOrder;

    const hasPendingMedia = form.newImages.length > 0 || trailerUrls.length > 0;

    // Arrastre por puntero, igual que el Escritorio: listeners en window,
    // umbral de 6px, fantasma que sigue al cursor y reordenamiento en vivo al
    // pasar sobre otra tile de la misma fila. Publicados y nuevos comparten
    // una sola secuencia: la clave estable identifica a cada item aunque se
    // mueva entre grupos. El arrastre HTML5 nativo no inicia en esta WebView2.
    function beginTileDrag(event, kind, key, ghostSrc)
    {
        if (event.button !== 0) {
            return;
        }
        if (event.target.closest && event.target.closest("button, input, textarea, select")) {
            return;
        }
        // Sin esto, el navegador puede secuestrar el gesto como arrastre
        // nativo de la imagen y los pointermove nunca llegan al handler.
        event.preventDefault();
        tileDragRef.current = {
            kind,
            key,
            startX: event.clientX,
            startY: event.clientY,
            active: false,
            ghostSrc
        };
        window.addEventListener("pointermove", handleTilePointerMove);
        window.addEventListener("pointerup", handleTilePointerUp);
        window.addEventListener("pointercancel", handleTilePointerUp);
    }

    function handleTilePointerMove(event)
    {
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
        if (!tileEl) {
            return;
        }
        if (tileEl.dataset.mediaKind !== drag.kind || tileEl.dataset.mediaKey === drag.key) {
            return;
        }
        applyTileReorder(drag, tileEl.dataset.mediaKey);
    }

    function applyTileReorder(drag, targetKey)
    {
        if (drag.kind === "shot") {
            // La secuencia vigente sale de fusionar el orden guardado con los
            // items actuales: las claves de items borrados se descartan y los
            // agregados después entran al final (si no, un item re-agregado
            // jamás encuentra su posición y el arrastre no aplica).
            const baseItems = [
                ...keptShotsRef.current.map((shot) => ({ key: `pub:${shot.src}` })),
                ...((formRef.current?.newImages || []).map((image) => ({ key: pendingShotKey(image) })))
            ];
            const current = mergeOrdered(shotsOrderRef.current, baseItems).map((item) => item.key);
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
            const baseItems = [
                ...keptVideosRef.current.map((url) => ({ key: `pub:${url}` })),
                ...(parseTrailerLines(formRef.current?.trailerUrls).filter((url) => !keptVideosRef.current.includes(url)).map((url) => ({ key: `new:${url}` })))
            ];
            const current = mergeOrdered(videoOrderRef.current, baseItems).map((item) => item.key);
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

    function handleTilePointerUp(event)
    {
        const drag = tileDragRef.current;
        window.removeEventListener("pointermove", handleTilePointerMove);
        window.removeEventListener("pointerup", handleTilePointerUp);
        window.removeEventListener("pointercancel", handleTilePointerUp);
        tileDragRef.current = null;
        setTileGhost(null);
        if (drag?.active) {
            suppressTileClickRef.current = Date.now() + 250;
            // Paso final: si se soltó sobre otra tile de la misma fila, el item
            // queda insertado ahí aunque el último move no haya llegado.
            if (event?.clientX !== undefined) {
                const target = document.elementFromPoint(event.clientX, event.clientY);
                const tileEl = target?.closest ? target.closest("[data-media-tile]") : null;
                if (tileEl && tileEl.dataset.mediaKind === drag.kind && tileEl.dataset.mediaKey !== drag.key) {
                    applyTileReorder(drag, tileEl.dataset.mediaKey);
                }
            }
        }
    }

    function tileClickSuppressed()
    {
        return Date.now() < suppressTileClickRef.current;
    }

    function removePendingVideo(index)
    {
        setForm((previous) => {
            const lines = parseTrailerLines(previous.trailerUrls);
            lines.splice(index, 1);
            return { ...previous, trailerUrls: lines.join("\n") };
        });
        setSelectedVideoKey(null);
    }

    function updateShotEdit(key, field, value)
    {
        setShotEdits((previous) => ({
            ...previous,
            [key]: { ...previous[key], [field]: value }
        }));
    }

    async function buildMediaPublication()
    {
        const stamp = Date.now();
        // Las imágenes nuevas se hospedan una sola vez: el JSON lleva URLs.
        const hostedImages = await Promise.all(form.newImages.map(async (image) => ({
            ...image,
            dataUrl: typeof image.dataUrl === "string" && image.dataUrl.startsWith("data:image/")
                ? (await uploadImageAsset(image.dataUrl)).url
                : image.dataUrl
        })));
        const shotOrderOf = (image) => Math.max(0, displayShots.findIndex((item) => item.key === pendingShotKey(image)));
        const videoOrderOf = (url) => Math.max(0, displayVideos.findIndex((item) => item.key === `new:${url}`));
        const items = [
            ...hostedImages.map((image, index) => ({
                id: `img-${stamp}-${index}`,
                kind: "image",
                url: image.dataUrl,
                thumb: image.dataUrl,
                title: image.name,
                caption: image.caption || image.name,
                order: shotOrderOf(image)
            })),
            ...trailerUrls.map((url, index) => ({
                id: `vid-${stamp}-${index}`,
                kind: "video",
                url,
                thumb: url,
                title: t("dlcPublish.videoNamed", { n: videoOrderOf(url) + 1 }),
                provider: "youtube",
                order: videoOrderOf(url)
            }))
        ];
        const releaseAt = mediaReleaseMode === "scheduled" && mediaReleaseDate
            ? new Date(mediaReleaseDate).toISOString()
            : new Date().toISOString();
        return { modId: mediaModId, title: "", items, releaseAt, showDates: mediaShowDates };
    }

    async function handlePublishMediaOnly()
    {
        if (!hasPendingMedia || mediaBusy) {
            return;
        }
        if (!mediaModId) {
            setAssetError(t("updateMod.mediaTargetMissing"));
            return;
        }
        // Guard check: la fecha programada de la multimedia debe ser futura.
        if (mediaReleaseMode === "scheduled" && Date.parse(mediaReleaseDate || "") <= Date.now()) {
            setAssetError(t("common.scheduledInPast"));
            return;
        }
        setMediaBusy(true);
        setMediaNotice("");
        try {
            await onSubmitMedia?.(await buildMediaPublication());
            setForm((previous) => ({ ...previous, newImages: [], trailerUrls: "" }));
            setMediaReleaseMode("today");
            setMediaReleaseDate("");
            setMediaNotice(t("updateMod.mediaPublished"));
        } catch (publishError) {
            setAssetError(String(publishError?.message || publishError));
        } finally {
            setMediaBusy(false);
        }
    }
    const previewAssets = {
        banner: form.banner?.dataUrl || currentAssets.banner || "",
        icon: currentAssets.icon || "",
        projectCardImage: form.projectCardImage?.dataUrl || currentAssets.projectCardImage || "",
        logo: currentAssets.logo || "",
        libraryImage: currentAssets.libraryImage || "",
        hoverImage: form.hoverImages[0]?.dataUrl || currentAssets.hoverImage || "",
        hoverMusic: form.hoverMusic?.dataUrl || currentAssets.hoverMusic || "",
        shadowColor: form.shadowColor || currentAssets.shadowColor || "",
        trailer: trailerUrls[0] || currentAssets.trailer || ""
    };

    function updateField(field, value)
    {
        setForm((previous) => ({ ...previous, [field]: value }));
    }

    async function selectImage(field, path)
    {
        try {
            const dataUrl = await boundedImageDataUrl(await invoke("read_file_as_data_url", { path }));
            updateField(field, { name: basename(path), dataUrl });
        } catch (error) {
            setAssetError(error instanceof Error ? error.message : String(error));
        } finally {
            setDialog(null);
        }
    }

    async function selectImages(field, paths)
    {
        const selection = Array.isArray(paths) ? paths : [paths];
        try {
            const images = await Promise.all(selection.filter(Boolean).map(async (path, index) => ({
                id: `img-${Date.now()}-${index}`,
                name: basename(path),
                dataUrl: await boundedImageDataUrl(await invoke("read_file_as_data_url", { path }))
            })));
            setForm((previous) => ({ ...previous, [field]: [...previous[field], ...images] }));
        } catch (error) {
            setAssetError(error instanceof Error ? error.message : String(error));
        } finally {
            setDialog(null);
        }
    }

    function selectBinary(field, path)
    {
        updateField(field, { name: basename(path), path: String(path || "") });
        setDialog(null);
    }

    function removeImage(field, index)
    {
        setForm((previous) => ({
            ...previous,
            [field]: previous[field].filter((_, imageIndex) => imageIndex !== index)
        }));
    }

    // El util de hover music devuelve mensajes en español: acá se muestran
    // traducidos por su clave i18n (Creator tiene su propio pendiente).
    function hoverMusicMessage(message)
    {
        const keys = {
            [HOVER_MUSIC_FORMAT_ERROR]: "updateMod.hoverFormatError",
            [HOVER_MUSIC_DURATION_ERROR]: "updateMod.hoverDurationError",
            [HOVER_MUSIC_INVALID_ERROR]: "updateMod.hoverInvalidError",
            [HOVER_MUSIC_READ_ERROR]: "updateMod.hoverReadError"
        };
        return t(keys[message] || "updateMod.hoverReadError");
    }

    async function validateHoverMusicSelection(path)
    {
        try {
            const dataUrl = await invoke("read_file_as_data_url", { path });
            const file = { name: basename(path) };
            return hoverMusicMessage(await validateHoverMusic(file.name, dataUrl));
        } catch {
            return hoverMusicMessage(HOVER_MUSIC_READ_ERROR);
        }
    }

    async function selectHoverMusic(path)
    {
        try {
            const dataUrl = await invoke("read_file_as_data_url", { path });
            updateField("hoverMusic", { name: basename(path), dataUrl });
            setAssetError("");
        } catch (error) {
            setAssetError(error instanceof Error ? error.message : hoverMusicMessage(HOVER_MUSIC_READ_ERROR));
        } finally {
            setDialog(null);
        }
    }

    function focusAssetInput(key)
    {
        const dialogByAsset = {
            cover: "cover",
            projectCardImage: "projectCardImage",
            banner: "banner",
            hoverImage: "hoverImages",
            hoverMusic: "hoverMusic",
            newImages: "newImages"
        };
        const target = dialogByAsset[key];
        if (target) {
            setPreviewOpen(false);
            setDialog(target);
            return;
        }
        if (key !== "trailer") {
            return;
        }
        setPreviewOpen(false);
        window.requestAnimationFrame(() => {
            const input = document.getElementById("update-trailers");
            input?.scrollIntoView({ block: "center" });
            input?.focus();
        });
    }

    function setPreviewTrailer(value)
    {
        setForm((previous) => {
            const lines = parseTrailerLines(previous.trailerUrls);
            const url = String(value || "").trim();
            if (url) {
                lines[0] = url;
            } else {
                lines.shift();
            }
            return { ...previous, trailerUrls: lines.join("\n") };
        });
    }

    function addPreviewVideo(url)
    {
        const video = String(url || "").trim();
        if (!video) {
            return;
        }
        setForm((previous) => ({
            ...previous,
            trailerUrls: [...parseTrailerLines(previous.trailerUrls), video].join("\n")
        }));
    }

    function removePreviewVideo(index)
    {
        const item = displayVideos[index];
        if (!item || !item.pending) {
            return;
        }
        const pendingIndex = trailerUrls.indexOf(item.url);
        if (pendingIndex >= 0) {
            removePendingVideo(pendingIndex);
        }
    }

    function removePreviewScreenshot(index)
    {
        const shot = previewScreenshots[index];
        if (!shot) {
            return;
        }
        if (existingScreenshots.some((existing) => existing.src === shot.src)) {
            setRemovedScreenshots((previous) => [...previous, shot.src]);
            return;
        }
        setForm((previous) => ({
            ...previous,
            newImages: previous.newImages.filter((image) => image.dataUrl !== shot.src)
        }));
    }

    function addLanguage(event)
    {
        const language = String(event.target.value || "").trim();
        if (language && !form.languages.some((selected) => selected.toLowerCase() === language.toLowerCase())) {
            setForm((previous) => ({ ...previous, languages: [...previous.languages, language] }));
        }
        setLanguageSelection("");
    }

    function removeLanguage(language)
    {
        setForm((previous) => ({ ...previous, languages: previous.languages.filter((entry) => entry !== language) }));
    }

    async function handleSubmit(event)
    {
        event.preventDefault();

        if (!onSubmit) {
            return;
        }

        // Una versión no puede repetir nombre ni número con otra ya creada.
        // Al editar, la propia entrada no cuenta como duplicada.
        if (isDuplicateVersion(versions, { name: form.updateName, version: form.version }, editingVersionId || null)) {
            setAssetError(t("updateMod.duplicateVersion"));
            return;
        }

        // Guard check: la fecha programada debe ser futura (hora, día, semana,
        // mes o año); una fecha inválida tampoco se acepta.
        const scheduledInput = form.releaseMode === "scheduled" ? new Date(form.releaseDate) : null;
        if (scheduledInput && (Number.isNaN(scheduledInput.getTime()) || scheduledInput.getTime() <= Date.now())) {
            setAssetError(t("common.scheduledInPast"));
            return;
        }
        const releaseDate = scheduledInput
            ? scheduledInput.toISOString()
            : new Date().toISOString();

        try {
        await onSubmit({
            version: form.version.trim(),
            updateName: form.updateName.trim(),
            cover: form.cover,
            projectCardImage: form.projectCardImage,
            banner: form.banner,
            hoverImages: form.hoverImages,
            hoverMusic: form.hoverMusic?.dataUrl || null,
            shadowColor: form.shadowColor || null,
            removedScreenshots,
            releaseDate,
            countdownBadge: form.releaseMode === "scheduled" && form.countdownMode === "visible",
            languages: form.languages,
            changelogs: form.changelogs,
            download: {
                type: "file",
                file: form.downloadFile
            },
            patch: {
                type: "file",
                file: form.patchFile
            },
            trailerUrls,
            newImages: form.newImages,
            screenshotEdits: shotEdits,
            mediaShotOrder: shotsOrder || [],
            removedVideos,
            videoOrder: videoOrder || [],
            videoEdits,
            mediaPublication: hasPendingMedia && mediaModId ? await buildMediaPublication() : null
        });
        } catch (submitError) {
            setAssetError(typeof submitError?.message === "string" && submitError.message.includes(" ")
                ? submitError.message
                : t("updateMod.saveVersionFailed"));
            return;
        }
        // Guardado: el formulario se cierra y queda la lista de versiones.
        setFormOpen(false);
        onEditLatestVersion?.(null);
    }

    function resetVersionForm()
    {
        setForm({
            ...INITIAL_FORM,
            version: String(currentVersion),
            languages: normalizeLanguages(languages)
        });
        setRemovedScreenshots([]);
        setRemovedVideos([]);
        setShotEdits({});
        setVideoEdits({});
        setSelectedShotKey(null);
        setSelectedVideoKey(null);
        setShotsOrder(null);
        setVideoOrder(null);
        setLanguageSelection("");
        setAssetError("");
    }

    function openNewVersionVersion()
    {
        resetVersionForm();
        onEditLatestVersion?.(null);
        setFormOpen(true);
    }

    function closeVersionForm()
    {
        setFormOpen(false);
        onEditLatestVersion?.(null);
    }

    // Editar una versión cargando también su fecha: sin esto, guardar una
    // edición reseteaba releaseAt a "hoy" y publicaba una programada.
    function startEditVersion(version)
    {
        const entry = normalizeVersionEntry(version, version.id);
        const releaseTime = Date.parse(entry.releaseAt || "");
        setForm((previous) => ({
            ...previous,
            version: entry.version,
            updateName: entry.name,
            changelogs: entry.changelog
                .split(/\r?\n/)
                .slice(1)
                .join("\n"),
            releaseMode: Number.isFinite(releaseTime) ? "scheduled" : "today",
            releaseDate: Number.isFinite(releaseTime)
                ? new Date(releaseTime - new Date(releaseTime).getTimezoneOffset() * 60000).toISOString().slice(0, 16)
                : "",
            countdownMode: entry.showCountdown === false ? "silent" : "visible"
        }));
        onEditLatestVersion?.(entry);
        setFormOpen(true);
    }

    return (
        <section className={styles["updateMod"]} aria-labelledby="update-mod-title">
            <header className={styles["header"]}>
                <button
                    type="button"
                    className={styles["backBtn"]}
                    onClick={onCancel}
                    aria-label={t("updateMod.backAria")}
                >
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M19 12H5" />
                        <path d="M12 19l-7-7 7-7" />
                    </svg>
                    {t("common.back")}
                </button>
                <h1 className={styles["title"]} id="update-mod-title">{t("updateMod.title")}</h1>
                <p className={styles["subtitle"]}>{t("updateMod.subtitle", { name: projectName })}</p>
            </header>

            <div className={styles["projectCard"]}>
                <div className={styles["projectCardInner"]}>
                    <img className={styles["thumbnail"]} src={previewAssets.projectCardImage || thumbnail || DEFAULT_THUMBNAIL} alt="" />
                    <div className={styles["projectInfo"]}>
                        <strong className={styles["projectName"]} title={`${projectName} · ${cardTitle}`}>
                            {form.updateName.trim() ? `${updateTitle} ` : ""}
                            <span className={styles["cardVersion"]}>
                                {form.updateName.trim() ? `(${displayVersion})` : displayVersion}
                            </span>
                        </strong>
                        <p className={styles["projectMeta"]}>
                            <span className={styles["projectSubName"]}>{projectName}</span>
                            <span className={styles["developer"]}>{developer}</span>
                        </p>
                    </div>
                </div>
            </div>

            <nav className={styles["tabs"]} role="tablist" aria-label={t("updateMod.tabsAria")}>
                {[
                    { key: "version", label: t("updateMod.tabVersions") },
                    { key: "dlcs", label: t("updateMod.tabDlcs") }
                ].map((tab) => (
                    <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === tab.key}
                        className={`${styles["tab"]} ${activeTab === tab.key ? styles["tabActive"] : ""}`}
                        onClick={() => setActiveTab(tab.key)}
                    >
                        {tab.label}
                    </button>
                ))}
            </nav>

            {activeTab === "dlcs" && (
                <DlcPublishing
                    modId={dlcModId}
                    modName={projectName}
                    dlcs={dlcs}
                    busy={busy}
                    onSave={onSaveDlc}
                    onDelete={onDeleteDlc}
                />
            )}

            {activeTab === "version" && (
            <div className={styles["versionsTab"]}>
                <div className={styles["toolbar"]}>
                    <button className={styles["newVersionBtn"]} type="button" onClick={openNewVersionVersion}>
                        {t("updateMod.newVersion")}
                    </button>
                </div>

            {formOpen && (
            <div className={styles["metadataPanel"]}>
                <form className={styles["formScroll"]} id={formId} onSubmit={handleSubmit}>
                    <div className={styles["formGrid"]}>
                        <section className={styles["formSection"]} aria-labelledby="update-mod-version">
                            <h2 className={styles["sectionTitle"]} id="update-mod-version">{editingVersionId ? t("updateMod.sectionEditVersion") : t("updateMod.sectionNewVersion")}</h2>

                            <div className={styles["field"]}>
                                <label className={styles["label"]} htmlFor="update-version">{t("updateMod.versionNumber")}</label>
                                <VersionInput
                                    id="update-version"
                                    value={form.version}
                                    onChange={(version) => updateField("version", version)}
                                />
                            </div>

                            <div className={styles["field"]}>
                                <label className={styles["label"]} htmlFor="update-name">{t("updateMod.updateName")}</label>
                                <input
                                    className={styles["input"]}
                                    id="update-name"
                                    type="text"
                                    value={form.updateName}
                                    onChange={(event) => updateField("updateName", event.target.value)}
                                    placeholder={t("updateMod.updateNamePlaceholder")}
                                />
                                <p className={styles["fieldHint"]}>
                                    {t("updateMod.updateNameHint")}
                                </p>
                            </div>
                        </section>

                        <section className={styles["formSection"]} aria-labelledby="update-mod-assets">
                            <h2 className={styles["sectionTitle"]} id="update-mod-assets">Assets</h2>

                            <div className={styles["field"]}>
                                <span className={styles["label"]}>{t("updateMod.coverImage")}</span>
                                <button type="button" className={styles["fileButton"]} onClick={() => setDialog("cover")}>
                                    Elegir imagen
                                </button>
                                {form.cover && <span className={styles["fileHint"]}>{form.cover.name}</span>}
                            </div>

                            <div className={styles["field"]}>
                                <span className={styles["label"]}>{t("updateMod.bannerImage")}</span>
                                <button type="button" className={styles["fileButton"]} onClick={() => setDialog("banner")}>
                                    Elegir imagen
                                </button>
                                {form.banner && <span className={styles["fileHint"]}>{form.banner.name}</span>}
                            </div>

                            <div className={styles["field"]}>
                                <span className={styles["label"]}>{t("updateMod.projectCardImage")}</span>
                                <button type="button" className={styles["fileButton"]} onClick={() => setDialog("projectCardImage")}>
                                    Elegir imagen
                                </button>
                                {form.projectCardImage && <span className={styles["fileHint"]}>{form.projectCardImage.name}</span>}
                                <p className={styles["fieldHint"]}>{t("updateMod.projectCardHint")}</p>
                            </div>

                            <div className={styles["field"]}>
                                <span className={styles["label"]}>{t("updateMod.hoverImages")}</span>
                                <button type="button" className={styles["fileButton"]} onClick={() => setDialog("hoverImages")}>
                                    {t("updateMod.chooseImages")}
                                </button>
                                {form.hoverImages.length > 0 && (
                                    <ul className={styles["fileList"]}>
                                        {form.hoverImages.map((image, index) => (
                                            <li className={styles["fileRow"]} key={`${image.name}-${index}`}>
                                                <span className={styles["fileHint"]}>{image.name}</span>
                                                <button
                                                    type="button"
                                                    className={styles["fileRemove"]}
                                                    aria-label={`Quitar ${image.name}`}
                                                    onClick={() => removeImage("hoverImages", index)}
                                                >
                                                    ×
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>

                            <div className={styles["field"]}>
                                <span className={styles["label"]}>Hover music (audio)</span>
                                <button type="button" className={styles["fileButton"]} onClick={() => setDialog("hoverMusic")}>
                                    Elegir audio
                                </button>
                                {form.hoverMusic && <span className={styles["fileHint"]}>{form.hoverMusic.name}</span>}
                                {!form.hoverMusic && currentAssets.hoverMusic && (
                                    <span className={styles["fileHint"]}>{t("updateMod.hoverMusicKept")}</span>
                                )}
                                <p className={styles["fieldHint"]}>{t("updateMod.hoverMusicHint")}</p>
                                {assetError && <p className={styles["assetError"]} role="alert">{assetError}</p>}
                            </div>

                            <div className={styles["field"]}>
                                <span className={styles["label"]}>{t("creator.shadowColor")}</span>
                                <ColorPickerField
                                    value={form.shadowColor || currentAssets.shadowColor || "#d9cd00"}
                                    onChange={(shadowColor) => updateField("shadowColor", shadowColor)}
                                    title={t("creator.shadowColorTitle")}
                                />
                                <p className={styles["fieldHint"]}>{t("creator.shadowColorHint")}</p>
                            </div>

                            <button
                                className={styles["previewButton"]}
                                type="button"
                                onClick={() => setPreviewOpen(true)}
                            >
                                {t("updateMod.previewModViews")}
                            </button>
                        </section>

                        <section className={styles["formSection"]} aria-labelledby="update-mod-release">
                            <h2 className={styles["sectionTitle"]} id="update-mod-release">{t("updateMod.releaseDate")}</h2>

                            <div className={styles["modeGroup"]}>
                                <label className={styles["modeOption"]}>
                                    <input
                                        type="radio"
                                        name={`${formId}-release-mode`}
                                        checked={form.releaseMode === "today"}
                                        onChange={() => updateField("releaseMode", "today")}
                                    />
                                    {t("updateMod.releaseToday")}
                                </label>
                                <label className={styles["modeOption"]}>
                                    <input
                                        type="radio"
                                        name={`${formId}-release-mode`}
                                        checked={form.releaseMode === "scheduled"}
                                        onChange={() => updateField("releaseMode", "scheduled")}
                                    />
                                    {t("dlcPublish.scheduledDate")}
                                </label>
                            </div>

                            {form.releaseMode === "scheduled" && (
                                <div className={styles["releaseFields"]}>
                                    <div className={styles["field"]}>
                                        <label className={styles["label"]} htmlFor="update-release-date">{t("updateMod.releaseDateTime")}</label>
                                        <input
                                            className={styles["input"]}
                                            id="update-release-date"
                                            type="datetime-local"
                                            min={localDateTimeInput()}
                                            value={form.releaseDate}
                                            onChange={(event) => updateField("releaseDate", event.target.value)}
                                        />
                                    </div>
                                    <div className={styles["modeGroup"]}>
                                        <label className={styles["modeOption"]}>
                                            <input
                                                type="radio"
                                                name={`${formId}-countdown-mode`}
                                                checked={form.countdownMode === "visible"}
                                                onChange={() => updateField("countdownMode", "visible")}
                                            />
                                            {t("updateMod.countdownVisible")}
                                        </label>
                                        <label className={styles["modeOption"]}>
                                            <input
                                                type="radio"
                                                name={`${formId}-countdown-mode`}
                                                checked={form.countdownMode === "silent"}
                                                onChange={() => updateField("countdownMode", "silent")}
                                            />
                                            {t("updateMod.countdownSilent")}
                                        </label>
                                    </div>
                                </div>
                            )}
                        </section>

                        <section className={styles["formSection"]} aria-labelledby="update-mod-languages">
                            <h2 className={styles["sectionTitle"]} id="update-mod-languages">{t("updateMod.languages")}</h2>

                            <div className={styles["chips"]} aria-label={t("updateMod.languagesAria")}>
                                {form.languages.map((language) => (
                                    <span className={styles["chip"]} key={language}>
                                        {language}
                                        <button
                                            className={styles["chipRemove"]}
                                            type="button"
                                            aria-label={t("dlcPublish.removeNamed")}
                                            onClick={() => removeLanguage(language)}
                                        >
                                            ×
                                        </button>
                                    </span>
                                ))}
                            </div>

                            <div className={styles["field"]}>
                                <label className={styles["label"]} htmlFor="update-language">{t("updateMod.addLanguage")}</label>
                                <select
                                    className={styles["select"]}
                                    id="update-language"
                                    aria-label={t("updateMod.addLanguage")}
                                    value={languageSelection}
                                    onChange={addLanguage}
                                    disabled={availableLanguages.length === 0}
                                >
                                    <option value="">
                                        {availableLanguages.length === 0
                                            ? t("updateMod.allLanguagesAdded")
                                            : t("updateMod.selectLanguage")}
                                    </option>
                                    {availableLanguages.map((language) => (
                                        <option key={language} value={language}>{language}</option>
                                    ))}
                                </select>
                                <p className={styles["fieldHint"]}>
                                    {t("updateMod.languagesHint")}
                                </p>
                            </div>
                        </section>

                        <section className={styles["formSection"]} aria-labelledby="update-mod-changelogs">
                            <h2 className={styles["sectionTitle"]} id="update-mod-changelogs">Changelogs</h2>

                            <div className={styles["changelogHeading"]}>{updateTitle}</div>
                            <div className={styles["field"]}>
                                <label className={styles["label"]} htmlFor="update-changelogs">{t("updateMod.versionNotes")}</label>
                                <textarea
                                    className={styles["textarea"]}
                                    id="update-changelogs"
                                    rows={6}
                                    value={form.changelogs}
                                    onChange={(event) => updateField("changelogs", event.target.value)}
                                    placeholder={t("updateMod.changelogPlaceholder")}
                                />
                            </div>
                        </section>

                        <section className={styles["formSection"]} aria-labelledby="update-mod-downloads">
                            <h2 className={styles["sectionTitle"]} id="update-mod-downloads">{t("dlcPublish.downloads")}</h2>

                            <fieldset className={styles["fieldGroup"]}>
                                <legend className={styles["label"]}>{t("updateMod.mainDownload")}</legend>
                                <p className={styles["fieldHint"]}>
                                    {t("updateMod.mainDownloadHint")}
                                </p>
                                <div className={styles["field"]}>
                                    <span className={styles["label"]}>{t("updateMod.modFile")}</span>
                                    <button type="button" className={styles["fileButton"]} onClick={() => setDialog("downloadFile")}>
                                        Elegir archivo
                                    </button>
                                    {form.downloadFile && <span className={styles["fileHint"]}>{form.downloadFile.name}</span>}
                                </div>
                            </fieldset>

                            <fieldset className={styles["fieldGroup"]}>
                                <legend className={styles["label"]}>{t("updateMod.patchDownload")}</legend>
                                <p className={styles["fieldHint"]}>
                                    {t("updateMod.patchDownloadHint")}
                                </p>
                                <div className={styles["field"]}>
                                    <span className={styles["label"]}>{t("updateMod.patchFile")}</span>
                                    <button type="button" className={styles["fileButton"]} onClick={() => setDialog("patchFile")}>
                                        Elegir archivo
                                    </button>
                                    {form.patchFile && <span className={styles["fileHint"]}>{form.patchFile.name}</span>}
                                </div>
                            </fieldset>
                        </section>

                        <section className={styles["formSection"]} aria-labelledby="update-mod-media">
                            <h2 className={styles["sectionTitle"]} id="update-mod-media">{t("dlcPublish.videosImages")}</h2>

                            {isUpdateFormEmpty && (
                                <p className={styles["mediaEmptySubtitle"]}>
                                    {t("updateMod.mediaEmptySubtitle")}
                                </p>
                            )}

                            {mediaNotice && <p className={styles["fieldHint"]} role="status">{mediaNotice}</p>}

                            <h3 className={styles["mediaGroupTitle"]}>{t("dlcPublish.imagesTitle")}</h3>
                            <p className={styles["fieldHint"]}>
                                {t("dlcPublish.imagesHint")}
                            </p>
                            <div className={styles["shots-grid"]} aria-label={t("updateMod.imagesAriaMod")}>
                                {displayShots.map((item, index) => {
                                    const isActive = selectedShotKey === item.key;
                                    const isDragging = tileGhost?.kind === "shot" && tileGhost.key === item.key;
                                    const imgSrc = item.pending ? item.image.dataUrl : item.shot.src;
                                    const draft = item.pending ? {} : (shotEdits[item.shot.src] || {});
                                    const imgAlt = item.pending
                                        ? (item.image.caption || item.image.name || t("dlcPublish.screenshotAlt", { n: index + 1 }))
                                        : (draft.name || item.shot.name || t("dlcPublish.screenshotAlt", { n: index + 1 }));
                                    const pendingIndex = item.pending
                                        ? findPendingImageIndex(form.newImages, item.key)
                                        : -1;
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
                                                            removeImage("newImages", pendingIndex);
                                                        }
                                                    } else {
                                                        setRemovedScreenshots((previous) => [...previous, item.shot.src]);
                                                    }
                                                    setSelectedShotKey(null);
                                                }}
                                            >
                                                ✕
                                            </button>
                                        </div>
                                    );
                                })}

                                <button type="button" className={styles["mediaAddTile"]} onClick={() => setDialog("newImages")}>
                                    {t("dlcPublish.newImageTile")}
                                </button>
                            </div>

                            {selectedShotItem && (
                                <div className={styles["shot-editor"]}>
                                    <p className={styles["shot-editor-title"]}>
                                        {t("dlcPublish.screenshotNamed", { n: displayShots.indexOf(selectedShotItem) + 1 })}
                                        {selectedShotItem.pending ? t("dlcPublish.pendingSuffix") : t("dlcPublish.publishedSuffix")}
                                    </p>
                                    <label className={styles["label"]}>
                                        {t("dlcPublish.nameOptional")}
                                        <input
                                            type="text"
                                            className={styles["input"]}
                                            value={selectedShotItem.pending
                                                ? selectedShotItem.image.name
                                                : (shotEdits[selectedShotItem.shot.src]?.name ?? selectedShotItem.shot.name)}
                                            maxLength={120}
                                            placeholder={t("dlcPublish.namePlaceholder")}
                                            aria-label={t("dlcPublish.imageNameAria")}
                                            onChange={(event) => {
                                                if (selectedShotItem.pending) {
                                                    const pendingIndex = findPendingImageIndex(form.newImages, selectedShotItem.key);
                                                    setForm((previous) => ({
                                                        ...previous,
                                                        newImages: previous.newImages.map((entry, i) => (i === pendingIndex ? { ...entry, name: event.target.value } : entry))
                                                    }));
                                                } else {
                                                    updateShotEdit(selectedShotItem.shot.src, "name", event.target.value);
                                                }
                                            }}
                                        />
                                    </label>
                                    <label className={styles["label"]}>
                                        {t("dlcPublish.descriptionOptional")}
                                        <textarea
                                            rows={2}
                                            className={styles["textarea"]}
                                            value={selectedShotItem.pending
                                                ? (selectedShotItem.image.caption || "")
                                                : (shotEdits[selectedShotItem.shot.src]?.description ?? selectedShotItem.shot.description)}
                                            maxLength={200}
                                            placeholder={t("dlcPublish.descriptionPlaceholder")}
                                            aria-label={t("dlcPublish.imageDescriptionAria")}
                                            onChange={(event) => {
                                                if (selectedShotItem.pending) {
                                                    const pendingIndex = findPendingImageIndex(form.newImages, selectedShotItem.key);
                                                    setForm((previous) => ({
                                                        ...previous,
                                                        newImages: previous.newImages.map((entry, i) => (i === pendingIndex ? { ...entry, caption: event.target.value } : entry))
                                                    }));
                                                } else {
                                                    updateShotEdit(selectedShotItem.shot.src, "description", event.target.value);
                                                }
                                            }}
                                        />
                                    </label>
                                </div>
                            )}

                            <h3 className={styles["mediaGroupTitle"]}>{t("dlcPublish.videosTitle")}</h3>
                            <p className={styles["fieldHint"]}>
                                {t("dlcPublish.videosHint")}
                            </p>
                            <div className={styles["shots-grid"]} aria-label={t("updateMod.videosAriaMod")}>
                                {displayVideos.map((item, index) => {
                                    const isActive = selectedVideoKey === item.key;
                                    const isDragging = tileGhost?.kind === "video" && tileGhost.key === item.key;
                                    const playingUrl = item.pending ? item.url : (videoEdits[item.url] || item.url);
                                    const pendingIndex = item.pending ? trailerUrls.indexOf(item.url) : -1;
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
                                                            removePendingVideo(pendingIndex);
                                                        }
                                                    } else {
                                                        setRemovedVideos((previous) => [...previous, item.url]);
                                                        setSelectedVideoKey(null);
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
                                            value={selectedVideoItem.pending
                                                ? selectedVideoItem.url
                                                : (videoEdits[selectedVideoItem.url] ?? selectedVideoItem.url)}
                                            placeholder="https://www.youtube.com/watch?v=..."
                                            aria-label={t("dlcPublish.videoUrlAria")}
                                            onChange={(event) => {
                                                if (selectedVideoItem.pending) {
                                                    const pendingIndex = trailerUrls.indexOf(selectedVideoItem.url);
                                                    setForm((previous) => {
                                                        const lines = parseTrailerLines(previous.trailerUrls);
                                                        lines[pendingIndex] = event.target.value;
                                                        return { ...previous, trailerUrls: lines.join("\n") };
                                                    });
                                                } else {
                                                    setVideoEdits((previous) => ({ ...previous, [selectedVideoItem.url]: event.target.value }));
                                                }
                                            }}
                                        />
                                    </label>
                                </div>
                            )}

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
                                                addPreviewVideo(videoDraft);
                                                setVideoDraft("");
                                                setVideoInputOpen(false);
                                            }
                                        }}
                                    />
                                    <button
                                        type="button"
                                        className={styles["fileButton"]}
                                        onClick={() => {
                                            addPreviewVideo(videoDraft);
                                            setVideoDraft("");
                                            setVideoInputOpen(false);
                                        }}
                                    >
                                        {t("dlcPublish.add")}
                                    </button>
                                    <button type="button" className={styles["fileButton"]} onClick={() => setVideoInputOpen(false)}>
                                        {t("common.cancel")}
                                    </button>
                                </div>
                            )}

                            {hasPendingMedia && (
                                <div className={styles["mediaSchedule"]}>
                                    <h4 className={styles["mediaScheduleTitle"]}>{t("updateMod.publishNewItems")}</h4>

                                    <div className={styles["field"]}>
                                        <label className={styles["label"]} htmlFor="update-media-mod">{t("updateMod.targetPublishedMod")}</label>
                                        <select
                                            id="update-media-mod"
                                            className={styles["select"]}
                                            value={mediaModId}
                                            onChange={(event) => setMediaModId(event.target.value)}
                                        >
                                            <option value="">{t("updateMod.selectMod")}</option>
                                            {modOptions.map((mod) => (
                                                <option key={mod.id} value={mod.id}>{mod.name}</option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className={styles["field"]}>
                                        <label className={styles["label"]}>
                                            <input
                                                type="radio"
                                                checked={mediaReleaseMode === "today"}
                                                onChange={() => setMediaReleaseMode("today")}
                                            /> t("dlcPublish.publishNow")
                                        </label>
                                        <label className={styles["label"]}>
                                            <input
                                                type="radio"
                                                checked={mediaReleaseMode === "scheduled"}
                                                onChange={() => setMediaReleaseMode("scheduled")}
                                            /> {t("updateMod.schedule")}
                                        </label>
                                    </div>

                                    {mediaReleaseMode === "scheduled" && (
                                        <div className={styles["field"]}>
                                            <label className={styles["label"]} htmlFor="update-media-date">{t("updateMod.dateTime")}</label>
                                            <input
                                                id="update-media-date"
                                                className={styles["input"]}
                                                type="datetime-local"
                                                min={localDateTimeInput()}
                                                value={mediaReleaseDate}
                                                onChange={(event) => setMediaReleaseDate(event.target.value)}
                                            />
                                        </div>
                                    )}

                                    <label className={styles["label"]}>
                                        <input
                                            type="checkbox"
                                            checked={mediaShowDates}
                                            onChange={(event) => setMediaShowDates(event.target.checked)}
                                        /> {t("updateMod.showScheduledOnMedia")}
                                    </label>

                                    {isUpdateFormEmpty ? (
                                        <button
                                            type="button"
                                            className={styles["fileButton"]}
                                            onClick={handlePublishMediaOnly}
                                            disabled={mediaBusy || busy || !mediaModId}
                                        >
                                            {mediaBusy ? t("updateMod.publishing") : t("updateMod.publishMedia")}
                                        </button>
                                    ) : (
                                        <p className={styles["fieldHint"]}>
                                            {t("updateMod.mediaAlsoPublished")}
                                        </p>
                                    )}
                                </div>
                            )}
                        </section>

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
                </form>

                <div className={styles["formActions"]}>
                    <button className={`${styles["actionButton"]} ${styles["cancelButton"]}`} type="button" onClick={closeVersionForm}>
                        {t("common.cancel")}
                    </button>
                    {/* El botón vive fuera del area con scroll pero envía el formulario por id. */}
                    <button className={`${styles["actionButton"]} ${styles["submitButton"]}`} type="submit" form={formId}>
                        {editingVersionId ? t("dlcPublish.saveChanges") : t("updateMod.createVersion")}
                    </button>
                </div>
            </div>
            )}

                <section className={styles["versionsBlock"]} aria-labelledby="versions-created-title">
                    <h2 className={styles["versionsTitle"]} id="versions-created-title">{t("updateMod.versionsCreated")}</h2>
                    <VersionHistory
                        projectName={projectName}
                        thumbnail={previewAssets.projectCardImage || thumbnail}
                        versions={versions}
                        busy={busy}
                        onEditVersion={startEditVersion}
                        onDeleteVersion={onDeleteVersion}
                    />
                </section>
            </div>
            )}

            {dialog === "cover" && (
                <CustomFileDialog
                    title={t("updateMod.chooseCover")}
                    filters={IMAGE_FILTERS}
                    onSelect={(path) => selectImage("cover", path)}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === "banner" && (
                <CustomFileDialog
                    title={t("updateMod.chooseBanner")}
                    filters={IMAGE_FILTERS}
                    onSelect={(path) => selectImage("banner", path)}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === "projectCardImage" && (
                <CustomFileDialog
                    title={t("updateMod.chooseProjectCard")}
                    filters={IMAGE_FILTERS}
                    onSelect={(path) => selectImage("projectCardImage", path)}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === "hoverImages" && (
                <CustomFileDialog
                    title={t("updateMod.chooseHoverImages")}
                    filters={IMAGE_FILTERS}
                    multiple
                    onSelect={(paths) => selectImages("hoverImages", paths)}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === "hoverMusic" && (
                <CustomFileDialog
                    title={t("updateMod.chooseHoverMusic")}
                    filters={HOVER_MUSIC_FILTERS}
                    validateSelection={validateHoverMusicSelection}
                    onSelect={selectHoverMusic}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === "downloadFile" && (
                <CustomFileDialog
                    title={t("updateMod.chooseModFile")}
                    filters={packageFilters}
                    onSelect={(path) => selectBinary("downloadFile", path)}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === "patchFile" && (
                <CustomFileDialog
                    title={t("updateMod.choosePatchFile")}
                    filters={packageFilters}
                    onSelect={(path) => selectBinary("patchFile", path)}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === "newImages" && (
                <CustomFileDialog
                    title={t("updateMod.chooseNewImages")}
                    filters={IMAGE_FILTERS}
                    multiple
                    onSelect={(paths) => selectImages("newImages", paths)}
                    onCancel={() => setDialog(null)}
                />
            )}

            {previewOpen && (
                <CreatorPreview
                    form={{
                        name: projectName,
                        description: previewDescription,
                        releaseDate: form.releaseMode === "scheduled" && form.releaseDate
                            ? form.releaseDate
                            : new Date().toISOString(),
                        countdownBadge: form.releaseMode === "scheduled" && form.countdownMode === "visible",
                        version: displayVersion,
                        changelog: form.changelogs,
                        cover: form.cover?.dataUrl || coverDataUrl || thumbnail || "",
                        executablePath
                    }}
                    assets={previewAssets}
                    screenshots={previewScreenshots}
                    videos={previewVideos}
                    coverDataUrl={form.cover?.dataUrl || coverDataUrl || thumbnail || ""}
                    entityName={entityName}
                    entityAvatar={entityAvatar}
                    onExit={() => setPreviewOpen(false)}
                    onAssetClick={focusAssetInput}
                    onShadowColorChange={() => {}}
                    onDescriptionChange={setPreviewDescription}
                    onTrailerChange={setPreviewTrailer}
                    onAddScreenshot={() => focusAssetInput("newImages")}
                    onRemoveScreenshot={removePreviewScreenshot}
                    onAddVideo={addPreviewVideo}
                    onRemoveVideo={removePreviewVideo}
                />
            )}
        </section>
    );
}

export default UpdateMod;
