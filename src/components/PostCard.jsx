import { useEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import {
    addSocialComment,
    addSocialReaction,
    blockSocialUser,
    deleteSocialComment,
    deleteSocialPost,
    fetchSocialPermalink,
    listSocialComments,
    mapApiError,
    moderateSocialPost,
    removeSocialReaction,
    reportSocialContent,
    updateSocialComment
} from "../utils/creatorApi.js";
import {
    formatSocialDate,
    renderSocialContent,
    renderSocialHtml
} from "../utils/socialRender.js";
import PostEditor from "./PostEditor.jsx";
import DialogDragBar from "./DialogDragBar.jsx";
import ResizeHandles from "./ResizeHandles.jsx";
import useFloatingWindow from "../hooks/useFloatingWindow.js";
import styles from "./PostCard.module.css";

const VISIBILITY_LABELS = {
    public: "post.visPublic",
    followers: "post.visFollowers",
    private: "post.visPrivate"
};

const REPORT_REASONS = [
    { value: "spam", labelKey: "post.reasonSpam" },
    { value: "acoso", labelKey: "post.reasonHarassment" },
    { value: "contenido inapropiado", labelKey: "post.reasonInappropriate" },
    { value: "otro", labelKey: "post.reasonOther" }
];

function initialsFor(user) {
    const name = String(user?.displayName || user?.alias || user?.username || "?").trim();
    const parts = name.split(/\s+/).slice(0, 2);
    return parts.map((part) => part[0]?.toLocaleUpperCase("es") || "").join("") || "?";
}

function Avatar({ user, className }) {
    const source = user?.avatar || null;
    return (
        <span className={`${styles.avatar} ${className || ""}`}>
            {source ? <img src={source} alt="" loading="lazy" /> : initialsFor(user)}
        </span>
    );
}

function copyText(value) {
    if (navigator?.clipboard?.writeText) {
        return navigator.clipboard.writeText(value);
    }
    const field = document.createElement("textarea");
    field.value = value;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    document.execCommand?.("copy");
    document.body.removeChild(field);
    return Promise.resolve();
}

function PostCard({ post, session, onProfile, onOpenPost, onChanged, onError, compact = false }) {

    const { t, language } = useLanguage();    const [currentPost, setCurrentPost] = useState(post);
    const [menuOpen, setMenuOpen] = useState(false);
    const [commentsOpen, setCommentsOpen] = useState(false);
    const [comments, setComments] = useState([]);
    const [commentsLoading, setCommentsLoading] = useState(false);
    const [commentsError, setCommentsError] = useState("");
    const [commentDraft, setCommentDraft] = useState("");
    const [replyTo, setReplyTo] = useState(null);
    const [editingComment, setEditingComment] = useState(null);
    const [editDraft, setEditDraft] = useState("");
    const [reactionBusy, setReactionBusy] = useState(false);
    const [commentBusy, setCommentBusy] = useState(false);
    const [reportTarget, setReportTarget] = useState(null);
    const [reportReason, setReportReason] = useState(REPORT_REASONS[0].value);
    const [reportBusy, setReportBusy] = useState(false);
    const [editingPost, setEditingPost] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [imagePreview, setImagePreview] = useState(null);
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");
    const [deleted, setDeleted] = useState(false);
    const menuRef = useRef(null);
    const reportWindow = useFloatingWindow({ initialWidth: 460, initialHeight: 430, minWidth: 340, minHeight: 220, storageKey: "post-report" });
    const imageWindow = useFloatingWindow({ initialWidth: 720, initialHeight: 560, minWidth: 420, minHeight: 300, storageKey: "post-image" });

    useEffect(() => {
        setCurrentPost(post);
        setDeleted(Boolean(post?.deleted));
    }, [post]);

    useEffect(() => {
        if (!menuOpen) {
            return undefined;
        }
        const handlePointer = (event) => {
            if (!menuRef.current?.contains(event.target)) {
                setMenuOpen(false);
            }
        };
        const handleKey = (event) => {
            if (event.key === "Escape") {
                setMenuOpen(false);
            }
        };
        window.addEventListener("pointerdown", handlePointer);
        window.addEventListener("keydown", handleKey);
        return () => {
            window.removeEventListener("pointerdown", handlePointer);
            window.removeEventListener("keydown", handleKey);
        };
    }, [menuOpen]);

    const viewerName = session?.username;
    const isOwner = Boolean(session && currentPost.author
        && Number(session.id) === Number(currentPost.author.id));
    const canModerate = ["developer", "founder"].includes(String(session?.role || "").toLowerCase());
    const canInteract = Boolean(viewerName) && !deleted;
    const rankReasons = Array.isArray(currentPost.rank?.reasons)
        ? currentPost.rank.reasons.slice(0, 3)
        : [];

    const contentHtml = useMemo(
        () => renderSocialContent(currentPost),
        [currentPost?.format, currentPost?.source, currentPost?.html]
    );

    function showError(publishError) {
        const message = mapApiError(publishError);
        setError(message);
        onError?.(message);
    }

    async function loadComments() {
        setCommentsLoading(true);
        setCommentsError("");
        try {
            const result = await listSocialComments(currentPost.id, { creator: viewerName });
            setComments(Array.isArray(result?.items) ? result.items : []);
        } catch (loadError) {
            setCommentsError(mapApiError(loadError));
        } finally {
            setCommentsLoading(false);
        }
    }

    async function toggleComments() {
        const next = !commentsOpen;
        setCommentsOpen(next);
        if (next && comments.length === 0 && !commentsLoading) {
            await loadComments();
        }
    }

    async function handleReaction() {
        if (!canInteract || reactionBusy) {
            return;
        }
        setReactionBusy(true);
        setError("");
        try {
            const active = currentPost.viewerReaction === "like";
            const result = active
                ? await removeSocialReaction(currentPost.id, { creator: viewerName, kind: "like" })
                : await addSocialReaction(currentPost.id, { creator: viewerName, kind: "like" });
            setCurrentPost((previous) => ({
                ...previous,
                reactionCounts: result?.reactionCounts || previous.reactionCounts,
                viewerReaction: result?.viewerReaction || null
            }));
            onChanged?.();
        } catch (reactionError) {
            showError(reactionError);
        } finally {
            setReactionBusy(false);
        }
    }

    async function submitComment(event) {
        event.preventDefault();
        if (!canInteract || commentBusy || !commentDraft.trim()) {
            return;
        }
        setCommentBusy(true);
        setCommentsError("");
        try {
            const body = commentDraft.trim().slice(0, 1000);
            const payload = { creator: viewerName, body };
            if (replyTo) {
                payload.parentId = replyTo;
            }
            const result = await addSocialComment(currentPost.id, payload);
            setCommentDraft("");
            setReplyTo(null);
            setCurrentPost((previous) => ({
                ...previous,
                commentCount: typeof result?.count === "number" ? result.count : (previous.commentCount || 0) + 1
            }));
            await loadComments();
            onChanged?.();
        } catch (commentError) {
            showError(commentError);
        } finally {
            setCommentBusy(false);
        }
    }

    async function saveComment(commentId) {
        if (!editDraft.trim() || commentBusy) {
            return;
        }
        setCommentBusy(true);
        setCommentsError("");
        try {
            const result = await updateSocialComment(commentId, {
                creator: viewerName,
                body: editDraft.trim().slice(0, 1000)
            });
            setComments((previous) => previous.map((entry) =>
                entry.id === commentId ? { ...entry, ...result.comment } : entry));
            setEditingComment(null);
            setEditDraft("");
        } catch (commentError) {
            showError(commentError);
        } finally {
            setCommentBusy(false);
        }
    }

    async function removeComment(commentId) {
        if (commentBusy) {
            return;
        }
        setCommentBusy(true);
        setCommentsError("");
        try {
            const result = await deleteSocialComment(commentId, { creator: viewerName });
            setComments((previous) => previous.filter((entry) => entry.id !== commentId));
            setCurrentPost((previous) => ({
                ...previous,
                commentCount: typeof result?.count === "number" ? result.count : Math.max(0, (previous.commentCount || 1) - 1)
            }));
            onChanged?.();
        } catch (commentError) {
            showError(commentError);
        } finally {
            setCommentBusy(false);
        }
    }

    async function copyPermalink() {
        setMenuOpen(false);
        try {
            let href = currentPost.permalink || `/pcn/post/${currentPost.id}`;
            try {
                const result = await fetchSocialPermalink(currentPost.id, { creator: viewerName });
                href = result?.permalink || href;
            } catch {
                // El enlace local sigue siendo estable aunque falle la consulta.
            }
            const absolute = typeof window === "undefined"
                ? href
                : new URL(href, window.location.origin).toString();
            await copyText(absolute);
            setNotice("Enlace copiado.");
        } catch (copyError) {
            showError(copyError);
        }
    }

    async function blockAuthor() {
        setMenuOpen(false);
        if (!viewerName || !currentPost.author) {
            return;
        }
        try {
            await blockSocialUser(currentPost.author.id, viewerName);
            setNotice("Usuario bloqueado.");
            onChanged?.();
        } catch (blockError) {
            showError(blockError);
        }
    }

    async function moderate() {
        setMenuOpen(false);
        if (!viewerName) {
            return;
        }
        try {
            const result = await moderateSocialPost(currentPost.id, {
                creator: viewerName,
                action: currentPost.hidden ? "unhide" : "hide"
            });
            if (result?.post) {
                setCurrentPost(result.post);
            }
            setNotice(currentPost.hidden ? t("post.restored") : t("post.hidden"));
            onChanged?.();
        } catch (moderateError) {
            showError(moderateError);
        }
    }

    async function submitReport(event) {
        event.preventDefault();
        if (!reportTarget || !viewerName || reportBusy) {
            return;
        }
        setReportBusy(true);
        try {
            await reportSocialContent({
                creator: viewerName,
                targetType: reportTarget.type,
                targetId: reportTarget.id,
                reason: reportReason
            });
            setNotice("Reporte enviado.");
            setReportTarget(null);
        } catch (reportError) {
            showError(reportError);
        } finally {
            setReportBusy(false);
        }
    }

    async function confirmRemovePost() {
        if (!viewerName || !isOwner) {
            return;
        }
        try {
            await deleteSocialPost(currentPost.id, viewerName);
            setDeleted(true);
            setNotice(t("post.deleted"));
            onChanged?.();
        } catch (deleteError) {
            showError(deleteError);
        }
    }

    function renderComment(comment) {
        const author = comment.author;
        const own = Boolean(session && Number(session.id) === Number(author?.id));
        const html = renderSocialHtml(comment.html || "");
        return (
            <div key={comment.id} className={styles.commentEntry}>
                <Avatar user={author} className={styles.commentAvatar} />
                <div className={styles.commentBody}>
                    <div className={styles.commentHead}>
                        <button
                            type="button"
                            className={styles.authorLink}
                            onClick={() => author && onProfile?.(author.id)}
                        >
                            {comment.authorName || author?.displayName || author?.username || "Miembro"}
                        </button>
                        <time className={styles.commentDate} dateTime={comment.createdAt}>
                            {formatSocialDate(comment.createdAt)}
                        </time>
                        {comment.editedAt && <span className={styles.editedTag}>Editado</span>}
                    </div>
                    {editingComment === comment.id
                        ? (
                            <div className={styles.commentEdit}>
                                <textarea
                                    className={styles.commentInput}
                                    value={editDraft}
                                    maxLength={1000}
                                    rows={3}
                                    onChange={(event) => setEditDraft(event.target.value)}
                                    aria-label="Editar comentario"
                                />
                                <div className={styles.commentActions}>
                                    <button type="button" className={styles.secondaryButton} disabled={commentBusy} onClick={() => setEditingComment(null)}>Cancelar</button>
                                    <button type="button" className={styles.primaryButton} disabled={commentBusy || !editDraft.trim()} onClick={() => saveComment(comment.id)}>Guardar</button>
                                </div>
                            </div>
                        )
                        : <div className={styles.commentText} dangerouslySetInnerHTML={{ __html: html }} />}
                    <div className={styles.commentTools}>
                        {canInteract && (
                            <button type="button" className={styles.textButton} onClick={() => { setReplyTo(comment.id); setCommentsOpen(true); }}>Responder</button>
                        )}
                        {own && (
                            <>
                                <button
                                    type="button"
                                    className={styles.textButton}
                                    onClick={() => { setEditingComment(comment.id); setEditDraft(comment.body); }}
                                >
                                    Editar
                                </button>
                                <button type="button" className={styles.textButton} disabled={commentBusy} onClick={() => removeComment(comment.id)}>Eliminar</button>
                            </>
                        )}
                        {!own && viewerName && (
                            <button
                                type="button"
                                className={styles.textButton}
                                onClick={() => setReportTarget({ type: "comment", id: comment.id })}
                            >
                                Reportar
                            </button>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    if (deleted) {
        return (
            <article className={`${styles.postCard} ${compact ? styles.compact : ""}`}>
                <p className={styles.emptyState}>{t("post.unavailable")}</p>
            </article>
        );
    }

    return (
        <article className={`${styles.postCard} ${compact ? styles.compact : ""}`}>
            <div className={styles.postHeader}>
                <button
                    type="button"
                    className={styles.authorButton}
                    onClick={() => currentPost.author && onProfile?.(currentPost.author.id)}
                >
                    <Avatar user={currentPost.author} className={styles.postAvatar} />
                    <span className={styles.authorIdentity}>
                        <strong>{currentPost.authorName || currentPost.author?.displayName || "Miembro"}</strong>
                        <span>{currentPost.author?.username ? `@${currentPost.author.username}` : "Prisma Creator Network"}</span>
                    </span>
                </button>
                <div className={styles.postMeta}>
                    <time dateTime={currentPost.createdAt}>{formatSocialDate(currentPost.createdAt)}</time>
                    {currentPost.editedAt && <span className={styles.editedTag}>Editado</span>}
                    <span className={styles.visibilityTag}>{t(VISIBILITY_LABELS[currentPost.visibility] || "post.visPublic")}</span>
                    {currentPost.hidden && <span className={styles.hiddenTag}>Oculta</span>}
                    <div className={styles.menuWrap} ref={menuRef}>
                        <button
                            type="button"
                            className={styles.menuButton}
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            aria-label={t("post.optionsAria")}
                            onClick={() => setMenuOpen((value) => !value)}
                        >
                            ···
                        </button>
                        {menuOpen && (
                            <div className={styles.postMenu} role="menu">
                                <button type="button" role="menuitem" onClick={copyPermalink}>Copiar enlace</button>
                                {onOpenPost && (
                                    <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onOpenPost(currentPost); }}>Abrir detalle</button>
                                )}
                                {isOwner && (
                                    <>
                                        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setEditingPost(true); }}>Editar</button>
                                        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setConfirmDelete(true); }}>Eliminar</button>
                                    </>
                                )}
                                {!isOwner && viewerName && (
                                    <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setReportTarget({ type: "post", id: currentPost.id }); }}>Reportar</button>
                                )}
                                {!isOwner && viewerName && currentPost.author && (
                                    <button type="button" role="menuitem" onClick={blockAuthor}>Bloquear autor</button>
                                )}
                                {canModerate && (
                                    <button type="button" role="menuitem" onClick={moderate}>
                                        {currentPost.hidden ? "Restaurar" : "Ocultar"}
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {rankReasons.length > 0 && (
                <div className={styles.rankRow} aria-label={t("post.rankReasonsAria")}>
                    {rankReasons.map((reason) => (
                        <span key={reason} className={styles.rankTag}>{reason}</span>
                    ))}
                </div>
            )}

            <div
                className={styles.postContent}
                role="button"
                tabIndex={0}
                aria-label={t("post.openPostAria")}
                onClick={(event) => {
                    if (event.target.closest("a, img, button")) {
                        return;
                    }
                    onOpenPost?.(currentPost);
                }}
                onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onOpenPost?.(currentPost);
                    }
                }}
                dangerouslySetInnerHTML={{ __html: contentHtml }}
            />

            {Array.isArray(currentPost.attachments) && currentPost.attachments.length > 0 && (
                <div className={styles.attachmentGrid}>
                    {currentPost.attachments.map((attachment, index) => (
                        <button
                            key={attachment.id || `${attachment.url}-${index}`}
                            type="button"
                            className={styles.attachmentButton}
                            onClick={() => setImagePreview(attachment)}
                            aria-label={`Ampliar imagen: ${attachment.alt || "adjunto"}`}
                        >
                            <img src={attachment.url} alt={attachment.alt || ""} loading="lazy" />
                        </button>
                    ))}
                </div>
            )}

            {Array.isArray(currentPost.tags) && currentPost.tags.length > 0 && (
                <div className={styles.tagList}>
                    {currentPost.tags.map((tag) => <span key={tag} className={styles.tag}>#{tag}</span>)}
                </div>
            )}

            <div className={styles.postActions}>
                <button
                    type="button"
                    className={`${styles.actionButton} ${currentPost.viewerReaction === "like" ? styles.actionActive : ""}`}
                    disabled={!canInteract || reactionBusy}
                    aria-pressed={currentPost.viewerReaction === "like"}
                    onClick={handleReaction}
                >
                    ♥ {currentPost.reactionCounts?.like || 0}
                </button>
                <button type="button" className={styles.actionButton} onClick={toggleComments}>
                    Comentarios {currentPost.commentCount || 0}
                </button>
                <button type="button" className={styles.actionButton} onClick={copyPermalink}>Copiar enlace</button>
            </div>

            {error && <p className={styles.errorState} role="alert">{error}</p>}
            {notice && <p className={styles.notice}>{notice}</p>}

            {confirmDelete && (
                <div className={styles.confirmPanel}>
                    <p>{t("post.removeWarning")}</p>
                    <button type="button" className={styles.secondaryButton} onClick={() => setConfirmDelete(false)}>Cancelar</button>
                    <button type="button" className={styles.dangerButton} onClick={confirmRemovePost}>{t("post.confirmDelete")}</button>
                </div>
            )}

            {editingPost && (
                <PostEditor
                    creator={viewerName}
                    initialPost={currentPost}
                    onPublished={(updated) => {
                        setCurrentPost(updated);
                        setEditingPost(false);
                        setNotice(t("post.updated"));
                        onChanged?.();
                    }}
                    onCancel={() => setEditingPost(false)}
                />
            )}

            {commentsOpen && (
                <section className={styles.comments} aria-label={t("post.commentsAria")}>
                    <h3>Comentarios</h3>
                    {commentsError && <p className={styles.errorState} role="alert">{commentsError}</p>}
                    {commentsLoading
                        ? <p className={styles.loadingState}>Cargando comentarios…</p>
                        : comments.length === 0
                            ? <p className={styles.emptyState}>{t("post.noComments")}</p>
                            : (
                                <div className={styles.commentList}>
                                    {comments
                                        .filter((comment) => !comment.parentId)
                                        .map((comment) => (
                                            <div key={comment.id}>
                                                {renderComment(comment)}
                                                {comments.some((entry) => entry.parentId === comment.id) && (
                                                    <div className={styles.replyList}>
                                                        {comments
                                                            .filter((entry) => entry.parentId === comment.id)
                                                            .map(renderComment)}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                </div>
                            )}
                    {canInteract && (
                        <form className={styles.commentComposer} onSubmit={submitComment}>
                            {replyTo && (
                                <div className={styles.replyNotice}>
                                    Respondiendo un comentario
                                    <button type="button" className={styles.textButton} onClick={() => setReplyTo(null)}>Cancelar</button>
                                </div>
                            )}
                            <textarea
                                className={styles.commentInput}
                                value={commentDraft}
                                maxLength={1000}
                                rows={3}
                                placeholder={t("profile.commentPlaceholder")}
                                aria-label={t("post.writeCommentAria")}
                                onChange={(event) => setCommentDraft(event.target.value)}
                            />
                            <div className={styles.commentActions}>
                                <span className={styles.sectionHint}>{commentDraft.length}/1000</span>
                                <button type="submit" className={styles.primaryButton} disabled={commentBusy || !commentDraft.trim()}>
                                    {commentBusy ? "Guardando…" : "Publicar comentario"}
                                </button>
                            </div>
                        </form>
                    )}
                </section>
            )}

            {reportTarget && (
                <div className={styles.backdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) setReportTarget(null); }}>
                    <div
                        ref={reportWindow.panelRef}
                        className={styles.dialogWindow}
                        style={reportWindow.style}
                    >
                        <ResizeHandles onResizeStart={reportWindow.startResize} />
                        <DialogDragBar onPointerDown={reportWindow.startDrag} />
                        <section className={styles.dialog} role="dialog" aria-modal="true" aria-label="Reportar contenido">
                            <h3>Reportar contenido</h3>
                            <form onSubmit={submitReport}>
                                <label className={styles.fieldLabel}>
                                    Motivo
                                    <select
                                        className={styles.select}
                                        value={reportReason}
                                        onChange={(event) => setReportReason(event.target.value)}
                                    >
                                        {REPORT_REASONS.map((reason) => <option key={reason.value} value={reason.value}>{t(reason.labelKey)}</option>)}
                                    </select>
                                </label>
                                <div className={styles.dialogActions}>
                                    <button type="button" className={styles.secondaryButton} onClick={() => setReportTarget(null)}>Cancelar</button>
                                    <button type="submit" className={styles.primaryButton} disabled={reportBusy}>{reportBusy ? "Enviando…" : "Enviar reporte"}</button>
                                </div>
                            </form>
                        </section>
                    </div>
                </div>
            )}

            {imagePreview && (
                <div className={styles.backdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) setImagePreview(null); }}>
                    <div
                        ref={imageWindow.panelRef}
                        className={styles.imageWindow}
                        style={imageWindow.style}
                    >
                        <ResizeHandles onResizeStart={imageWindow.startResize} />
                        <DialogDragBar onPointerDown={imageWindow.startDrag} />
                        <section className={styles.imageDialog} role="dialog" aria-modal="true" aria-label="Imagen adjunta">
                            <button type="button" className={styles.secondaryButton} onClick={() => setImagePreview(null)}>Cerrar</button>
                            <img src={imagePreview.url} alt={imagePreview.alt || ""} />
                            {imagePreview.alt && <p>{imagePreview.alt}</p>}
                        </section>
                    </div>
                </div>
            )}
        </article>
    );
}

export default PostCard;
