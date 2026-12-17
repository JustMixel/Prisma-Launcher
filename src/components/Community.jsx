import { useEffect, useMemo, useRef, useState } from "react";
import {
    fetchFeaturedPosts,
    fetchSocialNotifications,
    fetchSocialPost,
    fetchSocialPosts,
    fetchSocialRecommendations,
    mapApiError,
    markSocialNotificationsRead,
    setFollowState
} from "../utils/creatorApi.js";
import { canFollowUser } from "../utils/profile.js";
import { formatSocialDate } from "../utils/socialRender.js";
import PostCard from "./PostCard.jsx";
import PostEditor from "./PostEditor.jsx";
import DialogDragBar from "./DialogDragBar.jsx";
import ResizeHandles from "./ResizeHandles.jsx";
import useFloatingWindow from "../hooks/useFloatingWindow.js";
import styles from "./Community.module.css";

const FEED_VIEWS = [
    { id: "for-you", label: "Para ti", hint: "Publicaciones ordenadas por tus seguimientos, interacciones y actividad reciente." },
    { id: "following", label: "Amigos", hint: "Publicaciones de creadores que seguís, ordenadas para vos." },
    { id: "discussed", label: "Conversaciones", hint: "Publicaciones con comentarios recientes y conversación activa." },
    { id: "recent", label: "Recientes", hint: "Todas las publicaciones visibles, de más nueva a más vieja." },
    { id: "popular", label: "Populares", hint: "Me gusta y comentarios reales; empates por fecha." }
];

const DATE_FILTERS = [
    { value: "all", label: "Cualquier fecha" },
    { value: "24h", label: "Últimas 24 horas" },
    { value: "7d", label: "Últimos 7 días" }
];

const PAGE_SIZE = 8;

function initialsFor(user) {
    const name = String(user?.displayName || user?.alias || user?.username || "?").trim();
    return name.split(/\s+/).slice(0, 2)
        .map((part) => part[0]?.toLocaleUpperCase("es") || "").join("") || "?";
}

function Avatar({ user }) {
    return (
        <span className={styles.avatar}>
            {user?.avatar
                ? <img src={user.avatar} alt="" loading="lazy" />
                : initialsFor(user)}
        </span>
    );
}

function viewConfig(view) {
    if (view === "following") {
        return { scope: "following", sort: "for-you" };
    }
    if (view === "discussed") {
        return { scope: "all", sort: "discussed" };
    }
    if (view === "popular") {
        return { scope: "all", sort: "popular" };
    }
    if (view === "for-you") {
        return { scope: "all", sort: "for-you" };
    }
    return { scope: "all", sort: "recent" };
}

function feedParams(view, search, tag, page, creator) {
    const config = viewConfig(view);
    const params = {
        ...(creator ? { creator } : {}),
        scope: config.scope,
        sort: config.sort,
        page,
        pageSize: PAGE_SIZE
    };
    if (search) {
        params.q = search;
    }
    if (tag) {
        params.tag = tag;
    }
    return params;
}

function withinDate(value, filter) {
    if (filter === "all") {
        return true;
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return false;
    }
    const limit = Date.now() - (filter === "24h" ? 86_400_000 : 604_800_000);
    return date.getTime() >= limit;
}

function Community({ session, onOpenProfile }) {
    const creator = session?.username || "";
    const [composerOpen, setComposerOpen] = useState(false);
    const [view, setView] = useState("for-you");
    const [searchDraft, setSearchDraft] = useState("");
    const [search, setSearch] = useState("");
    const [tag, setTag] = useState("");
    const [dateFilter, setDateFilter] = useState("all");
    const [imageOnly, setImageOnly] = useState(false);
    const [posts, setPosts] = useState([]);
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [reloadKey, setReloadKey] = useState(0);

    const [notifications, setNotifications] = useState([]);
    const [unread, setUnread] = useState(0);
    const [recommendations, setRecommendations] = useState([]);
    const [featured, setFeatured] = useState([]);
    const [sideLoading, setSideLoading] = useState(true);
    const [sideError, setSideError] = useState("");
    const [sideReload, setSideReload] = useState(0);
    const [busyUsers, setBusyUsers] = useState(new Set());
    const [detailPost, setDetailPost] = useState(null);
    const detailCloseRef = useRef(null);
    const detailWindow = useFloatingWindow({ initialWidth: 760, initialHeight: 720, minWidth: 420, minHeight: 320 });

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setSearch(searchDraft.trim());
            setPage(1);
        }, 300);
        return () => window.clearTimeout(timer);
    }, [searchDraft]);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError("");

        (async () => {
            try {
                const params = feedParams(view, search, tag, 1, creator);
                const feed = await fetchSocialPosts(params);
                if (cancelled) {
                    return;
                }
                setPosts(Array.isArray(feed?.items) ? feed.items : []);
                setHasMore(Boolean(feed?.hasMore));
                setPage(1);
            } catch (loadError) {
                if (!cancelled) {
                    setError(mapApiError(loadError));
                    setPosts([]);
                    setHasMore(false);
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        })();

        return () => { cancelled = true; };
    }, [view, search, tag, creator, reloadKey]);

    useEffect(() => {
        let cancelled = false;
        setSideLoading(true);
        setSideError("");
        if (!creator) {
            setNotifications([]);
            setRecommendations([]);
            setFeatured([]);
            setUnread(0);
            setSideLoading(false);
            return undefined;
        }

        (async () => {
            const [notificationResult, recommendationResult, featuredResult] = await Promise.allSettled([
                fetchSocialNotifications({ creator, pageSize: 5 }),
                fetchSocialRecommendations({ creator, pageSize: 5 }),
                fetchFeaturedPosts({ creator, pageSize: 3 })
            ]);
            if (cancelled) {
                return;
            }
            if (notificationResult.status === "fulfilled") {
                setNotifications(Array.isArray(notificationResult.value?.items) ? notificationResult.value.items : []);
                setUnread(Number(notificationResult.value?.unread) || 0);
            } else {
                setSideError(mapApiError(notificationResult.reason));
            }
            setRecommendations(recommendationResult.status === "fulfilled"
                ? Array.isArray(recommendationResult.value?.items) ? recommendationResult.value.items : []
                : []);
            setFeatured(featuredResult.status === "fulfilled"
                ? Array.isArray(featuredResult.value?.items) ? featuredResult.value.items : []
                : []);
            setSideLoading(false);
        })();

        return () => { cancelled = true; };
    }, [creator, sideReload]);

    useEffect(() => {
        if (!detailPost) {
            return undefined;
        }
        const frame = window.requestAnimationFrame(() => detailCloseRef.current?.focus());
        const handleKey = (event) => {
            if (event.key === "Escape") {
                setDetailPost(null);
            }
        };
        window.addEventListener("keydown", handleKey);
        return () => {
            window.cancelAnimationFrame(frame);
            window.removeEventListener("keydown", handleKey);
        };
    }, [detailPost]);

    const visiblePosts = useMemo(() => posts.filter((post) => {
        if (!withinDate(post.createdAt, dateFilter)) {
            return false;
        }
        if (imageOnly && !(Array.isArray(post.attachments) && post.attachments.length > 0)) {
            return false;
        }
        return true;
    }), [posts, dateFilter, imageOnly]);

    const popularTags = useMemo(() => {
        const counts = new Map();
        for (const post of posts) {
            for (const item of post.tags || []) {
                counts.set(item, (counts.get(item) || 0) + 1);
            }
        }
        return [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "es"))
            .slice(0, 6)
            .map(([label]) => label);
    }, [posts]);

    const activeHint = FEED_VIEWS.find((entry) => entry.id === view)?.hint || "";

    function changeView(next) {
        setView(next);
        setPage(1);
        setNotice("");
    }

    async function loadMore() {
        if (loadingMore || !hasMore) {
            return;
        }
        setLoadingMore(true);
        try {
            const result = await fetchSocialPosts(feedParams(view, search, tag, page + 1, creator));
            const items = Array.isArray(result?.items) ? result.items : [];
            setPosts((current) => {
                const ids = new Set(current.map((entry) => entry.id));
                return [...current, ...items.filter((entry) => !ids.has(entry.id))];
            });
            setPage((current) => current + 1);
            setHasMore(Boolean(result?.hasMore));
        } catch (loadError) {
            setError(mapApiError(loadError));
        } finally {
            setLoadingMore(false);
        }
    }

    async function openPost(postId) {
        if (!postId) {
            return;
        }
        try {
            const result = await fetchSocialPost(postId, creator ? { creator } : {});
            setDetailPost(result?.post || null);
        } catch (openError) {
            setError(mapApiError(openError));
        }
    }

    async function markRead() {
        if (!creator) {
            return;
        }
        try {
            const result = await markSocialNotificationsRead({ creator });
            setUnread(Number(result?.unread) || 0);
            setNotifications((current) => current.map((entry) => ({ ...entry, read: true })));
        } catch (readError) {
            setSideError(mapApiError(readError));
        }
    }

    async function toggleFollow(user) {
        if (!creator || busyUsers.has(user.id)) {
            return;
        }
        setBusyUsers((current) => new Set([...current, user.id]));
        try {
            await setFollowState(user.id, creator, !user.followingByViewer);
            setSideReload((value) => value + 1);
            setReloadKey((value) => value + 1);
        } catch (followError) {
            setSideError(mapApiError(followError));
        } finally {
            setBusyUsers((current) => {
                const next = new Set(current);
                next.delete(user.id);
                return next;
            });
        }
    }

    function reloadAll() {
        setReloadKey((value) => value + 1);
    }

    function openComposer() {
        setDetailPost(null);
        setNotice("");
        setError("");
        setComposerOpen(true);
    }

    function closeComposer() {
        setComposerOpen(false);
        setNotice("");
        setError("");
    }

    function handlePublished() {
        closeComposer();
        setNotice("Publicación publicada.");
        reloadAll();
    }

    return (
        <div className={styles.community}>
            <header className={styles.pageHeader}>
                <div>
                    <h1>Comunidad</h1>
                    <p>Novedades, avances y conversaciones de Prisma Creator Network.</p>
                </div>
                {creator && (
                    <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={composerOpen ? closeComposer : openComposer}
                    >
                        {composerOpen ? "Volver a la comunidad" : "Nueva Publicación"}
                    </button>
                )}
            </header>

            {composerOpen ? (
                <section className={styles.composerHost} aria-label="Nueva publicación">
                    {notice && <p className={styles.notice}>{notice}</p>}
                    {error && <p className={styles.errorState} role="alert">{error}</p>}
                    <PostEditor
                        creator={creator}
                        onPublished={handlePublished}
                        onError={(message) => setError(message)}
                        onCancel={closeComposer}
                    />
                </section>
            ) : (
                <div className={styles.layout}>
                    <div className={styles.mainColumn}>
                    <section className={styles.feedFilters} aria-label="Filtros del feed">
                        <div className={styles.viewSwitch}>
                            {FEED_VIEWS.map((entry) => (
                                <button
                                    key={entry.id}
                                    type="button"
                                    className={`${styles.filterButton} ${view === entry.id ? styles.filterActive : ""}`}
                                    aria-pressed={view === entry.id}
                                    onClick={() => changeView(entry.id)}
                                >
                                    {entry.label}
                                </button>
                            ))}
                        </div>
                        <p className={styles.sectionHint}>{activeHint}</p>
                        <div className={styles.searchRow}>
                            <input
                                className={styles.input}
                                type="search"
                                value={searchDraft}
                                placeholder="Buscar por texto, autor o @usuario"
                                aria-label="Buscar publicaciones"
                                onChange={(event) => setSearchDraft(event.target.value)}
                            />
                            <input
                                className={styles.input}
                                value={tag}
                                placeholder="#etiqueta"
                                aria-label="Filtrar por etiqueta"
                                onChange={(event) => { setTag(event.target.value.replace(/^#+/, "")); setPage(1); }}
                            />
                            <select
                                className={styles.select}
                                value={dateFilter}
                                aria-label="Filtrar por fecha"
                                onChange={(event) => setDateFilter(event.target.value)}
                            >
                                {DATE_FILTERS.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
                            </select>
                            <label className={styles.checkFilter}>
                                <input
                                    type="checkbox"
                                    checked={imageOnly}
                                    onChange={(event) => setImageOnly(event.target.checked)}
                                />
                                Con imágenes
                            </label>
                        </div>
                    </section>

                    {notice && <p className={styles.notice}>{notice}</p>}
                    {error && <p className={styles.errorState} role="alert">{error}</p>}

                    <section className={styles.feed} aria-label="Publicaciones de la comunidad">
                        {loading
                            ? (
                                <div className={styles.skeletonList} aria-busy="true">
                                    {[0, 1, 2].map((entry) => (
                                        <div key={entry} className={`${styles.skeleton} ${styles.skeletonCard}`} />
                                    ))}
                                </div>
                            )
                            : visiblePosts.length === 0
                                ? (
                                    <div className={styles.emptyState}>
                                        <p>No hay publicaciones con estos filtros.</p>
                                        <button type="button" className={styles.secondaryButton} onClick={() => {
                                            setSearchDraft("");
                                            setTag("");
                                            setDateFilter("all");
                                            setImageOnly(false);
                                            changeView("for-you");
                                        }}>
                                            Limpiar filtros
                                        </button>
                                    </div>
                                )
                                : (
                                    <>
                                        {visiblePosts.map((post) => (
                                            <PostCard
                                                key={post.id}
                                                post={post}
                                                session={session}
                                                onProfile={(userId) => onOpenProfile?.(userId)}
                                                onOpenPost={(entry) => setDetailPost(entry)}
                                                onChanged={reloadAll}
                                            />
                                        ))}
                                        {hasMore && (
                                            <button type="button" className={styles.secondaryButton} disabled={loadingMore} onClick={loadMore}>
                                                {loadingMore ? "Cargando…" : "Mostrar más publicaciones"}
                                            </button>
                                        )}
                                    </>
                                )}
                    </section>
                </div>

                <aside className={styles.sideColumn} aria-label="Descubrir la comunidad">
                    {sideError && <p className={styles.errorState} role="alert">{sideError}</p>}

                    <section className={styles.sideCard}>
                        <div className={styles.sideHead}>
                            <h2>Notificaciones</h2>
                            {unread > 0 && <span className={styles.badge}>{unread}</span>}
                        </div>
                        {sideLoading
                            ? <p className={styles.sectionHint}>Cargando…</p>
                            : notifications.length === 0
                                ? <p className={styles.sectionHint}>No hay notificaciones nuevas.</p>
                                : (
                                    <>
                                        <ul className={styles.notificationList}>
                                            {notifications.map((entry) => (
                                                <li key={entry.id} className={entry.read ? "" : styles.unreadEntry}>
                                                    <Avatar user={entry.actor} />
                                                    <div>
                                                        <strong>{entry.actorName}</strong>
                                                        <p>{entry.message}</p>
                                                        <time dateTime={entry.createdAt}>{formatSocialDate(entry.createdAt)}</time>
                                                    </div>
                                                    {entry.href?.startsWith("/pcn/post/") && (
                                                        <button
                                                            type="button"
                                                            className={styles.textButton}
                                                            onClick={() => openPost(entry.href.split("/").pop())}
                                                        >
                                                            Ver
                                                        </button>
                                                    )}
                                                </li>
                                            ))}
                                        </ul>
                                        {unread > 0 && (
                                            <button type="button" className={styles.secondaryButton} onClick={markRead}>Marcar leídas</button>
                                        )}
                                    </>
                                )}
                    </section>

                    <section className={styles.sideCard}>
                        <h2>Creadores recomendados</h2>
                        {sideLoading
                            ? <p className={styles.sectionHint}>Cargando…</p>
                            : recommendations.length === 0
                                ? <p className={styles.sectionHint}>No hay sugerencias disponibles.</p>
                                : (
                                    <ul className={styles.userList}>
                                        {recommendations.map((user) => (
                                            <li key={user.id}>
                                                <button type="button" className={styles.userButton} onClick={() => onOpenProfile?.(user.id)}>
                                                    <Avatar user={user} />
                                                    <span>
                                                        <strong>{user.displayName || user.alias || user.username}</strong>
                                                        <small>@{user.username}</small>
                                                        <small>{user.followers ?? 0} seguidores · {user.mutualFollowers || 0} en común</small>
                                                    </span>
                                                </button>
                                                {canFollowUser(user, session) && (
                                                    <button
                                                        type="button"
                                                        className={styles.followButton}
                                                        disabled={busyUsers.has(user.id)}
                                                        onClick={() => toggleFollow(user)}
                                                    >
                                                        {user.followingByViewer ? "Siguiendo" : "Seguir"}
                                                    </button>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                )}
                    </section>

                    <section className={styles.sideCard}>
                        <h2>Publicaciones destacadas</h2>
                        {sideLoading
                            ? <p className={styles.sectionHint}>Cargando…</p>
                            : featured.length === 0
                                ? <p className={styles.sectionHint}>Todavía no hay destacados.</p>
                                : (
                                    <div className={styles.featuredList}>
                                        {featured.map((post) => (
                                            <PostCard
                                                key={post.id}
                                                post={post}
                                                session={session}
                                                compact
                                                onProfile={(userId) => onOpenProfile?.(userId)}
                                                onOpenPost={(entry) => setDetailPost(entry)}
                                                onChanged={reloadAll}
                                            />
                                        ))}
                                    </div>
                                )}
                    </section>

                    <section className={styles.sideCard}>
                        <h2>Etiquetas populares</h2>
                        {popularTags.length === 0
                            ? <p className={styles.sectionHint}>Publicá con etiquetas para verlas aquí.</p>
                            : (
                                <div className={styles.tagCloud}>
                                    {popularTags.map((item) => (
                                        <button
                                            key={item}
                                            type="button"
                                            className={styles.tagButton}
                                            onClick={() => { setTag(item); setPage(1); }}
                                        >
                                            #{item}
                                        </button>
                                    ))}
                                </div>
                            )}
                    </section>
                </aside>
                </div>
            )}

            {detailPost && (
                <div
                    className={styles.backdrop}
                    onMouseDown={(event) => { if (event.target === event.currentTarget) setDetailPost(null); }}
                >
                    <div
                        ref={detailWindow.panelRef}
                        className={styles.detailWindow}
                        style={detailWindow.style}
                    >
                        <ResizeHandles onResizeStart={detailWindow.startResize} />
                        <DialogDragBar onPointerDown={detailWindow.startDrag} />
                        <section
                            className={styles.detailPanel}
                            role="dialog"
                            aria-modal="true"
                            aria-label="Publicación"
                        >
                            <button ref={detailCloseRef} type="button" className={styles.secondaryButton} onClick={() => setDetailPost(null)}>
                                Cerrar
                            </button>
                            <PostCard
                                post={detailPost}
                                session={session}
                                onProfile={(userId) => { setDetailPost(null); onOpenProfile?.(userId); }}
                                onChanged={reloadAll}
                            />
                        </section>
                    </div>
                </div>
            )}
        </div>
    );
}

export default Community;
