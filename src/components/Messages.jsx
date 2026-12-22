// Prisma Newswire: canal estilo Discord. La administración publica mensajes,
// links y encuestas; el resto sólo lee, reacciona y vota.
import { useCallback, useEffect, useRef, useState } from "react";
import { hasAdminPrivileges } from "../utils/roles.js";
import {
    deleteRealmMessage,
    fetchMessages,
    markRealmMessageRead,
    sendRealmMessage,
    toggleReaction,
    votePoll
} from "../utils/messagesApi.js";
import styles from "./Messages.module.css";

const QUICK_REACTIONS = ["👍", "❤️", "🎉", "👀"];
const EMPTY_POLL = { question: "", options: ["", ""] };
const POLL_MAX_OPTIONS = 6;

function formatTime(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const sameDay = date.toDateString() === new Date().toDateString();
    return sameDay
        ? date.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })
        : date.toLocaleString("es", { dateStyle: "short", timeStyle: "short" });
}

function initialOf(name) {
    return String(name || "?").trim().charAt(0).toUpperCase() || "?";
}

export default function Messages({ session }) {
    const isAdmin = hasAdminPrivileges(session);
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [text, setText] = useState("");
    const [linkUrl, setLinkUrl] = useState("");
    const [showLink, setShowLink] = useState(false);
    const [poll, setPoll] = useState(EMPTY_POLL);
    const [showPoll, setShowPoll] = useState(false);
    const [busy, setBusy] = useState(false);
    const feedRef = useRef(null);

    const load = useCallback(async () => {
        const data = await fetchMessages();
        // El backend devuelve lo más nuevo primero; el canal se lee abajo.
        setItems(Array.isArray(data.items) ? [...data.items].reverse() : []);
        return Array.isArray(data.items) ? data.items : [];
    }, []);

    useEffect(() => {
        if (!session) {
            setLoading(false);
            return undefined;
        }
        let active = true;
        setLoading(true);
        load()
            .then((latest) => {
                if (!active) return;
                // Marca leídos los no leídos visibles (tope acotado).
                latest.filter((entry) => !entry.read).slice(0, 20).forEach((entry) => {
                    markRealmMessageRead(entry.publicId).catch(() => {});
                });
            })
            .catch((loadError) => { if (active) setError(String(loadError.message || loadError)); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [load, session]);

    useEffect(() => {
        const feed = feedRef.current;
        if (feed) feed.scrollTop = feed.scrollHeight;
    }, [items]);

    async function handleSend(event) {
        event?.preventDefault();
        if (!isAdmin) return;
        const pollPayload = showPoll && poll.question.trim()
            ? { question: poll.question.trim(), options: poll.options.map((option) => option.trim()).filter(Boolean) }
            : undefined;
        if (!text.trim() && !linkUrl.trim() && !pollPayload) return;
        setBusy(true);
        setError("");
        try {
            await sendRealmMessage({
                body: text,
                linkUrl: showLink ? linkUrl : undefined,
                poll: pollPayload
            });
            setText("");
            setLinkUrl("");
            setShowLink(false);
            setPoll(EMPTY_POLL);
            setShowPoll(false);
            await load();
        } catch (sendError) {
            setError(String(sendError.message || sendError));
        } finally {
            setBusy(false);
        }
    }

    async function handleReaction(entry, emoji) {
        try {
            const data = await toggleReaction(entry.publicId, emoji);
            setItems((previous) => previous.map((item) =>
                item.publicId === entry.publicId ? { ...item, reactions: data.reactions || [] } : item));
        } catch (reactionError) {
            setError(String(reactionError.message || reactionError));
        }
    }

    async function handleVote(entry, optionIndex) {
        try {
            const data = await votePoll(entry.publicId, optionIndex);
            setItems((previous) => previous.map((item) =>
                item.publicId === entry.publicId ? { ...item, poll: data.poll } : item));
        } catch (voteError) {
            setError(String(voteError.message || voteError));
        }
    }

    async function handleDelete(entry) {
        if (!window.confirm("¿Eliminar esta publicación del Newswire?")) return;
        try {
            await deleteRealmMessage(entry.publicId);
            await load();
        } catch (deleteError) {
            setError(String(deleteError.message || deleteError));
        }
    }

    function handleKeyDown(event) {
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            handleSend(event);
        }
    }

    function updatePollOption(index, value) {
        setPoll((previous) => ({
            ...previous,
            options: previous.options.map((option, optionIndex) => optionIndex === index ? value : option)
        }));
    }

    const pollTotal = (entry) => (entry.poll?.options || []).reduce((sum, option) => sum + Number(option.votes || 0), 0);

    return (
        <section className={styles.newswire}>
            <header className={styles.channelHead}>
                <h1 className={styles.channelTitle}>Prisma Newswire</h1>
                <p className={styles.channelSubtitle}>
                    Comunicados oficiales del reino. Sólo la administración publica; podés reaccionar y votar.
                </p>
            </header>

            <div className={styles.feed} ref={feedRef}>
                {loading && <p className={styles.empty}>Cargando el canal…</p>}
                {!loading && items.length === 0 && (
                    <p className={styles.empty}>Todavía no hay publicaciones en el Newswire.</p>
                )}
                {items.map((entry) => (
                    <article key={entry.publicId} className={styles.message}>
                        <span className={styles.avatar} aria-hidden="true">{initialOf(entry.authorName || entry.author)}</span>
                        <div className={styles.messageBody}>
                            <div className={styles.authorLine}>
                                <span className={styles.author}>{entry.authorName || entry.author || "Administración"}</span>
                                <span className={styles.time}>{formatTime(entry.createdAt)}</span>
                                {entry.author && <span className={styles.adminTag}>admin</span>}
                            </div>
                            {entry.title && <p className={styles.messageTitle}>{entry.title}</p>}
                            {entry.body && <p className={styles.text}>{entry.body}</p>}
                            {entry.linkUrl && (
                                <a className={styles.linkEmbed} href={entry.linkUrl} target="_blank" rel="noreferrer noopener">
                                    {entry.linkUrl}
                                </a>
                            )}
                            {entry.poll && (
                                <div className={styles.poll}>
                                    <p className={styles.pollQuestion}>{entry.poll.question}</p>
                                    {entry.poll.options.map((option, optionIndex) => {
                                        const total = pollTotal(entry);
                                        const percent = total ? Math.round((Number(option.votes) / total) * 100) : 0;
                                        return (
                                            <button
                                                key={optionIndex}
                                                type="button"
                                                className={option.mine ? `${styles.pollOption} ${styles.pollOptionMine}` : styles.pollOption}
                                                onClick={() => handleVote(entry, optionIndex)}
                                            >
                                                <span className={styles.pollBar} style={{ width: `${percent}%` }} />
                                                <span className={styles.pollLabel}>
                                                    <span>{option.label}</span>
                                                    <span>{option.votes} · {percent}%</span>
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                            <div className={styles.reactions}>
                                {entry.reactions.map((reaction) => (
                                    <button
                                        key={reaction.emoji}
                                        type="button"
                                        className={reaction.mine ? `${styles.reaction} ${styles.reactionMine}` : styles.reaction}
                                        onClick={() => handleReaction(entry, reaction.emoji)}
                                        title="Reaccionar"
                                    >
                                        {reaction.emoji} {reaction.count}
                                    </button>
                                ))}
                                {QUICK_REACTIONS.filter((emoji) =>
                                    !entry.reactions.some((reaction) => reaction.emoji === emoji)).map((emoji) => (
                                    <button
                                        key={emoji}
                                        type="button"
                                        className={`${styles.reaction} ${styles.quick}`}
                                        onClick={() => handleReaction(entry, emoji)}
                                        title="Reaccionar"
                                    >
                                        {emoji}
                                    </button>
                                ))}
                                {isAdmin && (
                                    <button type="button" className={styles.deleteButton} onClick={() => handleDelete(entry)}>
                                        ✕
                                    </button>
                                )}
                            </div>
                        </div>
                    </article>
                ))}
            </div>

            {error && <p className={styles.error} role="alert">{error}</p>}

            {isAdmin ? (
                <form className={styles.composer} onSubmit={handleSend}>
                    {showPoll && (
                        <div className={styles.pollBuilder}>
                            <input
                                className={styles.input}
                                placeholder="Pregunta de la encuesta"
                                maxLength={200}
                                value={poll.question}
                                onChange={(event) => setPoll((previous) => ({ ...previous, question: event.target.value }))}
                            />
                            {poll.options.map((option, index) => (
                                <div className={styles.pollBuilderRow} key={index}>
                                    <input
                                        className={styles.input}
                                        placeholder={`Opción ${index + 1}`}
                                        maxLength={80}
                                        value={option}
                                        onChange={(event) => updatePollOption(index, event.target.value)}
                                    />
                                    {poll.options.length > 2 && (
                                        <button
                                            type="button"
                                            className={styles.smallButton}
                                            onClick={() => setPoll((previous) => ({
                                                ...previous,
                                                options: previous.options.filter((_, optionIndex) => optionIndex !== index)
                                            }))}
                                        >
                                            ✕
                                        </button>
                                    )}
                                </div>
                            ))}
                            {poll.options.length < POLL_MAX_OPTIONS && (
                                <button
                                    type="button"
                                    className={styles.smallButton}
                                    onClick={() => setPoll((previous) => ({ ...previous, options: [...previous.options, ""] }))}
                                >
                                    + Opción
                                </button>
                            )}
                        </div>
                    )}
                    {showLink && (
                        <input
                            className={styles.input}
                            placeholder="https://enlace-embebido…"
                            maxLength={2048}
                            value={linkUrl}
                            onChange={(event) => setLinkUrl(event.target.value)}
                        />
                    )}
                    <div className={styles.composerRow}>
                        <textarea
                            className={styles.textarea}
                            placeholder="Publicar en Prisma Newswire…"
                            rows={2}
                            maxLength={8000}
                            value={text}
                            onChange={(event) => setText(event.target.value)}
                            onKeyDown={handleKeyDown}
                        />
                        <button type="submit" className={styles.sendButton} disabled={busy}>
                            {busy ? "…" : "Enviar"}
                        </button>
                    </div>
                    <div className={styles.composerTools}>
                        <button type="button" className={styles.toolButton} onClick={() => setShowLink((value) => !value)}>
                            {showLink ? "Quitar link" : "Link"}
                        </button>
                        <button type="button" className={styles.toolButton} onClick={() => setShowPoll((value) => !value)}>
                            {showPoll ? "Quitar encuesta" : "Encuesta"}
                        </button>
                    </div>
                </form>
            ) : (
                <p className={styles.readOnly}>
                    Sólo la administración del reino puede publicar en este canal.
                </p>
            )}
        </section>
    );
}
