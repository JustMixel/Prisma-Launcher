import { useEffect, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import { fetchProfile, mapApiError, updateProfile } from "../utils/creatorApi.js";
import { resolveDynamicRole, roleLabel } from "../utils/roles.js";
import { normalizedPrivacy } from "../utils/profile.js";
import { readSetting, writeSetting, SETTINGS_KEYS } from "../utils/settings.js";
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

// Configuración de la cuenta del PCN: estado, privacidad e interacción y
// sesión. La identidad pública y la contraseña se editan desde el perfil
// (§7 small_notes): acá no se duplica ninguna de las dos.
export default function AccountSettings({ session, onBack, onLogout, onEditProfile, hasPublishedProject = false, isTesting = false, creatorSince = null }) {

    const { t, language } = useLanguage();
    const targetId = session?.id ?? null;
    const [profile, setProfile] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [privacy, setPrivacy] = useState(() => normalizedPrivacy(null));
    const [privacyBusy, setPrivacyBusy] = useState(false);
    const [privacyError, setPrivacyError] = useState("");
    const [privacyNotice, setPrivacyNotice] = useState("");
    // Preferencia local del badge del botón PCN (§ notificaciones).
    const [badgeNotifications, setBadgeNotifications] = useState(
        () => readSetting(SETTINGS_KEYS.pcnBadgeNotifications) !== "false"
    );
    const [autoResumeUploads, setAutoResumeUploads] = useState(
        () => readSetting(SETTINGS_KEYS.pcnAutoResumeUploads) !== "false"
    );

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
                    setPrivacy(normalizedPrivacy(result?.profile?.privacy));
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

    async function handlePrivacySave() {
        if (privacyBusy || targetId == null) {
            return;
        }
        setPrivacyBusy(true);
        setPrivacyError("");
        setPrivacyNotice("");
        try {
            await updateProfile(targetId, session.username, { privacy });
            setPrivacyNotice(t("accountSettings.privacySaved"));
        } catch (saveError) {
            setPrivacyError(mapApiError(saveError));
        } finally {
            setPrivacyBusy(false);
        }
    }

    function toggleBadgeNotifications(next) {
        writeSetting(SETTINGS_KEYS.pcnBadgeNotifications, String(next));
        setBadgeNotifications(next);
        window.dispatchEvent(new CustomEvent("prisma-pcn-badge-setting", { detail: next }));
    }

    function toggleAutoResumeUploads(next) {
        writeSetting(SETTINGS_KEYS.pcnAutoResumeUploads, String(next));
        setAutoResumeUploads(next);
    }

    function renderPrivacyToggle(key, label, hint) {
        return (
            <label className={styles["privacy-row"]} key={key}>
                <input
                    type="checkbox"
                    checked={privacy[key]}
                    onChange={(event) => setPrivacy((previous) => ({ ...previous, [key]: event.target.checked }))}
                />
                <span>
                    <strong>{label}</strong>
                    <small>{hint}</small>
                </span>
            </label>
        );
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
                            {creatorSince && (
                                <div>
                                    <dt>{t("accountSettings.creatorSince")}</dt>
                                    <dd>{formatDate(creatorSince, language)}</dd>
                                </div>
                            )}
                        </dl>
                    )}
                </section>

                <section className={styles.panel} aria-labelledby="account-privacy-title">
                    <h3 className={styles.panelTitle} id="account-privacy-title">{t("accountSettings.privacyTitle")}</h3>
                    {renderPrivacyToggle("showBio", t("profile.showBio"), t("profile.showBioHint"))}
                    {renderPrivacyToggle("showFollowers", t("profile.showFollowers"), t("profile.showFollowersHint"))}
                    {renderPrivacyToggle("allowComments", t("profile.allowComments"), t("profile.allowCommentsHint"))}
                    {renderPrivacyToggle("allowGroupInvites", t("profile.allowGroupInvites"), t("profile.allowGroupInvitesHint"))}
                    {renderPrivacyToggle("allowTestingInvites", t("profile.allowTestingInvites"), t("profile.allowTestingInvitesHint"))}
                    <label className={styles["privacy-row"]}>
                        <input
                            type="checkbox"
                            checked={badgeNotifications}
                            onChange={(event) => toggleBadgeNotifications(event.target.checked)}
                        />
                        <span>
                            <strong>{t("accountSettings.badgeNotifications")}</strong>
                            <small>{t("accountSettings.badgeNotificationsHint")}</small>
                        </span>
                    </label>
                    <label className={styles["privacy-row"]}>
                        <input
                            type="checkbox"
                            checked={autoResumeUploads}
                            onChange={(event) => toggleAutoResumeUploads(event.target.checked)}
                        />
                        <span>
                            <strong>{t("accountSettings.autoResumeUploads")}</strong>
                            <small>{t("accountSettings.autoResumeUploadsHint")}</small>
                        </span>
                    </label>
                    {privacyError && <p className={styles.error} role="alert">{privacyError}</p>}
                    {privacyNotice && <p className={styles.notice} role="status">{privacyNotice}</p>}
                    <div className={styles.formActions}>
                        <button
                            type="button"
                            className={styles.saveButton}
                            onClick={handlePrivacySave}
                            disabled={privacyBusy || loading}
                        >
                            {privacyBusy ? t("modconfig.saving") : t("accountSettings.privacySave")}
                        </button>
                    </div>
                </section>

                <section className={styles.panel} aria-labelledby="account-session-title">
                    <h3 className={styles.panelTitle} id="account-session-title">{t("accountSettings.sessionTitle")}</h3>
                    <p className={styles.hint}>
                        {t("accountSettings.signedInAs", { name: session?.displayName || t("accountSettings.yourAccountFallback") })}
                        {profile?.publicId || session?.username ? ` (@${profile?.publicId || session.username})` : ""}.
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
