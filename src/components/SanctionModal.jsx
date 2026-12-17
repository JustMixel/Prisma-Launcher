import { useEffect, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import DurationPicker from "./DurationPicker.jsx";
import { fetchProfile, mapApiError, updateUserSanctions } from "../utils/creatorApi.js";
import { SANCTION_ACTIONS, formatRemaining, formatUntil } from "../utils/moderation.js";
import styles from "./Moderation.module.css";

// Sanciones granulares por acción de PCN: cada checkbox restringe una sola
// acción, con duración propia (o la común aplicada a todas las marcadas).
// Las no marcadas quedan disponibles; desmarcar una restringida la levanta.
export default function SanctionModal({ user, session, onClose, onApplied }) {

    const { t, language } = useLanguage();    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [current, setCurrent] = useState({});
    const [draft, setDraft] = useState({});
    const [commonDuration, setCommonDuration] = useState(undefined);

    useEffect(() => {
        let cancelled = false;
        fetchProfile(user.id, session?.username)
            .then((result) => {
                if (cancelled) {
                    return;
                }
                const sanctions = result?.profile?.sanctions || {};
                setCurrent(sanctions);
                const initial = {};
                for (const action of SANCTION_ACTIONS) {
                    if (sanctions[action.key]) {
                        initial[action.key] = sanctions[action.key].until ?? null;
                    }
                }
                setDraft(initial);
            })
            .catch((loadError) => {
                if (!cancelled) {
                    setError(mapApiError(loadError));
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setLoading(false);
                }
            });
        return () => { cancelled = true; };
    }, [user.id, session?.username]);

    const checkedActions = SANCTION_ACTIONS.filter((action) => action.key in draft);

    function toggleAction(key, checked) {
        setDraft((previous) => {
            const next = { ...previous };
            if (checked) {
                next[key] = null;
            } else {
                delete next[key];
            }
            return next;
        });
    }

    function applyCommon() {
        if (commonDuration === undefined || checkedActions.length === 0) {
            return;
        }
        setDraft((previous) => {
            const next = { ...previous };
            for (const action of checkedActions) {
                next[action.key] = commonDuration;
            }
            return next;
        });
    }

    async function handleSubmit(event) {
        event.preventDefault();
        if (busy) {
            return;
        }
        const sanctions = {};
        for (const action of SANCTION_ACTIONS) {
            if (action.key in draft) {
                sanctions[action.key] = { until: draft[action.key] ?? null };
            } else if (current[action.key]) {
                sanctions[action.key] = null;
            }
        }
        setBusy(true);
        setError("");
        try {
            await updateUserSanctions(user.id, session.username, sanctions);
            onApplied?.();
            onClose?.();
        } catch (saveError) {
            setError(mapApiError(saveError));
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className={styles.overlay} role="presentation" onClick={onClose}>
            <div
                className={styles.panel}
                role="dialog"
                aria-modal="true"
                aria-label={t("moderation.sanctionAria", { name: user.displayName || user.username })}
                onClick={(event) => event.stopPropagation()}
            >
                <div className={styles.panelHead}>
                    <div>
                        <h3 className={styles.panelTitle}>{t("moderation.sanctionTitle")}</h3>
                        <p className={styles.panelSubtitle}>
                            {t("moderation.sanctionIntro", { name: user.displayName || user.username })}
                            {user.username ? ` (@${user.username})` : ""}{t("moderation.sanctionIntroRest")}
                        </p>
                    </div>
                    <button type="button" className={styles.closeButton} onClick={onClose} aria-label={t("common.close")}>✕</button>
                </div>

                {loading ? (
                    <p className={styles.emptyText}>{t("moderation.loadingSanctions")}</p>
                ) : (
                    <form onSubmit={handleSubmit}>
                        <div className={styles.commonDuration}>
                            <DurationPicker
                                label={t("moderation.commonDuration")}
                                value={commonDuration}
                                onChange={setCommonDuration}
                            />
                            <button
                                type="button"
                                className={styles.applyCommon}
                                disabled={commonDuration === undefined || checkedActions.length === 0}
                                onClick={applyCommon}
                            >
                                {t("moderation.applyToChecked")}
                            </button>
                        </div>

                        {SANCTION_ACTIONS.map((action) => {
                            const checked = action.key in draft;
                            const existing = current[action.key];
                            return (
                                <div key={action.key} className={styles.actionRow}>
                                    <label className={styles.actionCheck}>
                                        <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={(event) => toggleAction(action.key, event.target.checked)}
                                        />
                                        <span>
                                            <strong>{t(action.labelKey)}</strong>
                                            <small>{t(action.hintKey)}</small>
                                            {existing && (
                                                <small className={styles.actionCurrent}>
                                                    {t("moderation.restrictedUntil", { until: t(formatUntil(existing.until, language)), remaining: t(formatRemaining(existing.until)) })}
                                                </small>
                                            )}
                                        </span>
                                    </label>
                                    {checked && (
                                        <DurationPicker
                                            label={t("moderation.thisDuration")}
                                            value={draft[action.key]}
                                            onChange={(value) => setDraft((previous) => ({ ...previous, [action.key]: value }))}
                                        />
                                    )}
                                </div>
                            );
                        })}

                        {error && <p className={styles.error} role="alert">{error}</p>}

                        <div className={styles.actions}>
                            <button type="button" className={styles.secondaryButton} onClick={onClose}>
                                Cancelar
                            </button>
                            <button type="submit" className={styles.primaryButton} disabled={busy}>
                                {busy ? "Aplicando…" : "Aplicar sanciones"}
                            </button>
                        </div>
                    </form>
                )}
            </div>
        </div>
    );
}
