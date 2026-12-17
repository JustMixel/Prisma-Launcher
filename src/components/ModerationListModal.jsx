import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import ContextMenu from "./ContextMenu.jsx";
import {
    fetchModeratedMods,
    fetchModeration,
    mapApiError,
    setGroupSuspension,
    setStoreModHidden,
    updateUserStatus
} from "../utils/creatorApi.js";
import { formatRemaining } from "../utils/moderation.js";
import styles from "./Moderation.module.css";

const KIND_TITLES = {
    user: "moderation.kindUser",
    mod: "moderation.kindMod",
    group: "moderation.kindGroup"
};

const STATE_LABELS = {
    banned: "moderation.stateBanned",
    hidden: "moderation.stateHidden",
    deleted: "moderation.stateDeleted",
    suspended: "moderation.stateSuspended",
    "suspended-permanent": "moderation.stateSuspendedPermanent"
};

// Listado de elementos sancionados por el administrador cuyo perfil se
// consulta (no de toda la administración). Búsqueda, selección múltiple y
// menú contextual por fila.
export default function ModerationListModal({ session, profileUser, kind, globalScope = false, onClose, onOpenMod, onOpenGroup, onChanged }) {

    const { t, language } = useLanguage();    const [entries, setEntries] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState(() => new Set());
    const [menu, setMenu] = useState(null);
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const result = globalScope
                ? await fetchModeratedMods(session?.username, query)
                : await fetchModeration(profileUser.id, session?.username, kind, query);
            setEntries(Array.isArray(result?.entries) ? result.entries : []);
        } catch (loadError) {
            setError(mapApiError(loadError));
        } finally {
            setLoading(false);
        }
    }, [globalScope, profileUser?.id, session?.username, kind, query]);

    useEffect(() => {
        const timer = setTimeout(() => { load(); }, query ? 250 : 0);
        return () => clearTimeout(timer);
    }, [load, query]);

    function toggleSelected(targetId) {
        setSelected((previous) => {
            const next = new Set(previous);
            if (next.has(String(targetId))) {
                next.delete(String(targetId));
            } else {
                next.add(String(targetId));
            }
            return next;
        });
    }

    async function runAction(fn, successMessage) {
        if (busy) {
            return;
        }
        setBusy(true);
        setError("");
        setNotice("");
        try {
            await fn();
            setNotice(successMessage);
            setSelected(new Set());
            await load();
            onChanged?.();
        } catch (actionError) {
            setError(mapApiError(actionError));
        } finally {
            setBusy(false);
        }
    }

    function menuItemsFor(entry) {
        if (kind === "user") {
            return [{
                key: "unban",
                label: "Desbanear",
                onClick: () => runAction(
                    () => updateUserStatus(entry.targetId, session.username, "active"),
                    t("moderation.unbannedCount")
                )
            }];
        }
        if (kind === "mod") {
            const items = [{
                key: "open",
                label: t("moderation.viewMod"),
                onClick: () => onOpenMod?.(entry)
            }];
            if (entry.state === "hidden") {
                items.push({
                    key: "unhide",
                    label: t("moderation.unbanMod"),
                    onClick: () => runAction(
                        () => setStoreModHidden(entry.targetId, session.username, false),
                        t("moderation.modRestored")
                    )
                });
            }
            return items;
        }
        return [
            {
                key: "open",
                label: t("moderation.viewGroup"),
                onClick: () => onOpenGroup?.(entry)
            },
            {
                key: "lift",
                label: t("moderation.liftSuspension"),
                onClick: () => runAction(
                    () => setGroupSuspension(entry.targetId, session.username, { suspended: false, name: entry.targetName }),
                    t("moderation.groupLifted")
                )
            }
        ];
    }

    function openMenu(event, entry) {
        event.preventDefault();
        setMenu({ x: event.clientX, y: event.clientY, entry });
    }

    async function unbanSelected() {
        const ids = [...selected];
        await runAction(async () => {
            for (const id of ids) {
                await updateUserStatus(id, session.username, "active");
            }
        }, t("moderation.unbannedCount", { count: ids.length }));
    }

    return (
        <div className={styles.overlay} role="presentation" onClick={onClose}>
            <div
                className={`${styles.panel} ${styles.panelWide}`}
                role="dialog"
                aria-modal="true"
                aria-label={t(KIND_TITLES[kind])}
                onClick={(event) => event.stopPropagation()}
            >
                <div className={styles.panelHead}>
                    <div>
                        <h3 className={styles.panelTitle}>{t(KIND_TITLES[kind])}</h3>
                        <p className={styles.panelSubtitle}>
                            {globalScope
                                ? t("moderation.sanctionedByAny")
                                : <>{t("moderation.sanctionedBy", { name: profileUser.displayName || profileUser.username, handle: profileUser.username ? ` (@${profileUser.username})` : "" })}
                                    {profileUser.username ? ` (@${profileUser.username})` : ""}.</>}
                        </p>
                    </div>
                    <button type="button" className={styles.closeButton} onClick={onClose} aria-label={t("common.close")}>✕</button>
                </div>

                <div className={styles.listToolbar}>
                    <input
                        className={styles.searchInput}
                        type="search"
                        placeholder={t("moderation.searchPlaceholder")}
                        aria-label={t("moderation.searchListAria")}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                    />
                    {kind === "user" && selected.size > 0 && (
                        <button type="button" className={styles.dangerButton} disabled={busy} onClick={unbanSelected}>
                            {t("moderation.unbanSelected", { count: selected.size })}
                        </button>
                    )}
                </div>

                {error && <p className={styles.error} role="alert">{error}</p>}
                {notice && <p className={styles.notice} role="status">{notice}</p>}

                {loading ? (
                    <p className={styles.emptyText}>{t("common.loading")}</p>
                ) : entries.length === 0 ? (
                    <p className={styles.emptyText}>{t("moderation.noSanctionedMatch")}</p>
                ) : (
                    <ul className={styles.entryList}>
                        {entries.map((entry) => (
                            <li key={entry.id} className={styles.entryItem} onContextMenu={(event) => openMenu(event, entry)}>
                                <input
                                    type="checkbox"
                                    aria-label={t("moderation.selectEntryAria", { name: entry.targetName })}
                                    checked={selected.has(String(entry.targetId))}
                                    onChange={() => toggleSelected(entry.targetId)}
                                />
                                <span className={styles.entryMain}>
                                    <span className={styles.entryName}>{entry.targetName}</span>
                                    <span className={styles.entryDetail}>
                                        {entry.detail}
                                        {globalScope && entry.byUsername ? t("moderation.entryBy", { name: entry.byUsername }) : ""}
                                        {entry.until ? t("moderation.entryUntil", { remaining: t(formatRemaining(entry.until)) }) : ""}
                                        {` · ${new Date(entry.at).toLocaleDateString(language)}`}
                                    </span>
                                </span>
                                <span className={`${styles.entryBadge} ${entry.state === "hidden" ? styles.entryBadgeHidden : ""}`}>
                                    {t(STATE_LABELS[entry.state] || entry.state)}
                                </span>
                                <button
                                    type="button"
                                    className={styles.iconButton}
                                    aria-label={t("moderation.entryActionsAria", { name: entry.targetName })}
                                    aria-haspopup="menu"
                                    onClick={(event) => {
                                        const rect = event.currentTarget.getBoundingClientRect();
                                        setMenu({ x: rect.right - 200, y: rect.bottom + 4, entry });
                                    }}
                                >
                                    ⋯
                                </button>
                            </li>
                        ))}
                    </ul>
                )}

                {menu && (
                    <ContextMenu
                        x={menu.x}
                        y={menu.y}
                        items={menuItemsFor(menu.entry)}
                        onClose={() => setMenu(null)}
                    />
                )}
            </div>
        </div>
    );
}
