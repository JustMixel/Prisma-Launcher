import { useEffect, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import RatingStars from "./RatingStars.jsx";
import { ReviewAvatar, ReviewGauge } from "./ModView.jsx";
import {
    fetchDlcDetail,
    fetchDlcReviews,
    submitDlcReview,
    REVIEW_LIMITS
} from "../utils/catalogApi.js";
import { DLC_SORTS, sortDlcReviews } from "../utils/dlc.js";
import { getSession } from "../utils/session.js";
import { readStoredPicture } from "../utils/profilePicture.js";
import { formatPlaytime } from "../utils/playtime.js";
import { useDownloads } from "../context/DownloadsContext.jsx";
import { useNotifications } from "../context/NotificationsContext.jsx";
import { useCountdown } from "../utils/countdown.js";
import styles from "./DlcView.module.css";
import modStyles from "./ModView.module.css";

function videoEmbedSrc(video) {
    const raw = String(video?.url || "");
    const youtubeId = raw.match(/[?&]v=([^&]+)/)?.[1] || raw.split("/").pop() || "";
    const provider = String(video?.provider || "youtube").toLowerCase();
    return provider === "youtube" ? `https://www.youtube.com/embed/${youtubeId}` : raw;
}

function videoThumbnailSrc(video) {
    if (video?.thumb && video.thumb !== video.url) {
        return video.thumb;
    }
    if (video?.thumbnail) {
        return video.thumbnail;
    }
    const raw = String(video?.url || "");
    const youtubeId = raw.match(/[?&]v=([^&]+)/)?.[1] || raw.split("/").pop() || "";
    return youtubeId ? `https://img.youtube.com/vi/${youtubeId}/hqdefault.jpg` : "";
}

const SORT_LABELS = {
    recent: "dlc.sortRecent",
    highest: "dlc.sortHighest",
    lowest: "dlc.sortLowest"
};

const TAB_TITLES = {
    Info: "dlc.tabInfo",
    Media: "dlc.tabMedia",
    Reviews: "dlc.tabReviews"
};

function DlcView({ dlc: summaryDlc, modName = "", onBack, preview = false }) {

    const { t, language } = useLanguage();    const { startDownload, getDownload, isInLibrary, pauseDownload, resumeDownload, cancelDownload, uninstallInstalledMod } = useDownloads();
    const { notify } = useNotifications();
    const [detail, setDetail] = useState(summaryDlc);
    const [status, setStatus] = useState(preview ? "ready" : "loading");
    const [activeTab, setActiveTab] = useState("Info");
    const [reviews, setReviews] = useState({ summary: { average: 0, count: 0 }, items: [] });
    const [reviewStatus, setReviewStatus] = useState(preview ? "ready" : "idle");
    const [sort, setSort] = useState("recent");
    const [rating, setRating] = useState(0);
    const [text, setText] = useState("");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [confirmingUninstall, setConfirmingUninstall] = useState(false);
    const [uninstalling, setUninstalling] = useState(false);
    const [lightbox, setLightbox] = useState(null);
    const [attempt, setAttempt] = useState(0);

    const session = getSession();
    const sessionKey = session ? String(session.id ?? session.username ?? "") : "";
    const authorName = session ? (session.displayName || session.username || "") : "";
    const authorAvatar = readStoredPicture() || session?.avatar || "";
    const ownReview = sessionKey
        ? reviews.items.find((review) => review.userId === sessionKey) || null
        : null;
    const orderedReviews = sortDlcReviews(reviews.items, sort);

    useEffect(() => {
        if (preview) {
            return undefined;
        }
        let cancelled = false;
        setStatus("loading");
        (async () => {
            try {
                const data = await fetchDlcDetail(summaryDlc.id);
                if (!cancelled) {
                    setDetail(data.item);
                    setStatus("ready");
                }
            } catch {
                if (!cancelled) {
                    setDetail(summaryDlc);
                    setStatus("ready");
                }
            }
        })();
        return () => { cancelled = true; };
    }, [summaryDlc.id, summaryDlc]);

    useEffect(() => {
        if (preview) {
            return undefined;
        }
        let cancelled = false;
        setReviewStatus("loading");
        (async () => {
            try {
                const data = await fetchDlcReviews(summaryDlc.id);
                if (!cancelled) {
                    setReviews(data);
                    setReviewStatus("ready");
                }
            } catch (loadError) {
                if (!cancelled) {
                    setError(String(loadError?.message || loadError));
                    setReviewStatus("error");
                }
            }
        })();
        return () => { cancelled = true; };
    }, [summaryDlc.id, attempt]);

    async function handleSubmit(event) {
        event.preventDefault();
        if (!session) {
            setError(t("dlc.signInToReview"));
            return;
        }
        if (rating < REVIEW_LIMITS.minRating) {
            setError(t("dlc.pickRating"));
            return;
        }
        const trimmed = text.trim();
        if ([...trimmed].length < REVIEW_LIMITS.minText) {
            setError(t("dlc.reviewTooShort", { min: REVIEW_LIMITS.minText }));
            return;
        }

        setSubmitting(true);
        setError("");
        setNotice("");
        try {
            const wasEditing = Boolean(ownReview);
            await submitDlcReview(summaryDlc.id, {
                userId: sessionKey,
                author: authorName,
                avatar: authorAvatar,
                rating,
                text: trimmed,
                playtimeSeconds: 0
            });
            const data = await fetchDlcReviews(summaryDlc.id);
            setReviews(data);
            setReviewStatus("ready");
            setNotice(wasEditing ? t("dlc.reviewUpdated") : t("dlc.reviewPublished"));
        } catch (submitError) {
            setError(String(submitError?.message || submitError));
        } finally {
            setSubmitting(false);
        }
    }

    const dlc = detail || summaryDlc;
    const images = (dlc.items || []).filter((item) => item.kind !== "video");
    const videos = (dlc.items || []).filter((item) => item.kind === "video");
    const summary = reviews.summary.count > 0
        ? reviews.summary
        : { average: dlc.ratingAverage || 0, count: dlc.ratingCount || 0 };

    const dlcDownloadId = `dlc-${dlc.id}`;
    const countdown = useCountdown(dlc.releaseAt, dlc.showDates);
    const dlcDownload = getDownload(dlcDownloadId);
    const dlcInLibrary = isInLibrary(dlcDownloadId);

    function startDlcDownload() {
        if (!dlc.downloadPath) {
            return;
        }
        startDownload({
            ID: dlcDownloadId,
            m_name: dlc.title,
            m_desc: dlc.description || "",
            m_cover: dlc.cover || null,
            m_link: dlc.downloadPath,
            m_checksum: dlc.downloadChecksum || null,
            m_file_size: dlc.downloadFileSize || null,
            m_dlcId: dlc.id,
            m_modId: dlc.modId || null,
            m_version: "1.0.0",
            m_tags: []
        }, "dlc");
    }

    async function handleUninstallDlc() {
        if (uninstalling) {
            return;
        }
        setUninstalling(true);
        setError("");
        try {
            await uninstallInstalledMod(dlcDownloadId);
            notify({
                type: "success",
                category: "dlcs",
                title: "DLC desinstalado",
                description: dlc.title
            });
            setNotice("DLC desinstalado.");
        } catch (uninstallError) {
            const message = String(uninstallError?.message || uninstallError);
            setError(message.includes("download_in_progress")
                ? t("modconfig.downloadInProgress")
                : message);
        } finally {
            setUninstalling(false);
            setConfirmingUninstall(false);
        }
    }

    const hasMedia = images.length > 0 || videos.length > 0;
    const tabs = hasMedia ? ["Info", "Media", "Reviews"] : ["Info", "Reviews"];
    const currentTab = tabs.includes(activeTab) ? activeTab : tabs[0];

    return (
        <div className={modStyles["modview"]}>
            <button className={modStyles["back-btn"]} onClick={onBack} aria-label="Volver a DLCs">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M19 12H5" />
                    <path d="M12 19l-7-7 7-7" />
                </svg>
            </button>

            <div className={modStyles["left-column"]}>
                <div className={styles["dlcCoverBlock"]}>
                    {dlc.cover
                        ? <img className={styles["dlcCoverImg"]} src={dlc.cover} alt={dlc.title} />
                        : <span className={styles["dlcCoverPlaceholder"]}>{dlc.title}</span>}
                    {countdown && <span className={modStyles["release-badge"]}>{t("dlc.releaseIn", { when: countdown })}</span>}
                </div>

                <div className={modStyles["title-band"]}>
                    <div className={modStyles["title-row"]}>
                        <h1 className={modStyles["mod-title"]}>{dlc.title}</h1>
                    </div>
                    {modName && <p className={modStyles["mod-year"]}>{modName}</p>}
                </div>

            <div className={modStyles["info-area"]}>
                <div className={modStyles["tabs"]} role="tablist" aria-label={t("dlc.tabsLabel")}>
                    {tabs.map((tab) => (
                        <button
                            key={tab}
                            type="button"
                            role="tab"
                            aria-selected={currentTab === tab}
                            className={`${modStyles["tab"]} ${currentTab === tab ? modStyles["tab-active"] : ""}`}
                            onClick={() => setActiveTab(tab)}
                        >
                            {t(TAB_TITLES[tab])}
                        </button>
                    ))}
                </div>

                <div className={modStyles["tab-content"]}>
                    {currentTab === "Info" && (
                        <div className={modStyles["info-panel"]}>
                            <h2 className={modStyles["section-title"]}>{t("dlc.infoTitle")}</h2>
                            {status === "loading" && <p className={styles["empty"]}>{t("dlc.loadingDlc")}</p>}
                            <p className={modStyles["description"]}>
                                {dlc.description || t("dlc.noDescription")}
                            </p>
                            <dl className={modStyles["stats"]}>
                                {dlc.releaseAt && (
                                    <div>
                                        <dt>{t("dlc.publishedOn")}</dt>
                                        <dd>{new Date(dlc.releaseAt).toLocaleDateString(language)}</dd>
                                    </div>
                                )}
                                <div>
                                    <dt>{t("dlc.rating")}</dt>
                                    <dd>
                                        {summary.count > 0
                                            ? t("dlc.reviewsCount", { average: summary.average, count: summary.count })
                                            : t("dlc.noReviewsYet")}
                                    </dd>
                                </div>
                            </dl>
                            <div className={modStyles["info-btn"]}>
                                {preview ? (
                                    <button className={modStyles["download-btn"]} disabled title={t("dlc.previewTitle")} aria-label={t("dlc.previewAria")}>
                                        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                            <path d="M7 10l5 5 5-5" />
                                            <path d="M12 15V3" />
                                        </svg>
                                        <span>Descargar</span>
                                    </button>
                                ) : !dlcDownload && !dlcInLibrary && !dlc.downloadPath ? (
                                    <button className={modStyles["download-btn"]} disabled title={t("dlc.noFileTitle")} aria-label={t("dlc.noFileAria")}>
                                        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                            <path d="M7 10l5 5 5-5" />
                                            <path d="M12 15V3" />
                                        </svg>
                                        <span>{t("dlc.noFile")}</span>
                                    </button>
                                ) : !dlcDownload && !dlcInLibrary ? (
                                    <button className={modStyles["download-btn"]} onClick={startDlcDownload} aria-label="Descargar DLC">
                                        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                            <path d="M7 10l5 5 5-5" />
                                            <path d="M12 15V3" />
                                        </svg>
                                        <span>Descargar</span>
                                    </button>
                                ) : dlcInLibrary && !dlcDownload ? (
                                    <>
                                        <button className={modStyles["download-btn-installed"]} disabled>
                                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                <polyline points="20 6 9 17 4 12" />
                                            </svg>
                                            <span>{t("dlc.inLibrary")}</span>
                                        </button>
                                        {!confirmingUninstall ? (
                                            <button
                                                className={styles["uninstall-btn"]}
                                                type="button"
                                                onClick={() => setConfirmingUninstall(true)}
                                            >
                                                Desinstalar
                                            </button>
                                        ) : (
                                            <>
                                                <button
                                                    className={`${styles["uninstall-btn"]} ${styles["uninstall-btn-confirm"]}`}
                                                    type="button"
                                                    onClick={handleUninstallDlc}
                                                    disabled={uninstalling}
                                                >
                                                    {uninstalling ? t("modconfig.uninstalling") : t("modconfig.uninstallConfirm")}
                                                </button>
                                                <button
                                                    className={styles["uninstall-btn-ghost"]}
                                                    type="button"
                                                    onClick={() => setConfirmingUninstall(false)}
                                                    disabled={uninstalling}
                                                >
                                                    Cancelar
                                                </button>
                                            </>
                                        )}
                                    </>
                                ) : (
                                    <div className={modStyles["download-controls"]}>
                                        <button
                                            className={modStyles["download-btn-active"]}
                                            onClick={dlcDownload.status === "downloading" ? () => pauseDownload(dlcDownloadId) : () => resumeDownload(dlcDownloadId)}
                                        >
                                            <span>
                                                {dlcDownload.status === "downloading"
                                                    ? `Descargando... ${Math.round(dlcDownload.progress)}%`
                                                    : `Reanudar... ${Math.round(dlcDownload.progress)}%`}
                                            </span>
                                        </button>
                                        <button
                                            className={modStyles["download-cancel-btn"]}
                                            onClick={() => cancelDownload(dlcDownloadId)}
                                            title={t("dlcView.cancelDownload")}
                                        >
                                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                <line x1="6" y1="6" x2="18" y2="18" />
                                                <line x1="18" y1="6" x2="6" y2="18" />
                                            </svg>
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {currentTab === "Media" && (
                        <div className={modStyles["info-panel"]}>
                            <h2 className={modStyles["section-title"]}>MEDIA</h2>
                            {images.length > 0 && (
                                <section className={modStyles["media-section"]}>
                                    <h3 className={modStyles["media-subtitle"]}>{t("dlc.galleryTitle")}</h3>
                                    <div className={modStyles["media-gallery"]}>
                                        {images.map((item) => (
                                            <button
                                                key={item.id}
                                                type="button"
                                                className={modStyles["media-thumb"]}
                                                onClick={() => setLightbox(item)}
                                                aria-label={t("dlc.viewImage", { name: item.caption || item.title || t("dlc.imageFallback") })}
                                            >
                                                <img src={item.url} alt={item.caption || item.title || ""} loading="lazy" />
                                            </button>
                                        ))}
                                    </div>
                                </section>
                            )}
                            {videos.length > 0 && (
                                <section className={modStyles["media-section"]}>
                                    <h3 className={modStyles["media-subtitle"]}>VIDEOS</h3>
                                    <div className={modStyles["media-gallery"]}>
                                        {videos.map((item) => (
                                            <button
                                                key={item.id}
                                                type="button"
                                                className={modStyles["media-thumb"]}
                                                onClick={() => setLightbox(item)}
                                                aria-label={`Ver video ${item.title || ""}`}
                                            >
                                                <img src={videoThumbnailSrc(item)} alt={item.title || ""} loading="lazy" />
                                                <span className={styles["dlcVideoTitle"]}>{item.title || "Video"}</span>
                                            </button>
                                        ))}
                                    </div>
                                </section>
                            )}
                        </div>
                    )}

                    {currentTab === "Reviews" && (
                        <div className={modStyles["reviews-panel"]}>
                            <div className={modStyles["reviews-head"]}>
                                <h2 className={modStyles["section-title"]}>Puntaje</h2>
                                {!preview && (
                                    <label className={styles["sortLabel"]}>
                                        Ordenar
                                        <select
                                            className={styles["sortSelect"]}
                                            value={sort}
                                            onChange={(event) => setSort(event.target.value)}
                                        >
                                            {DLC_SORTS.map((value) => (
                                                <option key={value} value={value}>{t(SORT_LABELS[value])}</option>
                                            ))}
                                        </select>
                                    </label>
                                )}
                                {reviewStatus === "ready" && (
                                    <ReviewGauge
                                        average={summary.average * 2}
                                        count={summary.count}
                                    />
                                )}
                            </div>

                            {reviewStatus === "loading" && (
                                <p className={modStyles["empty-text"]}>{t("dlc.loadingReviews")}</p>
                            )}

                            {reviewStatus === "error" && (
                                <div className={modStyles["detail-error"]} role="alert">
                                    <span>{error || t("dlc.reviewsLoadError")}</span>
                                    <button
                                        type="button"
                                        className={modStyles["detail-retry"]}
                                        onClick={() => setAttempt((attempt) => attempt + 1)}
                                    >
                                        Reintentar
                                    </button>
                                </div>
                            )}

                            {reviewStatus !== "loading" && !preview && (
                                <form className={modStyles["review-form"]} onSubmit={handleSubmit}>
                                    <h3 className={modStyles["review-form-title"]}>{t("dlc.yourReview")}</h3>
                                    {session ? (
                                        <>
                                            <div className={modStyles["review-form-rating"]}>
                                                <span>{t("dlc.ratingLabel")}</span>
                                                <RatingStars
                                                    rating={rating}
                                                    onRate={setRating}
                                                    interactive={true}
                                                />
                                            </div>
                                            <textarea
                                                className={modStyles["review-textarea"]}
                                                value={text}
                                                onChange={(event) => setText(event.target.value)}
                                                maxLength={REVIEW_LIMITS.maxText}
                                                rows={5}
                                                placeholder={t("dlc.reviewPlaceholder")}
                                            />
                                            <div className={modStyles["review-form-foot"]}>
                                                <span className={modStyles["review-hint"]}>
                                                    {[...text].length}/{REVIEW_LIMITS.maxText}
                                                    {ownReview?.playtimeSeconds > 0
                                                        ? t("dlc.reviewPlaytime", { time: formatPlaytime(ownReview.playtimeSeconds) })
                                                        : t("dlc.reviewNoPlaytime")}
                                                </span>
                                                <button
                                                    type="submit"
                                                    className={modStyles["review-submit"]}
                                                    disabled={submitting}
                                                >
                                                    {submitting
                                                        ? "Guardando…"
                                                        : ownReview
                                                            ? t("dlc.updateReview")
                                                            : t("dlc.publishReview")}
                                                </button>
                                            </div>
                                            {error && reviewStatus !== "error" && <p className={modStyles["review-feedback-error"]} role="alert">{error}</p>}
                                            {notice && <p className={modStyles["review-feedback-ok"]}>{notice}</p>}
                                        </>
                                    ) : (
                                        <p className={modStyles["empty-text"]}>
                                            {t("dlc.signInToReview")}
                                        </p>
                                    )}
                                </form>
                            )}

                            {reviewStatus === "ready" && orderedReviews.length === 0 && (
                                <p className={modStyles["empty-text"]}>{t("dlc.noReviewsWritten")}</p>
                            )}

                            {reviewStatus === "ready" && orderedReviews.length > 0 && (
                                <div className={modStyles["review-list"]}>
                                    {orderedReviews.map((review) => (
                                        <article key={review.id} className={modStyles["review-card"]}>
                                            <header className={modStyles["review-card-head"]}>
                                                <div className={modStyles["review-author"]}>
                                                    <ReviewAvatar
                                                        review={review}
                                                        fallback={review.userId === sessionKey ? authorAvatar : ""}
                                                    />
                                                    <div className={modStyles["review-author-copy"]}>
                                                        <strong>{review.author}</strong>
                                                        <span>{formatPlaytime(review.playtimeSeconds)} jugadas</span>
                                                    </div>
                                                </div>
                                            </header>
                                            <RatingStars rating={review.rating} />
                                            <p className={modStyles["review-card-text"]}>{review.text}</p>
                                            <footer className={modStyles["review-card-foot"]}>
                                                <span>
                                                    {review.createdAt
                                                        ? new Date(review.createdAt).toLocaleDateString()
                                                        : t("dlc.noDate")}
                                                </span>
                                                {sessionKey && review.userId === sessionKey && (
                                                    <span className={modStyles["review-own"]}>{t("dlc.yourReview")}</span>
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
                <div className={styles["lightbox"]} role="dialog" aria-modal="true" onClick={() => setLightbox(null)}>
                    <button type="button" className={styles["lightboxClose"]} aria-label="Cerrar">✕</button>
                    {lightbox.kind === "video" ? (
                        <iframe
                            className={styles["lightboxFrame"]}
                            src={videoEmbedSrc(lightbox)}
                            title={lightbox.title || t("dlc.videoTitle")}
                            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                            allowFullScreen
                            onClick={(event) => event.stopPropagation()}
                        />
                    ) : (
                        <img
                            className={styles["lightboxImage"]}
                            src={lightbox.url}
                            alt={lightbox.caption || lightbox.title || ""}
                            onClick={(event) => event.stopPropagation()}
                        />
                    )}
                </div>
            )}
        </div>
    );
}

export default DlcView;
