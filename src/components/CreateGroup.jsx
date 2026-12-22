import { useMemo, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import { invoke } from "@tauri-apps/api/core";
import CustomFileDialog from "./CustomFileDialog.jsx";
import { CREATOR_API, fetchJson, jsonOptions, mapApiError } from "../utils/creatorApi.js";
import { GROUP_DESCRIPTION_MAX, GROUP_NAME_MAX, addInviteSelection, buildCreateGroupPayload, eligibleGroupInvitees, searchGroupInvitees, toggleInviteSelection } from "../utils/groups.js";
import { GROUP_IMAGE_FILTERS, GROUP_IMAGE_READ_ERROR, readImageFile, validateGroupImage } from "../utils/groupAssets.js";
import { boundedImageDataUrl } from "../utils/imageResize.js";
import { uploadImageAsset } from "../utils/creatorApi.js";
import styles from "./CreateGroup.module.css";

function ImageIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="1" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <path d="M21 15 16 10 5 21" />
        </svg>
    );
}

function EyeIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" />
            <circle cx="12" cy="12" r="2.5" />
        </svg>
    );
}

function GroupIcon()
{
    return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
    );
}

function initialsFor(user)
{
    const label = String(user?.displayName || user?.username || "?").trim();
    const parts = label.split(/\s+/).filter(Boolean);
    return (parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : label.slice(0, 2)).toUpperCase();
}

function basename(path)
{
    const clean = String(path || "").replace(/[\\/]+$/, "");
    return clean.split(/[\\/]/).pop() || clean;
}

function CreateGroup({ users = [], session, onBack, onCreated })
{
    const { t, language } = useLanguage();
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [images, setImages] = useState({ logo: "", banner: "" });
    const [imageNames, setImageNames] = useState({ logo: "", banner: "" });
    const [imageErrors, setImageErrors] = useState({ logo: "", banner: "" });
    const [query, setQuery] = useState("");
    const [selectedIds, setSelectedIds] = useState([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [assetDialog, setAssetDialog] = useState(null);
    const [dragKind, setDragKind] = useState("");
    const [createdGroupId, setCreatedGroupId] = useState("");
    const [failedInvitations, setFailedInvitations] = useState([]);

    const invitees = useMemo(() => eligibleGroupInvitees(users, session), [users, session]);
    const visibleInvitees = useMemo(() => {
        if (!query.trim()) {
            return [];
        }
        return searchGroupInvitees(invitees, query)
            .filter((user) => !selectedIds.includes(Number(user.id)));
    }, [invitees, query, selectedIds]);
    const selectedInvitees = invitees.filter((user) => selectedIds.includes(Number(user.id)));

    async function applyImage(kind, path, dataUrl)
    {
        const validationError = await validateGroupImage(path, dataUrl, kind);
        if (validationError) {
            setImageErrors((previous) => ({ ...previous, [kind]: validationError }));
            return;
        }
        setImages((previous) => ({ ...previous, [kind]: dataUrl }));
        setImageNames((previous) => ({ ...previous, [kind]: basename(path) }));
        setImageErrors((previous) => ({ ...previous, [kind]: "" }));
        setError("");
    }

    async function handleImageSelection(kind, path)
    {
        setAssetDialog(null);
        if (!path) {
            return;
        }
        try {
            const dataUrl = await boundedImageDataUrl(await invoke("read_file_as_data_url", { path }));
            const hosted = await uploadImageAsset(dataUrl);
            await applyImage(kind, path, hosted.url);
        } catch {
            setImageErrors((previous) => ({ ...previous, [kind]: GROUP_IMAGE_READ_ERROR }));
        }
    }

    async function handleDrop(kind, event)
    {
        event.preventDefault();
        setDragKind("");
        const file = event.dataTransfer?.files?.[0];
        if (!file) {
            return;
        }
        try {
            const dataUrl = await boundedImageDataUrl(await readImageFile(file));
            const hosted = await uploadImageAsset(dataUrl);
            await applyImage(kind, file.name, hosted.url);
        } catch {
            setImageErrors((previous) => ({ ...previous, [kind]: GROUP_IMAGE_READ_ERROR }));
        }
    }

    function handleRemoveImage(kind)
    {
        setImages((previous) => ({ ...previous, [kind]: "" }));
        setImageNames((previous) => ({ ...previous, [kind]: "" }));
        setImageErrors((previous) => ({ ...previous, [kind]: "" }));
    }

    async function handleCreate(event)
    {
        event.preventDefault();
        if (busy) {
            return;
        }

        const validationError = !name.trim()
            ? t("group.nameRequired")
            : (!description.trim()
                ? t("group.descRequired")
                : (!images.logo ? t("group.logoRequired") : (imageErrors.logo || imageErrors.banner)));

        if (validationError) {
            setError(validationError);
            setNotice("");
            return;
        }

        setBusy(true);
        setError("");
        setNotice("");

        try {
            const payload = buildCreateGroupPayload({
                creator: session?.username,
                name,
                description,
                logo: images.logo,
                banner: images.banner,
                selectedUserIds: selectedIds
            });
            const result = await fetchJson(`${CREATOR_API}/creator/groups`, jsonOptions("POST", payload));
            const failures = Array.isArray(result?.invitations?.failed) ? result.invitations.failed : [];
            const created = Array.isArray(result?.invitations?.created) ? result.invitations.created.length : 0;

            setCreatedGroupId(String(result?.group?.id || ""));
            setFailedInvitations(failures);
            setNotice(failures.length > 0
                ? t("group.createdRetry", { created, failed: failures.length })
                : t("group.created", { created }));
            setName("");
            setDescription("");
            setImages({ logo: "", banner: "" });
            setImageNames({ logo: "", banner: "" });
            setSelectedIds([]);
            setQuery("");
            onCreated?.();
        } catch (createError) {
            setError(mapApiError(createError));
        } finally {
            setBusy(false);
        }
    }

    async function handleRetryInvitations()
    {
        if (busy || !createdGroupId || failedInvitations.length === 0) {
            return;
        }

        setBusy(true);
        setError("");
        const remaining = [];
        let recovered = 0;

        for (const failure of failedInvitations) {
            try {
                await fetchJson(`${CREATOR_API}/creator/groups/${createdGroupId}/invite`, jsonOptions("POST", {
                    creator: session?.username,
                    userId: Number(failure.userId)
                }));
                recovered += 1;
            } catch (retryError) {
                const code = String(retryError?.message || retryError);
                if (code === "already_invited" || code === "already_member") {
                    recovered += 1;
                } else {
                    remaining.push({ ...failure, error: code });
                }
            }
        }

        setFailedInvitations(remaining);
        setNotice(remaining.length > 0
            ? t("group.invitesPending", { recovered, remaining: remaining.length })
            : t("group.invitesOk", { recovered }));
        onCreated?.();
        setBusy(false);
    }

    function renderDropzone(kind, title, hint, preview)
    {
        const selected = Boolean(images[kind]);
        return (
            <div className={styles.assetBlock}>
                <span className={styles.fieldLabel}>{title}</span>
                <div
                    className={`${styles.dropzone} ${dragKind === kind ? styles.dropzoneActive : ""} ${selected ? styles.dropzoneFilled : ""}`}
                    onDragOver={(event) => { event.preventDefault(); setDragKind(kind); }}
                    onDragLeave={() => setDragKind("")}
                    onDrop={(event) => handleDrop(kind, event)}
                >
                    <span className={styles.dropzoneIcon}><ImageIcon /></span>
                    {selected ? (
                        <div className={styles.dropzonePreview}>
                            <img className={kind === "logo" ? styles.logoThumbnail : styles.bannerThumbnail} src={images[kind]} alt={t("profile.previewAria", { name: title.toLowerCase() })} />
                            <span className={styles.dropzoneName}>{imageNames[kind]}</span>
                        </div>
                    ) : (
                        <div className={styles.dropzoneText}>
                            <span>{t("profile.dropImageHere")}</span>
                            <small>{hint}</small>
                        </div>
                    )}
                    <button type="button" className={styles.fileButton} onClick={() => setAssetDialog(kind)}>
                        {selected ? t("group.replace") : t("group.selectFile")}
                    </button>
                    {selected && (
                        <button type="button" className={styles.removeButton} onClick={() => handleRemoveImage(kind)}>
                            {t("common.delete")}
                        </button>
                    )}
                </div>
                {imageErrors[kind] && <p className={styles.fieldError}>{imageErrors[kind]}</p>}
                {preview}
            </div>
        );
    }

    return (
        <div className={styles.page}>
            <header className={styles.pageHead}>
                <button type="button" className={styles.backButton} onClick={onBack} aria-label={t("group.backToListAria")}>
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M19 12H5" />
                        <path d="M12 19l-7-7 7-7" />
                    </svg>
                    {t("common.back")}
                </button>
            </header>

            <div className={styles.intro}>
                <h2 className={styles.introTitle}>{t("group.newGroup")}</h2>
                <p className={styles.introSubtitle}>
                    {t("group.intro")}
                </p>
            </div>

            {error && <p className={styles.error} role="alert">{error}</p>}
            {notice && <p className={styles.notice} role="status">{notice}</p>}

            {failedInvitations.length > 0 && (
                <div className={styles.retryPanel}>
                    <span>{t("group.invitesFailedCount", { count: failedInvitations.length })}</span>
                    <button type="button" className={styles.retryButton} onClick={handleRetryInvitations} disabled={busy}>
                        Reintentar invitaciones
                    </button>
                </div>
            )}

            <div className={styles.columns}>
                <aside className={styles.previewColumn}>
                    <section className={styles.previewCard}>
                        <div className={styles.previewHead}>
                            <h3>{t("group.previewTitle")}</h3>
                            <span className={styles.previewEye}><EyeIcon /></span>
                        </div>
                        <div className={styles.previewBody}>
                            <div className={styles.previewLogo}>
                                {images.logo ? (
                                    <img src={images.logo} alt={t("group.logoAlt")} />
                                ) : (
                                    <svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <rect x="3" y="3" width="18" height="18" rx="1" />
                                        <circle cx="8.5" cy="8.5" r="1.5" />
                                        <path d="M21 15 16 10 5 21" />
                                    </svg>
                                )}
                            </div>
                            <h4 className={styles.previewName}>{name.trim() || t("group.nameFallback")}</h4>
                            <p className={styles.previewDescription}>{description.trim() || t("group.descFallback")}</p>
                        </div>
                    </section>
                </aside>

                <form className={styles.formColumn} onSubmit={handleCreate}>
                    <div className={styles.assetRow}>
                        {renderDropzone("logo", t("group.logoLabel"), t("group.logoHint"))}
                        {renderDropzone("banner", t("group.bannerLabel"), t("group.bannerHint"))}
                    </div>

                    <label className={styles.field}>
                        <span className={styles.fieldLabel}>{t("group.nameLabel")}</span>
                        <input
                            className={styles.input}
                            type="text"
                            value={name}
                            onChange={(event) => setName(event.target.value.slice(0, GROUP_NAME_MAX))}
                            placeholder={t("group.namePlaceholder")}
                            maxLength={GROUP_NAME_MAX}
                        />
                        <span className={styles.counter}>{name.length}/{GROUP_NAME_MAX}</span>
                    </label>

                    <label className={styles.field}>
                        <span className={styles.fieldLabel}>{t("profile.description")}</span>
                        <textarea
                            className={styles.textarea}
                            value={description}
                            onChange={(event) => setDescription(event.target.value.slice(0, GROUP_DESCRIPTION_MAX))}
                            placeholder={t("group.descPlaceholder")}
                            maxLength={GROUP_DESCRIPTION_MAX}
                            rows={5}
                        />
                        <span className={styles.counter}>{description.length}/{GROUP_DESCRIPTION_MAX}</span>
                    </label>

                    <section className={styles.inviteSection}>
                        <h3 className={styles.sectionTitle}>{t("group.inviteMembersTitle")}</h3>
                        <p className={styles.sectionSubtitle}>
                            {t("group.inviteSearchHint", { count: invitees.length })}
                        </p>
                        <input
                            className={styles.searchInput}
                            type="search"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder={t("group.inviteSearchPlaceholder")}
                            aria-label={t("group.inviteSearchAria")}
                        />

                        <div className={styles.userGrid}>
                            {visibleInvitees.map((user) => {
                                const id = Number(user.id);
                                return (
                                    <button
                                        type="button"
                                        key={id}
                                        className={styles.userCard}
                                        onClick={() => setSelectedIds((previous) => addInviteSelection(previous, id))}
                                    >
                                        <span className={styles.userAvatar}>{initialsFor(user)}</span>
                                        <span className={styles.userInfo}>
                                            <strong>{user.displayName || user.username}</strong>
                                            <small>@{user.username}</small>
                                        </span>
                                    </button>
                                );
                            })}
                            {visibleInvitees.length === 0 && (
                                <p className={styles.emptyUsers}>
                                    {query.trim()
                                        ? t("group.noMembersMatch")
                                        : t("group.typeToSearch")}
                                </p>
                            )}
                        </div>

                        {selectedInvitees.length > 0 && (
                            <div className={styles.inviteList} aria-label={t("group.inviteListAria")}>
                                {selectedInvitees.map((user) => (
                                    <button
                                        type="button"
                                        key={user.id}
                                        className={styles.inviteEntry}
                                        onClick={() => setSelectedIds((previous) => toggleInviteSelection(previous, Number(user.id)))}
                                        title={t("group.removeFromInviteTitle")}
                                        aria-label={`Quitar a ${user.displayName || user.username}`}
                                    >
                                        <span className={styles.userAvatar}>{initialsFor(user)}</span>
                                        <span className={styles.userInfo}>
                                            <strong>{user.displayName || user.username}</strong>
                                            <small>@{user.username}</small>
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}

                        <div className={styles.selectionCount}>
                            <GroupIcon />
                            <span>
                                {selectedInvitees.length === 0
                                    ? t("group.noMembersSelected")
                                    : `${selectedInvitees.length} miembro(s) seleccionado(s)`}
                            </span>
                        </div>
                    </section>

                    <div className={styles.actions}>
                        <button type="button" className={styles.cancelButton} onClick={onBack}>Cancelar</button>
                        <button type="submit" className={styles.createButton} disabled={busy}>
                            {busy && <span className={styles.spinner} aria-hidden="true" />}
                            {busy ? t("group.creating") : t("group.createGroup")}
                        </button>
                    </div>
                </form>
            </div>

            {assetDialog && (
                <CustomFileDialog
                    title={assetDialog === "logo" ? t("group.selectLogo") : t("group.selectBanner")}
                    filters={GROUP_IMAGE_FILTERS}
                    onSelect={(path) => handleImageSelection(assetDialog, path)}
                    onCancel={() => setAssetDialog(null)}
                />
            )}
        </div>
    );
}

export default CreateGroup;
