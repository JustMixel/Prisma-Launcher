import { useEffect, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import { invoke } from "@tauri-apps/api/core";
import CustomFileDialog, { IMAGE_FILTERS } from "./CustomFileDialog.jsx";
import ImageCropperDialog from "./ImageCropperDialog.jsx";
import { fetchProfile, mapApiError, updateAccountPassword, updateProfile, updatePublicId } from "../utils/creatorApi.js";
import { getSession, saveSession } from "../utils/session.js";
import { writeStoredPicture } from "../utils/profilePicture.js";
import { PROFILE_BIO_MAX, PROFILE_NAME_MAX, initialsFor } from "../utils/profile.js";
import {
    PROFILE_IMAGE_READ_ERROR,
    readImageFile,
    validateProfileImage
} from "../utils/profileAssets.js";
import { boundedImageDataUrl } from "../utils/imageResize.js";
import styles from "./ProfileEditor.module.css";

function basename(path) {
    const clean = String(path || "").replace(/[\\/]+$/, "");
    return clean.split(/[\\/]/).pop() || clean;
}

// DATETIME de MySQL (dateStrings) sin zona: se interpreta como UTC.
function parseUtc(value) {
    if (!value) {
        return Number.NaN;
    }
    const text = String(value);
    return Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text)
        ? `${text.replace(" ", "T")}Z`
        : text);
}

const PUBLIC_ID_CHANGE_MS = 30 * 24 * 60 * 60 * 1000;

function ImageIcon() {
    return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="1" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <path d="M21 15 16 10 5 21" />
        </svg>
    );
}

function BackIcon() {
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 12H5" />
            <path d="M12 19l-7-7 7-7" />
        </svg>
    );
}

export default function ProfileEditor({ session, profileId, onBack, onSaved }) {

    const { t, language } = useLanguage();    const targetId = profileId ?? session?.id ?? null;

    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [displayName, setDisplayName] = useState("");
    const [username, setUsername] = useState("");
    const [bio, setBio] = useState("");
    const [images, setImages] = useState({ avatar: "", banner: "" });
    const [imageNames, setImageNames] = useState({ avatar: "", banner: "" });
    const [imageErrors, setImageErrors] = useState({ avatar: "", banner: "" });
    const [avatarDirty, setAvatarDirty] = useState(false);
    const [assetDialog, setAssetDialog] = useState(null);
    // Recorte del asset elegido: se elige área y zoom antes de validarlo.
    const [cropDialog, setCropDialog] = useState(null);
    // Cambio de contraseña (§7.1 small_notes): vive acá, en la edición de
    // perfil, no en la configuración del PCN.
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [passwordBusy, setPasswordBusy] = useState(false);
    const [passwordError, setPasswordError] = useState("");
    const [passwordNotice, setPasswordNotice] = useState("");
    // Public ID/Tag (§2.4): identificador público único, cambiable 1/mes.
    const [publicId, setPublicId] = useState("");
    const [newPublicId, setNewPublicId] = useState("");
    const [publicIdChangedAt, setPublicIdChangedAt] = useState(null);
    const [publicIdBusy, setPublicIdBusy] = useState(false);
    const [publicIdError, setPublicIdError] = useState("");
    const [publicIdNotice, setPublicIdNotice] = useState("");

    useEffect(() => {
        if (targetId == null) {
            setError(t("profile.editorResolveError"));
            setLoading(false);
            return undefined;
        }

        let cancelled = false;
        setLoading(true);
        setError("");
        (async () => {
            try {
                const result = await fetchProfile(targetId, session?.username);
                if (cancelled) {
                    return;
                }
                const profile = result?.profile || {};
                setDisplayName(profile.displayName || profile.alias || profile.username || "");
                setUsername(profile.username || "");
                setPublicId(profile.publicId || profile.id || profile.username || "");
                setNewPublicId(profile.publicId || profile.id || profile.username || "");
                setPublicIdChangedAt(profile.publicIdChangedAt || null);
                setBio(profile.bio || "");
                setImages({ avatar: profile.avatar || "", banner: profile.banner || "" });
                setImageNames({ avatar: "", banner: "" });
                setImageErrors({ avatar: "", banner: "" });
                setAvatarDirty(false);
            } catch (loadError) {
                if (!cancelled) {
                    setError(mapApiError(loadError));
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        })();

        return () => { cancelled = true; };
    }, [targetId, session?.username]);

    async function applyImage(kind, path, dataUrl) {
        const validationError = await validateProfileImage(path, dataUrl, kind);
        if (validationError) {
            setImageErrors((previous) => ({ ...previous, [kind]: validationError }));
            return;
        }
        setImages((previous) => ({ ...previous, [kind]: dataUrl }));
        setImageNames((previous) => ({ ...previous, [kind]: basename(path) }));
        setImageErrors((previous) => ({ ...previous, [kind]: "" }));
        if (kind === "avatar") {
            setAvatarDirty(true);
        }
        setError("");
    }

    async function handleImageSelection(kind, path) {
        setAssetDialog(null);
        if (!path) {
            return;
        }
        try {
            const dataUrl = await boundedImageDataUrl(await invoke("read_file_as_data_url", { path }));
            setCropDialog({ kind, path, image: dataUrl });
        } catch {
            setImageErrors((previous) => ({ ...previous, [kind]: PROFILE_IMAGE_READ_ERROR }));
        }
    }

    async function handleDrop(kind, event) {
        event.preventDefault();
        const file = event.dataTransfer?.files?.[0];
        if (!file) {
            return;
        }
        try {
            const dataUrl = await boundedImageDataUrl(await readImageFile(file));
            setCropDialog({ kind, path: file.name, image: dataUrl });
        } catch {
            setImageErrors((previous) => ({ ...previous, [kind]: PROFILE_IMAGE_READ_ERROR }));
        }
    }

    function handleCropConfirm(cropped) {
        if (!cropDialog) {
            return;
        }
        applyImage(cropDialog.kind, cropDialog.path, cropped);
        setCropDialog(null);
    }

    function handleRemoveImage(kind) {
        setImages((previous) => ({ ...previous, [kind]: "" }));
        setImageNames((previous) => ({ ...previous, [kind]: "" }));
        setImageErrors((previous) => ({ ...previous, [kind]: "" }));
        if (kind === "avatar") {
            setAvatarDirty(true);
        }
    }

    async function handleSave(event) {
        event.preventDefault();
        if (busy || !session?.username) {
            return;
        }
        if (imageErrors.avatar || imageErrors.banner) {
            setError(t("profile.editorFixImages"));
            return;
        }

        const nextName = displayName.trim();
        if (!nextName) {
            setError(t("profile.editorNameEmpty"));
            return;
        }
        if (nextName.length > PROFILE_NAME_MAX) {
            setError(t("profile.editorNameTooLong", { max: PROFILE_NAME_MAX }));
            return;
        }

        setBusy(true);
        setError("");
        try {
            await updateProfile(targetId, session.username, {
                displayName: nextName,
                avatar: images.avatar || null,
                banner: images.banner || null,
                bio: bio.slice(0, PROFILE_BIO_MAX)
            });
            const current = getSession();
            if (current && String(current.id) === String(targetId)) {
                saveSession({ ...current, displayName: nextName, avatar: images.avatar || "" });
                if (avatarDirty) {
                    writeStoredPicture(images.avatar || "");
                }
            }
            onSaved?.();
        } catch (saveError) {
            setError(mapApiError(saveError));
        } finally {
            setBusy(false);
        }
    }

    async function handlePasswordSubmit(event) {
        event.preventDefault();
        if (passwordBusy) {
            return;
        }
        if (newPassword.length < 6) {
            setPasswordError(t("accountSettings.newPasswordTooShort"));
            setPasswordNotice("");
            return;
        }
        if (newPassword !== confirmPassword) {
            setPasswordError(t("accountSettings.passwordMismatch"));
            setPasswordNotice("");
            return;
        }
        setPasswordBusy(true);
        setPasswordError("");
        setPasswordNotice("");
        try {
            await updateAccountPassword(targetId, session.username, { currentPassword, newPassword });
            setCurrentPassword("");
            setNewPassword("");
            setConfirmPassword("");
            setPasswordNotice(t("accountSettings.passwordUpdated"));
        } catch (saveError) {
            setPasswordError(mapApiError(saveError));
        } finally {
            setPasswordBusy(false);
        }
    }

    async function handlePublicIdSubmit() {
        if (publicIdBusy || !newPublicId.trim()) {
            return;
        }
        setPublicIdBusy(true);
        setPublicIdError("");
        setPublicIdNotice("");
        try {
            const tag = newPublicId.trim().replace(/^@/, "").toLowerCase();
            const result = await updatePublicId(tag);
            const nextTag = result?.publicId || tag;
            setPublicId(nextTag);
            setNewPublicId(nextTag);
            setPublicIdChangedAt(result?.changedAt || new Date().toISOString());
            const current = getSession();
            if (current) {
                saveSession({
                    ...current,
                    id: nextTag,
                    username: current.username === publicId ? nextTag : current.username
                });
            }
            setPublicIdNotice(t("profile.publicIdChanged"));
        } catch (saveError) {
            setPublicIdError(mapApiError(saveError));
        } finally {
            setPublicIdBusy(false);
        }
    }

    function renderDropzone(kind, title, hint) {
        const selected = Boolean(images[kind]);
        return (
            <div className={styles.assetBlock}>
                <span className={styles.fieldLabel}>{title}</span>
                <div
                    className={styles.dropzone}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => handleDrop(kind, event)}
                >
                    <span className={styles.dropzoneIcon}><ImageIcon /></span>
                    {selected ? (
                        <div className={styles.dropzonePreview}>
                            <img
                                className={kind === "avatar" ? styles.avatarThumbnail : styles.bannerThumbnail}
                                src={images[kind]}
                                alt={t("profile.previewAria", { name: title.toLowerCase() })}
                            />
                            <span className={styles.dropzoneName}>{imageNames[kind] || (kind === "avatar" ? "Imagen actual" : "Banner actual")}</span>
                        </div>
                    ) : (
                        <div className={styles.dropzoneText}>
                            <span>{t("profile.dropImageHere")}</span>
                            <small>{hint}</small>
                        </div>
                    )}
                    <button type="button" className={styles.fileButton} onClick={() => setAssetDialog(kind)}>
                        {selected ? "Reemplazar" : "Seleccionar archivo"}
                    </button>
                    {selected && (
                        <button type="button" className={styles.removeButton} onClick={() => handleRemoveImage(kind)}>
                            Eliminar
                        </button>
                    )}
                </div>
                {imageErrors[kind] && <p className={styles.fieldError}>{imageErrors[kind]}</p>}
            </div>
        );
    }

    if (loading) {
        return <div className={styles.page} aria-busy="true"><p className={styles.loading}>Cargando perfil…</p></div>;
    }

    const nextPublicIdChange = publicIdChangedAt ? parseUtc(publicIdChangedAt) + PUBLIC_ID_CHANGE_MS : null;
    const canChangePublicId = !Number.isFinite(nextPublicIdChange) || nextPublicIdChange <= Date.now();

    return (
        <div className={styles.page}>
            <header className={styles.pageHead}>
                <button type="button" className={styles.backButton} onClick={onBack}>
                    <BackIcon />
                    Volver
                </button>
            </header>

            <div className={styles.intro}>
                <h2 className={styles.introTitle}>Editar Perfil</h2>
                <p className={styles.introSubtitle}>{t("profile.editorIntro")}</p>
            </div>

            {error && <p className={styles.error} role="alert">{error}</p>}

            <div className={styles.columns}>
                <aside className={styles.previewColumn}>
                    <section className={styles.previewCard}>
                        <div className={styles.previewBanner}>
                            {images.banner ? <img src={images.banner} alt="" /> : <span className={styles.previewBannerPlaceholder} aria-hidden="true" />}
                        </div>
                        <div className={styles.previewBody}>
                            <div className={styles.previewAvatar}>
                                {images.avatar
                                    ? <img src={images.avatar} alt="" />
                                    : <span>{initialsFor({ displayName, username })}</span>}
                            </div>
                            <h3 className={styles.previewName}>{displayName || t("profile.yourNameFallback")}</h3>
                            {username && <p className={styles.previewHandle}>@{username}</p>}
                            <p className={styles.previewBio}>{bio.trim() || t("profile.yourBioFallback")}</p>
                        </div>
                    </section>
                </aside>

                <div className={styles.formColumn}>
                <form className={styles.formColumn} onSubmit={handleSave}>
                    <div className={styles.assetRow}>
                        {renderDropzone("avatar", t("profile.profilePhoto"), t("profile.imageFormatsSquare"))}
                        {renderDropzone("banner", "Banner", "PNG, JPG, WEBP o GIF · horizontal · 16:9 o similar")}
                    </div>

                    <label className={styles.field}>
                        <span className={styles.fieldLabel}>Nombre visible</span>
                        <input
                            className={styles.input}
                            type="text"
                            value={displayName}
                            maxLength={PROFILE_NAME_MAX}
                            placeholder={t("profile.publicNamePlaceholder")}
                            onChange={(event) => setDisplayName(event.target.value)}
                        />
                        <span className={styles.counter}>{displayName.length}/{PROFILE_NAME_MAX}</span>
                    </label>

                    <section className={styles.privacySection}>
                        <h3 className={styles.sectionTitle}>{t("profile.publicIdTitle")}</h3>
                        <p>{t("profile.publicIdChangeHint")}</p>
                        <label className={styles.field}>
                            <span className={styles.fieldLabel}>@{publicId}</span>
                            <input
                                className={styles.input}
                                type="text"
                                value={newPublicId}
                                maxLength={32}
                                disabled={!canChangePublicId}
                                placeholder="@tu_tag"
                                onChange={(event) => setNewPublicId(event.target.value)}
                            />
                        </label>
                        {!canChangePublicId && (
                            <p>{t("profile.publicIdNextChange", { date: new Date(nextPublicIdChange).toLocaleDateString(language) })}</p>
                        )}
                        {publicIdError && <p className={styles.error} role="alert">{publicIdError}</p>}
                        {publicIdNotice && <p className={styles.notice} role="status">{publicIdNotice}</p>}
                        <div className={styles.formActions}>
                            <button
                                type="button"
                                className={styles.saveButton}
                                onClick={handlePublicIdSubmit}
                                disabled={!canChangePublicId || publicIdBusy || !newPublicId.trim()}
                            >
                                {publicIdBusy ? t("modconfig.saving") : t("profile.publicIdSave")}
                            </button>
                        </div>
                    </section>

                    <label className={styles.field}>
                        <span className={styles.fieldLabel}>{t("profile.description")}</span>
                        <textarea
                            className={styles.textarea}
                            value={bio}
                            maxLength={PROFILE_BIO_MAX}
                            rows={6}
                            placeholder={t("profile.bioPlaceholder")}
                            onChange={(event) => setBio(event.target.value)}
                        />
                        <span className={styles.counter}>{bio.length}/{PROFILE_BIO_MAX}</span>
                    </label>

                    <section className={styles.privacySection}>
                        <h3 className={styles.sectionTitle}>Seguridad</h3>
                        <p>{t("accountSettings.passwordHint")}</p>
                        <form className={styles.formColumn} onSubmit={handlePasswordSubmit}>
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
                            {passwordNotice && <p className={styles.notice} role="status">{passwordNotice}</p>}
                            <div className={styles.formActions}>
                                <button
                                    type="submit"
                                    className={styles.saveButton}
                                    disabled={passwordBusy || !currentPassword || !newPassword || !confirmPassword}
                                >
                                    {passwordBusy ? t("modconfig.saving") : t("accountSettings.savePassword")}
                                </button>
                            </div>
                        </form>
                    </section>

                    <div className={styles.formActions}>
                        <button type="button" className={styles.cancelButton} onClick={onBack}>Cancelar</button>
                        <button type="submit" className={styles.saveButton} disabled={busy}>
                            {busy ? "Guardando…" : "Guardar"}
                        </button>
                    </div>
                </form>
                </div>
            </div>

            {assetDialog && (
                <CustomFileDialog
                    title={assetDialog === "avatar" ? t("profile.selectProfilePhoto") : t("profile.selectBanner")}
                    filters={IMAGE_FILTERS}
                    onSelect={(path) => handleImageSelection(assetDialog, path)}
                    onCancel={() => setAssetDialog(null)}
                />
            )}

            {cropDialog && (
                <ImageCropperDialog
                    image={cropDialog.image}
                    kind={cropDialog.kind}
                    title={cropDialog.kind === "avatar" ? t("profile.selectProfilePhoto") : t("profile.selectBanner")}
                    onCancel={() => setCropDialog(null)}
                    onConfirm={handleCropConfirm}
                />
            )}
        </div>
    );
}
