import { useEffect, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import DurationPicker from "./DurationPicker.jsx";
import { fetchGroupSuspension, mapApiError, setGroupSuspension } from "../utils/creatorApi.js";
import { formatRemaining, formatUntil } from "../utils/moderation.js";
import styles from "./Moderation.module.css";

// Suspensión temporal (o permanente) de un grupo: mientras está activo, sus
// miembros no pueden publicar con la identidad del grupo, pero sí desde sus
// perfiles personales.
export default function GroupSuspensionModal({ groupKey, name, currentUntil: initialUntil = null, isSuspended: initialSuspended = false, session, onClose, onChanged }) {

    const { t, language } = useLanguage();    const [duration, setDuration] = useState(undefined);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [isSuspended, setIsSuspended] = useState(initialSuspended);
    const [currentUntil, setCurrentUntil] = useState(initialUntil);

    useEffect(() => {
        let cancelled = false;
        fetchGroupSuspension(groupKey, session?.username)
            .then((result) => {
                if (!cancelled) {
                    setIsSuspended(Boolean(result?.suspended));
                    setCurrentUntil(result?.until || null);
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [groupKey, session?.username]);

    async function submitSuspend() {
        if (busy) {
            return;
        }
        setBusy(true);
        setError("");
        try {
            await setGroupSuspension(groupKey, session.username, {
                suspended: true,
                until: duration ?? null,
                name
            });
            onChanged?.();
            onClose?.();
        } catch (saveError) {
            setError(mapApiError(saveError));
        } finally {
            setBusy(false);
        }
    }

    async function submitLift() {
        if (busy) {
            return;
        }
        setBusy(true);
        setError("");
        try {
            await setGroupSuspension(groupKey, session.username, { suspended: false, name });
            onChanged?.();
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
                aria-label={t("moderation.groupSuspensionAria", { name })}
                onClick={(event) => event.stopPropagation()}
            >
                <div className={styles.panelHead}>
                    <div>
                        <h3 className={styles.panelTitle}>{t("moderation.groupSuspensionTitle")}</h3>
                        <p className={styles.panelSubtitle}>
                            {t("moderation.groupSuspensionDesc", { name })}
                        </p>
                    </div>
                    <button type="button" className={styles.closeButton} onClick={onClose} aria-label={t("common.close")}>✕</button>
                </div>

                {isSuspended && (
                    <p className={styles.error} role="status">
                        {t("moderation.suspendedUntil", { until: t(formatUntil(currentUntil, language)), remaining: t(formatRemaining(currentUntil)) })}
                    </p>
                )}

                <DurationPicker label={t("moderation.suspensionDuration")} value={duration} onChange={setDuration} />

                {error && <p className={styles.error} role="alert">{error}</p>}

                <div className={styles.actions}>
                    <button type="button" className={styles.secondaryButton} onClick={onClose}>
                        {t("common.cancel")}
                    </button>
                    {isSuspended && (
                        <button type="button" className={styles.secondaryButton} disabled={busy} onClick={submitLift}>
                            {t("moderation.liftSuspension")}
                        </button>
                    )}
                    <button
                        type="button"
                        className={styles.primaryButton}
                        disabled={busy || duration === undefined}
                        onClick={submitSuspend}
                    >
                        {busy ? t("modconfig.saving") : isSuspended ? t("moderation.rescheduleSuspension") : t("moderation.suspendGroup")}
                    </button>
                </div>
            </div>
        </div>
    );
}
