// Prisma Newswire: canal estilo Discord. La administración publica mensajes,
// links y encuestas; el resto sólo lee, reacciona y vota.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { hasAdminPrivileges } from "../utils/roles.js";
import { uploadImageAsset } from "../utils/creatorApi.js";
import { renderSocialContent } from "../utils/socialRender.js";
import CustomFileDialog, { IMAGE_FILTERS } from "./CustomFileDialog.jsx";
import EmojiPicker from "./EmojiPicker.jsx";
import GifPicker from "./GifPicker.jsx";
import {
    deleteRealmMessage,
    editRealmMessage,
    fetchMessages,
    fetchNewswireSettings,
    fetchRealmUsers,
    markRealmMessageRead,
    removeNewswireMember,
    saveNewswireMember,
    saveNewswireSettings,
    sendRealmMessage,
    toggleReaction,
    votePoll
} from "../utils/messagesApi.js";
import styles from "./Messages.module.css";

const QUICK_REACTIONS = ["👍", "❤️", "🎉", "👀"];
const EMPTY_POLL = { question: "", options: ["", ""] };
const POLL_MAX_OPTIONS = 6;
// Roles del reino, en el orden de menor a mayor peso.
const NEWSWIRE_ROLES = [
    ["member", "Miembro"],
    ["activated", "Miembro activado"],
    ["tester", "Tester"],
    ["developer", "Desarrollador"],
    ["administrator", "Administrador"],
    ["founder", "Founder"]
];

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

// Enlace permanente al mensaje: abre el canal y resalta la publicación.
function messageLink(publicId) {
    return `${window.location.origin}${window.location.pathname}#newswire-${publicId}`;
}

// Gimmicks de Discord que el markdown estándar no cubre: subrayado (__) y
// spoiler (||). El HTML resultante pasa igual por el saneador social.
function newswireMarkdown(source) {
    return String(source || "")
        .replace(/\|\|([\s\S]+?)\|\|/g, (_match, inner) => `<span class="spoiler">${inner}</span>`)
        .replace(/__([^_\n]+)__/g, "<u>$1</u>");
}

// Foto real del autor, con la inicial como respaldo si no tiene o falla.
function AuthorAvatar({ entry }) {
    const [broken, setBroken] = useState(false);
    useEffect(() => {
        setBroken(false);
    }, [entry.authorAvatar]);
    if (entry.authorAvatar && !broken) {
        return (
            <img
                src={entry.authorAvatar}
                alt=""
                className={`${styles.avatar} ${styles.avatarImg}`}
                onError={() => setBroken(true)}
            />
        );
    }
    return <span className={styles.avatar} aria-hidden="true">{initialOf(entry.authorName || entry.author)}</span>;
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
    const [imageUrl, setImageUrl] = useState("");
    const [showImage, setShowImage] = useState(false);
    const [imageUploading, setImageUploading] = useState(false);
    // Diálogo de archivos: "compose" para adjuntar, "edit" para reemplazar la imagen de un mensaje.
    const [fileDialogFor, setFileDialogFor] = useState(null);
    const [editingId, setEditingId] = useState("");
    const [editDraft, setEditDraft] = useState({ body: "", imageUrl: "" });
    const [editBusy, setEditBusy] = useState(false);
    const [copiedId, setCopiedId] = useState("");
    const [highlightId, setHighlightId] = useState("");
    // Menú de acciones (⋯) abierto, por publicId del mensaje.
    const [menuFor, setMenuFor] = useState("");
    // Selector de emojis abierto para un mensaje, y panel de GIFs del compositor.
    const [emojiFor, setEmojiFor] = useState("");
    // Posición del botón «+» que abrió el selector (el panel va en un portal
    // fijo para no quedar recortado por el scroll del feed).
    const [emojiAnchor, setEmojiAnchor] = useState(null);
    const [showGif, setShowGif] = useState(false);
    const [busy, setBusy] = useState(false);
    const [permissions, setPermissions] = useState({ canPost: false, canReact: false });
    const [isOwner, setIsOwner] = useState(false);
    const [settings, setSettings] = useState(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsBusy, setSettingsBusy] = useState(false);
    // Personas con acceso individual y la búsqueda para agregarlas.
    const [members, setMembers] = useState([]);
    const [memberQuery, setMemberQuery] = useState("");
    const [realmUsers, setRealmUsers] = useState([]);
    const [memberBusy, setMemberBusy] = useState(false);
    const feedRef = useRef(null);

    const load = useCallback(async () => {
        const data = await fetchMessages();
        // El backend devuelve lo más nuevo primero; el canal se lee abajo.
        setItems(Array.isArray(data.items) ? [...data.items].reverse() : []);
        return Array.isArray(data.items) ? data.items : [];
    }, []);

    const loadSettings = useCallback(async () => {
        const data = await fetchNewswireSettings();
        setPermissions({
            canPost: Boolean(data?.permissions?.canPost),
            canReact: Boolean(data?.permissions?.canReact)
        });
        setIsOwner(Boolean(data?.isOwner));
        setSettings(data?.settings || null);
        setMembers(Array.isArray(data?.members) ? data.members : []);
    }, []);

    useEffect(() => {
        if (!session) {
            setLoading(false);
            return undefined;
        }
        let active = true;
        setLoading(true);
        loadSettings().catch(() => {});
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
    }, [load, loadSettings, session]);

    useEffect(() => {
        const feed = feedRef.current;
        if (feed) feed.scrollTop = feed.scrollHeight;
    }, [items]);

    // Permalink: #newswire-<publicId> abre el canal y resalta el mensaje.
    useEffect(() => {
        const match = window.location.hash.match(/^#newswire-([0-9a-f-]{36})$/i);
        if (!match || items.length === 0) return undefined;
        const target = document.getElementById(`newswire-${match[1]}`);
        if (!target) return undefined;
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        setHighlightId(match[1]);
        const timer = setTimeout(() => setHighlightId(""), 2600);
        return () => clearTimeout(timer);
    }, [items]);

    // Cierra el menú de acciones al clickear en cualquier otro lado.
    useEffect(() => {
        if (!menuFor) return undefined;
        const close = () => setMenuFor("");
        document.addEventListener("click", close);
        return () => document.removeEventListener("click", close);
    }, [menuFor]);

    // Cierra el selector de emojis al clickear en cualquier otro lado.
    useEffect(() => {
        if (!emojiFor) return undefined;
        const close = () => setEmojiFor("");
        document.addEventListener("click", close);
        return () => document.removeEventListener("click", close);
    }, [emojiFor]);

    // Con el panel del dueño abierto, carga los usuarios del reino para buscarlos.
    useEffect(() => {
        if (!settingsOpen || !isOwner) return undefined;
        let active = true;
        fetchRealmUsers()
            .then((data) => {
                if (active) setRealmUsers(Array.isArray(data) ? data : []);
            })
            .catch(() => {
                if (active) setRealmUsers([]);
            });
        return () => {
            active = false;
        };
    }, [settingsOpen, isOwner]);

    async function addMember(candidate) {
        if (memberBusy) return;
        setMemberBusy(true);
        setError("");
        try {
            await saveNewswireMember({ userId: candidate.numericId, canPost: true, canReact: true, canVote: true });
            setMemberQuery("");
            await loadSettings();
        } catch (memberError) {
            setError(String(memberError.message || memberError));
        } finally {
            setMemberBusy(false);
        }
    }

    async function updateMember(member, patch) {
        if (memberBusy) return;
        setMemberBusy(true);
        setError("");
        try {
            await saveNewswireMember({
                userId: member.id,
                canPost: patch.canPost ?? member.canPost,
                canReact: patch.canReact ?? member.canReact,
                canVote: patch.canVote ?? member.canVote
            });
            await loadSettings();
        } catch (memberError) {
            setError(String(memberError.message || memberError));
        } finally {
            setMemberBusy(false);
        }
    }

    async function removeMember(member) {
        if (memberBusy) return;
        setMemberBusy(true);
        setError("");
        try {
            const role = String(member.role || "").toLowerCase();
            const roleGrants = Boolean(settings) && (settings.postRoles.includes(role) || settings.reactRoles.includes(role));
            if (roleGrants) {
                // El rol lo readmitiría: se revoca con una fila personal en cero.
                await saveNewswireMember({ userId: member.id, canPost: false, canReact: false, canVote: false });
            } else {
                await removeNewswireMember(member.id);
            }
            await loadSettings();
        } catch (memberError) {
            setError(String(memberError.message || memberError));
        } finally {
            setMemberBusy(false);
        }
    }

    async function handleSend(event) {
        event?.preventDefault();
        if (!permissions.canPost) return;
        const pollPayload = showPoll && poll.question.trim()
            ? { question: poll.question.trim(), options: poll.options.map((option) => option.trim()).filter(Boolean) }
            : undefined;
        if (!text.trim() && !linkUrl.trim() && !pollPayload && !(showImage && imageUrl.trim())) return;
        setBusy(true);
        setError("");
        try {
            await sendRealmMessage({
                body: text,
                linkUrl: showLink ? linkUrl : undefined,
                imageUrl: showImage ? imageUrl : undefined,
                poll: pollPayload
            });
            setText("");
            setLinkUrl("");
            setShowLink(false);
            setImageUrl("");
            setShowImage(false);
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

    // Dueño del mensaje o administración: los mismos permisos que aplica el backend.
    function canManage(entry) {
        return isAdmin || (session?.id != null && Number(entry.authorId) === Number(session.id));
    }

    async function handleShare(entry) {
        const link = messageLink(entry.publicId);
        try {
            await navigator.clipboard.writeText(link);
            setCopiedId(entry.publicId);
            setTimeout(() => setCopiedId(""), 2000);
        } catch {
            window.prompt("Copiá el enlace del mensaje:", link);
        }
    }

    function startEdit(entry) {
        setEditingId(entry.publicId);
        setEditDraft({ body: entry.body || "", imageUrl: entry.imageUrl || "" });
    }

    function cancelEdit() {
        setEditingId("");
        setEditDraft({ body: "", imageUrl: "" });
    }

    async function saveEdit(entry) {
        if (editBusy) return;
        setEditBusy(true);
        setError("");
        try {
            const data = await editRealmMessage(entry.publicId, {
                body: editDraft.body,
                imageUrl: editDraft.imageUrl
            });
            setItems((previous) => previous.map((item) =>
                item.publicId === entry.publicId ? { ...item, ...data.message } : item));
            cancelEdit();
        } catch (editError) {
            setError(String(editError.message || editError));
        } finally {
            setEditBusy(false);
        }
    }

    // File picker del launcher → data URL → /assets del reino → URL http(s).
    async function uploadPickedImage(path, target) {
        setImageUploading(true);
        setError("");
        try {
            const dataUrl = await invoke("read_file_as_data_url", { path });
            const uploaded = await uploadImageAsset(dataUrl);
            if (target === "edit") {
                setEditDraft((previous) => ({ ...previous, imageUrl: uploaded.url }));
            } else {
                setImageUrl(uploaded.url);
                setShowImage(true);
            }
        } catch (uploadError) {
            setError(String(uploadError.message || uploadError));
        } finally {
            setImageUploading(false);
            setFileDialogFor(null);
        }
    }

    function handleKeyDown(event) {
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            handleSend(event);
        }
    }

    // Los spoilers se revelan al click, como en Discord.
    function handleRichClick(event) {
        const spoiler = event.target?.closest?.(".spoiler");
        if (spoiler) {
            spoiler.classList.toggle("revealed");
        }
    }

    function updatePollOption(index, value) {
        setPoll((previous) => ({
            ...previous,
            options: previous.options.map((option, optionIndex) => optionIndex === index ? value : option)
        }));
    }

    const pollTotal = (entry) => (entry.poll?.options || []).reduce((sum, option) => sum + Number(option.votes || 0), 0);

    // Candidatos a agregar: sin uno mismo, sin el Founder y sin quienes ya
    // figuran en la lista (por rol o por permiso personal). Se filtra por
    // nombre, @tag, alias o id.
    const memberIds = new Set(members.map((member) => Number(member.id)));
    const memberSearch = memberQuery.trim().toLowerCase().replace(/^@/, "");
    const candidateUsers = memberSearch
        ? realmUsers.filter((candidate) => {
            const candidateId = Number(candidate.numericId);
            if (candidateId === Number(session?.numericId) || memberIds.has(candidateId)) return false;
            if (String(candidate.role || "").toLowerCase() === "founder") return false;
            const haystack = [candidate.displayName, candidate.username, candidate.alias, candidate.publicId, candidate.id]
                .filter(Boolean)
                .join(" ")
                .toLowerCase();
            return haystack.includes(memberSearch);
        }).slice(0, 6)
        : [];

    function toggleRole(group, role) {
        setSettings((previous) => {
            if (!previous) return previous;
            const list = previous[group];
            const next = list.includes(role) ? list.filter((entry) => entry !== role) : [...list, role];
            return { ...previous, [group]: next };
        });
    }

    async function handleSaveSettings() {
        if (!settings) return;
        setSettingsBusy(true);
        setError("");
        try {
            const data = await saveNewswireSettings({
                enabled: settings.enabled,
                postRoles: settings.postRoles,
                reactRoles: settings.reactRoles
            });
            setSettings(data.settings);
            await loadSettings();
        } catch (saveError) {
            setError(String(saveError.message || saveError));
        } finally {
            setSettingsBusy(false);
        }
    }

    return (
        <section className={styles.newswire}>
            <header className={styles.channelHead}>
                <div className={styles.channelHeadText}>
                    <h1 className={styles.channelTitle}>Prisma Newswire</h1>
                    <p className={styles.channelSubtitle}>
                        Comunicados oficiales.
                        {isOwner && <span className={styles.ownerTag}> · dueño del reino</span>}
                    </p>
                </div>
                {isOwner && (
                    <button
                        type="button"
                        className={styles.settingsToggle}
                        onClick={() => setSettingsOpen((value) => !value)}
                        aria-expanded={settingsOpen}
                        aria-label="Configurar el Newswire"
                        title="Configurar el Newswire"
                    >
                        ⚙
                    </button>
                )}
            </header>

            {settingsOpen && settings && (
                <div className={styles.settingsPanel}>
                    <div className={styles.settingsHead}>
                        <h2 className={styles.settingsTitle}>Configuración del Newswire</h2>
                        <label className={styles.settingsSwitch}>
                            <input
                                type="checkbox"
                                checked={settings.enabled}
                                onChange={(event) => setSettings((previous) => ({ ...previous, enabled: event.target.checked }))}
                            />
                            Canal habilitado
                        </label>
                    </div>
                    <div className={styles.settingsGroups}>
                        <div className={styles.settingsGroup}>
                            <span className={styles.settingsLabel}>Pueden publicar</span>
                            {NEWSWIRE_ROLES.filter(([role]) => role !== "founder").map(([role, label]) => (
                                <label key={`post-${role}`} className={styles.roleToggle}>
                                    <input
                                        type="checkbox"
                                        checked={settings.postRoles.includes(role)}
                                        onChange={() => toggleRole("postRoles", role)}
                                    />
                                    {label}
                                </label>
                            ))}
                            <span className={styles.settingsHint}>El Founder siempre puede publicar.</span>
                        </div>
                        <div className={styles.settingsGroup}>
                            <span className={styles.settingsLabel}>Pueden reaccionar y votar</span>
                            {NEWSWIRE_ROLES.map(([role, label]) => (
                                <label key={`react-${role}`} className={styles.roleToggle}>
                                    <input
                                        type="checkbox"
                                        checked={settings.reactRoles.includes(role)}
                                        onChange={() => toggleRole("reactRoles", role)}
                                    />
                                    {label}
                                </label>
                            ))}
                        </div>
                    </div>
                    <div className={styles.settingsActions}>
                        <button type="button" className={styles.sendButton} disabled={settingsBusy} onClick={handleSaveSettings}>
                            {settingsBusy ? "…" : "Guardar"}
                        </button>
                    </div>

                    <div className={styles.settingsGroup}>
                        <span className={styles.settingsLabel}>Personas con acceso</span>
                        <input
                            className={styles.input}
                            placeholder="Buscar usuario por nombre o @tag…"
                            value={memberQuery}
                            onChange={(event) => setMemberQuery(event.target.value)}
                        />
                        {memberQuery.trim() && (
                            <div className={styles.memberResults}>
                                {candidateUsers.map((candidate) => (
                                    <button
                                        key={candidate.id}
                                        type="button"
                                        className={styles.memberResult}
                                        onClick={() => addMember(candidate)}
                                        disabled={memberBusy}
                                    >
                                        {candidate.displayName || candidate.username}
                                        <span>@{candidate.publicId || candidate.id}</span>
                                    </button>
                                ))}
                                {candidateUsers.length === 0 && <span className={styles.settingsHint}>Sin coincidencias.</span>}
                            </div>
                        )}
                        {members.map((member) => (
                            <div key={member.id} className={styles.memberRow}>
                                <span className={styles.memberName}>
                                    {member.displayName || member.username}
                                    <span>@{member.publicId}</span>
                                    <span className={styles.memberRole}>
                                        {member.role}{member.overridden ? " · personal" : ""}
                                    </span>
                                    {member.overridden && !member.canPost && !member.canReact && !member.canVote && (
                                        <span className={styles.memberBlocked}>bloqueado</span>
                                    )}
                                </span>
                                <label className={styles.roleToggle}>
                                    <input
                                        type="checkbox"
                                        checked={member.canPost}
                                        onChange={() => updateMember(member, { canPost: !member.canPost })}
                                    />
                                    Publicar
                                </label>
                                <label className={styles.roleToggle}>
                                    <input
                                        type="checkbox"
                                        checked={member.canReact}
                                        onChange={() => updateMember(member, { canReact: !member.canReact })}
                                    />
                                    Reaccionar
                                </label>
                                <label className={styles.roleToggle}>
                                    <input
                                        type="checkbox"
                                        checked={member.canVote}
                                        onChange={() => updateMember(member, { canVote: !member.canVote })}
                                    />
                                    Votar
                                </label>
                                <button type="button" className={styles.smallButton} onClick={() => removeMember(member)} disabled={memberBusy}>
                                    Quitar
                                </button>
                            </div>
                        ))}
                        {members.length === 0 && <span className={styles.settingsHint}>Nadie agregado todavía.</span>}
                    </div>
                </div>
            )}

            <div className={styles.feed} ref={feedRef}>
                {loading && <p className={styles.empty}>Cargando el canal…</p>}
                {!loading && items.length === 0 && (
                    <p className={styles.empty}>Todavía no hay publicaciones en el Newswire.</p>
                )}
                {items.map((entry) => (
                    <article
                        key={entry.publicId}
                        id={`newswire-${entry.publicId}`}
                        className={highlightId === entry.publicId ? `${styles.message} ${styles.messageHighlight}` : styles.message}
                    >
                        <AuthorAvatar entry={entry} />
                        <div className={styles.messageBody}>
                            <div className={styles.authorLine}>
                                <span className={styles.author}>{entry.authorName || entry.author || "Administración"}</span>
                                <span className={styles.time}>{formatTime(entry.createdAt)}</span>
                                {entry.editedAt && <span className={styles.time}>(editado)</span>}
                                {entry.authorRole === "Founder" && <span className={`${styles.adminTag} ${styles.founderTag}`}>fundador</span>}
                                {entry.authorRole === "administrator" && <span className={styles.adminTag}>admin</span>}
                                <span className={styles.menuWrap}>
                                    <button
                                        type="button"
                                        className={styles.menuButton}
                                        aria-label="Acciones del mensaje"
                                        aria-haspopup="menu"
                                        aria-expanded={menuFor === entry.publicId}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            setMenuFor(menuFor === entry.publicId ? "" : entry.publicId);
                                        }}
                                    >
                                        <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
                                            <circle cx="3" cy="8" r="1.4" />
                                            <circle cx="8" cy="8" r="1.4" />
                                            <circle cx="13" cy="8" r="1.4" />
                                        </svg>
                                    </button>
                                    {menuFor === entry.publicId && (
                                        <span className={styles.messageMenu} role="menu" onClick={(event) => event.stopPropagation()}>
                                            <button type="button" role="menuitem" className={styles.messageMenuItem} onClick={() => { setMenuFor(""); handleShare(entry); }}>
                                                {copiedId === entry.publicId ? "Enlace copiado" : "Compartir"}
                                            </button>
                                            {canManage(entry) && (
                                                <button type="button" role="menuitem" className={styles.messageMenuItem} onClick={() => { setMenuFor(""); startEdit(entry); }}>
                                                    Editar
                                                </button>
                                            )}
                                            {canManage(entry) && (
                                                <button type="button" role="menuitem" className={`${styles.messageMenuItem} ${styles.messageMenuItemDanger}`} onClick={() => { setMenuFor(""); handleDelete(entry); }}>
                                                    Eliminar
                                                </button>
                                            )}
                                        </span>
                                    )}
                                </span>
                            </div>
                            {editingId === entry.publicId ? (
                                <div className={styles.editBox}>
                                    <textarea
                                        className={styles.textarea}
                                        rows={3}
                                        value={editDraft.body}
                                        onChange={(event) => setEditDraft((previous) => ({ ...previous, body: event.target.value }))}
                                    />
                                    <div className={styles.editRow}>
                                        <input
                                            className={styles.input}
                                            placeholder="URL de imagen (vacío para quitarla)"
                                            value={editDraft.imageUrl}
                                            onChange={(event) => setEditDraft((previous) => ({ ...previous, imageUrl: event.target.value }))}
                                        />
                                        <button type="button" className={styles.smallButton} onClick={() => setFileDialogFor("edit")} disabled={imageUploading}>
                                            {imageUploading ? "…" : "Archivo…"}
                                        </button>
                                    </div>
                                    {editDraft.imageUrl && <img src={editDraft.imageUrl} alt="" className={styles.image} />}
                                    <div className={styles.editActions}>
                                        <button type="button" className={styles.smallButton} onClick={cancelEdit}>Cancelar</button>
                                        <button type="button" className={styles.sendButton} onClick={() => saveEdit(entry)} disabled={editBusy}>
                                            {editBusy ? "…" : "Guardar"}
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <>
                                    {entry.title && <p className={styles.messageTitle}>{entry.title}</p>}
                                    {entry.body && (
                                        <div
                                            className={`${styles.text} ${styles.richText}`}
                                            onClick={handleRichClick}
                                            dangerouslySetInnerHTML={{ __html: renderSocialContent(newswireMarkdown(entry.body)) }}
                                        />
                                    )}
                                    {entry.imageUrl && <img src={entry.imageUrl} alt="" className={styles.image} />}
                                </>
                            )}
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
                                {permissions.canReact && QUICK_REACTIONS.filter((emoji) =>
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
                                {permissions.canReact && (
                                    <button
                                        type="button"
                                        className={`${styles.reaction} ${styles.quick}`}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            if (emojiFor === entry.publicId) {
                                                setEmojiFor("");
                                                return;
                                            }
                                            setEmojiAnchor(event.currentTarget.getBoundingClientRect());
                                            setEmojiFor(entry.publicId);
                                        }}
                                        aria-label="Más reacciones"
                                        aria-expanded={emojiFor === entry.publicId}
                                        title="Más reacciones"
                                    >
                                        +
                                    </button>
                                )}
                            </div>
                        </div>
                    </article>
                ))}
            </div>

            {error && <p className={styles.error} role="alert">{error}</p>}

            {permissions.canPost ? (
                <form className={styles.composer} onSubmit={handleSend}>
                    {showGif && (
                        <GifPicker
                            onPick={(gif) => {
                                setImageUrl(gif.url);
                                setShowImage(true);
                                setShowGif(false);
                            }}
                            onClose={() => setShowGif(false)}
                        />
                    )}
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
                    {showImage && (
                        <div className={styles.editRow}>
                            <input
                                className={styles.input}
                                placeholder="https://imagen…"
                                maxLength={2048}
                                value={imageUrl}
                                onChange={(event) => setImageUrl(event.target.value)}
                            />
                            <button type="button" className={styles.smallButton} onClick={() => setFileDialogFor("compose")} disabled={imageUploading}>
                                {imageUploading ? "…" : "Archivo…"}
                            </button>
                        </div>
                    )}
                    {showImage && imageUrl && <img src={imageUrl} alt="" className={styles.image} />}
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
                        <button type="button" className={styles.toolButton} onClick={() => setShowImage((value) => !value)}>
                            {showImage ? "Quitar imagen" : "Imagen"}
                        </button>
                        <button type="button" className={styles.toolButton} onClick={() => setShowGif((value) => !value)}>
                            {showGif ? "Cerrar GIFs" : "GIF"}
                        </button>
                    </div>
                </form>
            ) : (
                <p className={styles.readOnly}>
                    Sólo la administración del reino puede publicar en este canal.
                </p>
            )}

            {fileDialogFor && (
                <CustomFileDialog
                    title="Selecciona una imagen"
                    filters={IMAGE_FILTERS}
                    onSelect={(path) => uploadPickedImage(path, fileDialogFor)}
                    onCancel={() => setFileDialogFor(null)}
                />
            )}

            {/* El selector de emojis vive en un portal fijo: por encima del
                sidebar y fuera del recorte del feed con scroll. */}
            {emojiFor && emojiAnchor && createPortal(
                <div
                    className={styles.emojiPortal}
                    style={{
                        left: Math.max(8, Math.min(emojiAnchor.left, window.innerWidth - 316)),
                        top: Math.max(8, Math.min(emojiAnchor.bottom + 6, window.innerHeight - 320))
                    }}
                    onClick={(event) => event.stopPropagation()}
                >
                    <EmojiPicker
                        onPick={(emoji) => {
                            const target = items.find((item) => item.publicId === emojiFor);
                            if (target) {
                                handleReaction(target, emoji);
                            }
                            setEmojiFor("");
                        }}
                        onClose={() => setEmojiFor("")}
                    />
                </div>,
                document.body
            )}
        </section>
    );
}
