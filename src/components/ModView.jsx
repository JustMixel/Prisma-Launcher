import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { generateModPlaceholderDataUrl } from "../utils/modPlaceholder.js";
import defaultStudioLogo from "../assets/default-studio-logo.svg";
import RatingStars from "./RatingStars.jsx";
import DownloadLocationDialog from "./DownloadLocationDialog.jsx";
import DlcView from "./DlcView.jsx";
import { useDlcSeen } from "../hooks/useDlcSeen.js";
import { markDlcSeen, markDlcTabSeen } from "../utils/dlcSeenStore.js";
import { hasUnseenTabUpdates, isNewUnseenDlc, isUpdateOriginDlc } from "../utils/dlc.js";
import { useModAssets } from "../hooks/useModAssets.js";
import { resolveUpdatedAssets } from "../utils/updateAssets.js";
import { hasFullChangelog, versionBody, versionDetails, versionHeading, versionSummary } from "../utils/changelog.js";
import CustomFileDialog from "./CustomFileDialog.jsx";
import { useDownloads } from "../context/DownloadsContext.jsx";
import { useWorkshopFolders } from "../hooks/useWorkshopFolders.js";
import { activeWorkshopFolder } from "../utils/workshopFolders.js";
import { addWorkshopFolderToStore } from "../utils/workshopFoldersStore.js";
import { getAvailableUpdate, getUpdateLabel } from "../utils/update.js";
import { useCountdown } from "../utils/countdown.js";
import { fetchModDetail, fetchModReviews, submitModReview, REVIEW_LIMITS } from "../utils/catalogApi.js";
import { formatPlaytime, formatPlaytimeStat } from "../utils/playtime.js";
import { formatTimeLeft } from "../utils/mediaPublishing.js";
import { getSession } from "../utils/session.js";
import { deleteStoredMod, getStorageToken } from "../utils/fileserver/tigrisClient.js";
import ContextMenu from "./ContextMenu.jsx";
import GroupSuspensionModal from "./GroupSuspensionModal.jsx";
import { mapApiError, removeStoreMod } from "../utils/creatorApi.js";
import { hasAdminPrivileges } from "../utils/roles.js";
import { readStoredPicture } from "../utils/profilePicture.js";
import styles from "./ModView.module.css";

const TABS = ["Info", "Media", "Updates", "Reviews"];

const TAB_TITLES = {
    Info: "Información",
    Media: "Media",
    Updates: "Actualizaciones",
    DLCs: "DLCs",
    Reviews: "Reseñas"
};

const GAUGE_CENTER = { x: 120, y: 112 };
const GAUGE_RADIUS = 88;
const GAUGE_ARC = `M ${GAUGE_CENTER.x - GAUGE_RADIUS} ${GAUGE_CENTER.y} A ${GAUGE_RADIUS} ${GAUGE_RADIUS} 0 0 1 ${GAUGE_CENTER.x + GAUGE_RADIUS} ${GAUGE_CENTER.y}`;

const REVIEW_QUALITY_LABELS = {
    1: "Poor",
    2: "Weak",
    3: "Mediocre",
    4: "Fair",
    5: "Decent",
    6: "Above average",
    7: "Good enough",
    8: "A Fun Time",
    9: "Very entertaining",
    10: "Great Experience"
};

function getReviewQuality(value)
{
    const rating = Math.round(value);
    return REVIEW_QUALITY_LABELS[rating] || "Not there yet";
}

const GRADE_COLORS = [
    { min: 0, color: "#e03131" },
    { min: 5, color: "#ffd43b" },
    { min: 7, color: "#ffa94d" },
    { min: 9, color: "#51cf66" }
];

function gradeColor(value)
{
    const v = Math.max(0, Math.min(10, Number(value) || 0));
    let color = GRADE_COLORS[0].color;
    for (const entry of GRADE_COLORS) {
        if (v >= entry.min) {
            color = entry.color;
        }
    }
    return color;
}

function videoEmbedSrc(video)
{
    const raw = String(video?.url || "");
    const youtubeId = raw.match(/[?&]v=([^&]+)/)?.[1] || raw.split("/").pop() || "";
    const provider = String(video?.provider || "youtube").toLowerCase();
    if (provider === "youtube") {
        return `https://www.youtube.com/embed/${youtubeId}`;
    }
    return raw;
}

function videoThumbnailSrc(video)
{
    if (video?.thumbnail) {
        return video.thumbnail;
    }
    if (String(video?.provider || "youtube").toLowerCase() !== "youtube") {
        return "";
    }
    const raw = String(video?.url || "");
    const youtubeId = raw.match(/[?&]v=([^&]+)/)?.[1] || raw.split("/").pop() || "";
    return youtubeId ? `https://img.youtube.com/vi/${youtubeId}/hqdefault.jpg` : "";
}

export function ReviewGauge({ average, count })
{
    const reviewCount = Number(count) || 0;
    if (reviewCount === 0) {
        // Sin reseñas no hay promedio que mostrar: nada de 0.0 ni etiquetas
        // de calidad inventadas.
        return (
            <div className={styles["review-gauge"]} role="status">
                <p className={styles["review-gauge-empty"]}>Este mod todavía no tiene reseñas.</p>
            </div>
        );
    }
    const value = Math.max(0, Math.min(10, Number(average) || 0));
    const qualityLabel = getReviewQuality(value);
    const percent = value * 10;
    const needleAngle = (180 + (value / 10) * 180) * Math.PI / 180;
    const needleTipX = GAUGE_CENTER.x + Math.cos(needleAngle) * 72;
    const needleTipY = GAUGE_CENTER.y + Math.sin(needleAngle) * 72;
    const needleBaseX1 = GAUGE_CENTER.x + Math.cos(needleAngle) * 40 - Math.sin(needleAngle) * 12;
    const needleBaseY1 = GAUGE_CENTER.y + Math.sin(needleAngle) * 40 + Math.cos(needleAngle) * 12;
    const needleBaseX2 = GAUGE_CENTER.x + Math.cos(needleAngle) * 40 + Math.sin(needleAngle) * 12;
    const needleBaseY2 = GAUGE_CENTER.y + Math.sin(needleAngle) * 40 - Math.cos(needleAngle) * 12;
    const needlePoints = `${needleTipX},${needleTipY} ${needleBaseX1},${needleBaseY1} ${needleBaseX2},${needleBaseY2}`;

    return (
        <div
            className={styles["review-gauge"]}
            role="img"
            aria-label={`Promedio de reseñas: ${value.toFixed(1)} de 10`}
        >
            <svg className={styles["review-gauge-svg"]} viewBox="0 0 240 150" aria-hidden="true">
                <defs>
                    <linearGradient id="reviewGaugeGradient" gradientUnits="userSpaceOnUse"
                        x1={GAUGE_CENTER.x - GAUGE_RADIUS} y1={GAUGE_CENTER.y}
                        x2={GAUGE_CENTER.x + GAUGE_RADIUS} y2={GAUGE_CENTER.y}>
                        <stop offset="0%" stopColor="#e03131" />
                        <stop offset="50%" stopColor="#ffd43b" />
                        <stop offset="70%" stopColor="#ffa94d" />
                        <stop offset="90%" stopColor="#51cf66" />
                    </linearGradient>
                </defs>
                <path className={styles["review-gauge-track"]} d={GAUGE_ARC} pathLength="100" />
                <path
                    className={styles["review-gauge-fill"]}
                    d={GAUGE_ARC}
                    pathLength="100"
                    stroke="url(#reviewGaugeGradient)"
                    strokeDasharray={`${percent} 100`}
                />
                <polygon
                    points={needlePoints}
                    fill={gradeColor(value)}
                />
            </svg>
            <div className={styles["review-gauge-value"]}>
                <strong>{value.toFixed(1)}</strong>
                <span>/10</span>
            </div>
            <span className={styles["review-gauge-caption"]}>
                {reviewCount === 1 ? "1 reseña" : `${reviewCount} reseñas`}
            </span>
            <p className={styles["review-gauge-quality"]}>{qualityLabel}</p>
        </div>
    );
}

export function ReviewAvatar({ review, fallback })
{
    const sources = [review.avatar, fallback].filter(Boolean);
    const [sourceIndex, setSourceIndex] = useState(0);
    const source = sources[sourceIndex] || "";
    const initial = String(review.author || "?").trim().charAt(0).toUpperCase() || "?";

    useEffect(() => {
        setSourceIndex(0);
    }, [review.avatar, fallback]);

    return (
        <span className={styles["review-avatar"]} aria-hidden="true">
            {source
                ? (
                    <img
                        src={source}
                        alt=""
                        loading="lazy"
                        onError={() => setSourceIndex((index) => index + 1)}
                    />
                )
                : <span className={styles["review-avatar-initial"]}>{initial}</span>}
        </span>
    );
}

function DownloadBtn({ download, isInLibrary, onStart, onPause, onResume, onCancel, disabled = false })
{
    if (!download && !isInLibrary) {
        return (
            <button
                className={styles["download-btn"]}
                onClick={onStart}
                aria-label="Descargar"
                disabled={disabled}
                title={disabled ? "Disponible cuando el mod se publique" : undefined}
            >
                <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <path d="M7 10l5 5 5-5" />
                    <path d="M12 15V3" />
                </svg>
                <span>Descargar</span>
            </button>
        );
    }

    if (isInLibrary && !download) {
        return (
            <button className={styles["download-btn-installed"]} disabled>
                <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12"/>
                </svg>
                <span>En tu biblioteca</span>
            </button>
        );
    }

    const percent = Math.round(download.progress);

    return (
        <div className={styles["download-controls"]}>
            <button className={styles["download-btn-active"]} onClick={download.status === "downloading" ? onPause : onResume}>
                <span>
                    {download.status === "downloading"
                        ? `Descargando... ${percent}%`
                        : `Reanudar... ${percent}%`}
                </span>
            </button>
            <button className={styles["download-cancel-btn"]} onClick={onCancel} title="Cancelar descarga">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>
            </button>
        </div>
    );
}

function DlcCardItem({ dlc, isNew, onOpen })
{
    const countdown = useCountdown(dlc.releaseAt, dlc.showDates);
    return (
        <li>
            <button
                type="button"
                className={`${styles["dlc-card"]} ${isNew ? styles["dlc-card-new"] : ""}`}
                onClick={onOpen}
            >
                {dlc.cover && (
                    <img
                        className={styles["dlc-cover"]}
                        src={dlc.cover}
                        alt=""
                        loading="lazy"
                    />
                )}
                {countdown && (
                    <span className={styles["dlc-release-badge"]} role="img" aria-label={`Lanzamiento en ${countdown}`}>
                        <span className={styles["dlc-release-badge-time"]}>{countdown}</span>
                    </span>
                )}
                <span className={styles["dlc-card-body"]}>
                    <strong className={styles["dlc-card-title"]}>{dlc.title}</strong>
                    {dlc.description && (
                        <span className={styles["dlc-card-desc"]}>{dlc.description}</span>
                    )}
                    <span className={styles["dlc-card-meta"]}>
                        {dlc.releaseAt
                            ? new Date(dlc.releaseAt).toLocaleDateString("es-AR")
                            : ""}
                        {(dlc.ratingCount ?? 0) > 0
                            ? ` · ${dlc.ratingAverage} (${dlc.ratingCount})`
                            : ""}
                    </span>
                </span>
            </button>
        </li>
    );
}

function ModView({ mod, onBack, onOpenEntity, onModRemoved })
{
    const [activeTab, setActiveTab] = useState("Info");
    const [detail, setDetail] = useState(null);
    const [detailStatus, setDetailStatus] = useState("loading");
    const [detailAttempt, setDetailAttempt] = useState(0);
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [confirmDeleteMod, setConfirmDeleteMod] = useState(false);
    const [groupMenu, setGroupMenu] = useState(null);
    const [groupSuspendOpen, setGroupSuspendOpen] = useState(false);
    const [adminError, setAdminError] = useState("");
    const [reviewStatus, setReviewStatus] = useState("idle");
    const [reviewAttempt, setReviewAttempt] = useState(0);
    const [reviews, setReviews] = useState({ summary: { average: 0, count: 0 }, items: [] });
    const [reviewRating, setReviewRating] = useState(0);
    const [reviewText, setReviewText] = useState("");
    const [reviewError, setReviewError] = useState("");
    const [reviewNotice, setReviewNotice] = useState("");
    const [reviewSubmitting, setReviewSubmitting] = useState(false);
    const [lightbox, setLightbox] = useState(null);
    const [workshopDialog, setWorkshopDialog] = useState(false);
    const [locationDialog, setLocationDialog] = useState(false);
    const [customPathDialog, setCustomPathDialog] = useState(false);
    const [expandedVersions, setExpandedVersions] = useState(() => new Set());
    const [selectedDlc, setSelectedDlc] = useState(null);
    const [pendingDownload, setPendingDownload] = useState(null);
    const [workshopError, setWorkshopError] = useState("");

    const { library, getDownload, isInLibrary, startDownload, pauseDownload, resumeDownload, cancelDownload } = useDownloads();
    const dlcSeen = useDlcSeen();
    const workshopState = useWorkshopFolders();
    const activeWorkshop = activeWorkshopFolder(workshopState.folders, workshopState.activeId);

    // Con Workshop Folder predeterminado se pregunta el destino: ahí o ruta
    // libre sólo para esta descarga. Si la registrada ya no existe en disco,
    // no se intenta usar: se pide una carpeta nueva. Sin ninguno, igual.
    async function handleStartDownload(target)
    {
        if (releasePending) {
            setWorkshopError("Espera a que el mod se publique para descargarlo.");
            return;
        }
        setWorkshopError("");
        setPendingDownload(target);
        if (activeWorkshop) {
            try {
                const status = await invoke("workshop_folder_status", { path: activeWorkshop.path });
                if (status?.exists && status?.is_dir && status?.writable) {
                    setLocationDialog(true);
                    return;
                }
                setWorkshopError(`Tu Workshop Folder predeterminado ya no está disponible (${activeWorkshop.path}). Elegí una carpeta nueva para continuar.`);
            } catch {
                setWorkshopError("No se pudo verificar tu Workshop Folder predeterminado. Elegí una carpeta para continuar.");
            }
        }
        setWorkshopDialog(true);
    }

    function handleChooseWorkshopFolder()
    {
        setLocationDialog(false);
        if (pendingDownload) {
            startDownload(pendingDownload);
        }
        setPendingDownload(null);
    }

    function handleChooseCustomPath()
    {
        setLocationDialog(false);
        setCustomPathDialog(true);
    }

    function handleCustomPathSelected(path)
    {
        setCustomPathDialog(false);
        if (!path) {
            setPendingDownload(null);
            return;
        }
        if (pendingDownload) {
            startDownload(pendingDownload, "mod", {
                installPath: path,
                workshopFolderId: null
            });
        }
        setPendingDownload(null);
    }

    async function handleWorkshopFolderSelected(path)
    {
        setWorkshopDialog(false);
        if (!path) {
            setPendingDownload(null);
            return;
        }
        try {
            const resolved = await invoke("create_workshop_folder", { path });
            addWorkshopFolderToStore(resolved);
            if (pendingDownload) {
                startDownload(pendingDownload);
            }
        } catch (error) {
            setWorkshopError(String(error.message || error));
        }
        setPendingDownload(null);
    }

    const download = getDownload(mod.ID);
    const inLibrary = isInLibrary(mod.ID);
    const session = getSession();
    const canAdminister = hasAdminPrivileges(session);
    const sessionKey = session ? String(session.id ?? session.username ?? "") : "";
    const authorName = session ? (session.displayName || session.username || "") : "";
    const profilePicture = readStoredPicture();
    const authorAvatar = profilePicture || session?.avatar || "";

    const detailMatches = Boolean(detail?.item) && String(detail.item.ID ?? detail.item.m_id) === String(mod.ID);
    const view = detailMatches ? detail.item : mod;
    const detailReady = detailStatus === "ready" && detailMatches;
    const versions = detailReady ? detail.versions : [];
    const dlcs = detailReady && Array.isArray(detail.dlcs) ? detail.dlcs : [];
    // Indicadores de contenido nuevo: la pestaña avisa hasta visitarla y cada
    // DLC de actualización se resalta hasta abrirlo. Son estados separados.
    const dlcTabBadgeVisible = hasUnseenTabUpdates(dlcs, dlcSeen.tabSeen[String(mod.ID)] || []);
    // La pestaña DLCs sólo existe cuando el mod tiene contenido adicional.
    const tabs = dlcs.length > 0
        ? [...TABS.slice(0, 3), "DLCs", ...TABS.slice(3)]
        : TABS;

    function toggleVersion(versionId) {
        setExpandedVersions((previous) => {
            const next = new Set(previous);
            if (next.has(versionId)) {
                next.delete(versionId);
            } else {
                next.add(versionId);
            }
            return next;
        });
    }
    const reviewSummary = detailReady ? detail.reviews : { average: 0, count: 0 };
    const fallbackRating = view.m_ratingAverage ?? 0;
    const fallbackCount = view.m_ratingCount ?? 0;
    const reviewAverageTen = reviewSummary.count > 0
        ? Math.round(reviewSummary.average * 20) / 10
        : 0;

    const customAssets = useModAssets(mod.ID);
    // La portada respeta la personalización del usuario: si tiene una propia,
    // la actualización no la sobrescribe; si no, se usa la del catálogo.
    const { effective: effectiveAssets } = resolveUpdatedAssets(customAssets, {
        cover: view.m_cover || ""
    });
    const coverSource = effectiveAssets.cover || generateModPlaceholderDataUrl({ name: view.m_name });
    const releaseYear = view.m_releasedate ? new Date(view.m_releasedate).getFullYear() : null;
    // Lanzamiento pendiente / enfriamiento de reseñas (anti bombing): la
    // misma regla vive en el backend, esto sólo la hace visible.
    const releaseTime = Date.parse(view.m_releasedate || mod.m_releasedate || "");
    const releasePending = Number.isFinite(releaseTime) && releaseTime > Date.now();
    const reviewCooldownUntil = Number.isFinite(releaseTime) ? releaseTime + 24 * 60 * 60 * 1000 : null;
    const reviewsLocked = reviewCooldownUntil !== null && reviewCooldownUntil > Date.now();
    const reviewsLockMessage = releasePending
        ? "Espera a que el mod se publique para reseñar."
        : "Espera 1 día desde la publicación para escribir tu reseña.";
    const countdown = useCountdown(mod.m_releasedate, mod.m_countdownbadge);
    const installedItem = library.find((item) => String(item.id) === String(mod.ID));
    const playSeconds = Number(installedItem?.playSeconds) || 0;
    const ownReview = sessionKey
        ? reviews.items.find((review) => review.userId === sessionKey) || null
        : null;
    const updateLabel = getUpdateLabel(getAvailableUpdate(view.m_update, installedItem?.version));
    const media = detailReady ? detail.media : { screenshots: [], videos: [] };
    const mediaSequence = [...media.screenshots, ...media.videos];
    // Aviso de contenido programado: el backend ya filtra las publicaciones con
    // fecha oculta, así que si viene releaseAt se puede anunciar el tiempo.
    const mediaSchedule = detailReady ? detail.media?.schedule : null;
    const mediaScheduleTime = mediaSchedule?.releaseAt
        ? formatTimeLeft(mediaSchedule.releaseAt)
        : "";
    const lightboxIndex = lightbox
        ? mediaSequence.findIndex((item) => item?.id === lightbox?.id)
        : -1;
    const prevLightboxItem = lightboxIndex > 0 ? mediaSequence[lightboxIndex - 1] : null;
    const nextLightboxItem = lightboxIndex >= 0 && lightboxIndex < mediaSequence.length - 1 ? mediaSequence[lightboxIndex + 1] : null;
    const lightboxItemName = lightbox ? (lightbox.name || lightbox.title || lightbox.caption || "") : "";
    const lightboxItemDescription = lightbox ? (lightbox.description || lightbox.desc || "") : "";

    useEffect(() => {
        if (!mod?.ID) {
            setDetail(null);
            setDetailStatus("error");
            return undefined;
        }

        let cancelled = false;
        setDetail(null);
        setDetailStatus("loading");

        async function loadDetail() {
            try {
                const data = await fetchModDetail(mod.ID);
                if (cancelled) {
                    return;
                }
                setDetail(data);
                setDetailStatus("ready");
            } catch (error) {
                if (cancelled) {
                    return;
                }
                setDetail(null);
                setDetailStatus("error");
            }
        }

        loadDetail();

        return () => {
            cancelled = true;
        };
    }, [mod?.ID, detailAttempt]);

    const retryDetail = () => setDetailAttempt((attempt) => attempt + 1);

    const closeLightbox = () => setLightbox(null);

    useEffect(() => {
        if (!lightbox) {
            return undefined;
        }
        function handleKeyDown(event) {
            if (event.key === "Escape") {
                setLightbox(null);
            }
        }
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [lightbox]);

    useEffect(() => {
        if (activeTab !== "Reviews" || !mod?.ID) {
            return undefined;
        }

        let cancelled = false;
        setReviewStatus("loading");
        setReviewError("");
        setReviewNotice("");

        async function loadReviews() {
            try {
                const data = await fetchModReviews(mod.ID);
                if (cancelled) {
                    return;
                }
                setReviews(data);
                setReviewStatus("ready");

                const mine = sessionKey
                    ? data.items.find((review) => review.userId === sessionKey) || null
                    : null;
                setReviewRating(mine ? mine.rating : 0);
                setReviewText(mine ? mine.text : "");
            } catch (error) {
                if (cancelled) {
                    return;
                }
                setReviewStatus("error");
                setReviewError(String(error?.message || error));
            }
        }

        loadReviews();

        return () => {
            cancelled = true;
        };
    }, [mod?.ID, activeTab, reviewAttempt, sessionKey]);

    async function handleReviewSubmit(event) {
        event.preventDefault();

        if (!session) {
            setReviewError("Iniciá sesión desde la barra lateral para escribir una reseña.");
            return;
        }

        const text = reviewText.trim();
        if (reviewRating < REVIEW_LIMITS.minRating) {
            setReviewError("Elegí una calificación de 1 a 5 estrellas.");
            return;
        }
        if ([...text].length < REVIEW_LIMITS.minText) {
            setReviewError(`La reseña debe tener al menos ${REVIEW_LIMITS.minText} caracteres.`);
            return;
        }

        setReviewSubmitting(true);
        setReviewError("");
        setReviewNotice("");

        try {
            const wasEditing = Boolean(ownReview);
            await submitModReview(mod.ID, {
                userId: sessionKey,
                author: authorName,
                avatar: authorAvatar,
                rating: reviewRating,
                text,
                playtimeSeconds: playSeconds
            });
            const data = await fetchModReviews(mod.ID);
            setReviews(data);
            setReviewStatus("ready");
            setReviewNotice(wasEditing ? "Reseña actualizada." : "Reseña publicada.");
        } catch (error) {
            const code = String(error?.message || error);
            setReviewError(code === "not_released"
                ? "Espera a que el mod se publique para reseñar."
                : code === "review_cooldown"
                    ? "Espera 1 día desde la publicación para escribir tu reseña."
                    : code);
        } finally {
            setReviewSubmitting(false);
        }
    }

    // Vista completa e independiente del DLC: reemplaza la del mod sin
    // desmontarla, así al volver se conserva pestaña y estado anteriores.
    if (selectedDlc) {
        return (
            <div className={styles["modview"]}>
                <DlcView
                    dlc={selectedDlc}
                    modName={view.m_name}
                    onBack={() => setSelectedDlc(null)}
                />
            </div>
        );
    }

    return (
        <div className={styles["modview"]}>
            <button className={styles["back-btn"]} onClick={onBack} aria-label="Volver">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M19 12H5" />
                    <path d="M12 19l-7-7 7-7" />
                </svg>
            </button>

            {canAdminister && (
                confirmDeleteMod ? (
                    <span className={styles["admin-delete-confirm"]}>
                        ¿Eliminar mod?
                        <button
                            type="button"
                            className={styles["admin-delete-yes"]}
                            onClick={async () => {
                                try {
                                    const result = await removeStoreMod(mod.ID, session.username);
                                    if (result?.storage?.publicId && !result.storage.shared && getStorageToken()) {
                                        try {
                                            await deleteStoredMod(result.storage.publicId);
                                        } catch (storageError) {
                                            console.error("No se pudo borrar el paquete del almacenamiento:", storageError);
                                        }
                                    }
                                    if (onModRemoved) {
                                        onModRemoved(mod.ID);
                                    } else {
                                        onBack();
                                    }
                                } catch (deleteError) {
                                    setAdminError(mapApiError(deleteError));
                                    setConfirmDeleteMod(false);
                                }
                            }}
                        >
                            Sí, eliminar
                        </button>
                        <button type="button" className={styles["admin-delete-no"]} onClick={() => setConfirmDeleteMod(false)}>
                            No
                        </button>
                    </span>
                ) : (
                    <button type="button" className={styles["admin-delete-btn"]} onClick={() => setConfirmDeleteMod(true)}>
                        Eliminar mod
                    </button>
                )
            )}
            {adminError && <p className={styles["admin-error"]} role="alert">{adminError}</p>}

            <div className={styles["left-column"]}>
                <div className={styles["banner"]} style={{ backgroundImage: `url("${coverSource}")` }}>
                    {countdown && <span className={styles["release-badge"]}>Lanzamiento en {countdown}</span>}
                </div>

                <div className={styles["title-band"]}>
                    <div className={styles["title-row"]}>
                        <h1 className={styles["mod-title"]}>{view.m_name}</h1>
                        {updateLabel && <span className={styles["update-badge"]}>{updateLabel}</span>}
                    </div>
                    {releaseYear && <p className={styles["mod-year"]}>({releaseYear})</p>}
                </div>

                {detailStatus === "error" && (
                    <div className={styles["detail-error"]} role="alert">
                        <span>No se pudo cargar el detalle del mod.</span>
                        <button type="button" className={styles["detail-retry"]} onClick={retryDetail}>
                            Reintentar
                        </button>
                    </div>
                )}

                <div className={styles["info-area"]}>
                    <div className={styles["tabs"]} role="tablist">
                        {tabs.map((tab) => (
                            <button
                                key={tab}
                                className={`${styles["tab"]} ${activeTab === tab ? styles["tab-active"] : ""}`}
                                onClick={() => {
                                    if (tab === "DLCs") {
                                        markDlcTabSeen(mod.ID, dlcs.filter(isUpdateOriginDlc).map((dlc) => dlc.id));
                                    }
                                    setActiveTab(tab);
                                }}
                                role="tab"
                                aria-selected={activeTab === tab}
                            >
                                {TAB_TITLES[tab]}
                                {tab === "DLCs" && dlcTabBadgeVisible && (
                                    <span className={styles["tab-badge"]} role="img" aria-label="Contenido nuevo" title="Contenido nuevo" />
                                )}
                            </button>
                        ))}
                    </div>

                    <div className={styles["tab-content"]}>
                        {activeTab === "Info" && (
                            <div className={styles["info-panel"]}>
                                <h2 className={styles["section-title"]}>INFORMACIÓN DEL MOD</h2>
                                <p className={styles["description"]}>{view.m_desc || "Sin descripción disponible."}</p>
                                <dl className={styles["stats"]}>
                                    <div><dt>Descargas</dt><dd>{view.m_downloads ?? 0}</dd></div>
                                    <div>
                                        <dt>Calificación</dt>
                                        <dd>
                                            {detailReady
                                                ? `★ ${reviewAverageTen}/10 (${reviewSummary.count})`
                                                : `★ ${fallbackRating}/10 (${fallbackCount})`}
                                        </dd>
                                    </div>
                                    <div><dt>Tiempo jugado</dt><dd>{formatPlaytimeStat(playSeconds)}</dd></div>
                                    <div><dt>Publicado</dt><dd>{view.m_releasedate ? new Date(view.m_releasedate).toLocaleDateString() : "Sin fecha"}</dd></div>
                                    <div><dt>Productor</dt><dd>{view.m_producername || "Sin datos"}</dd></div>
                                </dl>
                                <div className={styles["info-btn"]}>
                                    <DownloadBtn
                                        download={download}
                                        isInLibrary={inLibrary}
                                        disabled={releasePending}
                                        onStart={() => handleStartDownload(mod)}
                                        onPause={() => pauseDownload(mod.ID)}
                                        onResume={() => resumeDownload(mod.ID)}
                                        onCancel={() => cancelDownload(mod.ID)}
                                    />
                                    {workshopError && (
                                        <p className={styles["detail-error"]} role="alert">{workshopError}</p>
                                    )}
                                </div>
                            </div>
                        )}

                        {activeTab === "Media" && (
                            <div className={styles["info-panel"]}>
                                <h2 className={styles["section-title"]}>MEDIA</h2>
                                {detailStatus === "loading" && (
                                    <p className={styles["empty-text"]}>Cargando videos…</p>
                                )}
                                {detailStatus === "error" && (
                                    <div className={styles["detail-error"]} role="alert">
                                        <span>No se pudieron cargar los videos.</span>
                                        <button type="button" className={styles["detail-retry"]} onClick={retryDetail}>
                                            Reintentar
                                        </button>
                                    </div>
                                )}
                                {detailStatus !== "loading" && detailStatus !== "error" && (
                                    <>
                                        {mediaScheduleTime && (
                                            <p className={styles["media-schedule-notice"]} role="status">
                                                Nuevas imágenes y videos estarán disponibles en{" "}
                                                <strong>{mediaScheduleTime}</strong>.
                                            </p>
                                        )}
                                        {media.screenshots.length > 0 && (
                                            <section className={styles["media-section"]}>
                                                <h3 className={styles["media-subtitle"]}>GALERÍA</h3>
                                                <div className={styles["media-gallery"]}>
                                                    {media.screenshots.map((shot) => (
                                                        <button
                                                            key={shot.id}
                                                            type="button"
                                                            className={styles["media-thumb"]}
                                                            onClick={() => setLightbox(shot)}
                                                            aria-label={`Ver captura de ${view.m_name}`}
                                                        >
                                                            <img src={shot.url} alt={shot.caption || `Captura de ${view.m_name}`} loading="lazy" />
                                                        </button>
                                                    ))}
                                                </div>
                                            </section>
                                        )}
                                        {media.videos.length > 0 && (
                                            <section className={styles["media-section"]}>
                                                <h3 className={styles["media-subtitle"]}>VIDEOS</h3>
                                                <ul className={styles["media-video-list"]}>
                                                    {media.videos.map((video) => (
                                                        <li key={video.id}>
                                                            <button type="button" className={styles["media-video"]} onClick={() => setLightbox(video)}>
                                                                <img src={videoThumbnailSrc(video)} alt={video.title} loading="lazy" />
                                                                <span className={styles["media-video-title"]}>{video.title}</span>
                                                            </button>
                                                        </li>
                                                    ))}
                                                </ul>
                                            </section>
                                        )}
                                        {media.screenshots.length === 0 && media.videos.length === 0 && (
                                            <p className={styles["empty-text"]}>Todavía no hay capturas ni videos publicados.</p>
                                        )}
                                    </>
                                )}
                            </div>
                        )}

                        {activeTab === "Updates" && (
                            <div className={styles["info-panel"]}>
                                <h2 className={styles["section-title"]}>ACTUALIZACIONES</h2>
                                {detailStatus === "loading" ? (
                                    <p className={styles["empty-text"]}>Cargando actualizaciones…</p>
                                ) : detailStatus === "error" ? (
                                    <p className={styles["empty-text"]}>No se pudieron cargar las actualizaciones.</p>
                                ) : versions.length === 0 ? (
                                    <p className={styles["empty-text"]}>No hay actualizaciones publicadas.</p>
                                ) : (
                                    <ul className={styles["version-list"]}>
                                        {versions.map((version) => {
                                            const expanded = expandedVersions.has(version.id);
                                            const full = hasFullChangelog(version);
                                            return (
                                                <li key={version.id} className={styles["version-item"]}>
                                                    <div className={styles["version-head"]}>
                                                        <div className={styles["version-head-left"]}>
                                                            <strong>{versionHeading(version)}</strong>
                                                            {version.is_update && <span className={styles["version-new"]}>Nueva</span>}
                                                        </div>
                                                        <span>{version.released_at ? new Date(version.released_at).toLocaleDateString() : "Sin fecha"}</span>
                                                    </div>
                                                    <p className={styles["version-summary"]}>{versionSummary(version)}</p>
                                                    {full && expanded && (
                                                        <p className={styles["version-changelog"]}>{versionBody(version)}</p>
                                                    )}
                                                    {full && (
                                                        <button
                                                            type="button"
                                                            className={styles["version-toggle"]}
                                                            onClick={() => toggleVersion(version.id)}
                                                            aria-expanded={expanded}
                                                        >
                                                            {expanded ? "Contraer changelog" : "Ver changelog completo"}
                                                        </button>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </div>
                        )}

                        {activeTab === "DLCs" && (
                            <div className={styles["info-panel"]}>
                                <h2 className={styles["section-title"]}>DLCS</h2>
                                {dlcs.length === 0 ? (
                                    <p className={styles["empty-text"]}>Este mod no tiene contenido adicional publicado.</p>
                                ) : (
                                    <ul className={styles["dlc-list"]}>
                                        {dlcs.map((dlc) => (
                                            <DlcCardItem
                                                key={dlc.id}
                                                dlc={dlc}
                                                isNew={isNewUnseenDlc(dlc, dlcSeen.seen)}
                                                onOpen={() => {
                                                    markDlcSeen(dlc.id);
                                                    setSelectedDlc(dlc);
                                                }}
                                            />
                                        ))}
                                    </ul>
                                        )}
                            </div>
                        )}

                        {activeTab === "Reviews" && (
                            <div className={styles["reviews-panel"]}>
                                <div className={styles["reviews-head"]}>
                                    <h2 className={styles["section-title"]}>Puntaje</h2>
                                    {reviewStatus === "ready" && (
                                        <ReviewGauge
                                            average={reviews.summary.average * 2}
                                            count={reviews.summary.count}
                                        />
                                    )}
                                </div>

                                {reviewStatus === "loading" && (
                                    <p className={styles["empty-text"]}>Cargando reseñas…</p>
                                )}

                                {reviewStatus === "error" && (
                                    <div className={styles["detail-error"]} role="alert">
                                        <span>{reviewError || "No se pudieron cargar las reseñas."}</span>
                                        <button
                                            type="button"
                                            className={styles["detail-retry"]}
                                            onClick={() => setReviewAttempt((attempt) => attempt + 1)}
                                        >
                                            Reintentar
                                        </button>
                                    </div>
                                )}

                                {reviewStatus !== "loading" && reviewsLocked && (
                                    <p className={styles["empty-text"]}>{reviewsLockMessage}</p>
                                )}

                                {reviewStatus !== "loading" && !reviewsLocked && (
                                    <form className={styles["review-form"]} onSubmit={handleReviewSubmit}>
                                        <h3 className={styles["review-form-title"]}>Tu reseña</h3>
                                        {session ? (
                                            <>
                                                <div className={styles["review-form-rating"]}>
                                                    <span>Calificación</span>
                                                    <RatingStars
                                                        rating={reviewRating}
                                                        onRate={setReviewRating}
                                                        interactive={true}
                                                    />
                                                </div>
                                                <textarea
                                                    className={styles["review-textarea"]}
                                                    value={reviewText}
                                                    onChange={(event) => setReviewText(event.target.value)}
                                                    maxLength={REVIEW_LIMITS.maxText}
                                                    rows={5}
                                                    placeholder="Contá qué te pareció el mod, sin spoilers."
                                                />
                                                <div className={styles["review-form-foot"]}>
                                                    <span className={styles["review-hint"]}>
                                                        {[...reviewText].length}/{REVIEW_LIMITS.maxText}
                                                        {playSeconds > 0
                                                            ? ` · se publica con ${formatPlaytime(playSeconds)} jugadas`
                                                            : " · sin horas registradas"}
                                                    </span>
                                                    <button
                                                        type="submit"
                                                        className={styles["review-submit"]}
                                                        disabled={reviewSubmitting}
                                                    >
                                                        {reviewSubmitting
                                                            ? "Guardando…"
                                                            : ownReview
                                                                ? "Actualizar reseña"
                                                                : "Publicar reseña"}
                                                    </button>
                                                </div>
                                                {reviewError && <p className={styles["review-feedback-error"]} role="alert">{reviewError}</p>}
                                                {reviewNotice && <p className={styles["review-feedback-ok"]}>{reviewNotice}</p>}
                                            </>
                                        ) : (
                                            <p className={styles["empty-text"]}>
                                                Iniciá sesión desde la barra lateral para escribir una reseña.
                                            </p>
                                        )}
                                    </form>
                                )}

                                {reviewStatus === "ready" && reviews.items.length === 0 && (
                                    <p className={styles["empty-text"]}>Todavía no hay reseñas escritas.</p>
                                )}

                                {reviewStatus === "ready" && reviews.items.length > 0 && (
                                    <div className={styles["review-list"]}>
                                        {reviews.items.map((review) => (
                                            <article key={review.id} className={styles["review-card"]}>
                                                <header className={styles["review-card-head"]}>
                                                    <div className={styles["review-author"]}>
                                                        <ReviewAvatar
                                                            review={review}
                                                            fallback={review.userId === sessionKey ? authorAvatar : ""}
                                                        />
                                                        <div className={styles["review-author-copy"]}>
                                                            <strong>{review.author}</strong>
                                                            <span>{formatPlaytime(review.playtimeSeconds)} jugadas</span>
                                                        </div>
                                                    </div>
                                                </header>
                                                <RatingStars rating={review.rating} />
                                                <p className={styles["review-card-text"]}>{review.text}</p>
                                                <footer className={styles["review-card-foot"]}>
                                                    <span>
                                                        {review.createdAt
                                                            ? new Date(review.createdAt).toLocaleDateString()
                                                            : "Sin fecha"}
                                                    </span>
                                                    {sessionKey && review.userId === sessionKey && (
                                                        <span className={styles["review-own"]}>Tu reseña</span>
                                                    )}
                                                </footer>
                                            </article>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {lightbox && (
                <div className={styles["media-lightbox"]} role="dialog" aria-modal="true" onClick={closeLightbox}>
                    <button type="button" className={styles["media-lightbox-close"]} onClick={closeLightbox} aria-label="Cerrar">
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                    </button>
                    {lightbox.provider ? (
                        <iframe
                            className={styles["media-lightbox-frame"]}
                            src={videoEmbedSrc(lightbox)}
                            title={lightbox.title || "Video del mod"}
                            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                            allowFullScreen
                            onClick={(event) => event.stopPropagation()}
                        />
                    ) : (
                        <img
                            className={styles["media-lightbox-image"]}
                            src={lightbox.url}
                            alt={lightbox.caption || lightbox.title || `Captura de ${view.m_name}`}
                            onClick={(event) => event.stopPropagation()}
                        />
                    )}
                    {(lightboxItemName || lightboxItemDescription) && (
                        <div
                            className={styles["media-lightbox-caption"]}
                            onClick={(event) => event.stopPropagation()}
                        >
                            {lightboxItemName ? <div className={styles["media-lightbox-caption-name"]}>{lightboxItemName}</div> : null}
                            {lightboxItemDescription ? <div className={styles["media-lightbox-caption-desc"]}>{lightboxItemDescription}</div> : null}
                        </div>
                    )}
                    {mediaSequence.length > 1 && (
                        <div className={styles["media-lightbox-nav"]}>
                            <button
                                type="button"
                                className={styles["media-lightbox-nav-btn"]}
                                disabled={!prevLightboxItem}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    if (prevLightboxItem) {
                                        setLightbox(prevLightboxItem);
                                    }
                                }}
                                aria-label="Anterior"
                            >
                                ◀
                            </button>
                            <button
                                type="button"
                                className={styles["media-lightbox-nav-btn"]}
                                disabled={!nextLightboxItem}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    if (nextLightboxItem) {
                                        setLightbox(nextLightboxItem);
                                    }
                                }}
                                aria-label="Siguiente"
                            >
                                ▶
                            </button>
                        </div>
                    )}
                </div>
            )}

            {locationDialog && activeWorkshop && (
                <DownloadLocationDialog
                    modName={pendingDownload?.m_name || mod.m_name || ""}
                    workshopFolder={activeWorkshop}
                    onChooseWorkshop={handleChooseWorkshopFolder}
                    onChooseCustom={handleChooseCustomPath}
                    onCancel={() => {
                        setLocationDialog(false);
                        setPendingDownload(null);
                    }}
                />
            )}

            {customPathDialog && (
                <CustomFileDialog
                    title="Elegir ruta de descarga"
                    selectFolders
                    onSelect={handleCustomPathSelected}
                    onCancel={() => {
                        setCustomPathDialog(false);
                        setPendingDownload(null);
                    }}
                />
            )}

            {workshopDialog && (
                <CustomFileDialog
                    title="¿Dónde instalar el mod?"
                    selectFolders
                    onSelect={handleWorkshopFolderSelected}
                    onCancel={() => {
                        setWorkshopDialog(false);
                        setPendingDownload(null);
                    }}
                />
            )}

            <button
                className={`${styles["sidebar-toggle"]} ${sidebarOpen ? styles["sidebar-toggle-open"] : ""}`}
                onClick={() => setSidebarOpen(prev => !prev)}
                aria-label={sidebarOpen ? "Ocultar desarrollador" : "Mostrar desarrollador"}
            >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    {sidebarOpen ? <path d="M9 18l6-6-6-6" /> : <path d="M15 18l-6-6 6-6" />}
                </svg>
            </button>

            <aside
                className={`${styles["right-column"]} ${sidebarOpen ? styles["right-column-open"] : ""}`}
                onContextMenu={canAdminister ? (event) => {
                    event.preventDefault();
                    setGroupMenu({ x: event.clientX, y: event.clientY });
                } : undefined}
            >
                <button
                    type="button"
                    className={styles["dev-entity-btn"]}
                    onClick={() => onOpenEntity?.({ kind: "studio", id: view.m_devgroupid, name: view.m_devgroupname })}
                    aria-label={`Ver perfil de ${view.m_devgroupname || "desarrollador"}`}
                >
                    <img
                        className={styles["dev-logo"]}
                        src={view.m_devgrouplogo || defaultStudioLogo}
                        alt={`${view.m_devgroupname || "Developer"} logo`}
                        onError={(event) => {
                            event.currentTarget.src = defaultStudioLogo;
                        }}
                    />
                    <span className={styles["dev-name"]}>{view.m_devgroupname || "Desarrollador desconocido"}</span>
                </button>
            </aside>

            {groupMenu && (
                <ContextMenu
                    x={groupMenu.x}
                    y={groupMenu.y}
                    onClose={() => setGroupMenu(null)}
                    items={[{
                        key: "suspend-group",
                        label: "Suspender grupo…",
                        onClick: () => setGroupSuspendOpen(true)
                    }]}
                />
            )}

            {groupSuspendOpen && (
                <GroupSuspensionModal
                    groupKey={`catalog-${view.m_devgroupid}`}
                    name={view.m_devgroupname || "Grupo"}
                    session={session}
                    onClose={() => setGroupSuspendOpen(false)}
                />
            )}
        </div>
    );
}

export default ModView
