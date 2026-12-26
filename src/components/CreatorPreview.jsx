import { useEffect, useMemo, useRef, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import defaultStudioLogo from "../assets/default-studio-logo.svg";
import { generateModPlaceholderDataUrl } from "../utils/modPlaceholder.js";
import LibraryCard from "./LibraryCard.jsx";
import RatingStars from "./RatingStars.jsx";
import modViewStyles from "./ModView.module.css";
import { DESKTOP_TEXT_SHADOW, desktopShadowGradient, normalizeShadowColor } from "../utils/shadowColor.js";
import ColorPickerField from "./ColorPickerField.jsx";
import { useCountdown } from "../utils/countdown.js";
import { zonedTimeToInstant } from "../utils/timezones.js";
import { videoThumbnail } from "../utils/video.js";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./CreatorPreview.module.css";

const PREVIEW_TABS = ["Store", "Escritorio", "Vista de tarjeta"];
const STORE_TABS = ["Info", "Media", "Updates", "Reviews"];

// Reglas del escritorio: espera antes de mostrar la preview y fundido al salir.
const DWELL_MS = 1000;
const EXIT_MS = 480;
const DESKTOP_INFO_CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"];
const DESKTOP_INFO_LABELS = {
    "top-left": "arriba a la izquierda",
    "top-right": "arriba a la derecha",
    "bottom-left": "abajo a la izquierda",
    "bottom-right": "abajo a la derecha"
};
const INFO_MARGIN = 56;
const INFO_FALLBACK_WIDTH = 420;
const INFO_FALLBACK_HEIGHT = 130;
const BAR_CLEARANCE = 24;

function rectsOverlap(first, second)
{
    return first.left < second.right && first.right > second.left && first.top < second.bottom && first.bottom > second.top;
}

function cornerRect(corner, stage, size)
{
    const left = corner.endsWith("left")
        ? INFO_MARGIN
        : Math.max(INFO_MARGIN, stage.width - INFO_MARGIN - size.width);
    const top = corner.startsWith("top")
        ? INFO_MARGIN
        : Math.max(INFO_MARGIN, stage.height - INFO_MARGIN - size.height);
    return { left, top, right: left + size.width, bottom: top + size.height };
}

function availableInfoCorners(stage, bar, info)
{
    if (!stage || !bar) {
        return DESKTOP_INFO_CORNERS;
    }

    const size = {
        width: info?.width || INFO_FALLBACK_WIDTH,
        height: info?.height || INFO_FALLBACK_HEIGHT
    };
    const blocked = {
        left: bar.left - BAR_CLEARANCE,
        top: bar.top - BAR_CLEARANCE,
        right: bar.left + bar.width + BAR_CLEARANCE,
        bottom: bar.top + bar.height + BAR_CLEARANCE
    };
    const free = DESKTOP_INFO_CORNERS.filter((corner) => !rectsOverlap(cornerRect(corner, stage, size), blocked));
    return free.length > 0 ? free : DESKTOP_INFO_CORNERS;
}

function renderMarkdown(text)
{
    try {
        return DOMPurify.sanitize(marked.parse(text || ""));
    } catch {
        return "";
    }
}

function plainText(text)
{
    return String(text || "")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[`*_#>~]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function DesktopPlayIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" stroke="none">
            <path d="M8 5v14l11-7z" />
        </svg>
    );
}

function CountdownBadge({ countdown, className })
{
    if (!countdown) {
        return null;
    }

    return <span className={className}>Lanzamiento en {countdown}</span>;
}

function StorePreview({ form, assets, screenshots, videos, countdown, entityName, entityAvatar, onAssetClick, onDescriptionChange, onAddScreenshot, onRemoveScreenshot, onAddVideo, onRemoveVideo, onReorderScreenshots, onReorderVideos })
{
    const { t } = useLanguage();
    const [activeTab, setActiveTab] = useState("Info");
    const [editingDescription, setEditingDescription] = useState(false);
    const [videoDraft, setVideoDraft] = useState("");
    const [videoInputOpen, setVideoInputOpen] = useState(false);
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [draggedMedia, setDraggedMedia] = useState(null);
    const mediaDragRef = useRef(null);

    const bannerSource = assets.banner || form.cover || generateModPlaceholderDataUrl({ name: form.name });
    // Mismo instante que se guarda: la hora de pared se interpreta en la zona elegida.
    const releaseIso = (() => {
        const { instant } = zonedTimeToInstant(form.releaseDate, form.releaseTimezone);
        return instant === null ? "" : new Date(instant).toISOString();
    })();
    const releaseYear = releaseIso ? new Date(releaseIso).getFullYear() : null;

    function addVideo()
    {
        const url = videoDraft.trim();
        if (!url) {
            return;
        }
        onAddVideo(url);
        setVideoDraft("");
        setVideoInputOpen(false);
    }

    // Arrastre de tiles en el preview, igual que en Subir Mod: umbral de 6px,
    // reordenamiento en la lista real y sin imágenes fantasma.
    function beginMediaDrag(event, kind, index) {
        if (event.button !== 0 || event.target.closest("button")) {
            return;
        }
        event.preventDefault();
        mediaDragRef.current = { kind, index, startX: event.clientX, startY: event.clientY, active: false };
        window.addEventListener("pointermove", handleMediaDragMove);
        window.addEventListener("pointerup", handleMediaDragEnd);
    }

    function handleMediaDragMove(event) {
        const drag = mediaDragRef.current;
        if (!drag) {
            return;
        }
        if (!drag.active) {
            if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) {
                return;
            }
            drag.active = true;
        }
        setDraggedMedia({ kind: drag.kind, index: drag.index });
        const target = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-preview-media]");
        if (!target) {
            return;
        }
        const [kind, rawIndex] = String(target.dataset.previewMedia || "").split(":");
        const overIndex = Number(rawIndex);
        if (kind !== drag.kind || !Number.isInteger(overIndex) || overIndex === drag.index) {
            return;
        }
        if (drag.kind === "shot") {
            onReorderScreenshots?.(drag.index, overIndex);
        } else {
            onReorderVideos?.(drag.index, overIndex);
        }
        drag.index = overIndex;
        setDraggedMedia({ kind: drag.kind, index: overIndex });
    }

    function handleMediaDragEnd() {
        window.removeEventListener("pointermove", handleMediaDragMove);
        window.removeEventListener("pointerup", handleMediaDragEnd);
        mediaDragRef.current = null;
        setDraggedMedia(null);
    }

    return (
        <div className={modViewStyles["modview"]}>
            <div className={modViewStyles["left-column"]}>
                <button
                    type="button"
                    className={`${modViewStyles["banner"]} ${styles["banner-button"]}`}
                    style={{ backgroundImage: `url("${bannerSource}")` }}
                    title="Cambiar banner de la Store"
                    onClick={() => onAssetClick("banner")}
                >
                    <CountdownBadge countdown={countdown} className={modViewStyles["release-badge"]} />
                    <span className={styles["banner-hint"]}>Clic para subir el banner</span>
                </button>

                <div className={modViewStyles["title-band"]}>
                    <div className={modViewStyles["title-row"]}>
                        <h1 className={modViewStyles["mod-title"]}>{form.name || "Nombre del proyecto"}</h1>
                    </div>
                    {releaseYear && <p className={modViewStyles["mod-year"]}>({releaseYear})</p>}
                </div>

                <div className={modViewStyles["info-area"]}>
                    <div className={modViewStyles["tabs"]}>
                        {STORE_TABS.map((tab) => (
                            <button
                                key={tab}
                                type="button"
                                className={`${modViewStyles["tab"]} ${activeTab === tab ? modViewStyles["tab-active"] : ""}`}
                                onClick={() => setActiveTab(tab)}
                            >
                                {tab}
                            </button>
                        ))}
                    </div>

                    <div className={modViewStyles["tab-content"]}>
                        {activeTab === "Info" && (
                            <div className={`${modViewStyles["info-panel"]} ${styles["info-panel"]}`}>
                                <h2 className={modViewStyles["section-title"]}>MOD INFORMATION</h2>
                                <div className={styles["description-head"]}>
                                    <button
                                        type="button"
                                        className={styles["inline-action"]}
                                        onClick={() => setEditingDescription((previous) => !previous)}
                                    >
                                        {editingDescription ? t("creatorPreview.viewResult") : t("creatorPreview.editDescription")}
                                    </button>
                                </div>
                                {editingDescription ? (
                                    <textarea
                                        className={styles["description-editor"]}
                                        value={form.description}
                                        onChange={(event) => onDescriptionChange(event.target.value)}
                                        placeholder={t("creatorPreview.descriptionPlaceholder")}
                                    />
                                ) : (
                                    <div
                                        className={`${modViewStyles["description"]} ${styles["markdown"]}`}
                                        dangerouslySetInnerHTML={{ __html: renderMarkdown(form.description) }}
                                    />
                                )}
                                <dl className={modViewStyles["stats"]}>
                                    <div><dt>Downloads</dt><dd>0</dd></div>
                                    <div><dt>Rating</dt><dd>0 (0)</dd></div>
                                    <div><dt>Released</dt><dd>{releaseIso ? new Date(releaseIso).toLocaleDateString() : "TBA"}</dd></div>
                                    <div><dt>Producer</dt><dd>{entityName}</dd></div>
                                </dl>
                                <div className={modViewStyles["rate-section"]}>
                                    <p>{t("creatorPreview.yourRating")}</p>
                                    <RatingStars rating={0} onRate={() => {}} />
                                </div>
                                <div className={modViewStyles["info-btn"]}>
                                    <button type="button" className={modViewStyles["download-btn-installed"]} disabled>
                                        Vista previa
                                    </button>
                                </div>
                            </div>
                        )}

                        {activeTab === "Media" && (
                            <div className={`${modViewStyles["info-panel"]} ${styles["media-panel"]}`}>
                                <h2 className={modViewStyles["section-title"]}>MEDIA</h2>

                                <div className={styles["media-field"]}>
                                    <div className={styles["media-head"]}>
                                        <span>{t("creatorPreview.screenshotsGallery")}</span>
                                    </div>
                                    <div className={styles["media-grid"]}>
                                        {screenshots.map((shot, index) => (
                                            <div
                                                className={`${styles["media-thumb"]} ${draggedMedia?.kind === "shot" && draggedMedia.index === index ? styles["media-thumb-dragging"] : ""}`}
                                                key={`${shot.src.slice(-20)}-${index}`}
                                                data-preview-media={`shot:${index}`}
                                                onPointerDown={(event) => beginMediaDrag(event, "shot", index)}
                                            >
                                                <img src={shot.src} alt={shot.name || `Imagen ${index + 1}`} draggable={false} />
                                                <span className={styles["media-index"]}>{index + 1}</span>
                                                <button type="button" onClick={() => onRemoveScreenshot(index)} aria-label={`Quitar imagen ${index + 1}`}>✕</button>
                                            </div>
                                        ))}
                                        <button type="button" className={styles["media-add"]} onClick={onAddScreenshot}>
                                            +
                                        </button>
                                    </div>
                                    {screenshots.length === 0 && (
                                        <p className={styles["empty"]}>{t("creatorPreview.noLinkedImages")}</p>
                                    )}
                                </div>

                                <div className={styles["media-field"]}>
                                    <div className={styles["media-head"]}>
                                        <span>Videos</span>
                                    </div>
                                    <div className={styles["media-grid"]}>
                                        {videos.map((video, index) => {
                                            const thumb = videoThumbnail(video);
                                            return (
                                                <div
                                                    className={`${styles["media-thumb"]} ${draggedMedia?.kind === "video" && draggedMedia.index === index ? styles["media-thumb-dragging"] : ""}`}
                                                    key={`${video}-${index}`}
                                                    title={video}
                                                    data-preview-media={`video:${index}`}
                                                    onPointerDown={(event) => beginMediaDrag(event, "video", index)}
                                                >
                                                    {thumb
                                                        ? <img src={thumb} alt="" draggable={false} />
                                                        : <span className={styles["media-url"]}>{video}</span>}
                                                    <span className={styles["media-index"]}>{index + 1}</span>
                                                    <button type="button" onClick={() => onRemoveVideo(index)} aria-label={`Quitar video ${index + 1}`}>✕</button>
                                                </div>
                                            );
                                        })}
                                        <button type="button" className={styles["media-add"]} onClick={() => setVideoInputOpen(true)}>
                                            +
                                        </button>
                                    </div>
                                    {videoInputOpen && (
                                        <div className={styles["media-video-row"]}>
                                            <input
                                                type="url"
                                                value={videoDraft}
                                                onChange={(event) => setVideoDraft(event.target.value)}
                                                onKeyDown={(event) => { if (event.key === "Enter") addVideo(); }}
                                                placeholder="https://youtube.com/..."
                                            />
                                            <button type="button" className={styles["inline-action"]} onClick={addVideo}>Agregar</button>
                                            <button type="button" className={styles["inline-action"]} onClick={() => { setVideoInputOpen(false); setVideoDraft(""); }}>Cancelar</button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {activeTab === "Updates" && (
                            <div className={modViewStyles["info-panel"]}>
                                <h2 className={modViewStyles["section-title"]}>UPDATES</h2>
                                <p className={styles["empty"]}>v{form.version || "0.1.0"} · {form.changelog || "Sin notas de cambios."}</p>
                            </div>
                        )}

                        {activeTab === "Reviews" && (
                            <div className={modViewStyles["info-panel"]}>
                                <h2 className={modViewStyles["section-title"]}>REVIEWS</h2>
                                <p className={styles["empty"]}>{t("creatorPreview.noReviewsYet")}</p>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <button
                type="button"
                className={`${modViewStyles["sidebar-toggle"]} ${sidebarOpen ? modViewStyles["sidebar-toggle-open"] : ""}`}
                onClick={() => setSidebarOpen((previous) => !previous)}
                aria-label={sidebarOpen ? "Ocultar entidad" : "Mostrar entidad"}
            >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    {sidebarOpen ? <path d="M9 18l6-6-6-6" /> : <path d="M15 18l-6-6 6-6" />}
                </svg>
            </button>

            <aside className={`${modViewStyles["right-column"]} ${sidebarOpen ? modViewStyles["right-column-open"] : ""}`}>
                <img
                    className={modViewStyles["dev-logo"]}
                    src={entityAvatar}
                    alt={`${entityName} logo`}
                    onError={(event) => { event.currentTarget.src = defaultStudioLogo; }}
                />
                <p className={modViewStyles["dev-name"]}>{entityName}</p>
            </aside>
        </div>
    );
}

function DesktopPreview({ form, assets, coverDataUrl, countdown, onAssetClick, onShadowColorChange })
{
    const { t } = useLanguage();
    const [hoverActive, setHoverActive] = useState(false);
    const [closing, setClosing] = useState(false);
    const [infoCorner, setInfoCorner] = useState("top-right");
    const [barPosition, setBarPosition] = useState(null);
    const [dragging, setDragging] = useState(false);
    const [stageBox, setStageBox] = useState(null);
    const [barBox, setBarBox] = useState(null);
    const [infoBox, setInfoBox] = useState(null);
    const dwellRef = useRef(null);
    const closeRef = useRef(null);
    const audioRef = useRef(null);
    const fadeRef = useRef(null);
    const stageRef = useRef(null);
    const barRef = useRef(null);
    const infoRef = useRef(null);
    const dragRef = useRef(null);

    const hoverImage = assets.hoverImage || "";
    const hoverMusic = assets.hoverMusic || "";
    const shadowColor = normalizeShadowColor(assets.shadowColor);
    const iconSource = assets.icon || coverDataUrl || form.cover || "";
    const description = plainText(form.description);
    const previewVisible = hoverActive && !closing;
    const freeCorners = useMemo(
        () => availableInfoCorners(stageBox, barBox, infoBox),
        [stageBox, barBox, infoBox]
    );

    function cancelTimers()
    {
        if (dwellRef.current) {
            clearTimeout(dwellRef.current);
            dwellRef.current = null;
        }
        if (closeRef.current) {
            clearTimeout(closeRef.current);
            closeRef.current = null;
        }
        if (fadeRef.current) {
            cancelAnimationFrame(fadeRef.current);
            fadeRef.current = null;
        }
    }

    function stopAudio()
    {
        const audio = audioRef.current;
        if (!audio) {
            return;
        }
        cancelAnimationFrame(fadeRef.current || 0);
        fadeRef.current = null;
        const started = performance.now();
        audio.volume = 0.5;
        function fadeDown(now)
        {
            const remaining = Math.max(0, 1 - (now - started) / EXIT_MS);
            audio.volume = 0.5 * remaining;
            if (remaining > 0) {
                fadeRef.current = requestAnimationFrame(fadeDown);
            } else {
                fadeRef.current = null;
                audio.pause();
            }
        }
        fadeRef.current = requestAnimationFrame(fadeDown);
    }

    useEffect(() => {
        return () => {
            cancelTimers();
            audioRef.current?.pause();
        };
    }, []);

    useEffect(() => {
        const audio = audioRef.current;
        if (!audio || !previewVisible) {
            return;
        }
        if (!hoverMusic) {
            audio.removeAttribute("src");
            return;
        }
        if (fadeRef.current) {
            cancelAnimationFrame(fadeRef.current);
            fadeRef.current = null;
        }
        if (audio.getAttribute("src") !== hoverMusic) {
            audio.src = hoverMusic;
        }
        audio.loop = true;
        audio.volume = 0.5;
        const playback = audio.play();
        if (playback && typeof playback.catch === "function") {
            playback.catch(() => {});
        }
    }, [previewVisible, hoverMusic]);

    useEffect(() => {
        if (!previewVisible) {
            stopAudio();
        }
    }, [previewVisible]);

    useEffect(() => {
        function sameBox(previous, next)
        {
            if (!previous || !next) {
                return previous === next;
            }
            return Object.keys(next).every((key) => previous[key] === next[key]);
        }

        function measure()
        {
            const stage = stageRef.current;
            const bar = barRef.current;
            if (!stage || !bar) {
                return;
            }
            const stageRect = stage.getBoundingClientRect();
            const barRect = bar.getBoundingClientRect();
            const nextStage = { width: stageRect.width, height: stageRect.height };
            const nextBar = {
                left: barRect.left - stageRect.left,
                top: barRect.top - stageRect.top,
                width: barRect.width,
                height: barRect.height
            };
            setStageBox((previous) => sameBox(previous, nextStage) ? previous : nextStage);
            setBarBox((previous) => sameBox(previous, nextBar) ? previous : nextBar);

            if (infoRef.current) {
                const infoRect = infoRef.current.getBoundingClientRect();
                const nextInfo = { width: infoRect.width, height: infoRect.height };
                setInfoBox((previous) => sameBox(previous, nextInfo) ? previous : nextInfo);
            } else {
                setInfoBox((previous) => previous === null ? previous : null);
            }
        }

        measure();
        const frame = requestAnimationFrame(measure);
        window.addEventListener("resize", measure);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("resize", measure);
        };
    }, [barPosition, previewVisible, infoCorner]);

    useEffect(() => {
        if (previewVisible && freeCorners.length > 0 && !freeCorners.includes(infoCorner)) {
            setInfoCorner(freeCorners[0]);
        }
    }, [freeCorners, infoCorner, previewVisible]);

    function showPreview()
    {
        cancelTimers();
        setClosing(false);
        setHoverActive(true);
    }

    function hidePreview()
    {
        cancelTimers();
        setClosing(true);
        closeRef.current = setTimeout(() => {
            closeRef.current = null;
            setHoverActive(false);
            setClosing(false);
        }, EXIT_MS);
    }

    function handleHoverStart()
    {
        if (dwellRef.current || hoverActive) {
            return;
        }
        dwellRef.current = setTimeout(() => {
            dwellRef.current = null;
            showPreview();
        }, DWELL_MS);
    }

    function handleHoverEnd()
    {
        if (dwellRef.current) {
            clearTimeout(dwellRef.current);
            dwellRef.current = null;
        }
    }

    function cycleInfoCorner()
    {
        const candidates = freeCorners.length > 0 ? freeCorners : DESKTOP_INFO_CORNERS;
        const index = candidates.indexOf(infoCorner);
        setInfoCorner(candidates[(index + 1) % candidates.length]);
    }

    function clampBarPosition(left, top)
    {
        const stage = stageRef.current;
        const bar = barRef.current;
        if (!stage || !bar) {
            return { left, top };
        }
        const stageRect = stage.getBoundingClientRect();
        const barRect = bar.getBoundingClientRect();
        return {
            left: Math.min(Math.max(left, 0), Math.max(0, stageRect.width - barRect.width)),
            top: Math.min(Math.max(top, 0), Math.max(0, stageRect.height - barRect.height))
        };
    }

    function handleBarPointerDown(event)
    {
        // Los controles dentro de la barra (botones, campos, selector de color)
        // no inician el arrastre.
        if (event.button !== 0 || event.target.closest("button, input, select, textarea, a, [data-no-drag]")) {
            return;
        }
        const stage = stageRef.current;
        const bar = barRef.current;
        if (!stage || !bar) {
            return;
        }
        const stageRect = stage.getBoundingClientRect();
        const barRect = bar.getBoundingClientRect();
        setBarPosition({ left: barRect.left - stageRect.left, top: barRect.top - stageRect.top });
        dragRef.current = {
            pointerId: event.pointerId,
            offsetX: event.clientX - barRect.left,
            offsetY: event.clientY - barRect.top
        };
        bar.setPointerCapture(event.pointerId);
        setDragging(true);
        event.preventDefault();
    }

    function handleBarPointerMove(event)
    {
        const drag = dragRef.current;
        const stage = stageRef.current;
        if (!drag || drag.pointerId !== event.pointerId || !stage) {
            return;
        }
        const stageRect = stage.getBoundingClientRect();
        setBarPosition(clampBarPosition(
            event.clientX - drag.offsetX - stageRect.left,
            event.clientY - drag.offsetY - stageRect.top
        ));
    }

    function endBarDrag(event)
    {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) {
            return;
        }
        dragRef.current = null;
        setDragging(false);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    }

    return (
        <div ref={stageRef} className={`${styles["desktop"]} ${previewVisible ? styles["desktop-previewing"] : ""}`}>
            <audio ref={audioRef} preload="auto" loop />

            <header className={styles["desktop-header"]}>
                <h1>ESCRITORIO</h1>
                <p>Tus mods instalados. Haz clic para ejecutarlos.</p>
            </header>

            {previewVisible && (
                <>
                    <div className={`${styles["desktop-preview"]} ${closing ? styles["desktop-preview-closing"] : ""}`}>
                        {hoverImage && <img className={styles["desktop-preview-media"]} src={hoverImage} alt="" />}
                        <div className={styles["desktop-preview-shade"]} />
                        <div
                            className={styles["desktop-preview-accent"]}
                            style={{ background: desktopShadowGradient(shadowColor) }}
                        />
                        {hoverMusic && <span className={styles["desktop-audio-pill"]}>♪ hover music</span>}
                    </div>
                    <div
                        ref={infoRef}
                        className={`${styles["desktop-preview-info"]} ${styles[`desktop-info-${infoCorner}`]} ${closing ? styles["desktop-info-closing"] : ""}`}
                        style={{ background: "transparent", textShadow: DESKTOP_TEXT_SHADOW }}
                    >
                        <h2>{form.name || "Nombre del proyecto"}</h2>
                        <CountdownBadge countdown={countdown} className={`${styles["countdown-badge"]} ${styles["desktop-countdown"]}`} />
                        <p>{description || t("creatorPreview.noDescription")}</p>
                    </div>
                </>
            )}

            <div className={styles["desktop-grid"]}>
                <div className={styles["desktop-tile"]} onMouseEnter={handleHoverStart} onMouseLeave={handleHoverEnd}>
                    <button type="button" className={styles["desktop-icon"]} onClick={showPreview} title={`Ver preview de ${form.name || "este mod"}`}>
                        <span className={styles["desktop-icon-art"]}>
                            {iconSource ? (
                                <img src={iconSource} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} />
                            ) : (
                                <span className={styles["desktop-icon-fallback"]}>{(form.name || "?").slice(0, 1).toUpperCase()}</span>
                            )}
                            <span className={styles["desktop-icon-play"]}><DesktopPlayIcon /></span>
                        </span>
                        <span className={styles["desktop-icon-label"]}>{form.name || "Nombre del proyecto"}</span>
                        <span className={styles["desktop-icon-status"]}>{form.executablePath ? "Listo" : "Sin ejecutable"}</span>
                    </button>
                </div>
            </div>

            <div
                ref={barRef}
                className={`${styles["desktop-customize"]} ${dragging ? styles["desktop-customize-dragging"] : ""}`}
                style={barPosition ? {
                    left: `${barPosition.left}px`,
                    top: `${barPosition.top}px`,
                    right: "auto",
                    bottom: "auto"
                } : undefined}
                onPointerDown={handleBarPointerDown}
                onPointerMove={handleBarPointerMove}
                onPointerUp={endBarDrag}
                onPointerCancel={endBarDrag}
            >
                <span className={styles["customize-title"]}>Personalizar vista</span>
                <div className={styles["customize-actions"]}>
                    <button type="button" className={styles["edit-btn"]} onClick={() => onAssetClick("icon")}>Icono</button>
                    <button type="button" className={styles["edit-btn"]} onClick={() => onAssetClick("hoverImage")}>Hover image</button>
                    <button type="button" className={styles["edit-btn"]} onClick={() => onAssetClick("hoverMusic")}>Hover music</button>
                    <div className={styles["shadow-control"]}>
                        Sombra
                        <ColorPickerField
                            value={shadowColor}
                            onChange={onShadowColorChange}
                            title="Color del gradiente al pie de la imagen"
                        />
                    </div>
                    <button type="button" className={styles["edit-btn"]} onClick={hoverActive ? hidePreview : showPreview}>
                        {hoverActive ? "Ocultar preview" : "Mostrar preview"}
                    </button>
                    {previewVisible && (
                        <button
                            type="button"
                            className={styles["edit-btn"]}
                            onClick={cycleInfoCorner}
                            title={t("creatorPreview.changeCornerTitle")}
                        >
                            Texto: {DESKTOP_INFO_LABELS[infoCorner]}
                        </button>
                    )}
                </div>
                <p className={styles["customize-hint"]}>
                    {hoverImage ? t("creatorPreview.hoverAssigned") : t("creatorPreview.hoverMissing")}
                    {" "}{hoverMusic ? "Hover music asignada." : "Sin hover music."}
                </p>
            </div>
        </div>
    );
}

function LibraryPreview({ form, assets, coverDataUrl, countdown, entityName, onAssetClick })
{
    const { t } = useLanguage();
    const cardImage = assets.libraryImage || coverDataUrl || form.cover || generateModPlaceholderDataUrl({ name: form.name || t("creatorPreview.untitledProject") });
    const cardItem = {
        name: form.name || t("creatorPreview.untitledProject"),
        publisher: entityName,
        producer: entityName,
        cover: cardImage,
        rating: 0,
        version: form.version || "1.0.0"
    };

    return (
        <div className={styles["library"]}>
            <header className={styles["desktop-header"]}>
                <h1>VISTA DE TARJETA</h1>
                <p>{t("creatorPreview.cardPreviewHint")}</p>
            </header>

            <div className={styles["library-stage"]}>
                <div className={styles["card-wrap"]}>
                    <CountdownBadge countdown={countdown} className={`${styles["countdown-badge"]} ${styles["library-countdown"]}`} />
                    <LibraryCard item={cardItem} update={null} tokens={[]} onClick={() => {}} />
                    <button
                        type="button"
                        className={styles["card-edit"]}
                        onClick={() => onAssetClick("libraryImage")}
                    >
                        Cambiar imagen de la card
                    </button>
                </div>

                <div className={styles["library-fields"]}>
                    <span className={styles["customize-title"]}>{t("creatorPreview.cardData")}</span>
                    <div><span>{t("creatorPreview.name")}</span><strong>{cardItem.name}</strong></div>
                    <div><span>{t("creatorPreview.creator")}</span><strong>{entityName}</strong></div>
                    <div><span>{t("creatorPreview.version")}</span><strong>{form.version || "1.0.0"}</strong></div>
                    <div><span>Rating</span><strong>0</strong></div>
                    <p className={styles["customize-hint"]}>{t("creatorPreview.formDataHint")}</p>
                </div>
            </div>
        </div>
    );
}

function CreatorPreview({ form, assets, screenshots, videos, coverDataUrl, entityName, entityAvatar, onExit, onAssetClick, onShadowColorChange, onDescriptionChange, onAddScreenshot, onRemoveScreenshot, onAddVideo, onRemoveVideo, onReorderScreenshots, onReorderVideos })
{
    const { t } = useLanguage();
    const [tab, setTab] = useState("Store");
    const countdownVisible = form.releaseMode !== undefined && form.releaseMode !== "scheduled"
        ? false
        : form.countdownBadge;
    const previewReleaseIso = (() => {
        const { instant } = zonedTimeToInstant(form.releaseDate, form.releaseTimezone);
        return instant === null ? "" : new Date(instant).toISOString();
    })();
    const countdown = useCountdown(previewReleaseIso, countdownVisible);

    return (
        <div className={styles["overlay"]}>
            <div className={styles["bar"]}>
                <span className={styles["badge"]}>{t("creatorPreview.previewMode")}</span>
                <div className={styles["switch"]}>
                    {PREVIEW_TABS.map((entry) => (
                        <button
                            key={entry}
                            type="button"
                            className={`${styles["switch-btn"]} ${tab === entry ? styles["switch-active"] : ""}`}
                            onClick={() => setTab(entry)}
                        >
                            {entry === "Store" ? "Vista ModView" : entry === "Escritorio" ? "Vista escritorio" : "Vista de tarjeta"}
                        </button>
                    ))}
                </div>
                <button type="button" className={styles["exit-btn"]} onClick={onExit}>Volver al creador</button>
            </div>

            <div className={styles["stage"]}>
                {tab === "Store" && (
                    <StorePreview
                        form={form}
                        assets={assets}
                        screenshots={screenshots}
                        videos={videos}
                        countdown={countdown}
                        entityName={entityName}
                        entityAvatar={entityAvatar}
                        onAssetClick={onAssetClick}
                        onDescriptionChange={onDescriptionChange}
                        onAddScreenshot={onAddScreenshot}
                        onRemoveScreenshot={onRemoveScreenshot}
                        onAddVideo={onAddVideo}
                        onRemoveVideo={onRemoveVideo}
                        onReorderScreenshots={onReorderScreenshots}
                        onReorderVideos={onReorderVideos}
                    />
                )}
                {tab === "Escritorio" && (
                    <DesktopPreview
                        form={form}
                        assets={assets}
                        coverDataUrl={coverDataUrl}
                        countdown={countdown}
                        onAssetClick={onAssetClick}
                        onShadowColorChange={onShadowColorChange}
                    />
                )}
                {tab === "Vista de tarjeta" && (
                    <LibraryPreview form={form} assets={assets} coverDataUrl={coverDataUrl} countdown={countdown} entityName={entityName} onAssetClick={onAssetClick} />
                )}
            </div>
        </div>
    );
}

export default CreatorPreview;
