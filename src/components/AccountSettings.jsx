import { useEffect, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import { fetchProfile, mapApiError, updateAccountPassword } from "../utils/creatorApi.js";
import { resolveDynamicRole, roleLabel } from "../utils/roles.js";
import styles from "./AccountSettings.module.css";

const STATUS_LABELS = {
    active: "accountSettings.statusActive",
    inactive: "accountSettings.statusInactive",
    suspended: "accountSettings.statusSuspended"
};

function BackIcon() {
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 12H5" />
            <path d="M12 19l-7-7 7-7" />
        </svg>
    );
}

function formatDate(value, language = "es") {
    const time = Date.parse(value || "");
    if (!Number.isFinite(time)) {
        return "—";
    }
    return new Date(time).toLocaleDateString(language, { day: "2-digit", month: "2-digit", year: "numeric" });
}

// Configuración de la cuenta del PCN: estado de la cuenta, contraseña y
// sesión. La identidad pública (nombre, foto, banner, descripción y
// privacidad del perfil) NO vive acá: se edita desde el perfil.
export default function AccountSettings({ session, onBack, onLogout, onEditProfile, hasPublishedProject = false, isTesting = false }) {

    const { t, language } = useLanguage();    const targetId = session?.id ?? null;
    const [profile, setProfile] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [passwordError, setPasswordError] = useState("");
    const [notice, setNotice] = useState("");

    useEffect(() => {
        if (targetId == null) {
            setLoading(false);
            return undefined;
        }
        let cancelled = false;
        setLoading(true);
        fetchProfile(targetId, session?.username)
            .then((result) => {
                if (!cancelled) {
                    setProfile(result?.profile || null);
                }
            })
            .catch((loadError) => {
                if (!cancelled) {
                    setLoadError(mapApiError(loadError));
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setLoading(false);
                }
            });
        return () => { cancelled = true; };
    }, [targetId, session?.username]);

    async function handlePasswordSubmit(event) {
        event.preventDefault();
        if (busy) {
            return;
        }
        if (newPassword.length < 6) {
            setPasswordError(t("accountSettings.newPasswordTooShort"));
            setNotice("");
            return;
        }
        if (newPassword !== confirmPassword) {
            setPasswordError(t("accountSettings.passwordMismatch"));
            setNotice("");
            return;
        }
        setBusy(true);
        setPasswordError("");
        setNotice("");
        try {
            await updateAccountPassword(targetId, session.username, { currentPassword, newPassword });
            setCurrentPassword("");
            setNewPassword("");
            setConfirmPassword("");
            setNotice(t("accountSettings.passwordUpdated"));
        } catch (saveError) {
            setPasswordError(mapApiError(saveError));
        } finally {
            setBusy(false);
        }
    }

    const statusKey = String(profile?.status || (profile?.activated === false ? "inactive" : "active")).toLowerCase();
    const accountState = profile?.activated === false || statusKey === "inactive"
        ? "inactive"
        : statusKey === "suspended" ? "suspended" : "active";

    return (
        <div className={styles.page}>
            <header className={styles.pageHead}>
                <button type="button" className={styles.backButton} onClick={onBack}>
                    <BackIcon />
                    Volver
                </button>
            </header>

            <div className={styles.intro}>
                <h2 className={styles.introTitle}>{t("accountSettings.title")}</h2>
                <p className={styles.introSubtitle}>
                    {t("accountSettings.subtitle")}
                    {t("accountSettings.subtitle2")}
                </p>
            </div>

            {loadError && <p className={styles.error} role="alert">{loadError}</p>}

            <div className={styles.stack}>
                <section className={styles.panel} aria-labelledby="account-status-title">
                    <h3 className={styles.panelTitle} id="account-status-title">{t("accountSettings.statusTitle")}</h3>
                    {loading ? (
                        <p className={styles.hint}>Cargando estado…</p>
                    ) : (
                        <dl className={styles.statusGrid}>
                            <div>
                                <dt>Usuario</dt>
                                <dd>{profile?.username ? `@${profile.username}` : session?.username ? `@${session.username}` : "—"}</dd>
                            </div>
                            <div>
                                <dt>Rol</dt>
                                <dd>{roleLabel(resolveDynamicRole(session, { hasPublishedProject, isTesting }))}</dd>
                            </div>
                            <div>
                                <dt>Estado</dt>
                                <dd>
                                    <span className={`${styles.statusBadge} ${styles[`status-${accountState}`]}`}>
                                        {t(STATUS_LABELS[accountState])}
                                    </span>
                                </dd>
                            </div>
                            <div>
                                <dt>{t("accountSettings.publicId")}</dt>
                                <dd>{profile?.publicId || "—"}</dd>
                            </div>
                            <div>
                                <dt>Miembro desde</dt>
                                <dd>{formatDate(profile?.createdAt, language)}</dd>
                            </div>
                        </dl>
                    )}
                </section>

                <section className={styles.panel} aria-labelledby="account-security-title">
                    <h3 className={styles.panelTitle} id="account-security-title">Seguridad</h3>
                    <p className={styles.hint}>{t("accountSettings.passwordHint")}</p>
                    <form className={styles.form} onSubmit={handlePasswordSubmit}>
                        <label className={styles.field}>
                            <span className={styles.fieldLabel}>{t("accountSettings.currentPassword")}</span>
                            <input
                                className={styles.input}
                                type="password"
                                autoComplete="current-password"
                                value={currentPassword}
                                onChange={(event) => setCurrentPassword(event.target.value)}
                                placeholder={t("accountSettings.currentPassword")}
                            />
                        </label>
                        <label className={styles.field}>
                            <span className={styles.fieldLabel}>{t("accountSettings.newPassword")}</span>
                            <input
                                className={styles.input}
                                type="password"
                                autoComplete="new-password"
                                value={newPassword}
                                onChange={(event) => setNewPassword(event.target.value)}
                                placeholder={t("accountSettings.minCharsPlaceholder")}
                            />
                        </label>
                        <label className={styles.field}>
                            <span className={styles.fieldLabel}>{t("accountSettings.confirmNewPassword")}</span>
                            <input
                                className={styles.input}
                                type="password"
                                autoComplete="new-password"
                                value={confirmPassword}
                                onChange={(event) => setConfirmPassword(event.target.value)}
                                placeholder={t("accountSettings.repeatNewPlaceholder")}
                            />
                        </label>
                        {passwordError && <p className={styles.error} role="alert">{passwordError}</p>}
                        {notice && <p className={styles.notice} role="status">{notice}</p>}
                        <div className={styles.formActions}>
                            <button
                                type="submit"
                                className={styles.saveButton}
                                disabled={busy || !currentPassword || !newPassword || !confirmPassword}
                            >
                                {busy ? t("modconfig.saving") : t("accountSettings.savePassword")}
                            </button>
                        </div>
                    </form>
                </section>

                <section className={styles.panel} aria-labelledby="account-session-title">
                    <h3 className={styles.panelTitle} id="account-session-title">{t("accountSettings.sessionTitle")}</h3>
                    <p className={styles.hint}>
                        {t("accountSettings.signedInAs", { name: session?.displayName || t("accountSettings.yourAccountFallback") })}
                        {session?.username ? ` (@${session.username})` : ""}.
                    </p>
                    <div className={styles.sessionActions}>
                        <button type="button" className={styles.secondaryButton} onClick={onEditProfile}>
                            {t("accountSettings.editPublicProfile")}
                        </button>
                        <button type="button" className={styles.dangerButton} onClick={onLogout}>
                            {t("common.signOut")}
                        </button>
                    </div>
                </section>
            </div>
        </div>
    );
}
