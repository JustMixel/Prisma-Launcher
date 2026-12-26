import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { marked } from "marked";
import DOMPurify from "dompurify";
import defaultStudioLogo from "../assets/default-studio-logo.svg";
import { generateModPlaceholderDataUrl } from "../utils/modPlaceholder.js";
import CustomFileDialog, { IMAGE_FILTERS } from "./CustomFileDialog.jsx";
import CreatorPreview from "./CreatorPreview.jsx";
import ProfileEditor from "./ProfileEditor.jsx";
import AuthBackdrop from "./pcn/AuthBackdrop.jsx";
import ColorPickerField from "./ColorPickerField.jsx";
import PasswordStrength from "./PasswordStrength.jsx";
import VersionInput from "./VersionInput.jsx";
import WorldTimesPanel from "./WorldTimesPanel.jsx";
import ContextMenu from "./ContextMenu.jsx";
import UpdateMod from "./UpdateMod/UpdateMod.jsx";
import Testing from "./UpdateMod/Testing.jsx";
import ProjectStats from "./ProjectStats.jsx";
import { CATEGORIES } from "./AddLocalMod.jsx";
import { clearSession, getFounderAssertion, getSession, getSessionToken, saveSession } from "../utils/session.js";
import { ARCHIVE_EXTENSIONS, isArchivePath } from "../utils/archiveFiles.js";
import { uploadPackage } from "../utils/fileserver/storageManager.js";
import {
    CREATOR_API,
    createProjectDlc,
    createProjectMedia,
    createProjectVersion,
    deleteProjectDlc,
    deleteProjectMedia,
    deleteProjectVersion,
    fetchJson,
    jsonOptions,
    mapApiError as mapError,
    updateProjectDlc,
    updateProjectVersion
} from "../utils/creatorApi.js";
import { HOVER_MUSIC_FILTERS, HOVER_MUSIC_READ_ERROR, validateHoverMusic } from "../utils/hoverMusic.js";
import { hasPendingUpdate } from "../utils/versionHistory.js";
import { boundedImageDataUrl } from "../utils/imageResize.js";
import { zonedTimeToInstant } from "../utils/timezones.js";
import { videoThumbnail } from "../utils/video.js";
import { hasAdminPrivileges, hasFounderPrivileges, verifyGlobalFounderAssertion } from "../utils/roles.js";
import { useNotifications } from "../context/NotificationsContext.jsx";
import { useUploads } from "../context/UploadsContext.jsx";
import { useLanguage } from "../hooks/useLanguage.js";
import { DEFAULT_SHADOW_COLOR, normalizeShadowColor } from "../utils/shadowColor.js";
import CreateGroup from "./CreateGroup.jsx";
import DlcPublishing from "./UpdateMod/DlcPublishing.jsx";
import UserProfile from "./UserProfile.jsx";
import AccountSettings from "./AccountSettings.jsx";
import styles from "./Creator.module.css";

const API = CREATOR_API;

const PACKAGE_FILTERS = [
    {
        labelKey: "creator.packageFilterMods",
        exts: ARCHIVE_EXTENSIONS.map((extension) => `*.${extension}`).join(", "),
        extensions: ARCHIVE_EXTENSIONS
    },
    { labelKey: "creator.packageFilterAll", exts: "", extensions: [] }
];

const VISIBILITY_OPTIONS = [
    { value: "draft", label: "Borrador", labelKey: "creator.visibilityDraft" },
    { value: "hidden", label: "Oculto", labelKey: "creator.visibilityHidden" },
    { value: "published", label: "Publicado", labelKey: "creator.visibilityPublished" }
];

// `label` se conserva como dato estable; la UI traduce `labelKey`.
const ROLE_LABEL_KEYS = {
    member: "creator.roleMember",
    activated: "creator.roleActivated",
    tester: "creator.roleTester",
    developer: "creator.roleDeveloper",
    administrator: "creator.roleAdministrator",
    Founder: "creator.roleFounder"
};

const EMPTY_FORM = {
    name: "",
    description: "",
    category: "Total Conversion",
    cover: "",
    executablePath: "",
    tags: "",
    version: "0.1.0",
    releaseMode: "today",
    releaseDate: "",
    releaseTimezone: defaultTimezone(),
    countdownBadge: true,
    credits: "",
    links: "",
    requirements: "",
    languages: [],
    downloadMain: "",
    downloadUpdate: "",
    packagePath: "",
    videos: [],
    publishAs: "self"
};

const EMPTY_ASSETS = {
    banner: "",
    icon: "",
    projectCardImage: "",
    logo: "",
    libraryImage: "",
    hoverImage: "",
    hoverMusic: "",
    shadowColor: DEFAULT_SHADOW_COLOR,
    trailer: ""
};

const ASSET_FIELDS = [
    { key: "banner", label: "Banner de Store", labelKey: "creator.assetBanner", hint: "Recomendado: 1920 × 480 px (banner ancho 4:1)", hintKey: "creator.assetBannerHint" },
    { key: "icon", label: "Icono / ejecutable del launcher", labelKey: "creator.assetIcon", hint: "Recomendado: 512 × 512 px, PNG con alfa", hintKey: "creator.assetIconHint" },
    { key: "projectCardImage", label: "Imagen de ProjectCard", labelKey: "creator.assetProjectCard", hint: "Recomendado: 320 × 192 px (card 160 × 96 @2x); se usa en Tus mods, Actualizar Mod y Testing", hintKey: "creator.assetProjectCardHint" },
    { key: "logo", label: "Logo (ModPlayView)", labelKey: "creator.assetLogo", hint: "Recomendado: PNG con alfa, ancho mínimo 1920 px (escala hasta 3528 × 1197)", hintKey: "creator.assetLogoHint" },
    { key: "libraryImage", label: "Imagen de Library", labelKey: "creator.assetLibrary", hint: "Recomendado: 440 × 640 px (card 220 × 320 @2x, ratio 11:16)", hintKey: "creator.assetLibraryHint" },
    { key: "hoverImage", label: "Hover image", labelKey: "creator.assetHoverImage", hint: "Recomendado: 440 × 640 px (misma proporción que la card)", hintKey: "creator.assetHoverImageHint" },
    { key: "hoverMusic", label: "Hover music (audio)", labelKey: "creator.assetHoverMusic", hint: "Obligatorio: formato .ogg, duración máxima 60 s", hintKey: "creator.assetHoverMusicHint" }
];

function makeSessionId() {
    try {
        return crypto.randomUUID();
    } catch {
        return `test-${Date.now()}-${Math.round(Math.random() * 1000000)}`;
    }
}

function renderMarkdown(text) {
    try {
        return DOMPurify.sanitize(marked.parse(text || ""));
    } catch {
        return "";
    }
}

function isoToLocalInput(iso) {
    if (!iso) {
        return "";
    }
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
        return "";
    }
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Zona del sistema para la programación de lanzamientos (§11): el selector
// parte de la zona real del equipo y permite cambiarla por cualquier IANA.
function defaultTimezone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
        return "UTC";
    }
}

function nowLocalInput() {
    const date = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Secuencia final de capturas: mezcla publicadas y nuevas según el orden
// unificado de la sección (`pub:<src>` / `new:<dataUrl>`), aplicando las
// ediciones de las publicadas. Sin orden manual conserva el comportamiento
// anterior (publicadas primero, nuevas al final).
function buildOrderedScreenshots(kept, edits, orderKeys, newImages) {
    const pubBySrc = new Map();
    kept.forEach((shot) => {
        const src = typeof shot === "string" ? shot : String(shot?.src || "");
        if (!src) {
            return;
        }
        const edit = edits?.[src];
        pubBySrc.set(src, edit ? {
            src,
            name: edit.name ?? (typeof shot === "string" ? "" : String(shot?.name || "")),
            description: edit.description ?? (typeof shot === "string" ? "" : String(shot?.description || ""))
        } : shot);
    });

    const newQueues = new Map();
    (Array.isArray(newImages) ? newImages : []).forEach((image) => {
        if (!image?.dataUrl) {
            return;
        }
        const key = `new:${image.id || image.dataUrl}`;
        if (!newQueues.has(key)) {
            newQueues.set(key, []);
        }
        newQueues.get(key).push(image.dataUrl);
    });

    const result = [];
    const usedPub = new Set();
    (Array.isArray(orderKeys) ? orderKeys : []).forEach((key) => {
        if (typeof key !== "string") {
            return;
        }
        if (key.startsWith("pub:")) {
            const src = key.slice(4);
            if (pubBySrc.has(src) && !usedPub.has(src)) {
                result.push(pubBySrc.get(src));
                usedPub.add(src);
            }
        } else if (key.startsWith("new:")) {
            const queue = newQueues.get(key);
            if (queue?.length) {
                result.push(queue.shift());
            }
        }
    });

    pubBySrc.forEach((shot, src) => {
        if (!usedPub.has(src)) {
            result.push(shot);
        }
    });
    newQueues.forEach((queue) => {
        queue.forEach((url) => result.push(url));
    });
    return result.filter(Boolean);
}

function Creator({ onNavigate, profileRequest, onProfileRequestHandled, homeRequest = 0 })
{
    const [session, setSession] = useState(getSession);
    const { t } = useLanguage();
    const { notify } = useNotifications();
    const isFounder = hasFounderPrivileges(session);
    const isDeveloper = session?.role === "developer" || isFounder;
    const isTester = session?.role === "tester";
    const isAdministrator = hasAdminPrivileges(session);
    const canAccessCreator = isDeveloper || isTester || isAdministrator;

    const [view, setView] = useState(() => (profileRequest?.userId != null ? "profile" : "list"));
    const [accountReturnView, setAccountReturnView] = useState("list");
    const [sectionQueries, setSectionQueries] = useState({});
    const [collapsedSections, setCollapsedSections] = useState(() => {
        try {
            const parsed = JSON.parse(localStorage.getItem("pcn-collapsed-sections") || "{}");
            return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
        } catch {
            return {};
        }
    });
    const [status, setStatus] = useState("loading");
    const [reloadKey, setReloadKey] = useState(0);
    const [profileId, setProfileId] = useState(() => profileRequest?.userId ?? null);
    const [profileReloadKey, setProfileReloadKey] = useState(0);
    const [projects, setProjects] = useState([]);
    const [ownProjects, setOwnProjects] = useState([]);
    const [testingProjects, setTestingProjects] = useState([]);
    const [users, setUsers] = useState([]);
    const [error, setError] = useState("");
    const [selectedId, setSelectedId] = useState(null);
    const [editingId, setEditingId] = useState(null);
    const [form, setForm] = useState(EMPTY_FORM);
    const [coverDataUrl, setCoverDataUrl] = useState("");
    const [coverPath, setCoverPath] = useState("");
    const [assets, setAssets] = useState({ ...EMPTY_ASSETS });
    const [screenshots, setScreenshots] = useState([]);
    const { uploads, startProjectUpload, cancelUpload, pauseUpload, resumeUpload, discardUpload, getUploadRecord } = useUploads();
    const [formDlcs, setFormDlcs] = useState([]);
    const [assetDialog, setAssetDialog] = useState(null);
    const [shotsDialog, setShotsDialog] = useState(false);
    const [showDescPreview, setShowDescPreview] = useState(false);
    const [languageOptions, setLanguageOptions] = useState([]);
    const [shotEditIndex, setShotEditIndex] = useState(null);
    const [shotDragIndex, setShotDragIndex] = useState(null);
    const [videoDragIndex, setVideoDragIndex] = useState(null);
    const [tileGhost, setTileGhost] = useState(null);
    const shotDragRef = useRef(null);
    const suppressShotClickRef = useRef(0);
    const [executableDialog, setExecutableDialog] = useState(false);
    const [coverDialog, setCoverDialog] = useState(false);
    const [saving, setSaving] = useState(false);
    const [actionBusy, setActionBusy] = useState(false);
    const [visibilityConfirm, setVisibilityConfirm] = useState(null);
    const [accountUser, setAccountUser] = useState("");
    const [accountPass, setAccountPass] = useState("");
    const [accountPassConfirm, setAccountPassConfirm] = useState("");
    const [accountMode, setAccountMode] = useState("welcome");
    const [logoutConfirm, setLogoutConfirm] = useState(false);
    const [resetId, setResetId] = useState("");
    const [resetCode, setResetCode] = useState("");
    const [regName, setRegName] = useState("");
    const [regEmail, setRegEmail] = useState("");
    const [regToken, setRegToken] = useState("");
    const [regPublicId, setRegPublicId] = useState("");
    const [regPrivacy, setRegPrivacy] = useState({ showBio: true, showFollowers: true, allowComments: true });
    const [accountNotice, setAccountNotice] = useState("");
    const [accountBusy, setAccountBusy] = useState(false);
    const [archiveDialog, setArchiveDialog] = useState(false);
    const [previewOpen, setPreviewOpen] = useState(false);
    const [worldTimesOpen, setWorldTimesOpen] = useState(false);
    const [uploadMenu, setUploadMenu] = useState(null);
    const [videoInputOpen, setVideoInputOpen] = useState(false);
    const [videoDraft, setVideoDraft] = useState("");
    const [groups, setGroups] = useState([]);
    const [requests, setRequests] = useState([]);
    const seenRequestIdsRef = useRef(new Set());
    const requestsPrimedRef = useRef(false);
    const [modOptions, setModOptions] = useState([]);
    const [editingVersionId, setEditingVersionId] = useState(null);
    const [testState, setTestState] = useState({
        status: "idle",
        checks: [],
        running: false,
        pid: null,
        exitCode: null,
        error: ""
    });
    const [testLogs, setTestLogs] = useState([]);
    const testSessionRef = useRef("");
    const testLogRef = useRef(null);
    const visibilityConfirmRef = useRef(null);
    const selectedGroup = form.publishAs !== "self"
        ? groups.find((group) => String(group.id) === String(form.publishAs))
        : null;
    const entityName = selectedGroup?.name || session?.displayName || t("creator.creatorFallback");
    const entityAvatar = selectedGroup?.logo || selectedGroup?.avatar
        || assets.logo || assets.icon || session?.avatar || defaultStudioLogo;

    useEffect(() => {
        if (!canAccessCreator) {
            setStatus("ready");
            return;
        }

        let cancelled = false;

        (async () => {
            try {
                const [ownData, testerData, userData, languageData, groupData, requestData] = await Promise.all([
                    fetchJson(`${API}/creator/projects?creator=${encodeURIComponent(session.username)}&viewer=${encodeURIComponent(session.username)}`),
                    fetchJson(`${API}/creator/projects?tester=${encodeURIComponent(session.username)}&viewer=${encodeURIComponent(session.username)}`).catch(() => []),
                    fetchJson(`${API}/users`),
                    fetchJson(`${API}/languages`).catch(() => []),
                    isTester ? Promise.resolve([]) : fetchJson(`${API}/creator/groups?creator=${encodeURIComponent(session.username)}`).catch(() => []),
                    isTester ? Promise.resolve([]) : fetchJson(`${API}/creator/requests?creator=${encodeURIComponent(session.username)}`).catch(() => [])
                ]);
                if (cancelled) {
                    return;
                }
                setProjects(Array.isArray(isTester ? testerData : ownData) ? (isTester ? testerData : ownData) : []);
                // Un proyecto propio nunca cuenta como «en testeo» aunque
                // también esté en la lista de tester de ese proyecto.
                const ownIds = new Set((Array.isArray(ownData) ? ownData : []).map((entry) => String(entry.id)));
                setTestingProjects((Array.isArray(testerData) ? testerData : []).filter((entry) => !ownIds.has(String(entry.id))));
                setOwnProjects(Array.isArray(ownData) ? ownData : []);
                setUsers(Array.isArray(userData) ? userData : []);
                setLanguageOptions(Array.isArray(languageData) ? languageData : []);
                setGroups(Array.isArray(groupData) ? groupData : []);
                const nextRequests = Array.isArray(requestData) ? requestData : [];
                setRequests(nextRequests);
                // Invitaciones nuevas tras la primera carga: aviso único por id.
                nextRequests.forEach((request) => {
                    const key = String(request.id);
                    if (requestsPrimedRef.current && !seenRequestIdsRef.current.has(key)) {
                        notify({
                            type: "info",
                            category: "community",
                            eventId: "invitation_received",
                            title: t("creator.invitationTitle"),
                            description: request.groupName || request.group_name || t("creator.invitationDesc")
                        });
                    }
                    seenRequestIdsRef.current.add(key);
                });
                requestsPrimedRef.current = true;
                setStatus("ready");
            } catch (loadError) {
                if (!cancelled) {
                    setError(mapError(loadError));
                    setStatus("error");
                }
            }
        })();

        return () => { cancelled = true; };
    }, [canAccessCreator, isTester, session?.username, reloadKey]);

    function reload() {
        setReloadKey((key) => key + 1);
    }

    useEffect(() => {
        try {
            localStorage.setItem("pcn-collapsed-sections", JSON.stringify(collapsedSections));
        } catch {
            // almacenamiento no disponible: el estado vive en memoria
        }
    }, [collapsedSections]);

    function toggleSection(key) {
        setCollapsedSections((previous) => ({ ...previous, [key]: !previous[key] }));
    }

    function sectionMatches(key, ...values) {
        const query = String(sectionQueries[key] || "").trim().toLowerCase();
        if (!query) {
            return true;
        }
        return values.some((value) => String(value || "").toLowerCase().includes(query));
    }

    function renderSectionSearch(key, label) {
        if (collapsedSections[key]) {
            return null;
        }
        return (
            <div className={styles["section-search"]}>
                <input
                    className={styles["section-search-input"]}
                    type="search"
                    placeholder={t("common.searchSection")}
                    aria-label={t("common.searchIn", { label })}
                    value={sectionQueries[key] || ""}
                    onChange={(event) => setSectionQueries((previous) => ({ ...previous, [key]: event.target.value }))}
                />
            </div>
        );
    }

    const filteredRequests = requests.filter((request) => sectionMatches(
        "requests",
        request.groupName,
        request.invitedBy?.displayName,
        request.invitedBy?.username
    ));
    const filteredOwnMods = projects.filter((project) => sectionMatches("ownMods", project.name, project.category));
    const filteredTesting = (isTester ? projects : testingProjects).filter(
        (project) => sectionMatches("testing", project.name, project.category)
    );

    function sectionToggle(key, label) {
        const collapsed = Boolean(collapsedSections[key]);
        return (
            <button
                type="button"
                className={`${styles["section-heading"]} ${styles["section-toggle"]}`}
                onClick={() => toggleSection(key)}
                aria-expanded={!collapsed}
            >
                <span
                    className={styles["section-chevron"]}
                    style={{ transform: collapsed ? "rotate(-90deg)" : "none" }}
                    aria-hidden="true"
                >
                    ▾
                </span>
                {label}
            </button>
        );
    }

    // Mods del catálogo: destino de las publicaciones multimedia. Se cargan
    // aparte para no bloquear la lista de proyectos si el catálogo falla.
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const data = await fetchJson(`${API}/mods`);
                if (cancelled) {
                    return;
                }
                setModOptions((Array.isArray(data) ? data : []).map((mod) => ({
                    id: String(mod.ID ?? mod.m_id),
                    name: mod.m_name || mod.name || `Mod ${mod.ID ?? mod.m_id}`
                })));
            } catch {
                if (!cancelled) {
                    setModOptions([]);
                }
            }
        })();
        return () => { cancelled = true; };
    }, [canAccessCreator]);

    // Secuencia visible de la pestaña Media: sirve de referencia para elegir
    // "antes de" / "después de" al publicar.
    function mediaSequenceFor(project) {
        const shots = (Array.isArray(project?.screenshots) ? project.screenshots : [])
            .map((shot, index) => ({
                id: `shot-${index}`,
                kind: "image",
                url: typeof shot === "string" ? shot : (shot?.src || ""),
                title: typeof shot === "string" ? "" : (shot?.name || shot?.caption || "")
            }))
            .filter((shot) => shot.url);
        const clips = (Array.isArray(project?.videos) ? project.videos : [])
            .map((url, index) => ({
                id: `video-${index}`,
                kind: "video",
                url: String(url || ""),
                title: String(url || "")
            }))
            .filter((clip) => clip.url);
        return [...shots, ...clips];
    }

    function replaceProject(nextProject) {
        setProjects((previous) => previous.map((entry) => (
            String(entry.id) === String(nextProject.id) ? { ...entry, ...nextProject } : entry
        )));
    }

    async function handleCreateMedia(payload) {
        if (!selectedId || saving) {
            return;
        }
        setSaving(true);
        setError("");
        try {
            const data = await createProjectMedia(selectedId, payload);
            const project = projects.find((entry) => String(entry.id) === String(selectedId));
            if (project) {
                replaceProject({
                    ...project,
                    mediaPublications: Array.isArray(data.mediaPublications) ? data.mediaPublications : []
                });
                notify({
                    type: "success",
                    category: "mods",
                    eventId: "media_published",
                    title: t("creator.mediaPublished"),
                    description: project.name
                });
            }
        } finally {
            setSaving(false);
        }
    }

    async function handleDeleteMedia(mediaId) {
        if (!selectedId || saving) {
            return;
        }
        setSaving(true);
        setError("");
        try {
            const data = await deleteProjectMedia(selectedId, mediaId);
            const project = projects.find((entry) => String(entry.id) === String(selectedId));
            if (project) {
                replaceProject({
                    ...project,
                    mediaPublications: Array.isArray(data.mediaPublications) ? data.mediaPublications : []
                });
            }
        } catch (mediaError) {
            setError(mapError(mediaError));
        } finally {
            setSaving(false);
        }
    }

    async function handleDeleteVersion(versionId) {
        if (!selectedId || saving) {
            return;
        }
        setSaving(true);
        setError("");
        try {
            const data = await deleteProjectVersion(selectedId, versionId);
            const project = projects.find((entry) => String(entry.id) === String(selectedId));
            if (project) {
                replaceProject({
                    ...project,
                    versions: Array.isArray(data.versions) ? data.versions : []
                });
            }
            if (String(editingVersionId) === String(versionId)) {
                setEditingVersionId(null);
            }
        } catch (versionError) {
            setError(mapError(versionError));
        } finally {
            setSaving(false);
        }
    }

    // DLCs de Actualizar Mod: independientes de la versión que se envía.
    async function handleSaveDlc(payload) {
        if (!selectedId || saving) {
            return;
        }
        setSaving(true);
        setError("");
        try {
            const data = payload.id
                ? await updateProjectDlc(selectedId, payload.id, payload)
                : await createProjectDlc(selectedId, payload);
            const project = projects.find((entry) => String(entry.id) === String(selectedId));
            if (project) {
                replaceProject({
                    ...project,
                    dlcs: Array.isArray(data.dlcs) ? data.dlcs : []
                });
            }
            if (!payload.id) {
                notify({
                    type: "success",
                    category: "mods",
                    eventId: "dlc_created",
                    title: t("creator.dlcCreated"),
                    description: payload.title || ""
                });
            }
        } catch (dlcError) {
            setError(mapError(dlcError));
            throw dlcError;
        } finally {
            setSaving(false);
        }
    }

    async function handleDeleteDlc(dlcId) {
        if (!selectedId || saving) {
            return;
        }
        setSaving(true);
        setError("");
        try {
            const data = await deleteProjectDlc(selectedId, dlcId);
            const project = projects.find((entry) => String(entry.id) === String(selectedId));
            if (project) {
                replaceProject({
                    ...project,
                    dlcs: Array.isArray(data.dlcs) ? data.dlcs : []
                });
            }
            notify({
                type: "info",
                category: "mods",
                eventId: "dlc_deleted",
                title: t("creator.dlcDeleted"),
                description: project?.name || ""
            });
        } catch (dlcError) {
            setError(mapError(dlcError));
        } finally {
            setSaving(false);
        }
    }

    // DLCs de Nuevo Mod: quedan en el formulario hasta crear el proyecto.
    function handleSaveFormDlc(payload) {
        setFormDlcs((previous) => {
            const entry = { ...payload, id: payload.id || `dlc-local-${Date.now()}` };
            if (payload.id && previous.some((dlc) => dlc.id === payload.id)) {
                return previous.map((dlc) => (dlc.id === payload.id ? entry : dlc));
            }
            return [...previous, entry];
        });
    }

    function handleDeleteFormDlc(dlcId) {
        setFormDlcs((previous) => previous.filter((dlc) => dlc.id !== dlcId));
    }

    useEffect(() => {
        if (!visibilityConfirm) {
            return undefined;
        }
        visibilityConfirmRef.current?.focus();
        function handleKeyDown(event) {
            if (event.key === "Escape" && !actionBusy) {
                setVisibilityConfirm(null);
            }
        }
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [visibilityConfirm, actionBusy]);

    function openProfile(userId = session?.id) {
        setError("");
        setProfileId(userId ?? session?.id ?? null);
        setProfileReloadKey((key) => key + 1);
        setView("profile");
    }

    useEffect(() => {
        const requestedUserId = profileRequest?.userId;
        if (requestedUserId == null) {
            return;
        }
        openProfile(requestedUserId);
        onProfileRequestHandled?.();
    }, [profileRequest?.token, profileRequest?.userId]);

    // El botón PCN del sidebar vuelve a la vista principal aunque ya estés
    // dentro del PCN (perfil, edición, configuración…). Se reacciona sólo a
    // clics nuevos, no al valor inicial, para no pisar la apertura de perfil.
    const lastHomeRequest = useRef(homeRequest);
    useEffect(() => {
        if (homeRequest === lastHomeRequest.current) {
            return;
        }
        lastHomeRequest.current = homeRequest;
        setError("");
        setView("list");
    }, [homeRequest]);

    function appendTestLog(stream, line, timestamp) {
        const time = typeof timestamp === "number" ? new Date(timestamp) : new Date();
        setTestLogs((previous) => [
            ...previous,
            {
                id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
                stream: stream || "stdout",
                line: String(line ?? ""),
                time
            }
        ]);
    }

    // Eventos en vivo del proceso de prueba (solo dentro de Tauri).
    useEffect(() => {
        if (view !== "test" || !isDeveloper) {
            return undefined;
        }

        let disposed = false;
        const unsubscribers = [];

        (async () => {
            try {
                const unlistenLog = await listen("prisma-test-log", (event) => {
                    const payload = event?.payload || {};
                    if (payload.sessionId !== testSessionRef.current) {
                        return;
                    }
                    appendTestLog(payload.stream, payload.line, payload.timestamp);
                });

                const unlistenExit = await listen("prisma-test-exit", (event) => {
                    const payload = event?.payload || {};
                    if (payload.sessionId !== testSessionRef.current) {
                        return;
                    }
                    setTestState((previous) => ({
                        ...previous,
                        running: false,
                        pid: null,
                        exitCode: typeof payload.code === "number" ? payload.code : null
                    }));
                    appendTestLog(
                        "info",
                        typeof payload.code === "number"
                            ? t("creator.testExitCode", { code: payload.code })
                            : t("creator.testExit")
                    );
                });

                if (disposed) {
                    unlistenLog();
                    unlistenExit();
                    return;
                }

                unsubscribers.push(unlistenLog, unlistenExit);
            } catch {
                // Fuera de Tauri (vista previa en navegador): sin eventos en vivo.
            }
        })();

        return () => {
            disposed = true;
            unsubscribers.forEach((unsubscribe) => unsubscribe());
        };
    }, [view, isDeveloper]);

    useEffect(() => {
        if (view !== "test") {
            return;
        }
        const node = testLogRef.current;
        if (node) {
            node.scrollTop = node.scrollHeight;
        }
    }, [testLogs, view]);

    function openTest(project) {
        if (!project) {
            return;
        }
        testSessionRef.current = makeSessionId();
        setSelectedId(project.id);
        setError("");
        setTestLogs([]);
        setTestState({
            status: "validating",
            checks: [],
            running: false,
            pid: null,
            exitCode: null,
            error: ""
        });
        setView("test");
        validateTestProject(project);
    }

    // Los testers no validan ni lanzan el ejecutable: entran directo a reportes.
    function openTesting(project) {
        if (!project) {
            return;
        }
        setSelectedId(project.id);
        setError("");
        setView("test");
    }

    async function validateTestProject(project) {
        setTestState((previous) => ({ ...previous, status: "validating", error: "" }));
        try {
            const result = await invoke("validate_test_project", {
                executablePath: project?.executablePath || ""
            });
            const checks = Array.isArray(result?.checks) ? result.checks : [];
            const ok = Boolean(result?.ok);
            setTestState((previous) => ({
                ...previous,
                status: ok ? "ready" : "invalid",
                checks
            }));
            appendTestLog("info", ok ? t("creator.testValidOk") : t("creator.testValidErrors"));
        } catch (validationError) {
            const message = String(validationError);
            setTestState((previous) => ({
                ...previous,
                status: "invalid",
                checks: [],
                error: message
            }));
            appendTestLog("error", message);
        }
    }

    async function handleStartTest(project) {
        if (!project || testState.running || testState.status !== "ready") {
            return;
        }

        const sessionId = makeSessionId();
        testSessionRef.current = sessionId;
        setTestState((previous) => ({ ...previous, running: true, pid: null, exitCode: null, error: "" }));
        appendTestLog("info", t("creator.testSession", { id: sessionId.slice(0, 8) }));

        try {
            const pid = await invoke("run_test_session", {
                executablePath: project.executablePath || "",
                sessionId
            });
            setTestState((previous) => ({ ...previous, pid: typeof pid === "number" ? pid : null }));
        } catch (runError) {
            const message = String(runError);
            setTestState((previous) => ({ ...previous, running: false, pid: null, error: message }));
            appendTestLog("error", message);
        }
    }

    async function handleStopTest() {
        if (!testState.pid) {
            return;
        }
        try {
            await invoke("stop_test_process", { pid: testState.pid });
            appendTestLog("warn", t("creator.testStopSent"));
        } catch (stopError) {
            appendTestLog("error", String(stopError));
        }
    }

    function handleSelectArchive(path) {
        setError("");
        setForm((previous) => ({ ...previous, packagePath: path }));
        setArchiveDialog(false);
    }

    async function handleLogin(event) {
        event.preventDefault();
        if (accountBusy || !accountUser.trim() || !accountPass) {
            return;
        }

        setAccountBusy(true);
        setError("");
        try {
            const data = await fetchJson(`${API}/auth/login`, jsonOptions("POST", {
                identifier: accountUser.trim(),
                password: accountPass
            }));
            saveSession({ ...data.user, globalFounderAssertion: data.globalFounderAssertion || null, globalFounderVerified: data.globalFounderAssertion ? await verifyGlobalFounderAssertion(data.globalFounderAssertion) : false }, data.token);
            setSession(data.user);
            setAccountPass("");
            setView("list");
        } catch (loginError) {
            const message = String(loginError?.message || loginError);
            // Fundador sembrado sin contraseña: se pide definirla y probar
            // quién es con la aserción del reino principal.
            if (message === "founder_activation_required") {
                setAccountMode("activate");
                setAccountPass("");
                setAccountPassConfirm("");
                setError("");
                return;
            }
            setError(message === "invalid"
                ? t("creator.invalidCredentials")
                : mapError(loginError));
        } finally {
            setAccountBusy(false);
        }
    }

    async function handleActivate(event) {
        event.preventDefault();
        if (accountBusy || !accountUser.trim() || !accountPass) {
            return;
        }
        if (accountPass !== accountPassConfirm) {
            setError(t("account.passwordMismatch"));
            return;
        }
        setAccountBusy(true);
        setError("");
        try {
            const assertion = getFounderAssertion();
            await fetchJson(`${API}/auth/founder-activate`, {
                ...jsonOptions("POST", {
                    username: accountUser.trim(),
                    newPassword: accountPass
                }),
                headers: {
                    "Content-Type": "application/json",
                    ...(assertion ? { "x-prisma-founder-assertion": assertion } : {})
                }
            });
            const data = await fetchJson(`${API}/auth/login`, jsonOptions("POST", {
                username: accountUser.trim(),
                password: accountPass
            }));
            saveSession({ ...data.user, globalFounderAssertion: data.globalFounderAssertion || null, globalFounderVerified: data.globalFounderAssertion ? await verifyGlobalFounderAssertion(data.globalFounderAssertion) : false }, data.token);
            setSession(data.user);
            setAccountPass("");
            setAccountPassConfirm("");
            setView("list");
        } catch (activationError) {
            const message = String(activationError?.message || activationError);
            setError(message === "founder_assertion_required"
                ? t("account.activationNeedsMainServer")
                : mapError(activationError));
        } finally {
            setAccountBusy(false);
        }
    }

    function switchAccountMode(mode) {
        setAccountMode(mode);
        setError("");
        setAccountNotice("");
    }

    async function handleForgotPassword(event) {
        event.preventDefault();
        if (accountBusy || !resetId.trim()) {
            return;
        }
        setAccountBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/auth/forgot-password`, jsonOptions("POST", {
                identifier: resetId.trim()
            }));
            // Respuesta uniforme: no revela si la cuenta existe. El aviso de
            // «si la cuenta existe…» ya vive en la vista de reset-code.
            setAccountMode("reset-code");
        } catch (forgotError) {
            setError(mapError(forgotError));
        } finally {
            setAccountBusy(false);
        }
    }

    async function handleRecoverUsername(event) {
        event.preventDefault();
        if (accountBusy || !resetId.trim()) {
            return;
        }
        setAccountBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/auth/recover-username`, jsonOptions("POST", {
                identifier: resetId.trim()
            }));
            // Respuesta uniforme: no revela si la cuenta existe.
            setAccountNotice(t("account.usernameSent"));
            setAccountMode("login");
        } catch (recoverError) {
            setError(mapError(recoverError));
        } finally {
            setAccountBusy(false);
        }
    }

    async function handleResetPassword(event) {
        event.preventDefault();
        if (accountBusy || !resetCode.trim() || !accountPass) {
            return;
        }
        if (accountPass !== accountPassConfirm) {
            setError(t("account.passwordMismatch"));
            return;
        }
        setAccountBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/auth/reset-password`, jsonOptions("POST", {
                token: resetCode.trim(),
                password: accountPass
            }));
            setAccountNotice(t("account.resetDone"));
            setResetCode("");
            setAccountPass("");
            setAccountPassConfirm("");
            setAccountMode("login");
        } catch (resetError) {
            setError(mapError(resetError));
        } finally {
            setAccountBusy(false);
        }
    }

    async function handleRegister(event) {
        event.preventDefault();
        if (accountBusy || !regPublicId.trim() || !regEmail.trim() || !accountPass) {
            return;
        }
        if (accountPass !== accountPassConfirm) {
            setError(t("account.passwordMismatch"));
            return;
        }
        setAccountBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/auth/register`, jsonOptions("POST", {
                publicId: regPublicId.trim().replace(/^@/, ""),
                email: regEmail.trim(),
                password: accountPass,
                displayName: regName.trim() || undefined,
                privacy: regPrivacy
            }));
            setAccountUser(`@${regPublicId.trim().replace(/^@/, "")}`);
            setAccountNotice(t("account.codeSent", { email: regEmail.trim() }));
            setAccountMode("verify");
        } catch (registerError) {
            setError(mapError(registerError));
        } finally {
            setAccountBusy(false);
        }
    }

    // Alternativas de Public ID (§2.4) derivadas del Display Name.
    function rotatePublicId() {
        // Rota sobre lo que haya en el textbox: descarta el sufijo generado
        // antes y vuelve a sortear uno; sin texto, genera desde cero.
        const current = regPublicId.trim().replace(/^@/, "");
        const seed = current || regName.trim() || accountUser.trim() || "user";
        const root = seed
            .toLowerCase()
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]+/g, "")
            .slice(0, 16) || "user";
        const suffix = Math.random().toString(36).slice(2, 5);
        const roll = Math.random();
        const candidate = roll < 0.34
            ? `${root}${Math.floor(Math.random() * 900 + 100)}`
            : roll < 0.67
                ? `${root}.${suffix}`
                : `${root}_${suffix}`;
        setRegPublicId(`@${candidate}`);
    }

    function toggleRegPrivacy(key) {
        setRegPrivacy((previous) => ({ ...previous, [key]: !previous[key] }));
    }

    async function handleVerify(event) {
        event.preventDefault();
        if (accountBusy || !regToken.trim()) {
            return;
        }
        setAccountBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/auth/verify-email`, jsonOptions("POST", { token: regToken.trim() }));
            if (!accountPass) {
                setAccountNotice(t("account.verifiedSignIn"));
                setAccountMode("login");
                setRegToken("");
                return;
            }
            const data = await fetchJson(`${API}/auth/login`, jsonOptions("POST", {
                identifier: accountUser.trim(),
                password: accountPass
            }));
            saveSession({ ...data.user, globalFounderAssertion: data.globalFounderAssertion || null, globalFounderVerified: data.globalFounderAssertion ? await verifyGlobalFounderAssertion(data.globalFounderAssertion) : false }, data.token);
            setSession(data.user);
            setAccountPass("");
            setRegToken("");
            setView("list");
        } catch (verifyError) {
            setError(mapError(verifyError));
        } finally {
            setAccountBusy(false);
        }
    }

    async function handleResend() {
        if (accountBusy) {
            return;
        }
        setAccountBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/auth/resend-verification`, jsonOptions("POST", {
                email: regEmail.trim(),
                username: accountUser.trim()
            }));
            setAccountNotice(t("account.resendNotice"));
        } catch (resendError) {
            setError(mapError(resendError));
        } finally {
            setAccountBusy(false);
        }
    }

    function handleLogout() {
        // Revoca la sesión en el servidor si la hay (best-effort, §221).
        const token = getSessionToken();
        if (token) {
            fetch(`${API}/auth/logout`, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` }
            }).catch(() => {});
        }
        clearSession();
        setSession(null);
        setAccountUser("");
        setAccountPass("");
        setError("");
        setView("list");
        setSelectedId(null);
        setStatus("loading");
    }

    function handleFormChange(event) {
        const { name, value } = event.target;
        setForm((previous) => ({ ...previous, [name]: value }));
    }

    function openCreate() {
        setEditingId(null);
        setForm({ ...EMPTY_FORM });
        setCoverDataUrl("");
        setCoverPath("");
        setAssets({ ...EMPTY_ASSETS });
        setScreenshots([]);
        setFormDlcs([]);
        setShowDescPreview(false);
        setShotEditIndex(null);
        setPreviewOpen(false);
        setError("");
        setView("form");
    }

    // Vuelve a abrir el formulario con lo básico de una subida fallida o
    // interrumpida; la media/portada se re-elige (el payload no las trae).
    function editUpload(upload) {
        const record = getUploadRecord(upload.id);
        const payload = record?.payload || {};
        setEditingId(null);
        setForm({
            ...EMPTY_FORM,
            name: payload.name || upload.title || "",
            description: payload.description || "",
            category: payload.category || EMPTY_FORM.category,
            version: payload.version || EMPTY_FORM.version,
            packagePath: payload.packagePath || record?.filePath || "",
            tags: Array.isArray(payload.tags) ? payload.tags.join(", ") : "",
            links: Array.isArray(payload.links) ? payload.links.join("\n") : "",
            requirements: payload.requirements || "",
            downloadMain: payload.downloadMain || "",
            downloadUpdate: payload.downloadUpdate || "",
            releaseMode: payload.releasedate ? "scheduled" : "today",
            releaseDate: payload.releasedate ? isoToLocalInput(payload.releasedate) : "",
            releaseTimezone: payload.releaseTimezone || defaultTimezone()
        });
        setCoverDataUrl("");
        setCoverPath("");
        setAssets({ ...EMPTY_ASSETS });
        setScreenshots([]);
        setFormDlcs([]);
        setShotEditIndex(null);
        setPreviewOpen(false);
        setError("");
        discardUpload(upload.id);
        setView("form");
    }

    function addLanguage(value) {
        const language = (value || "").trim();
        if (!language) {
            return;
        }
        setForm((previous) => (
            previous.languages.some((lang) => lang.toLowerCase() === language.toLowerCase())
                ? previous
                : { ...previous, languages: [...previous.languages, language] }
        ));
    }

    function removeLanguage(lang) {
        setForm((previous) => ({ ...previous, languages: previous.languages.filter((entry) => entry !== lang) }));
    }

    function updateShotField(index, field, value) {
        setScreenshots((previous) => previous.map((shot, shotIndex) => (
            shotIndex === index ? { ...shot, [field]: value } : shot
        )));
    }

    function removeShot(index) {
        setScreenshots((previous) => previous.filter((_, shotIndex) => shotIndex !== index));        setShotEditIndex((previous) => {
            if (previous === null || previous < index) {
                return previous;
            }
            if (previous === index) {
                return null;
            }
            return previous - 1;
        });
    }

    // Videos de la publicación (§ media): misma mecánica de tiles que las
    // capturas en Actualizar Mod, con alta por URL y quita individual.
    function addFormVideo() {
        const url = videoDraft.trim();
        if (!url) {
            return;
        }
        setForm((previous) => ({ ...previous, videos: [...previous.videos, url] }));
        setVideoDraft("");
        setVideoInputOpen(false);
    }

    function removeFormVideo(index) {
        setForm((previous) => ({ ...previous, videos: previous.videos.filter((_, videoIndex) => videoIndex !== index) }));
    }

    // Arrastre por puntero estilo Escritorio/Actualizar Mod: listeners en
    // window, umbral de 6px y fantasma. El DnD HTML5 no inicia en esta
    // WebView2 con el drag-drop de Tauri desactivado (§9 checklist).
    // Sirve para capturas y videos; cada tile declara su índice.
    function beginMediaDrag(event, kind, index) {
        if (event.button !== 0 || event.target.closest("button")) {
            return;
        }
        event.preventDefault();
        const src = kind === "video"
            ? videoThumbnail(form.videos[index])
            : (screenshots[index]?.src || "");
        shotDragRef.current = {
            kind,
            index,
            startX: event.clientX,
            startY: event.clientY,
            active: false,
            src
        };
        window.addEventListener("pointermove", handleMediaPointerMove);
        window.addEventListener("pointerup", handleMediaPointerUp);
    }

    function reorderList(list, fromIndex, toIndex) {
        const next = [...list];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        return next;
    }

    function handleMediaPointerMove(event) {
        const drag = shotDragRef.current;
        if (!drag) {
            return;
        }
        if (!drag.active) {
            if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) {
                return;
            }
            drag.active = true;
        }
        setTileGhost({ kind: drag.kind, index: drag.index, x: event.clientX, y: event.clientY, src: drag.src });
        const attribute = drag.kind === "video" ? "data-video-index" : "data-shot-index";
        const target = document.elementFromPoint(event.clientX, event.clientY)?.closest(`[${attribute}]`);
        if (!target) {
            return;
        }
        const overIndex = Number(target.getAttribute(attribute));
        if (!Number.isInteger(overIndex) || overIndex === drag.index) {
            return;
        }
        const fromIndex = drag.index;
        if (drag.kind === "video") {
            setForm((previous) => ({ ...previous, videos: reorderList(previous.videos, fromIndex, overIndex) }));
            setVideoDragIndex(overIndex);
        } else {
            setScreenshots((previous) => reorderList(previous, fromIndex, overIndex));
            setShotEditIndex((previous) => {
                if (previous === null) {
                    return previous;
                }
                if (previous === fromIndex) {
                    return overIndex;
                }
                if (fromIndex < previous && previous <= overIndex) {
                    return previous - 1;
                }
                if (overIndex <= previous && previous < fromIndex) {
                    return previous + 1;
                }
                return previous;
            });
            setShotDragIndex(overIndex);
        }
        drag.index = overIndex;
        setTileGhost((previous) => (previous ? { ...previous, index: overIndex } : previous));
    }

    function handleMediaPointerUp() {
        window.removeEventListener("pointermove", handleMediaPointerMove);
        window.removeEventListener("pointerup", handleMediaPointerUp);
        if (shotDragRef.current?.active) {
            suppressShotClickRef.current = Date.now();
        }
        shotDragRef.current = null;
        setShotDragIndex(null);
        setVideoDragIndex(null);
        setTileGhost(null);
    }

    function loadProjectForm(project) {
        setEditingId(project.id);
        setForm({
            name: project.name,
            description: project.description || "",
            category: project.category || "Otro",
            cover: typeof project.cover === "string" && project.cover.startsWith("http") ? project.cover : "",
            executablePath: project.executablePath || "",
            tags: (project.tags || []).join(", "),
            version: project.version || "0.1.0",
            releaseMode: project.releasedate ? "scheduled" : "today",
            releaseDate: isoToLocalInput(project.releasedate),
            releaseTimezone: project.releaseTimezone || defaultTimezone(),
            countdownBadge: Boolean(project.countdownBadge),
            credits: project.credits || "",
            links: (project.links || []).join("\n"),
            requirements: project.requirements || "",
            languages: Array.isArray(project.languages)
                ? project.languages
                : (typeof project.languages === "string" && project.languages
                    ? project.languages.split(",").map((lang) => lang.trim()).filter(Boolean)
                    : []),
            downloadMain: project.downloadMain || "",
            downloadUpdate: project.downloadUpdate || "",
            packagePath: project.packagePath || "",
            videos: Array.isArray(project.videos) ? project.videos : [],
            publishAs: project.publishAs || "self"
        });
        setCoverDataUrl(typeof project.cover === "string" && project.cover.startsWith("data:") ? project.cover : "");
        setFormDlcs(Array.isArray(project.dlcs) ? project.dlcs : []);
        setCoverPath("");
        const loadedAssets = project.assets || {};
        setAssets({
            ...EMPTY_ASSETS,
            ...loadedAssets,
            shadowColor: normalizeShadowColor(loadedAssets.shadowColor)
        });
        setScreenshots(
            Array.isArray(project.screenshots)
                ? project.screenshots.map((shot) => (typeof shot === "string"
                    ? { src: shot, name: "", description: "" }
                    : { src: shot.src || "", name: shot.name || "", description: shot.description || "" }))
                : []
        );
        setShowDescPreview(false);
        setShotEditIndex(null);
        setPreviewOpen(false);
        setAssetDialog(null);
        setShotsDialog(false);
        setExecutableDialog(false);
        setCoverDialog(false);
        setArchiveDialog(false);
        setVisibilityConfirm(null);
        setError("");
    }

    function discardDetailChanges() {
        const project = projects.find((entry) => entry.id === selectedId);
        if (project) {
            loadProjectForm(project);
        } else {
            setError("");
        }
    }

    function openDetail(id) {
        const project = projects.find((entry) => entry.id === id);
        if (project) {
            loadProjectForm(project);
        }
        setSelectedId(id);
        setVisibilityConfirm(null);
        setError("");
        setView("detail");
    }

    function openStats(project) {
        if (!project) {
            return;
        }
        setSelectedId(project.id);
        setError("");
        setView("stats");
    }

    function openUpdate(project) {
        if (!project) {
            return;
        }
        setSelectedId(project.id);
        setError("");
        setView("update");
    }

    function goBackFromForm() {
        setError("");
        setView("list");
    }

    function handleBack() {
        if (view === "form") {
            goBackFromForm();
            return;
        }
        if (view === "stats") {
            setError("");
            setView("detail");
            return;
        }
        setError("");
        if (view !== "list") {
            setView("list");
            return;
        }
        onNavigate && onNavigate("home");
    }

    async function handleSelectCover(path) {
        try {
            const dataUrl = await boundedImageDataUrl(await invoke("read_file_as_data_url", { path }));
            setCoverDataUrl(dataUrl);
            setCoverPath(path);
        } catch (coverError) {
            setError(String(coverError));
        } finally {
            setCoverDialog(false);
        }
    }

    async function validateHoverMusicSelection(path) {
        try {
            const dataUrl = await invoke("read_file_as_data_url", { path });
            return await validateHoverMusic(path, dataUrl);
        } catch {
            return HOVER_MUSIC_READ_ERROR;
        }
    }

    async function handleSelectAsset(path) {
        try {
            const dataUrl = await boundedImageDataUrl(await invoke("read_file_as_data_url", { path }));
            setAssets((previous) => ({ ...previous, [assetDialog]: dataUrl }));
        } catch (assetError) {
            setError(String(assetError));
        } finally {
            setAssetDialog(null);
        }
    }

    async function handleAddScreenshot(paths) {
        const selected = Array.isArray(paths) ? paths : [paths];
        try {
            const shots = await Promise.all(selected.filter(Boolean).map(async (path) => ({
                src: await boundedImageDataUrl(await invoke("read_file_as_data_url", { path })),
                name: "",
                description: ""
            })));
            setScreenshots((previous) => [...previous, ...shots]);
            setShotEditIndex((previous) => previous); // mantiene el editor abierto si ya lo estaba
        } catch (shotError) {
            setError(String(shotError));
        } finally {
            setShotsDialog(false);
        }
    }

    async function handleSubmit(event) {
        event.preventDefault();
        if (saving || !form.name.trim()) {
            return;
        }

        // Programación con zona IANA (§11): se valida antes de tocar el backend
        // y se guarda el instante inequívoco + la zona de referencia.
        const scheduled = form.releaseMode === "scheduled";
        const release = scheduled ? zonedTimeToInstant(form.releaseDate, form.releaseTimezone) : null;
        if (scheduled && (!form.releaseDate || !release || release.instant === null)) {
            setError(release?.reason === "nonexistent"
                ? t("timezones.nonexistent")
                : t("creator.invalidReleaseDate"));
            return;
        }
        // La fecha programada no puede estar en el pasado: se compara el
        // instante real, así vale igual para año, mes, semana, día u hora.
        if (scheduled && release.instant <= Date.now()) {
            setError(t("common.scheduledInPast"));
            return;
        }

        // Subida real (§224, misma regla que Actualizar Mod): si se eligió un
        // paquete, se sube al fileserver antes de guardar y la «Descarga
        // principal» queda con su enlace permanente. Sin fileserver se aborta
        // con el error a la vista, nunca se guarda una ruta local como enlace.
        let packageDownloadUrl = null;
        if (editingId && form.packagePath) {
            setSaving(true);
            try {
                const uploaded = await uploadPackage(form.packagePath, { title: form.name });
                packageDownloadUrl = uploaded?.downloadUrl || null;
                if (packageDownloadUrl) {
                    setForm((previous) => ({ ...previous, downloadMain: packageDownloadUrl }));
                }
            } catch (uploadError) {
                setSaving(false);
                setError(t("creator.uploadError", { error: String(uploadError?.message || uploadError) }));
                return;
            }
        }

        setSaving(true);
        setError("");
        const payload = {
            name: form.name,
            description: form.description,
            category: form.category,
            cover: coverDataUrl || form.cover.trim() || null,
            tags: form.tags.split(",").map((tag) => tag.trim()).filter(Boolean),
            version: form.version,
            executablePath: form.executablePath || null,
            releasedate: scheduled
                ? new Date(release.instant).toISOString()
                : new Date().toISOString(),
            releaseTimezone: scheduled ? form.releaseTimezone : null,
            countdownBadge: scheduled && form.countdownBadge,
            credits: form.credits,
            links: form.links.split("\n").map((link) => link.trim()).filter(Boolean),
            requirements: form.requirements,
            languages: form.languages,
            downloadMain: packageDownloadUrl || form.downloadMain.trim() || null,
            downloadUpdate: form.downloadUpdate.trim() || null,
            packagePath: form.packagePath || null,
            videos: form.videos,
            publishAs: form.publishAs || "self",
            assets: {
                banner: assets.banner || null,
                icon: assets.icon || null,
                projectCardImage: assets.projectCardImage || null,
                logo: assets.logo || null,
                libraryImage: assets.libraryImage || null,
                hoverImage: assets.hoverImage || null,
                hoverMusic: assets.hoverMusic || null,
                shadowColor: normalizeShadowColor(assets.shadowColor),
                trailer: assets.trailer || null
            },
            screenshots,
            dlcs: formDlcs
        };

        // Publicación nueva con paquete: la subida sigue en segundo plano y el
        // proyecto se crea al terminar; el PCN muestra la card con progreso.
        if (!editingId && form.packagePath) {
            startProjectUpload({
                id: `upload-${Date.now()}`,
                title: form.name,
                filePath: form.packagePath,
                payload: { ...payload, creator: session.username, generateCodeMaxUses: 100 },
                onFinished: () => reload()
            });
            setSaving(false);
            setView("list");
            return;
        }

        try {
            if (editingId) {
                await fetchJson(`${API}/creator/projects/${editingId}`, jsonOptions("PATCH", payload));
                setSelectedId(editingId);
            } else {
                const data = await fetchJson(`${API}/creator/projects`, jsonOptions("POST", {
                    ...payload,
                    creator: session.username,
                    generateCodeMaxUses: 100
                }));
                setEditingId(data.project.id);
                setSelectedId(data.project.id);
                setProjects((previous) => (
                    previous.some((project) => project.id === data.project.id)
                        ? previous
                        : [data.project, ...previous]
                ));
            }
            reload();
            notify({
                type: "success",
                category: "mods",
                eventId: editingId ? "mod_updated" : "mod_created",
                title: editingId ? t("creator.modUpdated") : t("creator.modCreated"),
                description: form.name
            });
            setView("detail");
        } catch (submitError) {
            setError(mapError(submitError));
        } finally {
            setSaving(false);
        }
    }

    async function handleUpdateSubmit(formData) {
        const project = projects.find((entry) => entry.id === selectedId);
        if (!project || saving) {
            return;
        }

        setSaving(true);
        setError("");

        // Guard check: una versión programada no puede nacer en el pasado
        // (hora, día, semana, mes o año), se compara el instante ingresado.
        if (formData.releaseDate && Date.parse(formData.releaseDate) <= Date.now()) {
            setError(t("common.scheduledInPast"));
            setSaving(false);
            return;
        }

        const existingAssets = project.assets || {};
        // Upload real (§224): el paquete local elegido se sube primero
        // al fileserver y la versión guarda su enlace permanente +
        // SHA-256/tamaño; sin fileserver configurado se aborta con el
        // error a la vista en vez de guardar un nombre de archivo falso.
        let uploadedMain = null;
        let uploadedPatch = null;
        try {
            if (formData.download?.file?.path) {
                uploadedMain = await uploadPackage(formData.download.file.path, { title: project.name });
            }
            if (formData.patch?.file?.path) {
                uploadedPatch = await uploadPackage(formData.patch.file.path, { title: `${project.name}${t("creator.patchSuffix")}` });
            }
        } catch (uploadError) {
            setError(t("creator.uploadError", { error: String(uploadError?.message || uploadError) }));
            setSaving(false);
            return;
        }
        const mainDownload = uploadedMain?.downloadUrl
            || formData.download.url
            || (formData.download.file ? formData.download.file.name : "")
            || project.downloadMain
            || null;
        const patchDownload = uploadedPatch?.downloadUrl
            || formData.patch.url
            || (formData.patch.file ? formData.patch.file.name : "")
            || project.downloadUpdate
            || null;
        const trailerUrls = Array.isArray(formData.trailerUrls) ? formData.trailerUrls.filter(Boolean) : [];
        const currentVideos = Array.isArray(project.videos) ? project.videos : [];
        const removedVideos = Array.isArray(formData.removedVideos) ? formData.removedVideos : [];
        const keptVideos = currentVideos.filter((url) => !removedVideos.includes(url));
        const videos = (() => {
            const editedKept = keptVideos.map((url) => (formData.videoEdits?.[url] ? String(formData.videoEdits[url]) : url));
            const keys = Array.isArray(formData.videoOrder) ? formData.videoOrder : [];
            if (keys.length === 0) {
                return [...editedKept, ...trailerUrls.filter((url) => !keptVideos.includes(url))];
            }
            const pubByKey = new Map(keptVideos.map((url, index) => [`pub:${url}`, editedKept[index]]));
            const result = [];
            const usedPub = new Set();
            const usedNew = [];
            keys.forEach((key) => {
                if (typeof key !== "string") {
                    return;
                }
                if (key.startsWith("pub:")) {
                    if (pubByKey.has(key) && !usedPub.has(key)) {
                        result.push(pubByKey.get(key));
                        usedPub.add(key);
                    }
                } else if (key.startsWith("new:")) {
                    const url = key.slice(4);
                    result.push(url);
                    usedNew.push(url);
                }
            });
            keptVideos.forEach((url, index) => {
                if (!usedPub.has(`pub:${url}`)) {
                    result.push(editedKept[index]);
                }
            });
            trailerUrls.filter((url) => !usedNew.includes(url)).forEach((url) => result.push(url));
            return result;
        })();
        const updateTitle = String(formData.updateName || "").trim()
            || String(formData.version || project.version || "0.1.0").trim();
        const changelogBody = String(formData.changelogs || "");
        const changelog = changelogBody.split(/\r?\n/)[0]?.trim() === updateTitle
            ? changelogBody
            : `${updateTitle}\n${changelogBody}`;
        const removedScreenshots = Array.isArray(formData.removedScreenshots) ? formData.removedScreenshots : [];
        const keptScreenshots = (Array.isArray(project.screenshots) ? project.screenshots : [])
            .filter((shot) => !removedScreenshots.includes(typeof shot === "string" ? shot : shot?.src));

        const payload = {
            name: project.name,
            description: project.description || "",
            category: project.category || "Otro",
            cover: formData.cover?.dataUrl || project.cover || null,
            tags: Array.isArray(project.tags) ? project.tags : [],
            version: formData.version || project.version || "0.1.0",
            executablePath: project.executablePath || null,
            releasedate: formData.releaseDate || project.releasedate || new Date().toISOString(),
            countdownBadge: Boolean(formData.countdownBadge),
            credits: project.credits || "",
            links: Array.isArray(project.links) ? project.links : [],
            requirements: project.requirements || "",
            changelog,
            languages: Array.isArray(formData.languages) ? formData.languages : (project.languages || []),
            downloadMain: mainDownload,
            downloadUpdate: patchDownload,
            packagePath: project.packagePath || null,
            videos,
            publishAs: project.publishAs || "self",
            assets: {
                ...existingAssets,
                banner: formData.banner?.dataUrl || existingAssets.banner || null,
                projectCardImage: formData.projectCardImage?.dataUrl || existingAssets.projectCardImage || null,
                hoverImage: formData.hoverImages[0]?.dataUrl || existingAssets.hoverImage || null,
                hoverMusic: formData.hoverMusic || existingAssets.hoverMusic || null,
                shadowColor: formData.shadowColor || existingAssets.shadowColor || null,
                trailer: trailerUrls[0] || (removedVideos.includes(existingAssets.trailer) ? null : existingAssets.trailer || null)
            },
            screenshots: buildOrderedScreenshots(
                keptScreenshots,
                formData.screenshotEdits,
                formData.mediaShotOrder,
                formData.newImages
            )
        };

        try {
            await fetchJson(`${API}/creator/projects/${selectedId}`, jsonOptions("PATCH", payload));

            // Además de actualizar el proyecto se registra la entrada del
            // historial: crear una versión nueva o editar la más reciente.
            const versionPayload = {
                version: formData.version || project.version || "0.1.0",
                name: String(formData.updateName || "").trim(),
                changelog,
                releaseAt: formData.releaseDate,
                showCountdown: Boolean(formData.countdownBadge),
                downloadUrl: uploadedMain?.downloadUrl || undefined,
                checksum: uploadedMain?.sha256 || undefined,
                fileSize: uploadedMain?.sizeBytes || undefined
            };
            const versionResponse = editingVersionId
                ? await updateProjectVersion(selectedId, editingVersionId, versionPayload)
                : await createProjectVersion(selectedId, versionPayload);

            replaceProject({
                ...project,
                ...payload,
                versions: Array.isArray(versionResponse.versions) ? versionResponse.versions : []
            });

            // Multimedia preparada en la misma sección: se publica junto a la
            // versión sin volver a tocar el número de versión del proyecto.
            if (Array.isArray(formData.mediaPublication?.items) && formData.mediaPublication.items.length > 0) {
                try {
                    await createProjectMedia(selectedId, formData.mediaPublication);
                } catch (mediaError) {
                    setError(t("creator.mediaPublishError", { error: mapError(mediaError) }));
                }
            }

            setEditingVersionId(null);
            reload();
            notify({
                type: "success",
                category: "mods",
                eventId: "version_published",
                title: t("creator.versionPublished"),
                description: `${project.name} · v${versionPayload.version}`
            });
            // Se queda en Actualizar Mod: la pestaña Versiones ya muestra el
            // historial actualizado, igual que la pestaña DLCs al guardar.
        } catch (updateError) {
            setError(mapError(updateError));
            setView("update");
            throw updateError;
        } finally {
            setSaving(false);
        }
    }

    async function confirmVisibilityChange() {
        const target = visibilityConfirm;
        if (!target) {
            return;
        }
        await changeVisibility(target);
        setVisibilityConfirm(null);
    }

    async function changeVisibility(visibility) {
        if (actionBusy || !selectedId) {
            return;
        }
        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/projects/${selectedId}/visibility`, jsonOptions("POST", { visibility }));
            reload();
        } catch (visibilityError) {
            setError(mapError(visibilityError));
        } finally {
            setActionBusy(false);
        }
    }

    async function handleRespondRequest(requestId, action) {
        if (actionBusy) {
            return;
        }

        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/requests/${requestId}/respond`, jsonOptions("POST", {
                creator: session.username,
                action
            }));
            notify({
                type: action === "accept" ? "success" : "info",
                category: "community",
                eventId: action === "accept" ? "invitation_accepted" : "invitation_declined",
                title: action === "accept" ? t("creator.invitationAccepted") : t("creator.invitationDeclined"),
                description: ""
            });
            reload();
        } catch (requestError) {
            setError(mapError(requestError));
        } finally {
            setActionBusy(false);
        }
    }

    function renderLogoutConfirm() {
        if (!logoutConfirm) return null;
        return (
            <div className={styles["confirm-overlay"]} onClick={() => setLogoutConfirm(false)}>
                <div
                    className={styles["confirm-panel"]}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="logout-confirm-title"
                    onClick={(event) => event.stopPropagation()}
                >
                    <h2 id="logout-confirm-title" className={styles["confirm-title"]}>{t("common.signOut")}</h2>
                    <p className={styles["confirm-text"]}>{t("creator.logoutConfirmText")}</p>
                    <div className={styles["confirm-actions"]}>
                        <button type="button" className={styles["cancel-btn"]} onClick={() => setLogoutConfirm(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="button" className={styles["submit-btn"]} onClick={() => { setLogoutConfirm(false); handleLogout(); }}>
                            {t("common.signOut")}
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    function renderWelcomeBar() {
        return (
            <>
            <header className={styles["welcome-bar"]}>
                <button type="button" className={styles["back-btn"]} onClick={handleBack} aria-label={t("common.backTitle")} title={t("common.backTitle")}>
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M19 12H5" />
                        <path d="M12 19l-7-7 7-7" />
                    </svg>
                    {t("common.back")}
                </button>
                <h1 className={styles["welcome"]}>{t("pcn.welcome", { name: session.displayName })}</h1>
                <div className={styles["header-buttons"]}>
                    {!isTester && (
                        <button
                            type="button"
                            className={styles["icon-btn"]}
                            title={t("creator.devGroups")}
                            aria-label={t("creator.devGroups")}
                            onClick={() => { setError(""); setView("groups"); }}
                        >
                            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                                <circle cx="9" cy="7" r="4" />
                                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                            </svg>
                        </button>
                    )}
                    <button
                        type="button"
                        className={styles["icon-btn"]}
                        title={t("creator.accountSettings")}
                        aria-label={t("creator.accountSettings")}
                        onClick={() => { setError(""); setAccountReturnView(view); setView("accountSettings"); }}
                    >
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="3" />
                            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                        </svg>
                    </button>
                    <button
                        type="button"
                        className={`${styles["icon-btn"]} ${styles["icon-btn-danger"]}`}
                        title={t("common.signOut")}
                        aria-label={t("common.signOut")}
                        onClick={() => setLogoutConfirm(true)}
                    >
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
                            <line x1="12" y1="2" x2="12" y2="12" />
                        </svg>
                    </button>
                </div>
            </header>
            {renderLogoutConfirm()}
            </>
        );
    }

    if (!session) {
        return (
            <div className={`${styles["creator"]} ${styles["authView"]}`}>
                <AuthBackdrop />
                {accountMode === "register" && (
                    <button
                        type="button"
                        className={`${styles["back-btn"]} ${styles["auth-back"]}`}
                        onClick={() => switchAccountMode("welcome")}
                        aria-label={t("common.backTitle")}
                        title={t("common.backTitle")}
                    >
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M19 12H5" />
                            <path d="M12 19l-7-7 7-7" />
                        </svg>
                        {t("common.back")}
                    </button>
                )}
                <div className={styles["login-panel"]}>
                    <h1 className={styles["title"]}>PRISMA CREATOR NETWORK</h1>
                    <p className={styles["subtitle"]}>
                        {t("account.subtitle")}
                    </p>

                    {accountNotice && <p className={styles["hint"]}>{accountNotice}</p>}

                    {accountMode === "welcome" && (
                    <div className={styles["login-form"]}>
                        <p className={styles["subtitle"]}>{t("account.welcomeTitle")}</p>
                        <p className={styles["hint"]}>{t("account.welcomeText")}</p>
                        <button type="button" className={styles["login-btn"]} onClick={() => switchAccountMode("login")}>
                            {t("account.welcomeSignIn")}
                        </button>
                        <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("register")}>
                            {t("account.welcomeRegister")}
                        </button>
                    </div>
                    )}

                    {accountMode === "login" && (
                    <form onSubmit={handleLogin} className={styles["login-form"]}>
                        <input
                            className={styles["input"]}
                            type="text"
                            value={accountUser}
                            onChange={(event) => setAccountUser(event.target.value)}
                            autoComplete="username"
                            placeholder={t("account.identifierPlaceholder")}
                            aria-label={t("account.identifier")}
                        />

                        <input
                            className={styles["input"]}
                            type="password"
                            value={accountPass}
                            onChange={(event) => setAccountPass(event.target.value)}
                            autoComplete="current-password"
                            placeholder={t("account.password")}
                            aria-label={t("account.password")}
                        />

                        {error && <p className={styles["error"]}>{error}</p>}

                        <button
                            type="submit"
                            className={styles["login-btn"]}
                            disabled={accountBusy || !accountUser.trim() || !accountPass}
                        >
                            {accountBusy ? t("account.connecting") : t("account.signIn")}
                        </button>
                        <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("recover")}>
                            {t("account.forgotPassword")}
                        </button>
                    </form>
                    )}

                    {accountMode === "recover" && (
                    <div className={styles["login-form"]}>
                        <p className={styles["hint"]}>{t("account.recoverTitle")}</p>
                        {/* PCN se identifica con el correo: alcanza con cambiar la clave. */}
                        <button type="button" className={styles["login-btn"]} onClick={() => switchAccountMode("reset")}>
                            {t("account.recoverPass")}
                        </button>
                        <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("login")}>
                            {t("account.backToLogin")}
                        </button>
                    </div>
                    )}

                    {accountMode === "recover-user" && (
                    <form onSubmit={handleRecoverUsername} className={styles["login-form"]}>
                        <p className={styles["hint"]}>{t("account.usernameRecoverHint")}</p>
                        <label className={styles["label"]}>
                            {t("account.resetIdentifier")}
                            <input
                                className={styles["input"]}
                                type="text"
                                value={resetId}
                                onChange={(event) => setResetId(event.target.value)}
                                autoComplete="email"
                                placeholder={t("account.identifierPlaceholder")}
                            />
                        </label>
                        {error && <p className={styles["error"]}>{error}</p>}
                        <button
                            type="submit"
                            className={styles["login-btn"]}
                            disabled={accountBusy || !resetId.trim()}
                        >
                            {accountBusy ? t("account.connecting") : t("account.requestUsername")}
                        </button>
                        <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("recover")}>
                            {t("common.back")}
                        </button>
                    </form>
                    )}

                    {accountMode === "reset" && (
                    <form onSubmit={handleForgotPassword} className={styles["login-form"]}>
                        <p className={styles["hint"]}>{t("account.resetHint")}</p>
                        <label className={styles["label"]}>
                            {t("account.resetIdentifier")}
                            <input
                                className={styles["input"]}
                                type="text"
                                value={resetId}
                                onChange={(event) => setResetId(event.target.value)}
                                autoComplete="email"
                                placeholder={t("account.identifierPlaceholder")}
                            />
                        </label>
                        {error && <p className={styles["error"]}>{error}</p>}
                        <button
                            type="submit"
                            className={styles["login-btn"]}
                            disabled={accountBusy || !resetId.trim()}
                        >
                            {accountBusy ? t("account.connecting") : t("account.requestCode")}
                        </button>
                        <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("login")}>
                            {t("account.backToLogin")}
                        </button>
                    </form>
                    )}

                    {accountMode === "reset-code" && (
                    <form onSubmit={handleResetPassword} className={styles["login-form"]}>
                        <p className={styles["hint"]}>{t("account.resetSent")}</p>
                        <label className={styles["label"]}>
                            {t("account.resetCode")}
                            <input
                                className={styles["input"]}
                                type="text"
                                value={resetCode}
                                onChange={(event) => setResetCode(event.target.value)}
                                autoComplete="one-time-code"
                                placeholder={t("account.codePlaceholder")}
                            />
                        </label>
                        <label className={styles["label"]}>
                            {t("account.newPassword")}
                            <input
                                className={styles["input"]}
                                type="password"
                                value={accountPass}
                                onChange={(event) => setAccountPass(event.target.value)}
                                autoComplete="new-password"
                            />
                        </label>
                        <label className={styles["label"]}>
                            {t("account.confirmPassword")}
                            <input
                                className={styles["input"]}
                                type="password"
                                value={accountPassConfirm}
                                onChange={(event) => setAccountPassConfirm(event.target.value)}
                                autoComplete="new-password"
                            />
                        </label>
                        {error && <p className={styles["error"]}>{error}</p>}
                        <button
                            type="submit"
                            className={styles["login-btn"]}
                            disabled={accountBusy || !resetCode.trim() || !accountPass || !accountPassConfirm}
                        >
                            {accountBusy ? t("account.connecting") : t("account.resetSubmit")}
                        </button>
                        <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("login")}>
                            {t("account.backToLogin")}
                        </button>
                    </form>
                    )}

                    {accountMode === "register" && (
                    <form onSubmit={handleRegister} className={styles["login-form"]}>
                        <label className={styles["label"]}>
                            {t("account.displayNameOptional")}
                            <input
                                className={styles["input"]}
                                type="text"
                                value={regName}
                                onChange={(event) => setRegName(event.target.value)}
                                autoComplete="name"
                                placeholder={t("account.displayNamePlaceholder")}
                            />
                        </label>

                        <label className={styles["label"]}>
                            {t("account.publicId")}
                            <span className={styles["public-id-row"]}>
                                <input
                                    className={styles["input"]}
                                    type="text"
                                    value={regPublicId}
                                    onChange={(event) => setRegPublicId(event.target.value)}
                                    autoComplete="username"
                                    placeholder={t("account.publicIdPlaceholder")}
                                />
                                <button
                                    type="button"
                                    className={styles["icon-btn"]}
                                    onClick={rotatePublicId}
                                    aria-label={t("account.generateAlternatives")}
                                    title={t("account.generateAlternatives")}
                                >
                                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
                                        <path d="M13.5 2v3.2h-3.2" />
                                    </svg>
                                </button>
                            </span>
                        </label>

                        <label className={styles["label"]}>
                            {t("account.email")}
                            <input
                                className={styles["input"]}
                                type="email"
                                value={regEmail}
                                onChange={(event) => setRegEmail(event.target.value)}
                                autoComplete="email"
                                placeholder={t("account.emailPlaceholder")}
                            />
                        </label>

                        <label className={styles["label"]}>
                            {t("account.password")}
                            <input
                                className={styles["input"]}
                                type="password"
                                value={accountPass}
                                onChange={(event) => setAccountPass(event.target.value)}
                                autoComplete="new-password"
                                placeholder={t("account.password")}
                            />
                        </label>

                        <PasswordStrength value={accountPass} />

                        <label className={styles["label"]}>
                            {t("account.confirmPassword")}
                            <input
                                className={styles["input"]}
                                type="password"
                                value={accountPassConfirm}
                                onChange={(event) => setAccountPassConfirm(event.target.value)}
                                autoComplete="new-password"
                                placeholder={t("account.confirmPassword")}
                            />
                        </label>

                        <div className={styles["privacy-box"]}>
                            <h3 className={styles["privacy-title"]}>{t("account.privacyBasics")}</h3>
                            {[
                                ["showBio", "profile.showBio"],
                                ["showFollowers", "profile.showFollowers"],
                                ["allowComments", "profile.allowComments"]
                            ].map(([key, labelKey]) => (
                                <label key={key} className={styles["label"]}>
                                    <input type="checkbox" checked={regPrivacy[key]} onChange={() => toggleRegPrivacy(key)} />
                                    {t(labelKey)}
                                </label>
                            ))}
                        </div>

                        {error && <p className={styles["error"]}>{error}</p>}

                        <button
                            type="submit"
                            className={styles["login-btn"]}
                            disabled={accountBusy || !regPublicId.trim() || !regEmail.trim() || !accountPass || !accountPassConfirm}
                        >
                            {accountBusy ? t("account.creatingAccount") : t("account.createAccount")}
                        </button>
                    </form>
                    )}

                    {accountMode === "verify" && (
                    <form onSubmit={handleVerify} className={styles["login-form"]}>
                        <p className={styles["hint"]}>
                            {t("account.codeHint", { email: regEmail.trim() || t("account.email") })}
                        </p>

                        <label className={styles["label"]}>
                            {t("account.codeLabel")}
                            <input
                                className={styles["input"]}
                                type="text"
                                value={regToken}
                                onChange={(event) => setRegToken(event.target.value)}
                                autoComplete="one-time-code"
                                placeholder={t("account.codePlaceholder")}
                            />
                        </label>

                        {error && <p className={styles["error"]}>{error}</p>}

                        <button
                            type="submit"
                            className={styles["login-btn"]}
                            disabled={accountBusy || !regToken.trim()}
                        >
                            {accountBusy ? t("account.verifying") : t("account.verifyAndEnter")}
                        </button>

                        <button
                            type="button"
                            className={styles["account-toggle"]}
                            onClick={handleResend}
                            disabled={accountBusy}
                        >
                            {t("account.resendCode")}
                        </button>
                    </form>
                    )}

                    {accountMode === "activate" && (
                    <form onSubmit={handleActivate} className={styles["login-form"]}>
                        <p className={styles["hint"]}>
                            {t("account.activateHint", { username: accountUser.trim() })}
                        </p>

                        <label className={styles["label"]}>
                            {t("account.newPassword")}
                            <input
                                className={styles["input"]}
                                type="password"
                                value={accountPass}
                                onChange={(event) => setAccountPass(event.target.value)}
                                autoComplete="new-password"
                                placeholder={t("account.newPassword")}
                            />
                        </label>

                        <label className={styles["label"]}>
                            {t("account.confirmPassword")}
                            <input
                                className={styles["input"]}
                                type="password"
                                value={accountPassConfirm}
                                onChange={(event) => setAccountPassConfirm(event.target.value)}
                                autoComplete="new-password"
                                placeholder={t("account.confirmPassword")}
                            />
                        </label>

                        {error && <p className={styles["error"]}>{error}</p>}

                        <button
                            type="submit"
                            className={styles["login-btn"]}
                            disabled={accountBusy || !accountPass || !accountPassConfirm}
                        >
                            {accountBusy ? t("account.activating") : t("account.activateAccount")}
                        </button>
                    </form>
                    )}

                    {accountMode === "login" && (
                        <>
                            <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("register")}>
                                {t("account.createToggle")}
                            </button>
                            <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("verify")}>
                                {t("account.verifyToggle")}
                            </button>
                        </>
                    )}
                    {accountMode === "register" && (
                        <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("login")}>
                            {t("account.haveAccountToggle")}
                        </button>
                    )}
                    {accountMode === "verify" && (
                        <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("login")}>
                            {t("account.backToLogin")}
                        </button>
                    )}
                    {accountMode === "activate" && (
                        <button type="button" className={styles["account-toggle"]} onClick={() => switchAccountMode("login")}>
                            {t("account.backToLogin")}
                        </button>
                    )}

                    {import.meta.env.DEV && (
                    <p className={styles["hint"]}>
                        {t("account.testAccounts")}
                    </p>
                    )}
                </div>
            </div>
        );
    }

    if (view === "accountSettings") {
        // Fecha real de creador (§7.3): el proyecto más antiguo del usuario,
        // no la fecha de registro.
        const creatorSinceTime = ownProjects.reduce((oldest, project) => {
            const time = Date.parse(project.createdAt || "");
            if (!Number.isFinite(time)) return oldest;
            return oldest === null || time < oldest ? time : oldest;
        }, null);
        return (
            <div className={`${styles["creator"]} ${styles["creatorProfile"]}`}>
                <AccountSettings
                    session={session}
                    hasPublishedProject={ownProjects.some((entry) => entry.visibility === "published")}
                    isTesting={testingProjects.length > 0}
                    creatorSince={creatorSinceTime === null ? null : new Date(creatorSinceTime).toISOString()}
                    onBack={() => { reload(); setView(accountReturnView); }}
                    onLogout={() => setLogoutConfirm(true)}
                    onEditProfile={() => { setProfileId(session?.id ?? null); setView("profileEdit"); }}
                />
                {renderLogoutConfirm()}
            </div>
        );
    }

    if (view === "profile") {
        return (
            <div className={`${styles["creator"]} ${styles["creatorProfile"]}`}>
                <UserProfile
                    session={session}
                    users={users}
                    profileId={profileId}
                    reloadKey={profileReloadKey}
                    onBack={handleBack}
                    onOpenProfile={(userId) => openProfile(userId)}
                    onEditProfile={() => { setError(""); setView("profileEdit"); }}
                    onEditProject={openDetail}
                />
            </div>
        );
    }

    if (view === "profileEdit") {
        return (
            <div className={`${styles["creator"]} ${styles["creatorProfile"]}`}>
                <ProfileEditor
                    session={session}
                    profileId={profileId}
                    onBack={() => openProfile(profileId ?? session?.id)}
                    onSaved={() => openProfile(profileId ?? session?.id)}
                />
            </div>
        );
    }

    if (!canAccessCreator) {
        return (
            <div className={styles["creator"]}>
                <div className={styles["state-block"]}>
                    <p className={styles["state-text"]}>
                        {t("account.sectionRestricted")}
                    </p>
                    <p className={styles["state-text"]}>
                        {t("account.currentSession", { name: session.displayName, role: ROLE_LABEL_KEYS[session.role] ? t(ROLE_LABEL_KEYS[session.role]) : session.role })}
                    </p>
                    {session.activated === false && (
                        <>
                            <p className={styles["state-text"]}>
                                {t("account.pendingNotice")}
                            </p>
                            <button
                                type="button"
                                className={styles["retry-btn"]}
                                onClick={() => { const pendingUser = session.username; handleLogout(); setAccountUser(pendingUser); setAccountMode("verify"); }}
                            >
                                {t("account.verifyEmailButton")}
                            </button>
                        </>
                    )}
                    <button type="button" className={styles["retry-btn"]} onClick={() => setLogoutConfirm(true)}>
                        {t("common.signOut")}
                    </button>
                </div>
                {renderLogoutConfirm()}
            </div>
        );
    }

    if (status === "loading") {
        return (
            <div className={styles["creator"]}>
                <div className={styles["state-block"]}>
                    <p className={styles["state-text"]}>{t("creator.loadingProjects")}</p>
                </div>
            </div>
        );
    }

    if (status === "error") {
        return (
            <div className={styles["creator"]}>
                <div className={styles["state-block"]}>
                    <p className={styles["state-text"]}>{error || t("creator.connectionError")}</p>
                    <button
                        type="button"
                        className={styles["retry-btn"]}
                        onClick={() => {
                            setError("");
                            setStatus("loading");
                            reload();
                        }}
                    >
                        {t("creator.retry")}
                    </button>
                </div>
            </div>
        );
    }

    function renderModForm(embedded = false) {
        return (
            <>
                <form
                    onSubmit={handleSubmit}
                    className={embedded
                        ? `${styles["meta-panel"]} ${styles["meta-panel-embedded"]}`
                        : styles["meta-panel"]}
                >
                    {embedded && <h2 className={styles["form-header"]}>{t("creator.editMod")}</h2>}

                    <span className={styles["group-title"]}>{t("creator.info")}</span>

                    <label className={styles["label"]}>
                        {t("creator.projectName")}
                        <input className={styles["input"]} type="text" name="name" value={form.name} onChange={handleFormChange} required />
                    </label>

                    <div className={styles["label"]}>
                        <div className={styles["label-head"]}>
                            {t("creator.descriptionLabel")}
                            <button
                                type="button"
                                className={styles["preview-toggle"]}
                                onClick={() => setShowDescPreview((previous) => !previous)}
                            >
                                {showDescPreview ? t("creator.edit") : t("creator.previewLabel")}
                            </button>
                        </div>
                        {showDescPreview ? (
                            <div
                                className={styles["md-preview"]}
                                dangerouslySetInnerHTML={{ __html: renderMarkdown(form.description) }}
                            />
                        ) : (
                            <textarea className={styles["textarea"]} name="description" value={form.description} onChange={handleFormChange} required />
                        )}
                    </div>

                    <label className={styles["label"]}>
                        {t("creator.category")}
                        <select className={styles["input"]} name="category" value={form.category} onChange={handleFormChange}>
                            {CATEGORIES.map((category) => (
                                <option key={category} value={category}>{category}</option>
                            ))}
                        </select>
                    </label>

                    <div className={styles["label"]}>
                        {t("creator.coverLabel")}
                        <div className={styles["row-inline"]}>
                            <input
                                className={styles["input"]}
                                type="url"
                                name="cover"
                                value={form.cover}
                                onChange={handleFormChange}
                                placeholder="https://..."
                            />
                            <button type="button" className={styles["browse-btn"]} onClick={() => setCoverDialog(true)}>
                                {t("creator.browse")}
                            </button>
                            {coverPath && (
                                <button
                                    type="button"
                                    className={styles["clear-btn"]}
                                    title={t("creator.removeCover")}
                                    onClick={() => { setCoverDataUrl(""); setCoverPath(""); }}
                                >
                                    ✕
                                </button>
                            )}
                        </div>
                        {coverPath && <p className={styles["field-hint"]}>{coverPath}</p>}
                        <p className={styles["field-hint"]}>{t("creator.coverHint")}</p>
                    </div>

                    <div className={styles["label"]}>
                        {t("creator.executablePath")}
                        <div className={styles["row-inline"]}>
                            <input
                                className={styles["input"]}
                                type="text"
                                value={form.executablePath}
                                onChange={(event) => setForm((previous) => ({ ...previous, executablePath: event.target.value }))}
                                placeholder={t("creator.selectFile")}
                                readOnly
                            />
                            <button type="button" className={styles["browse-btn"]} onClick={() => setExecutableDialog(true)}>
                                {t("creator.explore")}
                            </button>
                        </div>
                    </div>

                    <label className={styles["label"]}>
                        {t("creator.versionLabel")}
                        <VersionInput value={form.version} onChange={(version) => setForm((previous) => ({ ...previous, version }))} />
                    </label>

                    <label className={styles["label"]}>
                        {t("creator.tags")}
                        <input className={styles["input"]} type="text" name="tags" value={form.tags} onChange={handleFormChange} placeholder="GTA SA, Total Conversion" />
                    </label>

                    <span className={styles["group-title"]}>{t("creator.release")}</span>

                    <div className={styles["radio-row"]}>
                        <label className={styles["radio-label"]}>
                            <input
                                type="radio"
                                name="releaseMode"
                                checked={form.releaseMode === "today"}
                                onChange={() => setForm((previous) => ({ ...previous, releaseMode: "today" }))}
                            />
                            {t("creator.releaseToday")}
                        </label>
                        <label className={styles["radio-label"]}>
                            <input
                                type="radio"
                                name="releaseMode"
                                checked={form.releaseMode === "scheduled"}
                                onChange={() => setForm((previous) => ({ ...previous, releaseMode: "scheduled" }))}
                            />
                            {t("creator.releaseScheduled")}
                        </label>
                    </div>

                    {form.releaseMode === "scheduled" && (
                        <>
                            <label className={styles["label"]}>
                                {t("creator.releaseDate")}
                                <input
                                    className={styles["input"]}
                                    type="datetime-local"
                                    name="releaseDate"
                                    min={nowLocalInput()}
                                    value={form.releaseDate}
                                    onChange={handleFormChange}
                                />
                            </label>
                            {zonedTimeToInstant(form.releaseDate, form.releaseTimezone).reason === "nonexistent" && (
                                <p className={styles["error"]}>{t("timezones.nonexistent")}</p>
                            )}
                            {zonedTimeToInstant(form.releaseDate, form.releaseTimezone).reason === "ambiguous" && (
                                <p className={styles["hint"]}>{t("timezones.ambiguous")}</p>
                            )}
                            <button
                                type="button"
                                className={styles["new-btn"]}
                                onClick={() => setWorldTimesOpen(true)}
                            >
                                {t("timezones.worldTimes")}
                            </button>
                            {worldTimesOpen && (
                                <WorldTimesPanel
                                    value={{ local: form.releaseDate || nowLocalInput(), zone: form.releaseTimezone }}
                                    onChange={({ local, zone }) => setForm((previous) => ({ ...previous, releaseDate: local, releaseTimezone: zone }))}
                                    onClose={() => setWorldTimesOpen(false)}
                                />
                            )}
                            <div className={styles["radio-row"]}>
                                <label className={styles["radio-label"]}>
                                    <input
                                        type="radio"
                                        name="countdownBadge"
                                        checked={form.countdownBadge}
                                        onChange={() => setForm((previous) => ({ ...previous, countdownBadge: true }))}
                                    />
                                    {t("creator.countdownBadge")}
                                </label>
                                <label className={styles["radio-label"]}>
                                    <input
                                        type="radio"
                                        name="countdownBadge"
                                        checked={!form.countdownBadge}
                                        onChange={() => setForm((previous) => ({ ...previous, countdownBadge: false }))}
                                    />
                                    {t("creator.countdownSilent")}
                                </label>
                            </div>
                        </>
                    )}

                    <span className={styles["group-title"]}>{t("creator.details")}</span>

                    <label className={styles["label"]}>
                        {t("creator.publishAs")}
                        <select className={styles["input"]} name="publishAs" value={form.publishAs} onChange={handleFormChange}>
                            <option value="self">{t("creator.publishAsSelf", { name: session.displayName })}</option>
                            {groups.map((group) => (
                                <option key={group.id} value={group.id}>{t("creator.publishAsGroup", { name: group.name })}</option>
                            ))}
                        </select>
                        <p className={styles["field-hint"]}>
                            {t("creator.publishAsHint")}
                        </p>
                    </label>

                    <label className={styles["label"]}>
                        {t("creator.credits")}
                        <textarea
                            className={styles["textarea"]}
                            name="credits"
                            value={form.credits}
                            onChange={handleFormChange}
                            placeholder={t("creator.creditsPlaceholder")}
                        />
                    </label>

                    <label className={styles["label"]}>
                        {t("creator.links")}
                        <textarea
                            className={styles["textarea"]}
                            name="links"
                            value={form.links}
                            onChange={handleFormChange}
                            placeholder={"https://...\nhttps://discord.gg/..."}
                        />
                    </label>

                    <label className={styles["label"]}>
                        {t("creator.requirements")}
                        <textarea
                            className={styles["textarea"]}
                            name="requirements"
                            value={form.requirements}
                            onChange={handleFormChange}
                            placeholder={"Windows 10 64-bit\nGTA SA 1.0 US"}
                        />
                    </label>

                    <div className={styles["label"]}>
                        {t("creator.languages")}
                        {form.languages.length > 0 && (
                            <div className={styles["lang-chips"]}>
                                {form.languages.map((lang) => (
                                    <span className={styles["lang-chip"]} key={lang}>
                                        {lang}
                                        <button
                                            type="button"
                                            className={styles["lang-chip-remove"]}
                                            title={t("creator.removeLanguage", { language: lang })}
                                            onClick={() => removeLanguage(lang)}
                                        >
                                            ✕
                                        </button>
                                    </span>
                                ))}
                            </div>
                        )}
                        <select
                            className={styles["input"]}
                            value=""
                            onChange={(event) => { if (event.target.value) addLanguage(event.target.value); }}
                            disabled={
                                languageOptions.length > 0
                                && languageOptions.every((lang) => form.languages.includes(lang))
                            }
                        >
                            <option value="" disabled>
                                {languageOptions.length === 0
                                    ? t("creator.languagesLoading")
                                    : (languageOptions.every((lang) => form.languages.includes(lang))
                                        ? t("creator.languagesAllAdded")
                                        : t("creator.languagePlaceholder"))}
                            </option>
                            {languageOptions
                                .filter((lang) => !form.languages.includes(lang))
                                .map((lang) => (
                                    <option key={lang} value={lang}>{lang}</option>
                                ))}
                        </select>
                        <p className={styles["field-hint"]}>{t("creator.languagesHint")}</p>
                    </div>

                    <span className={styles["group-title"]}>{t("creator.files")}</span>

                    <div className={styles["label"]}>
                        {t("creator.modFile")}
                        <div className={styles["row-inline"]}>
                            <input
                                className={styles["input"]}
                                type="text"
                                value={form.packagePath}
                                placeholder={t("creator.selectModPackage")}
                                readOnly
                            />
                            <button type="button" className={styles["browse-btn"]} onClick={() => setArchiveDialog(true)}>
                                {t("creator.browse")}
                            </button>
                            {form.packagePath && (
                                <button
                                    type="button"
                                    className={styles["clear-btn"]}
                                    title={t("creator.removeModFile")}
                                    onClick={() => setForm((previous) => ({ ...previous, packagePath: "" }))}
                                >
                                    ✕
                                </button>
                            )}
                        </div>
                        <p className={styles["field-hint"]}>
                            {t("creator.archiveHint", { exts: ARCHIVE_EXTENSIONS.map((extension) => `.${extension}`).join(", ") })}
                        </p>
                    </div>

                    <span className={styles["group-title"]}>{t("creator.assets")}</span>

                    {ASSET_FIELDS.map((asset) => (
                        <div className={styles["asset-block"]} key={asset.key}>
                            <div className={styles["asset-row"]}>
                                <span className={styles["asset-label"]}>{t(asset.labelKey)}</span>
                                <div className={styles["asset-controls"]}>
                                    {asset.key !== "hoverMusic" && assets[asset.key] && (
                                        <div className={styles["asset-thumb"]}>
                                            <img src={assets[asset.key]} alt="" />
                                        </div>
                                    )}
                                    <input
                                        className={styles["input"]}
                                        type="text"
                                        value={assets[asset.key] || ""}
                                        onChange={(event) => setAssets((previous) => ({ ...previous, [asset.key]: event.target.value }))}
                                        placeholder={asset.key === "hoverMusic" ? t("creator.audioFile") : "https://..."}
                                    />
                                    <button type="button" className={styles["browse-btn"]} onClick={() => setAssetDialog(asset.key)}>
                                        {t("creator.browse")}
                                    </button>
                                    {assets[asset.key] && (
                                        <button
                                            type="button"
                                            className={styles["clear-btn"]}
                                            title={t("creator.removeAsset")}
                                            onClick={() => setAssets((previous) => ({ ...previous, [asset.key]: "" }))}
                                        >
                                            ✕
                                        </button>
                                    )}
                                </div>
                            </div>
                            <p className={styles["asset-hint"]}>{t(asset.hintKey)}</p>
                        </div>
                    ))}

                    <div className={styles["asset-block"]}>
                        <div className={styles["asset-row"]}>
                            <span className={styles["asset-label"]}>{t("creator.shadowColor")}</span>
                            <div className={styles["asset-controls"]}>
                                <ColorPickerField
                                    value={normalizeShadowColor(assets.shadowColor)}
                                    onChange={(shadowColor) => setAssets((previous) => ({ ...previous, shadowColor }))}
                                    title={t("creator.shadowColorTitle")}
                                />
                            </div>
                        </div>
                        <p className={styles["asset-hint"]}>
                            {t("creator.shadowColorHint")}
                        </p>
                    </div>

                    <button
                        type="button"
                        className={styles["browse-btn"]}
                        onClick={() => setPreviewOpen(true)}
                    >
                        {t("creator.previewViews")}
                    </button>

                    <span className={styles["group-title"]}>{t("creator.videosAndImages")}</span>

                    <div className={styles["label"]}>
                        <div className={styles["label-head"]}>
                            {t("creator.gallery")}
                        </div>
                        <p className={styles["field-hint"]}>
                            {t("creator.galleryHint")}
                        </p>
                        <div className={styles["shots-grid"]}>
                                {screenshots.map((shot, index) => (
                                    <div
                                        className={`${styles["shot-item"]} ${shotEditIndex === index ? styles["shot-active"] : ""} ${shotDragIndex === index ? styles["shot-dragging"] : ""}`}
                                        key={`${shot.src.slice(-24)}-${index}`}
                                        data-shot-index={index}
                                        onPointerDown={(event) => beginMediaDrag(event, "shot", index)}
                                        onClick={() => {
                                            if (Date.now() - suppressShotClickRef.current < 300) {
                                                return;
                                            }
                                            setShotEditIndex((previous) => (previous === index ? null : index));
                                        }}
                                        title={t("creator.shotTitle")}
                                    >
                                        <img src={shot.src} alt={shot.name || t("creator.screenshotAlt", { index: index + 1 })} draggable={false} />
                                        <span className={styles["shot-index"]}>{index + 1}</span>
                                        <button
                                            type="button"
                                            className={styles["shot-remove"]}
                                            title={t("creator.removeScreenshot")}
                                            onClick={(event) => { event.stopPropagation(); removeShot(index); }}
                                        >
                                            ✕
                                        </button>
                                    </div>
                                ))}
                                <button type="button" className={styles["shot-add"]} onClick={() => setShotsDialog(true)} title={t("creator.addImage")}>
                                    +
                                </button>
                            </div>
                        {tileGhost && (
                            <img
                                className={styles["shot-drag-ghost"]}
                                src={tileGhost.src}
                                alt=""
                                style={{ left: tileGhost.x + 14, top: tileGhost.y + 14 }}
                                draggable={false}
                            />
                        )}
                        {shotEditIndex !== null && screenshots[shotEditIndex] && (
                            <div className={styles["shot-editor"]}>
                                <p className={styles["shot-editor-title"]}>{t("creator.screenshotTitle", { index: shotEditIndex + 1 })}</p>
                                <label className={styles["label"]}>
                                    {t("creator.shotName")}
                                    <input
                                        className={styles["input"]}
                                        type="text"
                                        value={screenshots[shotEditIndex].name}
                                        onChange={(event) => updateShotField(shotEditIndex, "name", event.target.value)}
                                        placeholder={t("creator.shotNamePlaceholder")}
                                    />
                                </label>
                                <label className={styles["label"]}>
                                    {t("creator.shotDescription")}
                                    <textarea
                                        className={styles["textarea"]}
                                        value={screenshots[shotEditIndex].description}
                                        onChange={(event) => updateShotField(shotEditIndex, "description", event.target.value)}
                                        placeholder={t("creator.shotDescriptionPlaceholder")}
                                    />
                                </label>
                            </div>
                        )}
                    </div>

                    <div className={styles["label"]}>
                        <div className={styles["label-head"]}>
                            {t("creator.videos")}
                        </div>
                        <div className={styles["shots-grid"]}>
                                {form.videos.map((url, index) => {
                                    const thumb = videoThumbnail(url);
                                    return (
                                        <div
                                            className={`${styles["shot-item"]} ${videoDragIndex === index ? styles["shot-dragging"] : ""}`}
                                            key={`${url}-${index}`}
                                            title={url}
                                            data-video-index={index}
                                            onPointerDown={(event) => beginMediaDrag(event, "video", index)}
                                        >
                                            {thumb && <img src={thumb} alt="" draggable={false} />}
                                            <span className={styles["shot-index"]}>{index + 1}</span>
                                            <button
                                                type="button"
                                                className={styles["shot-remove"]}
                                                title={t("creator.removeVideo")}
                                                onClick={() => removeFormVideo(index)}
                                            >
                                                ✕
                                            </button>
                                        </div>
                                    );
                                })}
                                <button type="button" className={styles["shot-add"]} onClick={() => setVideoInputOpen(true)} title={t("creator.addVideo")}>
                                    +
                                </button>
                            </div>
                        {videoInputOpen && (
                            <div className={styles["video-input-row"]}>
                                <input
                                    className={styles["input"]}
                                    type="url"
                                    value={videoDraft}
                                    placeholder="https://youtube.com/..."
                                    onChange={(event) => setVideoDraft(event.target.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter") {
                                            event.preventDefault();
                                            addFormVideo();
                                        }
                                    }}
                                />
                                <button type="button" className={styles["preview-toggle"]} onClick={addFormVideo}>
                                    {t("dlcPublish.add")}
                                </button>
                                <button type="button" className={styles["preview-toggle"]} onClick={() => { setVideoInputOpen(false); setVideoDraft(""); }}>
                                    {t("common.cancel")}
                                </button>
                            </div>
                        )}
                    </div>

                    <span className={styles["group-title"]}>{t("creator.dlcs")}</span>
                    <p className={styles["field-hint"]}>
                        {t("creator.dlcsHint")}
                    </p>
                    <DlcPublishing
                        modId={String(modOptions[0]?.id || "")}
                        modName={form.name}
                        dlcs={formDlcs}
                        busy={saving}
                        onSave={handleSaveFormDlc}
                        onDelete={handleDeleteFormDlc}
                    />

                    {!embedded && error && <p className={styles["error"]}>{error}</p>}

                    <div className={styles["actions"]}>
                        <button type="button" className={styles["cancel-btn"]} onClick={embedded ? discardDetailChanges : goBackFromForm}>
                            {t("common.cancel")}
                        </button>
                        <button type="submit" className={styles["submit-btn"]} disabled={saving || !form.name.trim()}>
                            {saving ? t("creator.saving") : editingId ? t("creator.saveChanges") : t("creator.submit")}
                        </button>
                    </div>
                </form>

                {executableDialog && (
                    <CustomFileDialog
                        title={t("creator.selectExecutable")}
                        onSelect={(path) => {
                            setForm((previous) => ({ ...previous, executablePath: path }));
                            setExecutableDialog(false);
                        }}
                        onCancel={() => setExecutableDialog(false)}
                    />
                )}

                {coverDialog && (
                    <CustomFileDialog
                        title={t("creator.selectCover")}
                        filters={IMAGE_FILTERS}
                        onSelect={handleSelectCover}
                        onCancel={() => setCoverDialog(false)}
                    />
                )}

                {assetDialog && (
                    <CustomFileDialog
                        title={assetDialog === "hoverMusic" ? t("creator.selectHoverMusic") : t("creator.selectAsset")}
                        filters={assetDialog === "hoverMusic" ? HOVER_MUSIC_FILTERS : IMAGE_FILTERS}
                        validateSelection={assetDialog === "hoverMusic" ? validateHoverMusicSelection : undefined}
                        onSelect={handleSelectAsset}
                        onCancel={() => setAssetDialog(null)}
                    />
                )}

                {archiveDialog && (
                    <CustomFileDialog
                        title={t("creator.selectArchive")}
                        filters={PACKAGE_FILTERS.map((entry) => ({ label: t(entry.labelKey, { exts: entry.exts }), extensions: entry.extensions }))}
                        validateSelection={(path) => isArchivePath(path)
                            ? ""
                            : t("creator.archiveInvalid", { exts: ARCHIVE_EXTENSIONS.map((extension) => `.${extension}`).join(", ") })}
                        onSelect={handleSelectArchive}
                        onCancel={() => setArchiveDialog(false)}
                    />
                )}

                {shotsDialog && (
                    <CustomFileDialog
                        title={t("creator.addScreenshots")}
                        filters={IMAGE_FILTERS}
                        multiple
                        onSelect={handleAddScreenshot}
                        onCancel={() => setShotsDialog(false)}
                    />
                )}

                {previewOpen && (
                    <CreatorPreview
                        form={form}
                        assets={assets}
                        screenshots={screenshots}
                        videos={form.videos}
                        coverDataUrl={coverDataUrl}
                        entityName={entityName}
                        entityAvatar={entityAvatar}
                        onExit={() => setPreviewOpen(false)}
                        onAssetClick={(key) => setAssetDialog(key)}
                        onShadowColorChange={(shadowColor) => setAssets((previous) => ({ ...previous, shadowColor }))}
                        onDescriptionChange={(description) => setForm((previous) => ({ ...previous, description }))}
                        onAddScreenshot={() => setShotsDialog(true)}
                        onRemoveScreenshot={removeShot}
                        onAddVideo={(url) => setForm((previous) => ({ ...previous, videos: [...previous.videos, url] }))}
                        onRemoveVideo={(index) => setForm((previous) => ({
                            ...previous,
                            videos: previous.videos.filter((_, videoIndex) => videoIndex !== index)
                        }))}
                        onReorderScreenshots={(from, to) => setScreenshots((previous) => {
                            const next = [...previous];
                            const [moved] = next.splice(from, 1);
                            next.splice(to, 0, moved);
                            return next;
                        })}
                        onReorderVideos={(from, to) => setForm((previous) => {
                            const next = [...previous.videos];
                            const [moved] = next.splice(from, 1);
                            next.splice(to, 0, moved);
                            return { ...previous, videos: next };
                        })}
                    />
                )}

            </>
        );
    }

    if (view === "form") {
        return (
            <div className={styles["creator"]}>
                {renderWelcomeBar()}

                <section className={styles["pcn-section"]}>
                    <div className={styles["form-head"]}>
                        <h1 className={styles["form-title"]}>{t("creator.newMod")}</h1>
                        <p className={styles["form-subtitle"]}>
                            {t("creator.newModSubtitle")}
                        </p>
                    </div>

                    <div className={styles["preview-card"]}>
                        <div className={styles["preview-frame"]}>
                            <img
                                src={coverDataUrl || form.cover.trim() || generateModPlaceholderDataUrl({ name: form.name || t("creator.projectName") })}
                                alt={t("creator.previewLabel")}
                                onError={(event) => { event.currentTarget.src = generateModPlaceholderDataUrl({ name: "Sin nombre" }); }}
                            />
                        </div>
                        <div className={styles["preview-info"]}>
                            <p className={styles["preview-name"]}>{form.name || t("creator.projectName")}</p>
                            <p className={styles["preview-creator"]}>{session.displayName}</p>
                        </div>
                    </div>

                    {renderModForm()}
                </section>
            </div>
        );
    }


    if (view === "detail") {
        const project = projects.find((entry) => entry.id === selectedId);

        if (!project) {
            return (
                <div className={styles["creator"]}>
                    <div className={styles["state-block"]}>
                        <button className={styles["back-btn"]} onClick={() => setView("list")} aria-label={t("common.backTitle")}>
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            {t("common.back")}
                        </button>
                        <p className={styles["state-text"]}>{t("creator.projectNotFound")}</p>
                    </div>
                </div>
            );
        }

        const visibilityLabel = visibilityConfirm === "published" ? t("creator.publishAction") : t("creator.hideAction");

        return (
            <div className={styles["creator"]}>
                <div className={styles["detail-panel"]}>
                    <div className={styles["panel-head"]}>
                        <button className={styles["back-btn"]} onClick={() => { setView("list"); setError(""); }} aria-label={t("common.backTitle")}>
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            {t("common.back")}
                        </button>
                    </div>

                    {error && <p className={styles["error"]}>{error}</p>}

                    <section className={styles["section"]}>
                        <h2 className={styles["section-title"]}>{t("creator.visibility")}</h2>
                        <div className={styles["visibility-row"]}>
                            <button
                                type="button"
                                className={`${styles["visibility-btn"]} ${project.visibility === "hidden" ? styles["visibility-active"] : ""}`}
                                disabled={actionBusy || project.visibility === "hidden"}
                                onClick={() => setVisibilityConfirm("hidden")}
                            >
                                {t("creator.visibilityHidden")}
                            </button>
                            <button
                                type="button"
                                className={`${styles["visibility-btn"]} ${project.visibility === "published" ? styles["visibility-active"] : ""}`}
                                disabled={actionBusy || project.visibility === "published"}
                                onClick={() => setVisibilityConfirm("published")}
                            >
                                {t("creator.visibilityPublished")}
                            </button>
                        </div>
                        <p className={styles["hint"]}>
                            {t("creator.visibilityHint")}
                        </p>
                    </section>

                    <section className={styles["section"]}>
                        {renderModForm(true)}
                    </section>
                </div>

                {visibilityConfirm && (
                    <div
                        className={styles["confirm-overlay"]}
                        onClick={() => { if (!actionBusy) setVisibilityConfirm(null); }}
                    >
                        <div
                            className={styles["confirm-panel"]}
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="visibility-confirm-title"
                            onClick={(event) => event.stopPropagation()}
                        >
                            <h2 id="visibility-confirm-title" className={styles["confirm-title"]}>{t("creator.changeVisibility")}</h2>
                            <p className={styles["confirm-text"]}>
                                {t("creator.visibilityConfirm", { action: visibilityLabel, name: project.name })}
                            </p>
                            <div className={styles["confirm-actions"]}>
                                <button
                                    type="button"
                                    className={styles["cancel-btn"]}
                                    disabled={actionBusy}
                                    onClick={() => setVisibilityConfirm(null)}
                                >
                                    {t("common.cancel")}
                                </button>
                                <button
                                    type="button"
                                    className={styles["submit-btn"]}
                                    ref={visibilityConfirmRef}
                                    disabled={actionBusy}
                                    onClick={confirmVisibilityChange}
                                >
                                    {actionBusy ? t("creator.saving") : t("creator.yesChange")}
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    if (view === "stats") {
        const project = projects.find((entry) => entry.id === selectedId);

        if (!project) {
            return (
                <div className={styles["creator"]}>
                    <div className={styles["state-block"]}>
                        <button className={styles["back-btn"]} onClick={() => { setView("list"); setError(""); }} aria-label={t("common.backTitle")}>
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            {t("common.back")}
                        </button>
                        <p className={styles["state-text"]}>{t("creator.projectNotFound")}</p>
                    </div>
                </div>
            );
        }

        return (
            <div className={styles["creator"]}>
                {renderWelcomeBar()}
                <ProjectStats project={project} />
            </div>
        );
    }

    if (view === "update") {
        const project = projects.find((entry) => entry.id === selectedId);

        if (!project) {
            return (
                <div className={styles["creator"]}>
                    <div className={styles["state-block"]}>
                        <button className={styles["back-btn"]} onClick={() => setView("list")} aria-label={t("common.backTitle")}>
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            {t("common.back")}
                        </button>
                        <p className={styles["state-text"]}>{t("creator.projectNotFound")}</p>
                    </div>
                </div>
            );
        }

        return (
            <div className={styles["creator"]}>
                <UpdateMod
                    key={project.id}
                    projectName={project.name}
                    developer={project.publisherName || project.creatorName || session.displayName}
                    currentVersion={project.version || "1.0.0"}
                    thumbnail={project.assets?.projectCardImage || project.cover || generateModPlaceholderDataUrl({ name: project.name })}
                    description={project.description || ""}
                    assets={project.assets || {}}
                    screenshots={project.screenshots || []}
                    videos={project.videos || []}
                    coverDataUrl={project.cover || ""}
                    entityName={project.publisherName || project.creatorName || session.displayName}
                    entityAvatar={project.assets?.logo || project.assets?.icon || session.avatar || defaultStudioLogo}
                    executablePath={project.executablePath || ""}
                    languages={project.languages}
                    languageOptions={languageOptions}
                    versions={Array.isArray(project.versions) ? project.versions : []}
                    mediaPublications={Array.isArray(project.mediaPublications) ? project.mediaPublications : []}
                    dlcs={Array.isArray(project.dlcs) ? project.dlcs : []}
                    dlcModId={String(
                        modOptions.find((mod) => String(mod.id) === String(project.catalogModLegacyId))?.id
                        || modOptions.find((mod) => mod.name === project.name)?.id
                        || modOptions[0]?.id
                        || ""
                    )}
                    modOptions={modOptions}
                    mediaSequence={mediaSequenceFor(project)}
                    busy={saving}
                    onCancel={() => { setView("list"); setError(""); }}
                    onSubmit={handleUpdateSubmit}
                    onSubmitMedia={handleCreateMedia}
                    onDeleteMedia={handleDeleteMedia}
                    onSaveDlc={handleSaveDlc}
                    onDeleteDlc={handleDeleteDlc}
                    onDeleteVersion={handleDeleteVersion}
                    editingVersionId={editingVersionId}
                    onEditLatestVersion={(version) => setEditingVersionId(version?.id || null)}
                />
            </div>
        );
    }

    if (view === "test") {
        // Los proyectos en testeo viven en su propia lista: sin este fallback,
        // un developer que entra como tester a un proyecto ajeno veía
        // «Proyecto no encontrado».
        const project = projects.find((entry) => entry.id === selectedId)
            || testingProjects.find((entry) => entry.id === selectedId);
        const canManageTesting = Boolean(project)
            && (String(project.creatorId) === String(session?.id) || hasFounderPrivileges(session));

        if (!project) {
            return (
                <div className={styles["creator"]}>
                    <div className={styles["state-block"]}>
                        <button className={styles["back-btn"]} onClick={() => setView("list")} aria-label={t("common.backTitle")}>
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            {t("common.back")}
                        </button>
                        <p className={styles["state-text"]}>{t("creator.projectNotFound")}</p>
                    </div>
                </div>
            );
        }

        return (
            <div className={styles["testingHost"]}>
                <button
                    type="button"
                    className={styles["testingBack"]}
                    onClick={() => { setView("list"); setError(""); }}
                    aria-label={t("creator.backToList")}
                >
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M19 12H5" />
                        <path d="M12 19l-7-7 7-7" />
                    </svg>
                    {t("common.back")}
                </button>
                <Testing
                    projectId={project.id}
                    viewer={session}
                    creatorId={project.creatorId ?? null}
                    projectTesters={Array.isArray(project.testers) ? project.testers : []}
                    projectCodes={Array.isArray(project.codes) ? project.codes : []}
                    onCodesChanged={() => reload()}
                    canManage={canManageTesting}
                    project={{
                        projectName: project.name,
                        developer: project.publisherName || project.creatorName || session.displayName,
                        currentVersion: project.version || "—",
                        thumbnail: project.assets?.projectCardImage || project.cover || generateModPlaceholderDataUrl({ name: project.name }),
                        description: project.description || ""
                    }}
                />
            </div>
        );
    }

    if (view === "groups") {
        return (
            <CreateGroup
                users={users}
                session={session}
                onBack={() => { setError(""); setView("list"); }}
                onCreated={reload}
            />
        );
    }

    return (
        <div className={styles["creator"]}>
            {renderWelcomeBar()}

            {isTester ? (
                <div className={styles["pcnSections"]}>
                    <section className={styles["pcn-section"]}>
                        <div className={styles["section-bar"]}>
                            {sectionToggle("testing", t("pcn.testing"))}
                            <div className={styles["section-bar-end"]}>
                                {renderSectionSearch("testing", t("pcn.testing"))}
                            </div>
                        </div>

                        {!collapsedSections.testing && (<>
                        {error && <p className={styles["error"]}>{error}</p>}

                        {filteredTesting.length > 0 ? (
                            <div className={styles["project-list"]}>
                                {filteredTesting.map((project) => (
                                    <div
                                        key={project.id}
                                        className={styles["project-row"]}
                                        role="button"
                                        tabIndex={0}
                                        onClick={() => openTesting(project)}
                                        onKeyDown={(event) => {
                                            if (event.key === "Enter" || event.key === " ") {
                                                event.preventDefault();
                                                openTesting(project);
                                            }
                                        }}
                                    >
                                        <div className={styles["row-cover"]}>
                                            <img src={project.assets?.projectCardImage || project.cover || generateModPlaceholderDataUrl({ name: project.name })} alt="" onError={(event) => { event.currentTarget.src = generateModPlaceholderDataUrl({ name: "Sin nombre" }); }} />
                                        </div>
                                        <div className={styles["row-info"]}>
                                            <p className={styles["row-name"]}>{project.name}</p>
                                            <p className={styles["row-meta"]}>
                                                {project.category} · v{project.version || "—"} · {t(project.testers.length === 1 ? "creator.testerCountOne" : "creator.testerCountMany", { count: project.testers.length })}
                                            </p>
                                        </div>
                                        <span className={`${styles["badge"]} ${styles["badge-hidden"]}`}>{t("creator.inTesting")}</span>
                                        <div className={styles["row-actions"]}>
                                            <button
                                                type="button"
                                                className={`${styles["row-action-btn"]} ${styles["test-action"]}`}
                                                aria-label={t("creator.reportsOf", { name: project.name })}
                                                title={t("creator.reports")}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    openTesting(project);
                                                }}
                                                onKeyDown={(event) => event.stopPropagation()}
                                            >
                                                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                                    <path d="M14 2v6h6" />
                                                    <path d="M8 13h8" />
                                                    <path d="M8 17h8" />
                                                </svg>
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <p className={styles["empty-text"]}>
                                {String(sectionQueries.testing || "").trim()
                                    ? t("creator.noResults", { query: sectionQueries.testing.trim() })
                                    : t("creator.noTestingSessions")}
                            </p>
                        )}
                        </>)}
                    </section>
                </div>
            ) : (
            <div className={styles["pcnSections"]}>
                <section className={styles["pcn-section"]}>
                    <div className={styles["section-bar"]}>
                        {sectionToggle("requests", t("pcn.requests"))}
                        <div className={styles["section-bar-end"]}>
                            {renderSectionSearch("requests", t("pcn.requests"))}
                        </div>
                    </div>
                {!collapsedSections.requests && (<>
                    {filteredRequests.length > 0 ? (
                    filteredRequests.map((request) => (
                        <div key={request.id} className={styles["request-card"]}>
                            <div className={styles["request-icon"]}>
                                <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">
                                    <path d="M12 2 22 12 12 22 2 12Z" />
                                </svg>
                            </div>
                            <div className={styles["request-info"]}>
                                <p className={styles["request-title"]}>{t("creator.groupInvitation")}</p>
                                <p className={styles["request-sub"]}>{request.groupName}</p>
                                <p className={styles["request-meta"]}>
                                    {t("creator.requestMeta", {
                                        name: request.invitedBy?.displayName || "—",
                                        members: t(request.memberCount === 1 ? "creator.memberCountOne" : "creator.memberCountMany", { count: request.memberCount })
                                    })}
                                </p>
                            </div>
                            <div className={styles["request-actions"]}>
                                <button
                                    type="button"
                                    className={styles["browse-btn"]}
                                    disabled={actionBusy}
                                    onClick={() => handleRespondRequest(request.id, "accept")}
                                >
                                    {t("creator.accept")}
                                </button>
                                <button
                                    type="button"
                                    className={styles["cancel-btn"]}
                                    disabled={actionBusy}
                                    onClick={() => handleRespondRequest(request.id, "decline")}
                                >
                                    {t("creator.decline")}
                                </button>
                            </div>
                        </div>
                    ))
                ) : (
                    <p className={styles["hint"]}>
                        {String(sectionQueries.requests || "").trim()
                            ? t("creator.noResults", { query: sectionQueries.requests.trim() })
                            : t("creator.noRequests")}
                    </p>
                )}
                </>)}
            </section>

            <section className={styles["pcn-section"]}>
                <div className={styles["section-bar"]}>
                    {sectionToggle("ownMods", t("pcn.ownMods"))}
                    <div className={styles["section-bar-end"]}>
                        {renderSectionSearch("ownMods", t("pcn.ownMods"))}
                        {!collapsedSections.ownMods && (
                            <button type="button" className={styles["new-btn"]} onClick={openCreate}>
                                {t("creator.newProject")}
                            </button>
                        )}
                    </div>
                </div>

                {!collapsedSections.ownMods && (<>
                {error && <p className={styles["error"]}>{error}</p>}

                {uploads.length > 0 && (
                    <div className={styles["project-list"]}>
                        {uploads.map((upload) => (
                            <div
                                key={upload.id}
                                className={styles["project-row"]}
                                title={upload.error || upload.step || upload.title}
                                onContextMenu={(event) => {
                                    event.preventDefault();
                                    setUploadMenu({ x: event.clientX, y: event.clientY, upload });
                                }}
                            >
                                <div className={styles["row-info"]}>
                                    <p className={styles["row-name"]}>{upload.title}</p>
                                    <p className={styles["row-meta"]}>
                                        {upload.status === "uploading"
                                            ? t("pcn.uploadingPercent", { percent: upload.progress })
                                            : upload.status === "paused"
                                                ? t("pcn.uploadPaused")
                                                : upload.status === "saving"
                                                    ? t("pcn.savingProject")
                                                    : upload.status === "done"
                                                        ? t("pcn.uploadDone")
                                                        : upload.status === "cancelled"
                                                            ? t("pcn.uploadCancelled")
                                                            : upload.status === "interrupted"
                                                                ? t("pcn.uploadInterrupted")
                                                                : t("pcn.uploadFailed")}
                                    </p>
                                    <div className={styles["upload-bar"]}>
                                        <div className={styles["upload-bar-fill"]} style={{ width: `${upload.progress}%` }} />
                                    </div>
                                </div>
                                <span className={`${styles["badge"]} ${styles["badge-pending"]}`}>
                                    {upload.status === "uploading"
                                        ? t("pcn.uploading")
                                        : upload.status === "paused" ? t("pcn.uploadPaused") : upload.status}
                                </span>
                                {(upload.status === "uploading" || upload.status === "paused" || upload.status === "interrupted") && (
                                    <div className={styles["row-actions"]}>
                                        {upload.status === "uploading" ? (
                                            <button
                                                type="button"
                                                className={styles["row-action-btn"]}
                                                title={t("pcn.pauseUpload")}
                                                aria-label={t("pcn.pauseUpload")}
                                                onClick={() => pauseUpload(upload.id)}
                                            >
                                                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                                                    <rect x="6" y="5" width="4" height="14" />
                                                    <rect x="14" y="5" width="4" height="14" />
                                                </svg>
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                className={styles["row-action-btn"]}
                                                title={t("pcn.resumeUpload")}
                                                aria-label={t("pcn.resumeUpload")}
                                                onClick={() => resumeUpload(upload.id)}
                                            >
                                                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                                                    <polygon points="7,4 20,12 7,20" />
                                                </svg>
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            className={styles["row-action-btn"]}
                                            title={upload.status === "interrupted" ? t("pcn.discardUpload") : t("pcn.cancelUpload")}
                                            aria-label={upload.status === "interrupted" ? t("pcn.discardUpload") : t("pcn.cancelUpload")}
                                            onClick={() => (upload.status === "interrupted" ? discardUpload(upload.id) : cancelUpload(upload.id))}
                                        >
                                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                                                <line x1="6" y1="6" x2="18" y2="18" />
                                                <line x1="18" y1="6" x2="6" y2="18" />
                                            </svg>
                                        </button>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                )}

                {uploadMenu && (
                    <ContextMenu
                        x={uploadMenu.x}
                        y={uploadMenu.y}
                        onClose={() => setUploadMenu(null)}
                        items={[
                            ...(["error", "interrupted", "cancelled", "paused"].includes(uploadMenu.upload.status)
                                && getUploadRecord(uploadMenu.upload.id)
                                ? [
                                    {
                                        key: "retry-upload",
                                        label: t("pcn.retryUpload"),
                                        onClick: () => resumeUpload(uploadMenu.upload.id)
                                    },
                                    {
                                        key: "edit-upload",
                                        label: t("pcn.editUpload"),
                                        onClick: () => editUpload(uploadMenu.upload)
                                    }
                                ]
                                : []),
                            {
                                key: "remove-upload",
                                label: t("pcn.discardUpload"),
                                danger: true,
                                onClick: () => discardUpload(uploadMenu.upload.id)
                            }
                        ]}
                    />
                )}

                {filteredOwnMods.length > 0 ? (
                    <div className={styles["project-list"]}>
                        {filteredOwnMods.map((project) => (
                            <div
                                key={project.id}
                                className={styles["project-row"]}
                                role="button"
                                tabIndex={0}
                                onClick={() => openDetail(project.id)}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter" || event.key === " ") {
                                        event.preventDefault();
                                        openDetail(project.id);
                                    }
                                }}
                            >
                                <div className={styles["row-cover"]}>
                                    <img src={project.assets?.projectCardImage || project.cover || generateModPlaceholderDataUrl({ name: project.name })} alt="" onError={(event) => { event.currentTarget.src = generateModPlaceholderDataUrl({ name: "Sin nombre" }); }} />
                                </div>
                                <div className={styles["row-info"]}>
                                    <p className={styles["row-name"]}>{project.name}</p>
                                    <p className={styles["row-meta"]}>
                                        {project.category} · v{project.version || "—"} · {t(project.codes.length === 1 ? "creator.codeCountOne" : "creator.codeCountMany", { count: project.codes.length })} · {t(project.testers.length === 1 ? "creator.testerCountOne" : "creator.testerCountMany", { count: project.testers.length })}
                                    </p>
                                </div>
                                <span className={`${styles["badge"]} ${styles[`badge-${project.visibility}`]}`}>
                                    {VISIBILITY_OPTIONS.find((option) => option.value === project.visibility)?.labelKey
                                        ? t(VISIBILITY_OPTIONS.find((option) => option.value === project.visibility).labelKey)
                                        : project.visibility}
                                </span>
                                <div className={styles["row-actions"]}>
                                    <button
                                        type="button"
                                        className={`${styles["row-action-btn"]} ${styles["update-action"]} ${hasPendingUpdate(project.versions) ? styles["update-action-pending"] : ""}`}
                                        aria-label={t("creator.updateOf", { name: project.name })}
                                        title={hasPendingUpdate(project.versions) ? t("creator.updatePending") : t("creator.update")}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            openUpdate(project);
                                        }}
                                        onKeyDown={(event) => event.stopPropagation()}
                                    >
                                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <ellipse cx="12" cy="6" rx="8" ry="3" />
                                            <path d="M4 6v12c0 1.66 3.58 3 8 3s8-1.34 8-3V6" />
                                            <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
                                            <path d="M12 12v7" />
                                            <path d="M9.5 16.5 12 19l2.5-2.5" />
                                        </svg>
                                    </button>
                                    <button
                                        type="button"
                                        className={`${styles["row-action-btn"]} ${styles["test-action"]}`}
                                        aria-label={t("creator.testingOf", { name: project.name })}
                                        title={t("creator.testing")}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            openTest(project);
                                        }}
                                        onKeyDown={(event) => event.stopPropagation()}
                                    >
                                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <rect x="3" y="4" width="18" height="16" />
                                            <path d="M3 9h18" />
                                            <circle cx="7" cy="6.5" r="0.9" fill="currentColor" stroke="none" />
                                            <circle cx="10" cy="6.5" r="0.9" fill="currentColor" stroke="none" />
                                            <path d="M7.5 13 5.5 15l2 2" />
                                            <path d="M11 17h5" />
                                        </svg>
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className={styles["empty-text"]}>
                        {String(sectionQueries.ownMods || "").trim()
                            ? t("creator.noResults", { query: sectionQueries.ownMods.trim() })
                            : t("creator.noProjects")}
                    </p>
                )}
                </>)}
            </section>

            <section className={styles["pcn-section"]}>
                <div className={styles["section-bar"]}>
                    {sectionToggle("testing", t("pcn.testing"))}
                    <div className={styles["section-bar-end"]}>
                        {renderSectionSearch("testing", t("pcn.testing"))}
                    </div>
                </div>

                {!collapsedSections.testing && (<>

                {filteredTesting.length > 0 ? (
                    <div className={styles["project-list"]}>
                        {filteredTesting.map((project) => (
                            <div
                                key={project.id}
                                className={styles["project-row"]}
                                role="button"
                                tabIndex={0}
                                onClick={() => openTesting(project)}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter" || event.key === " ") {
                                        event.preventDefault();
                                        openTesting(project);
                                    }
                                }}
                            >
                                <div className={styles["row-cover"]}>
                                    <img src={project.assets?.projectCardImage || project.cover || generateModPlaceholderDataUrl({ name: project.name })} alt="" onError={(event) => { event.currentTarget.src = generateModPlaceholderDataUrl({ name: "Sin nombre" }); }} />
                                </div>
                                <div className={styles["row-info"]}>
                                    <p className={styles["row-name"]}>{project.name}</p>
                                    <p className={styles["row-meta"]}>
                                        {project.category} · v{project.version || "—"} · {t(project.testers.length === 1 ? "creator.testerCountOne" : "creator.testerCountMany", { count: project.testers.length })}
                                    </p>
                                </div>
                                <span className={`${styles["badge"]} ${styles["badge-hidden"]}`}>{t("creator.inTesting")}</span>
                                <div className={styles["row-actions"]}>
                                    <button
                                        type="button"
                                        className={`${styles["row-action-btn"]} ${styles["test-action"]}`}
                                        aria-label={t("creator.reportsOf", { name: project.name })}
                                        title={t("creator.reports")}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            openTesting(project);
                                        }}
                                        onKeyDown={(event) => event.stopPropagation()}
                                    >
                                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                            <path d="M14 2v6h6" />
                                            <path d="M8 13h8" />
                                            <path d="M8 17h8" />
                                        </svg>
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className={styles["empty-text"]}>
                        {String(sectionQueries.testing || "").trim()
                            ? t("creator.noResults", { query: sectionQueries.testing.trim() })
                            : t("creator.noTestingProjects")}
                    </p>
                )}
                </>)}
            </section>

            </div>
            )}
        </div>
    );
}

export default Creator;
