// Bandeja de mensajes del reino: lectura para todos y envío de mensajes o
// anuncios para la administración (Founder / administrator). Sin respuestas.
import { useCallback, useEffect, useMemo, useState } from "react";
import { hasAdminPrivileges } from "../utils/roles.js";
import {
    deleteRealmMessage,
    fetchMessages,
    fetchSentMessages,
    markRealmMessageRead,
    sendRealmMessage
} from "../utils/messagesApi.js";
import styles from "./Messages.module.css";

const EMPTY_FORM = {
    kind: "announcement",
    title: "",
    body: "",
    audience: "all",
    audienceRole: "member",
    audienceUser: "",
    expiresAt: ""
};

const KIND_LABELS = { message: "Mensaje", announcement: "Anuncio" };
const ROLE_OPTIONS = [
    { value: "member", label: "Miembro" },
    { value: "activated", label: "Miembro activado" },
    { value: "tester", label: "Tester" },
    { value: "developer", label: "Desarrollador" },
    { value: "administrator", label: "Administrador" },
    { value: "founder", label: "Founder" }
];
const AUDIENCE_OPTIONS = [
    { value: "all", label: "Todo el reino" },
    { value: "role", label: "Un rol" },
    { value: "user", label: "Un usuario" }
];

function formatDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString("es", { dateStyle: "short", timeStyle: "short" });
}

function audienceLabel(entry) {
    if (entry.audience === "role") {
        const role = ROLE_OPTIONS.find((option) => option.value === entry.audienceRole);
        return `Rol: ${role?.label || entry.audienceRole}`;
    }
    if (entry.audience === "user") {
        return `Para: ${entry.audienceUser ? `@${entry.audienceUser}` : "usuario"}`;
    }
    return "Todo el reino";
}

export default function Messages({ session }) {
    const isAdmin = hasAdminPrivileges(session);
    const [tab, setTab] = useState("inbox");
    const [items, setItems] = useState([]);
    const [sent, setSent] = useState([]);
    const [unread, setUnread] = useState(0);
    const [selected, setSelected] = useState(null);
    const [composing, setComposing] = useState(false);
    const [form, setForm] = useState(EMPTY_FORM);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    const loadInbox = useCallback(async () => {
        const data = await fetchMessages();
        setItems(Array.isArray(data.items) ? data.items : []);
        setUnread(Number(data.unread || 0));
    }, []);

    const loadSent = useCallback(async () => {
        if (!isAdmin) return;
        const data = await fetchSentMessages();
        setSent(Array.isArray(data.items) ? data.items : []);
    }, [isAdmin]);

    useEffect(() => {
        if (!session) {
            setLoading(false);
            return undefined;
        }
        let active = true;
        setLoading(true);
        loadInbox()
            .catch((loadError) => { if (active) setError(String(loadError.message || loadError)); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [loadInbox, session]);

    useEffect(() => {
        if (tab !== "sent") return;
        loadSent().catch((loadError) => setError(String(loadError.message || loadError)));
    }, [tab, loadSent]);

    const list = useMemo(() => (tab === "sent" ? sent : items), [tab, sent, items]);

    async function openMessage(entry) {
        setSelected(entry);
        if (entry.read || tab === "sent") return;
        try {
            await markRealmMessageRead(entry.publicId);
            setItems((previous) => previous.map((item) =>
                item.publicId === entry.publicId ? { ...item, read: true } : item));
            setUnread((previous) => Math.max(0, previous - 1));
        } catch (readError) {
            setError(String(readError.message || readError));
        }
    }

    async function handleSend(event) {
        event.preventDefault();
        setBusy(true);
        setError("");
        setNotice("");
        try {
            await sendRealmMessage({
                kind: form.kind,
                title: form.title,
                body: form.body,
                audience: form.audience,
                audienceRole: form.audience === "role" ? form.audienceRole : undefined,
                audienceUser: form.audience === "user" ? form.audienceUser : undefined,
                expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : undefined
            });
            setForm(EMPTY_FORM);
            setComposing(false);
            setNotice("Enviado.");
            await Promise.all([loadInbox(), loadSent()]);
        } catch (sendError) {
            setError(String(sendError.message || sendError));
        } finally {
            setBusy(false);
        }
    }

    async function handleDelete(entry) {
        if (!window.confirm(`¿Eliminar «${entry.title}»?`)) return;
        setBusy(true);
        setError("");
        try {
            await deleteRealmMessage(entry.publicId);
            if (selected?.publicId === entry.publicId) setSelected(null);
            await Promise.all([loadInbox(), loadSent()]);
        } catch (deleteError) {
            setError(String(deleteError.message || deleteError));
        } finally {
            setBusy(false);
        }
    }

    function updateForm(key, value) {
        setForm((previous) => ({ ...previous, [key]: value }));
    }

    return (
        <section className={styles.messages}>
            <header className={styles.head}>
                <div>
                    <h1 className={styles.title}>Mensajes del reino</h1>
                    <p className={styles.subtitle}>
                        Comunicados de la administración. Es un canal de una sola vía: no se responde.
                    </p>
                </div>
                <div className={styles.headActions}>
                    {isAdmin && (
                        <button
                            type="button"
                            className={styles.primaryButton}
                            onClick={() => { setComposing((value) => !value); setSelected(null); setError(""); setNotice(""); }}
                        >
                            {composing ? "Cerrar editor" : "Nuevo mensaje"}
                        </button>
                    )}
                </div>
            </header>

            <div className={styles.tabs}>
                <button
                    type="button"
                    className={tab === "inbox" ? `${styles.tab} ${styles.tabActive}` : styles.tab}
                    onClick={() => { setTab("inbox"); setSelected(null); setComposing(false); }}
                >
                    Recibidos {unread > 0 && <span className={styles.badge}>{unread}</span>}
                </button>
                {isAdmin && (
                    <button
                        type="button"
                        className={tab === "sent" ? `${styles.tab} ${styles.tabActive}` : styles.tab}
                        onClick={() => { setTab("sent"); setSelected(null); setComposing(false); }}
                    >
                        Enviados
                    </button>
                )}
            </div>

            {error && <p className={styles.error} role="alert">{error}</p>}
            {notice && <p className={styles.notice}>{notice}</p>}

            {composing && isAdmin && (
                <form className={styles.composer} onSubmit={handleSend}>
                    <div className={styles.formRow}>
                        <label className={styles.label}>
                            Tipo
                            <select className={styles.input} value={form.kind} onChange={(event) => updateForm("kind", event.target.value)}>
                                <option value="announcement">Anuncio</option>
                                <option value="message">Mensaje</option>
                            </select>
                        </label>
                        <label className={styles.label}>
                            Destinatarios
                            <select className={styles.input} value={form.audience} onChange={(event) => updateForm("audience", event.target.value)}>
                                {AUDIENCE_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                            </select>
                        </label>
                        {form.audience === "role" && (
                            <label className={styles.label}>
                                Rol
                                <select className={styles.input} value={form.audienceRole} onChange={(event) => updateForm("audienceRole", event.target.value)}>
                                    {ROLE_OPTIONS.map((option) => (
                                        <option key={option.value} value={option.value}>{option.label}</option>
                                    ))}
                                </select>
                            </label>
                        )}
                        {form.audience === "user" && (
                            <label className={styles.label}>
                                Usuario (@alias o id público)
                                <input className={styles.input} value={form.audienceUser} onChange={(event) => updateForm("audienceUser", event.target.value)} placeholder="@usuario" />
                            </label>
                        )}
                        <label className={styles.label}>
                            Vence (opcional)
                            <input className={styles.input} type="datetime-local" value={form.expiresAt} onChange={(event) => updateForm("expiresAt", event.target.value)} />
                        </label>
                    </div>
                    <label className={styles.label}>
                        Título
                        <input className={styles.input} maxLength={160} value={form.title} onChange={(event) => updateForm("title", event.target.value)} placeholder="Título del anuncio" />
                    </label>
                    <label className={styles.label}>
                        Mensaje
                        <textarea className={styles.textarea} maxLength={8000} rows={5} value={form.body} onChange={(event) => updateForm("body", event.target.value)} placeholder="Escribí el comunicado…" />
                    </label>
                    <div className={styles.formActions}>
                        <button type="button" className={styles.cancelButton} onClick={() => { setComposing(false); setForm(EMPTY_FORM); }}>Cancelar</button>
                        <button type="submit" className={styles.primaryButton} disabled={busy || !form.title.trim() || !form.body.trim()}>
                            {busy ? "Enviando…" : "Enviar"}
                        </button>
                    </div>
                </form>
            )}

            <div className={styles.layout}>
                <ul className={styles.list}>
                    {loading && tab === "inbox" && <li className={styles.empty}>Cargando…</li>}
                    {!loading && list.length === 0 && (
                        <li className={styles.empty}>
                            {tab === "sent" ? "Todavía no enviaste mensajes." : "No hay mensajes para vos."}
                        </li>
                    )}
                    {list.map((entry) => (
                        <li key={entry.publicId}>
                            <button
                                type="button"
                                className={[
                                    styles.listItem,
                                    selected?.publicId === entry.publicId ? styles.listItemActive : "",
                                    !entry.read && tab === "inbox" ? styles.listItemUnread : ""
                                ].join(" ").trim()}
                                onClick={() => openMessage(entry)}
                            >
                                <span className={styles.itemKind}>{KIND_LABELS[entry.kind] || entry.kind}</span>
                                <span className={styles.itemTitle}>{entry.title}</span>
                                <span className={styles.itemMeta}>
                                    {formatDate(entry.createdAt)}
                                    {tab === "sent" ? ` · leído por ${entry.readCount || 0}` : (!entry.read ? " · nuevo" : "")}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>

                <article className={styles.detail}>
                    {selected ? (
                        <>
                            <header className={styles.detailHead}>
                                <div>
                                    <span className={styles.itemKind}>{KIND_LABELS[selected.kind] || selected.kind}</span>
                                    <h2 className={styles.detailTitle}>{selected.title}</h2>
                                    <p className={styles.detailMeta}>
                                        {selected.authorName ? `De @${selected.author} · ` : ""}
                                        {formatDate(selected.createdAt)} · {audienceLabel(selected)}
                                        {selected.expiresAt ? ` · vence ${formatDate(selected.expiresAt)}` : ""}
                                    </p>
                                </div>
                                {isAdmin && (
                                    <button type="button" className={styles.cancelButton} onClick={() => handleDelete(selected)} disabled={busy}>
                                        Eliminar
                                    </button>
                                )}
                            </header>
                            <p className={styles.detailBody}>{selected.body}</p>
                        </>
                    ) : (
                        <p className={styles.empty}>Elegí un mensaje para leerlo.</p>
                    )}
                </article>
            </div>
        </section>
    );
}
