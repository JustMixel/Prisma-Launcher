import { useEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import {
    CREATOR_API,
    addProfileComment,
    fetchCommonFollowers,
    fetchJson,
    fetchFollowList,
    fetchModeration,
    fetchProfile,
    fetchProfileComments,
    fetchSocialActivity,
    fetchSocialBadges,
    fetchSocialPost,
    fetchUserSocialPosts,
    mapApiError,
    removeProfileComment,
    setFollowState,
    updateUserRole,
    updateUserStatus
} from "../utils/creatorApi.js";
import {
    MOD_ORDERS,
    PROFILE_COMMENT_MAX,
    PROFILE_TABS,
    buildRecentActivity,
    canCommentOn,
    canDeleteComment,
    canFollowUser,
    formatCommentDate,
    formatDate,
    formatMemberSince,
    groupRole,
    initialsFor,
    isOwnProfile,
    normalizedPrivacy,
    searchFollowUsers,
    sortedComments,
    sortProjects,
    visibleGroups,
    visibleProjects,
    visibilityLabel
} from "../utils/profile.js";
import { formatSocialDate } from "../utils/socialRender.js";
import PostCard from "./PostCard.jsx";
import PostEditor from "./PostEditor.jsx";
import DialogDragBar from "./DialogDragBar.jsx";
import ModerationListModal from "./ModerationListModal.jsx";
import GroupSuspensionModal from "./GroupSuspensionModal.jsx";
import SanctionModal from "./SanctionModal.jsx";
import { hasAdminPrivileges, hasFounderPrivileges } from "../utils/roles.js";
import ContextMenu from "./ContextMenu.jsx";
import ResizeHandles from "./ResizeHandles.jsx";
import useFloatingWindow from "../hooks/useFloatingWindow.js";
import styles from "./UserProfile.module.css";

const EMPTY_STATS = {
    followers: 0,
    following: 0,
    mods: 0,
    groups: 0,
    comments: 0,
    commentsMade: 0
};

const EMPTY_SECTION_ERRORS = {
    projects: "",
    groups: ""
};

const EMPTY_SECTION_LOADING = {
    projects: true,
    groups: true
};

const INACTIVE_STATUSES = new Set(["inactive", "inactivo", "suspended", "suspendido"]);

function Icon({ name }) {
    let content = null;

    if (name === "followers") {
        content = (
            <>
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M19 8v6M22 11h-6" />
            </>
        );
    } else if (name === "mutuals") {
        content = (
            <>
                <circle cx="8" cy="8" r="4" />
                <path d="M1 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1" />
                <path d="M16 4a4 4 0 0 1 0 8" />
                <path d="M18 14h1a4 4 0 0 1 4 4v3" />
            </>
        );
    } else if (name === "following") {
        content = (
            <>
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M17 11l2 2 4-4" />
            </>
        );
    } else if (name === "mods") {
        content = (
            <>
                <path d="M4 3h16v18H4z" />
                <path d="M8 7h8M8 11h8M8 15h5" />
            </>
        );
    } else if (name === "groups") {
        content = (
            <>
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
            </>
        );
    } else if (name === "comments") {
        content = (
            <>
                <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z" />
                <path d="M8 9h8M8 13h5" />
            </>
        );
    } else if (name === "back") {
        content = <path d="M19 12H5M12 19l-7-7 7-7" />;
    } else if (name === "search") {
        content = (
            <>
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-4-4" />
            </>
        );
    } else if (name === "userPlus") {
        content = (
            <>
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M19 8v6M22 11h-6" />
            </>
        );
    } else if (name === "userCheck") {
        content = (
            <>
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="m16 11 2 2 4-4" />
            </>
        );
    } else if (name === "chevron") {
        content = <path d="m6 9 6 6 6-6" />;
    }

    return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {content}
        </svg>
    );
}

function Avatar({ user, className }) {
    const [broken, setBroken] = useState(false);
    const source = !broken && user?.avatar ? user.avatar : null;

    useEffect(() => {
        setBroken(false);
    }, [user?.avatar]);

    return (
        <span className={className} aria-hidden="true">
            {source
                ? <img src={source} alt="" onError={() => setBroken(true)} />
                : <span className={styles.avatarInitial}>{initialsFor(user)}</span>}
        </span>
    );
}

function SectionHead({ title, hint, action }) {
    return (
        <div className={styles.sectionHead}>
            <div>
                <h2>{title}</h2>
                {hint && <p className={styles.sectionHint}>{hint}</p>}
            </div>
            {action}
        </div>
    );
}

// Recuadro compacto: el encabezado abre/cierra el contenido al clickearlo,
// como las secciones del PCN. Se usa para las listas secundarias del resumen.
function CollapsibleSection({ title, hint, defaultOpen = false, children }) {
    const [open, setOpen] = useState(defaultOpen);
    return (
        <section className={styles.collapsible}>
            <button
                type="button"
                className={styles.collapsibleHead}
                aria-expanded={open}
                onClick={() => setOpen((value) => !value)}
            >
                <span className={styles.collapsibleChevron} aria-hidden="true">{open ? "▾" : "▸"}</span>
                <span className={styles.collapsibleTitles}>
                    <span className={styles.collapsibleTitle}>{title}</span>
                    {hint && <span className={styles.sectionHint}>{hint}</span>}
                </span>
            </button>
            {open && <div className={styles.collapsibleBody}>{children}</div>}
        </section>
    );
}

function EmptyState({ children }) {
    return (
        <div className={styles.emptyState}>
            <Icon name="search" />
            <p>{children}</p>
        </div>
    );
}

export default function UserProfile({
    session,
    users,
    profileId,
    reloadKey = 0,
    onBack,
    onOpenProfile,
    onEditProfile,
    onEditProject
}) {
    const { t, language } = useLanguage();
    const targetId = profileId ?? session?.id ?? null;

    const [headerLoading, setHeaderLoading] = useState(true);
    const [profileData, setProfileData] = useState(null);
    const [stats, setStats] = useState({ ...EMPTY_STATS });
    const [viewer, setViewer] = useState({ following: false });
    const [userList, setUserList] = useState(Array.isArray(users) ? users : []);
    const [projects, setProjects] = useState([]);
    const [groups, setGroups] = useState([]);
    const [comments, setComments] = useState([]);
    const [commentsEnabled, setCommentsEnabled] = useState(true);
    const [commentsLoading, setCommentsLoading] = useState(true);
    const [commentsError, setCommentsError] = useState("");
    const [commentDraft, setCommentDraft] = useState("");
    const [commentLimit, setCommentLimit] = useState(5);
    const [commentBusy, setCommentBusy] = useState(false);
    const [sectionLoading, setSectionLoading] = useState({ ...EMPTY_SECTION_LOADING });
    const [sectionErrors, setSectionErrors] = useState({ ...EMPTY_SECTION_ERRORS });
    const [muralPosts, setMuralPosts] = useState([]);
    const [muralPage, setMuralPage] = useState(1);
    const [muralHasMore, setMuralHasMore] = useState(false);
    const [muralLoading, setMuralLoading] = useState(true);
    const [muralError, setMuralError] = useState("");
    const [muralReloadKey, setMuralReloadKey] = useState(0);
    const [socialExtras, setSocialExtras] = useState({ badges: [], activity: [], commonFollowers: [] });
    const [socialExtrasLoading, setSocialExtrasLoading] = useState(true);
    const [socialExtrasError, setSocialExtrasError] = useState("");
    const [fatalError, setFatalError] = useState("");
    const [missing, setMissing] = useState(false);
    const [localReload, setLocalReload] = useState(0);

    const [activeTab, setActiveTab] = useState("summary");
    const [modOrder, setModOrder] = useState("recent");
    const [modLimit, setModLimit] = useState(12);
    const [detail, setDetail] = useState(null);

    const [followModal, setFollowModal] = useState(null);
    // Lista desplegable de seguidores en común dentro del modal de Seguidores.
    const [mutualsOpen, setMutualsOpen] = useState(false);
    const [followItems, setFollowItems] = useState([]);
    const [followSearch, setFollowSearch] = useState("");
    const [followLimit, setFollowLimit] = useState(10);
    const [followLoading, setFollowLoading] = useState(false);
    const [followError, setFollowError] = useState("");
    const [followBusy, setFollowBusy] = useState(false);
    const [followMenuOpen, setFollowMenuOpen] = useState(false);
    const [actionError, setActionError] = useState("");
    const [moderationKind, setModerationKind] = useState(null);
    const [groupSuspendItem, setGroupSuspendItem] = useState(null);
    const [sanctionOpen, setSanctionOpen] = useState(false);
    const [profileMenu, setProfileMenu] = useState(null);
    const [moderationCounts, setModerationCounts] = useState({ user: 0, mod: 0, group: 0 });

    const followSearchRef = useRef(null);
    const detailCloseRef = useRef(null);
    const followMenuRef = useRef(null);
    const followingButtonRef = useRef(null);
    const unfollowButtonRef = useRef(null);
    const detailWindow = useFloatingWindow({ initialWidth: 760, initialHeight: 680, minWidth: 420, minHeight: 320, storageKey: "user-profile-detail" });
    const followWindow = useFloatingWindow({ initialWidth: 560, initialHeight: 600, minWidth: 380, minHeight: 300, storageKey: "user-profile-follow" });

    useEffect(() => {
        if (targetId == null) {
            setHeaderLoading(false);
            setMissing(true);
            return undefined;
        }

        let cancelled = false;
        setHeaderLoading(true);
        setFatalError("");
        setMissing(false);
        setProfileData(null);
        setStats({ ...EMPTY_STATS });
        setViewer({ following: false });
        setDetail(null);
        setFollowModal(null);
        setFollowMenuOpen(false);
        setActionError("");
        setSectionLoading({ ...EMPTY_SECTION_LOADING });
        setSectionErrors({ ...EMPTY_SECTION_ERRORS });
        setMuralPosts([]);
        setMuralPage(1);
        setMuralHasMore(false);
        setMuralError("");
        setSocialExtras({ badges: [], activity: [], commonFollowers: [] });
        setSocialExtrasError("");
        setComments([]);
        setCommentsEnabled(true);
        setCommentsLoading(true);
        setCommentsError("");
        setCommentDraft("");
        setCommentLimit(5);

        const applySection = (result, setter, key) => {
            if (result.status === "fulfilled") {
                setter(Array.isArray(result.value) ? result.value : []);
            } else {
                setSectionErrors((previous) => ({
                    ...previous,
                    [key]: mapApiError(result.reason)
                }));
            }
        };

        (async () => {
            try {
                let resolvedUsers = Array.isArray(users) && users.length > 0 ? users : null;
                if (!resolvedUsers) {
                    resolvedUsers = await fetchJson(`${CREATOR_API}/users`);
                }
                if (cancelled) {
                    return;
                }
                setUserList(Array.isArray(resolvedUsers) ? resolvedUsers : []);

                const result = await fetchProfile(targetId, session?.username);
                if (cancelled) {
                    return;
                }
                setProfileData(result);
                setStats(result?.stats && typeof result.stats === "object" ? result.stats : { ...EMPTY_STATS });
                setViewer(result?.viewer && typeof result.viewer === "object" ? result.viewer : { following: false });
                setHeaderLoading(false);

                const username = resolvedUsers.find((user) => String(user.id) === String(targetId))?.username
                    || result?.profile?.username
                    || (String(targetId) === String(session?.id) ? session?.username : null);

                if (!username) {
                    setSectionLoading({ projects: false, groups: false });
                    setSectionErrors({
                        projects: t("profile.userResolveError"),
                        groups: t("profile.userResolveError")
                    });
                    setCommentsLoading(false);
                    setCommentsError(t("profile.userResolveError"));
                    return;
                }

                const encoded = encodeURIComponent(username);
                const viewerQuery = session?.username ? `&viewer=${encodeURIComponent(session.username)}` : "";
                const [projectResult, groupResult, commentsResult] = await Promise.allSettled([
                    fetchJson(`${CREATOR_API}/creator/projects?creator=${encoded}${viewerQuery}`),
                    fetchJson(`${CREATOR_API}/creator/groups?creator=${encoded}`),
                    fetchProfileComments(targetId, session?.username)
                ]);
                if (cancelled) {
                    return;
                }
                applySection(projectResult, setProjects, "projects");
                applySection(groupResult, setGroups, "groups");
                if (commentsResult.status === "fulfilled") {
                    setCommentsEnabled(commentsResult.value?.enabled !== false);
                    setComments(Array.isArray(commentsResult.value?.comments) ? commentsResult.value.comments : []);
                } else {
                    setCommentsError(mapApiError(commentsResult.reason));
                }
                setSectionLoading({ projects: false, groups: false });
                setCommentsLoading(false);
            } catch (error) {
                if (cancelled) {
                    return;
                }
                setHeaderLoading(false);
                setSectionLoading({ projects: false, groups: false });
                setCommentsLoading(false);
                const message = mapApiError(error);
                if (message === "Usuario no encontrado.") {
                    setMissing(true);
                } else {
                    setFatalError(message);
                }
            }
        })();

        return () => { cancelled = true; };
    }, [targetId, session?.id, session?.username, reloadKey, localReload]);

    useEffect(() => {
        if (activeTab !== "mural" || targetId == null) {
            return undefined;
        }
        let cancelled = false;
        setMuralLoading(true);
        setMuralError("");
        (async () => {
            try {
                const result = await fetchUserSocialPosts(targetId, {
                    creator: session?.username,
                    page: 1,
                    pageSize: 8,
                    sort: "recent"
                });
                if (cancelled) {
                    return;
                }
                setMuralPosts(Array.isArray(result?.items) ? result.items : []);
                setMuralHasMore(Boolean(result?.hasMore));
                setMuralPage(1);
            } catch (error) {
                if (!cancelled) {
                    setMuralError(mapApiError(error));
                    setMuralPosts([]);
                    setMuralHasMore(false);
                }
            } finally {
                if (!cancelled) {
                    setMuralLoading(false);
                }
            }
        })();
        return () => { cancelled = true; };
    }, [activeTab, targetId, session?.username, muralReloadKey, reloadKey, localReload]);

    useEffect(() => {
        if (targetId == null) {
            return undefined;
        }
        let cancelled = false;
        setSocialExtrasLoading(true);
        setSocialExtrasError("");
        (async () => {
            const [badgeResult, activityResult, followerResult] = await Promise.allSettled([
                fetchSocialBadges(targetId, { creator: session?.username, pageSize: 6 }),
                fetchSocialActivity(targetId, { creator: session?.username, pageSize: 8 }),
                fetchCommonFollowers(targetId, { creator: session?.username, pageSize: 8 })
            ]);
            if (cancelled) {
                return;
            }
            if (badgeResult.status === "rejected" || activityResult.status === "rejected" || followerResult.status === "rejected") {
                setSocialExtrasError(mapApiError(
                    badgeResult.reason || activityResult.reason || followerResult.reason
                ));
            }
            setSocialExtras({
                badges: badgeResult.status === "fulfilled" && Array.isArray(badgeResult.value?.items) ? badgeResult.value.items : [],
                activity: activityResult.status === "fulfilled" && Array.isArray(activityResult.value?.items) ? activityResult.value.items : [],
                commonFollowers: followerResult.status === "fulfilled" && Array.isArray(followerResult.value?.items) ? followerResult.value.items : []
            });
            setSocialExtrasLoading(false);
        })();
        return () => { cancelled = true; };
    }, [targetId, session?.username, localReload]);

    useEffect(() => {
        if (!followModal || targetId == null) {
            return undefined;
        }

        let cancelled = false;
        setFollowLoading(true);
        setFollowError("");
        setFollowItems([]);
        setFollowSearch("");
        setFollowLimit(10);

        (async () => {
            try {
                const data = await fetchFollowList(targetId, followModal, session?.username);
                if (!cancelled) {
                    setFollowItems(Array.isArray(data) ? data : []);
                }
            } catch (error) {
                if (!cancelled) {
                    setFollowError(mapApiError(error));
                }
            } finally {
                if (!cancelled) {
                    setFollowLoading(false);
                }
            }
        })();

        return () => { cancelled = true; };
    }, [followModal, targetId, session?.username, localReload]);

    useEffect(() => {
        if (!followModal && !detail && !followMenuOpen) {
            return undefined;
        }

        const frame = requestAnimationFrame(() => {
            if (followModal) {
                followSearchRef.current?.focus();
            } else if (detail) {
                detailCloseRef.current?.focus();
            } else if (followMenuOpen) {
                unfollowButtonRef.current?.focus();
            }
        });

        const handleKey = (event) => {
            if (event.key !== "Escape") {
                return;
            }
            if (followModal) {
                setFollowModal(null);
            } else if (detail) {
                setDetail(null);
            } else if (followMenuOpen) {
                setFollowMenuOpen(false);
                followingButtonRef.current?.focus();
            }
        };

        window.addEventListener("keydown", handleKey);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("keydown", handleKey);
        };
    }, [followModal, detail, followMenuOpen]);

    useEffect(() => {
        if (!followMenuOpen) {
            return undefined;
        }

        const handlePointerDown = (event) => {
            if (followMenuRef.current?.contains(event.target)) {
                return;
            }
            setFollowMenuOpen(false);
        };

        window.addEventListener("pointerdown", handlePointerDown);
        return () => window.removeEventListener("pointerdown", handlePointerDown);
    }, [followMenuOpen]);

    const profile = profileData?.profile || null;
    const displayName = profile?.displayName || profile?.alias || profile?.username || "usuario";
    const isOwner = isOwnProfile(profile, session);
    const privileged = isOwner || ["developer", "founder"].includes(String(session?.role || "").toLowerCase());
    const viewerCanAdminister = hasAdminPrivileges(session);
    const viewerIsFounder = hasFounderPrivileges(session);
    const canModerateProfile = viewerCanAdminister && !isOwner;

    async function handlePromoteProfile() {
        try {
            const nextRole = profile?.role === "administrator" ? "member" : "administrator";
            await updateUserRole(profile.id, session.username, nextRole);
            await refreshProfile();
        } catch (promoteError) {
            setActionError(mapApiError(promoteError));
        }
    }

    async function handleSuspendProfile() {
        try {
            const nextStatus = profile?.status === "suspended" ? "active" : "suspended";
            await updateUserStatus(profile.id, session.username, nextStatus);
            await refreshProfile();
        } catch (suspendError) {
            setActionError(mapApiError(suspendError));
        }
    }
    const targetIsAdmin = Boolean(profile && ["administrator", "founder"].includes(String(profile.role || "").toLowerCase()));
    const showModerationCards = viewerCanAdminister && targetIsAdmin;

    useEffect(() => {
        if (!showModerationCards || profile?.id == null) {
            return undefined;
        }
        let cancelled = false;
        fetchModeration(profile.id, session?.username, "all")
            .then((result) => {
                if (!cancelled && result?.counts) {
                    setModerationCounts({ user: 0, mod: 0, group: 0, ...result.counts });
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [showModerationCards, profile?.id, session?.username]);
    const privacy = normalizedPrivacy(profile?.privacy);
    const restricted = Boolean(profile)
        && !privileged
        && (INACTIVE_STATUSES.has(String(profile.status || "").toLowerCase()) || profile.activated === false);

    const baseProjects = useMemo(
        () => visibleProjects(projects, { privileged, viewer: session, groups }),
        [projects, privileged, session, groups]
    );
    const orderedProjects = useMemo(() => sortProjects(baseProjects, modOrder), [baseProjects, modOrder]);
    const visibleModList = useMemo(() => visibleGroups(groups, privileged, session, isOwner), [groups, privileged, session, isOwner]);
    const orderedCommentList = useMemo(() => sortedComments(comments), [comments]);
    const recentActivity = useMemo(
        () => buildRecentActivity(baseProjects, visibleModList),
        [baseProjects, visibleModList]
    );
    const filteredFollowItems = useMemo(
        () => searchFollowUsers(followItems, followSearch).slice(0, followLimit),
        [followItems, followSearch, followLimit]
    );

    async function refreshProfile() {
        const result = await fetchProfile(targetId, session?.username);
        setProfileData(result);
        setStats(result?.stats && typeof result.stats === "object" ? result.stats : { ...EMPTY_STATS });
        setViewer(result?.viewer && typeof result.viewer === "object" ? result.viewer : { following: false });
    }

    async function refreshComments() {
        const result = await fetchProfileComments(targetId, session?.username);
        setCommentsEnabled(result?.enabled !== false);
        setComments(Array.isArray(result?.comments) ? result.comments : []);
    }

    async function handleAddComment(event) {
        event.preventDefault();
        if (!session?.username || commentBusy || !commentDraft.trim()) {
            return;
        }
        setCommentBusy(true);
        setCommentsError("");
        try {
            await addProfileComment(targetId, session.username, commentDraft.slice(0, PROFILE_COMMENT_MAX));
            setCommentDraft("");
            setCommentLimit(5);
            await Promise.all([refreshComments(), refreshProfile()]);
        } catch (error) {
            setCommentsError(mapApiError(error));
        } finally {
            setCommentBusy(false);
        }
    }

    async function handleDeleteComment(commentId) {
        if (!session?.username || commentBusy) {
            return;
        }
        setCommentBusy(true);
        setCommentsError("");
        try {
            await removeProfileComment(targetId, session.username, commentId);
            await Promise.all([refreshComments(), refreshProfile()]);
        } catch (error) {
            setCommentsError(mapApiError(error));
        } finally {
            setCommentBusy(false);
        }
    }

    async function refreshFollowList() {
        if (!followModal) {
            return;
        }
        const data = await fetchFollowList(targetId, followModal, session?.username);
        setFollowItems(Array.isArray(data) ? data : []);
    }

    async function handleFollow(userId, nextFollowing) {
        if (!session?.username || followBusy) {
            return;
        }

        const restoreFocus = followMenuOpen && followMenuRef.current?.contains(document.activeElement);
        setFollowMenuOpen(false);
        if (restoreFocus) {
            followingButtonRef.current?.focus();
        }
        setFollowBusy(true);
        setActionError("");
        try {
            await setFollowState(userId, session.username, nextFollowing);
            await refreshProfile();
            await refreshFollowList();
        } catch (error) {
            setActionError(mapApiError(error));
        } finally {
            setFollowBusy(false);
        }
    }

    function openFollowModal(kind) {
        setActionError("");
        setFollowMenuOpen(false);
        setMutualsOpen(false);
        setFollowModal(kind);
    }

    function openDetail(kind, item) {
        setDetail({ kind, item });
    }

    async function loadMoreMural() {
        if (muralLoading || !muralHasMore) {
            return;
        }
        setMuralLoading(true);
        try {
            const result = await fetchUserSocialPosts(targetId, {
                creator: session?.username,
                page: muralPage + 1,
                pageSize: 8,
                sort: "recent"
            });
            const items = Array.isArray(result?.items) ? result.items : [];
            setMuralPosts((current) => {
                const ids = new Set(current.map((entry) => entry.id));
                return [...current, ...items.filter((entry) => !ids.has(entry.id))];
            });
            setMuralPage((current) => current + 1);
            setMuralHasMore(Boolean(result?.hasMore));
        } catch (error) {
            setMuralError(mapApiError(error));
        } finally {
            setMuralLoading(false);
        }
    }

    async function openSocialPost(postId) {
        try {
            const result = await fetchSocialPost(postId, { creator: session?.username });
            if (result?.post) {
                openDetail("post", result.post);
            }
        } catch (error) {
            setActionError(mapApiError(error));
        }
    }

    function goToTab(tabId) {
        setActiveTab(tabId);
        if (tabId === "mods") {
            setModLimit(12);
        }
    }

    function renderSkeleton() {
        return (
            <div className={styles.loadingState} aria-busy="true">
                <div className={`${styles.skeleton} ${styles.skeletonBanner}`} />
                <div className={`${styles.skeleton} ${styles.skeletonAvatar}`} />
                <div className={`${styles.skeleton} ${styles.skeletonLine}`} />
                <div className={styles.profileStats}>
                    {[0, 1, 2, 3, 4].map((entry) => (
                        <div key={entry} className={`${styles.skeleton} ${styles.skeletonCard}`} />
                    ))}
                </div>
                <div className={styles.profileModGrid}>
                    {[0, 1, 2, 3].map((entry) => (
                        <div key={entry} className={`${styles.skeleton} ${styles.skeletonModCard}`} />
                    ))}
                </div>
            </div>
        );
    }

    function renderStats() {
        const cards = [
            {
                id: "followers",
                label: "Seguidores",
                value: stats.followers,
                icon: "followers",
                disabled: stats.followers == null || (privacy.showFollowers === false && !privileged),
                action: () => openFollowModal("followers")
            },
            { id: "following", label: "Siguiendo", value: stats.following, icon: "following", action: () => openFollowModal("following") },
            { id: "mods", label: "Mods", value: stats.mods, icon: "mods", action: () => goToTab("mods") },
            { id: "groups", label: "Grupos", value: stats.groups, icon: "groups", action: () => goToTab("groups") },
            {
                id: "comments",
                label: "Comentarios",
                value: stats.commentsMade,
                icon: "comments",
                title: `${stats.comments ?? 0} recibidos en este perfil`,
                action: () => document.getElementById("profile-comments")?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
        ];

        if (showModerationCards) {
            cards.push(
                {
                    id: "moderation-users",
                    label: "Usuarios baneados",
                    value: moderationCounts.user,
                    icon: "followers",
                    action: () => setModerationKind("user")
                },
                {
                    id: "moderation-mods",
                    label: "Mods baneados",
                    value: moderationCounts.mod,
                    icon: "mods",
                    action: () => setModerationKind("mod")
                },
                {
                    id: "moderation-groups",
                    label: "Grupos baneados",
                    value: moderationCounts.group,
                    icon: "groups",
                    action: () => setModerationKind("group")
                }
            );
        }

        return (
            <div className={styles.profileStats} aria-label={t("profile.statsAria")}>
                {cards.map((card) => (
                    card.static ? (
                        <div key={card.id} className={`${styles.statCard} ${styles.statCardStatic}`}>
                            <Icon name={card.icon} />
                            <strong>{card.value}</strong>
                            <span>{card.label}</span>
                        </div>
                    ) : (
                        <button key={card.id} type="button" className={styles.statCard} disabled={card.disabled} onClick={card.action} title={card.title}>
                            <Icon name={card.icon} />
                            <strong>{card.value}</strong>
                            <span>{card.label}</span>
                        </button>
                    )
                ))}
            </div>
        );
    }

    function renderActions() {
        if (isOwner) {
            return (
                <button type="button" className={styles.secondaryButton} onClick={() => onEditProfile && onEditProfile()}>
                    Editar Perfil
                </button>
            );
        }
        if (!canFollowUser(profile, session)) {
            return null;
        }
        if (viewer.following) {
            return (
                <div className={styles.actionGroup} ref={followMenuRef}>
                    <button
                        ref={followingButtonRef}
                        type="button"
                        className={`${styles.secondaryButton} ${styles.followingButton}`}
                        disabled={followBusy}
                        aria-haspopup="menu"
                        aria-expanded={followMenuOpen}
                        onClick={() => setFollowMenuOpen((open) => !open)}
                    >
                        <Icon name="userCheck" />
                        {followBusy ? "Guardando…" : "Siguiendo"}
                        <Icon name="chevron" />
                    </button>
                    {viewerCanAdminister && (
                        <button type="button" className={styles.secondaryButton} onClick={() => setSanctionOpen(true)}>
                            Sancionar funciones…
                        </button>
                    )}
                    {followMenuOpen && (
                        <div className={styles.followMenu} role="menu" aria-label={t("profile.followActionsAria")}>
                            <button
                                ref={unfollowButtonRef}
                                type="button"
                                role="menuitem"
                                className={styles.followMenuItem}
                                disabled={followBusy}
                                onClick={() => handleFollow(profile.id, false)}
                            >
                                {t("profile.unfollow")}
                            </button>
                        </div>
                    )}
                </div>
            );
        }
        return (
            <div className={styles.actionGroup}>
                <button
                    type="button"
                    className={styles.primaryButton}
                    disabled={followBusy}
                    onClick={() => handleFollow(profile.id, true)}
                >
                    <Icon name="userPlus" />
                    {followBusy ? "Guardando…" : "Seguir"}
                </button>
                {viewerCanAdminister && (
                    <button type="button" className={styles.secondaryButton} onClick={() => setSanctionOpen(true)}>
                        Sancionar funciones…
                    </button>
                )}
            </div>
        );
    }

    function renderHeader() {
        return (
            <>
                <div className={styles.profileTopBar}>
                    <button type="button" className={styles.backButton} onClick={() => onBack && onBack()}>
                        <Icon name="back" />
                        Volver
                    </button>
                </div>

                <header
                    className={styles.profileHeader}
                    role="region"
                    aria-label={t("profile.viewProfileAria", { name: displayName })}
                    onContextMenu={canModerateProfile ? (event) => {
                        event.preventDefault();
                        setProfileMenu({ x: event.clientX, y: event.clientY });
                    } : undefined}
                >
                    <div className={styles.profileBanner}>
                        {profile?.banner
                            ? <img src={profile.banner} alt="" />
                            : <span className={styles.bannerPlaceholder} aria-hidden="true" />}
                        <span className={styles.bannerShade} aria-hidden="true" />
                    </div>

                    <div className={styles.profileIdentity}>
                        <div className={styles.avatarSlot}>
                            <Avatar user={profile} className={styles.profileAvatar} />
                        </div>
                        <div className={styles.profileInfo}>
                            <h1 className={styles.profileName}>
                                {displayName}
                                {(profile?.role === "Founder" || profile?.role === "administrator") && (
                                    <span
                                        className={`${styles.roleBadge} ${profile.role === "Founder" ? styles.roleBadgeFounder : ""}`}
                                        title={profile.role === "Founder" ? "Fundador de Prisma" : "Administrador de la red"}
                                    >
                                        {profile.role === "Founder" ? "Fundador" : "Administrador"}
                                    </span>
                                )}
                            </h1>
                            {profile?.username && <p className={styles.profileHandle}>@{profile.username}</p>}
                            {profile?.bio && (privacy.showBio || privileged) && <p className={styles.profileBio}>{profile.bio}</p>}
                            <div className={styles.profileMeta}>
                                {formatMemberSince(profile?.createdAt) && <span>{formatMemberSince(profile.createdAt)}</span>}
                            </div>
                        </div>
                        <div className={styles.profileActions}>{renderActions()}</div>
                    </div>
                </header>

                {actionError && !followModal && <p className={styles.errorState} role="alert">{actionError}</p>}
            </>
        );
    }

    function renderModCard(item) {
        return (
            <button key={item.id} type="button" className={styles.profileModCard} onClick={() => openDetail("mod", item)}>
                <span className={styles.cardCover}>
                    {item.cover
                        ? <img src={item.cover} alt="" />
                        : <span className={styles.cardPlaceholder}>{t("profile.noCover")}</span>}
                </span>
                <span className={styles.cardBody}>
                    <strong>{item.name}</strong>
                    <span className={styles.cardClamp}>{item.description}</span>
                    <span className={styles.cardMeta}>
                        {item.category}{item.publisherName ? ` · ${item.publisherName}` : ""}{item.version ? ` · v${item.version}` : ""}
                    </span>
                    {item.visibility && item.visibility !== "published" && (
                        <span className={styles.visibilityBadge}>{visibilityLabel(item.visibility)}</span>
                    )}
                </span>
            </button>
        );
    }

    function renderGroupCard(item) {
        return (
            <button key={item.id} type="button" className={styles.profileGroupCard} onClick={() => openDetail("group", item)}>
                <span className={styles.groupBanner}>
                    {item.banner
                        ? <img src={item.banner} alt="" />
                        : <span className={styles.cardPlaceholder}>{t("profile.noBanner")}</span>}
                </span>
                <span className={styles.groupHead}>
                    <span className={styles.groupLogo}>
                        {item.logo ? <img src={item.logo} alt="" /> : initialsFor({ displayName: item.name })}
                    </span>
                    <span>
                        <strong>{item.name}</strong>
                        {item.handle && <span className={styles.cardMeta}>@{item.handle}</span>}
                    </span>
                </span>
                <span className={styles.cardClamp}>{item.description}</span>
                <span className={styles.cardMeta}>
                    {item.memberCount} miembro(s) · {groupRole(item, profile)}
                </span>
                {item.createdAt && <span className={styles.cardMeta}>Creado {formatDate(item.createdAt)}</span>}
            </button>
        );
    }

    function renderSectionError(key, retry) {
        if (!sectionErrors[key]) {
            return null;
        }
        return (
            <div className={styles.errorState} role="alert">
                <p>{sectionErrors[key]}</p>
                <button type="button" className={styles.secondaryButton} onClick={retry}>Reintentar</button>
            </div>
        );
    }

    function renderSectionLoading() {
        return (
            <div className={styles.loadingState} aria-busy="true">
                {[0, 1, 2, 3].map((entry) => (
                    <div key={entry} className={`${styles.skeleton} ${styles.skeletonCard}`} />
                ))}
            </div>
        );
    }

    function renderSummary() {
        const featuredProjects = orderedProjects.slice(0, 4);
        const featuredGroups = visibleModList.slice(0, 3);
        const earnedBadges = socialExtras.badges.slice(0, 6);
        const socialActivity = socialExtras.activity.slice(0, 6);

        return (
            <>
                <section>
                    <SectionHead
                        title="Mods destacados"
                        action={<button type="button" className={styles.textButton} onClick={() => goToTab("mods")}>Ver todos</button>}
                    />
                    {sectionLoading.projects
                        ? renderSectionLoading()
                        : sectionErrors.projects
                            ? renderSectionError("projects", () => setLocalReload((value) => value + 1))
                            : featuredProjects.length > 0
                                ? <div className={styles.profileModGrid}>{featuredProjects.map(renderModCard)}</div>
                                : <EmptyState>{isOwner ? t("profile.noProjectsOwn") : t("profile.noProjectsOther")}</EmptyState>}
                </section>

                <section>
                    <SectionHead
                        title={t("profile.groupsTitle")}
                        action={<button type="button" className={styles.textButton} onClick={() => goToTab("groups")}>Ver todos</button>}
                    />
                    {sectionLoading.groups
                        ? renderSectionLoading()
                        : sectionErrors.groups
                            ? renderSectionError("groups", () => setLocalReload((value) => value + 1))
                            : featuredGroups.length > 0
                                ? <div className={styles.profileGroupGrid}>{featuredGroups.map(renderGroupCard)}</div>
                                : <EmptyState>{isOwner ? t("profile.noGroupsOwn") : t("profile.noGroupsOther")}</EmptyState>}
                </section>

                <CollapsibleSection title="Actividad" hint="Eventos del perfil y de la red social.">
                    <h3 className={styles.subTitle}>{t("profile.recentActivity")}</h3>
                    {recentActivity.length > 0
                        ? (
                            <ul className={styles.activityList}>
                                {recentActivity.map((event) => (
                                    <li key={event.id}>
                                        <span>{event.text}</span>
                                        <time>{formatDate(event.date)}</time>
                                    </li>
                                ))}
                            </ul>
                        )
                        : <EmptyState>{t("profile.noActivity")}</EmptyState>}

                    <h3 className={styles.subTitle}>Actividad social</h3>
                    {socialExtrasLoading
                        ? renderSectionLoading()
                        : socialActivity.length > 0
                            ? (
                                <ul className={styles.socialActivityList}>
                                    {socialActivity.map((event) => (
                                        <li key={event.id}>
                                            <span>{event.label}</span>
                                            <time>{formatSocialDate(event.createdAt)}</time>
                                            {/^\/pcn\/post\//.test(event.href || "") && (
                                                <button
                                                    type="button"
                                                    className={styles.textButton}
                                                    onClick={() => openSocialPost(event.href.split("/").pop())}
                                                >
                                                    {t("profile.viewPost")}
                                                </button>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )
                            : <EmptyState>{t("profile.noSocialActivity")}</EmptyState>}
                </CollapsibleSection>

                {socialExtrasError && (
                    <div className={styles.errorState} role="alert">
                        <p>{socialExtrasError}</p>
                        <button type="button" className={styles.secondaryButton} onClick={() => setLocalReload((value) => value + 1)}>
                            Reintentar
                        </button>
                    </div>
                )}

                <CollapsibleSection title={t("profile.badgesTitle")} hint={t("profile.badgesHint")}>
                    {socialExtrasLoading
                        ? renderSectionLoading()
                        : earnedBadges.length > 0
                            ? (
                                <div className={styles.socialBadgeGrid}>
                                    {earnedBadges.map((badge) => (
                                        <div key={badge.id || badge.key} className={styles.socialBadge}>
                                            <strong>{badge.name}</strong>
                                            <span>{badge.category}</span>
                                            {badge.description && <span className={styles.cardClamp}>{badge.description}</span>}
                                            {badge.threshold != null && (
                                                <span className={styles.badgeProgress}>
                                                    {badge.progress}/{badge.threshold}
                                                </span>
                                            )}
                                            {badge.awardedAt && <time>{formatDate(badge.awardedAt)}</time>}
                                        </div>
                                    ))}
                                </div>
                            )
                            : <EmptyState>{t("profile.noBadges")}</EmptyState>}
                </CollapsibleSection>

            </>
        );
    }

    function renderMural() {
        return (
            <section>
                <SectionHead
                    title="Mural"
                    hint={session?.username
                        ? t("profile.muralPostsOwn")
                        : t("profile.muralPostsOther")}
                    action={
                        <button
                            type="button"
                            className={styles.textButton}
                            onClick={() => setMuralReloadKey((value) => value + 1)}
                        >
                            Actualizar
                        </button>
                    }
                />
                {isOwner && session?.username && (
                    <PostEditor
                        creator={session.username}
                        onPublished={() => setMuralReloadKey((value) => value + 1)}
                        onError={(message) => setActionError(message)}
                    />
                )}
                {muralError && (
                    <div className={styles.errorState} role="alert">
                        <p>{muralError}</p>
                        <button type="button" className={styles.secondaryButton} onClick={() => setMuralReloadKey((value) => value + 1)}>
                            Reintentar
                        </button>
                    </div>
                )}
                {muralLoading && muralPosts.length === 0
                    ? renderSectionLoading()
                    : muralPosts.length === 0
                        ? <EmptyState>{isOwner ? t("profile.noMuralOwn") : t("profile.noMuralOther")}</EmptyState>
                        : (
                            <div className={styles.muralList}>
                                {muralPosts.map((post) => (
                                    <PostCard
                                        key={post.id}
                                        post={post}
                                        session={session}
                                        onProfile={(userId) => onOpenProfile && onOpenProfile(userId)}
                                        onOpenPost={(entry) => openDetail("post", entry)}
                                        onChanged={() => setMuralReloadKey((value) => value + 1)}
                                    />
                                ))}
                            </div>
                        )}
                {muralHasMore && muralPosts.length > 0 && (
                    <button type="button" className={styles.secondaryButton} disabled={muralLoading} onClick={loadMoreMural}>
                        {muralLoading ? t("common.loading") : t("profile.showMorePosts")}
                    </button>
                )}
            </section>
        );
    }

    function renderMods() {
        const visible = orderedProjects.slice(0, modLimit);
        return (
            <section>
                <SectionHead
                    title="Mods"
                    hint={privileged
                        ? "Incluye borradores y proyectos ocultos."
                        : baseProjects.some((project) => project.visibility !== "published")
                            ? t("profile.projectsSectionHint")
                            : "Solo proyectos publicados."}
                    action={(
                        <label className={styles.orderControl}>
                            Ordenar
                            <select value={modOrder} onChange={(event) => { setModOrder(event.target.value); setModLimit(12); }}>
                                {MOD_ORDERS.map((option) => (
                                    <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                            </select>
                        </label>
                    )}
                />
                {sectionLoading.projects
                    ? renderSectionLoading()
                    : sectionErrors.projects
                        ? renderSectionError("projects", () => setLocalReload((value) => value + 1))
                        : orderedProjects.length > 0
                            ? (
                                <>
                                    <div className={styles.profileModGrid}>{visible.map(renderModCard)}</div>
                                    {orderedProjects.length > modLimit && (
                                        <button type="button" className={styles.secondaryButton} onClick={() => setModLimit((value) => value + 12)}>
                                            {t("profile.showMore")}
                                        </button>
                                    )}
                                </>
                            )
                            : <EmptyState>{isOwner ? t("profile.noProjectsCreate") : t("profile.noProjectsOther")}</EmptyState>}
            </section>
        );
    }

    function renderGroups() {
        return (
            <section>
                <SectionHead title="Grupos" hint="Miembros y proyectos compartidos." />
                {sectionLoading.groups
                    ? renderSectionLoading()
                    : sectionErrors.groups
                        ? renderSectionError("groups", () => setLocalReload((value) => value + 1))
                        : visibleModList.length > 0
                            ? <div className={styles.profileGroupGrid}>{visibleModList.map(renderGroupCard)}</div>
                            : <EmptyState>{isOwner ? t("profile.noGroupsOwn") : t("profile.noGroupsOther")}</EmptyState>}
            </section>
        );
    }

    function renderTabContent() {
        const panel = activeTab === "mural"
            ? renderMural()
            : activeTab === "mods"
                ? renderMods()
                : activeTab === "groups"
                    ? renderGroups()
                    : renderSummary();

        return (
            <section
                id={`profile-panel-${activeTab}`}
                className={styles.tabPanel}
                role="tabpanel"
                aria-labelledby={`profile-tab-${activeTab}`}
            >
                {panel}
            </section>
        );
    }

    function renderComments() {
        const canComment = commentsEnabled && canCommentOn(profile, session);
        const visible = orderedCommentList.slice(0, commentLimit);

        return (
            <section id="profile-comments" className={styles.commentsSection} aria-label={t("profile.commentsSectionAria")}>
                <SectionHead
                    title="Comentarios"
                    hint={commentsEnabled ? t("profile.commentsHintOn") : t("profile.commentsHintOff")}
                />

                {canComment && (
                    <form className={styles.commentComposer} onSubmit={handleAddComment}>
                        <textarea
                            className={styles.commentInput}
                            value={commentDraft}
                            maxLength={PROFILE_COMMENT_MAX}
                            rows={3}
                            placeholder={t("profile.commentPlaceholder")}
                            aria-label="Escribir un comentario"
                            onChange={(event) => setCommentDraft(event.target.value)}
                        />
                        <div className={styles.commentActions}>
                            <span className={styles.sectionHint}>{commentDraft.length}/{PROFILE_COMMENT_MAX}</span>
                            <button type="submit" className={styles.primaryButton} disabled={commentBusy || !commentDraft.trim()}>
                                {commentBusy ? "Guardando…" : "Publicar comentario"}
                            </button>
                        </div>
                    </form>
                )}

                {commentsError && <p className={styles.errorState} role="alert">{commentsError}</p>}

                {commentsLoading
                    ? renderSectionLoading()
                    : !commentsEnabled
                        ? <EmptyState>{t("profile.commentsDisabled")}</EmptyState>
                        : orderedCommentList.length === 0
                            ? <EmptyState>{t("profile.noCommentsProfile")}</EmptyState>
                            : (
                                <>
                                    <ul className={styles.commentList}>
                                        {visible.map((comment) => (
                                            <li key={comment.id} className={styles.commentEntry}>
                                                <Avatar user={comment.author} className={styles.avatarSmall} />
                                                <div className={styles.commentBody}>
                                                    <div className={styles.commentHead}>
                                                        <strong>{comment.authorName || comment.author?.displayName || comment.author?.username || "Miembro"}</strong>
                                                        <time className={styles.commentDate}>{formatCommentDate(comment.createdAt)}</time>
                                                    </div>
                                                    <p>{comment.body}</p>
                                                    {canDeleteComment(comment, profile, session) && (
                                                        <button
                                                            type="button"
                                                            className={styles.textButton}
                                                            disabled={commentBusy}
                                                            onClick={() => handleDeleteComment(comment.id)}
                                                        >
                                                            Eliminar
                                                        </button>
                                                    )}
                                                </div>
                                            </li>
                                        ))}
                                    </ul>
                                    {orderedCommentList.length > commentLimit && (
                                        <button type="button" className={styles.secondaryButton} onClick={() => setCommentLimit((value) => value + 5)}>
                                            {t("profile.showMoreComments")}
                                        </button>
                                    )}
                                </>
                            )}
            </section>
        );
    }

    function renderModDetail() {
        const item = detail.item;
        return (
            <>
                {item.cover && <img className={styles.detailCover} src={item.cover} alt="" />}
                <h2>{item.name}</h2>
                {item.description && <p className={styles.detailText}>{item.description}</p>}
                <dl className={styles.detailList}>
                    <div><dt>{t("profile.category")}</dt><dd>{item.category || "—"}</dd></div>
                    <div><dt>{t("profile.version")}</dt><dd>{item.version || "—"}</dd></div>
                    <div><dt>{t("profile.publishedBy")}</dt><dd>{item.publisherName || item.creatorName || "—"}</dd></div>
                    <div><dt>Visibilidad</dt><dd>{visibilityLabel(item.visibility)}</dd></div>
                    <div><dt>Idiomas</dt><dd>{Array.isArray(item.languages) && item.languages.length ? item.languages.join(", ") : "—"}</dd></div>
                    {item.releasedate && <div><dt>Lanzamiento</dt><dd>{formatDate(item.releasedate)}</dd></div>}
                </dl>
                {item.changelog && <p className={styles.detailText}>{item.changelog}</p>}
                {Array.isArray(item.screenshots) && item.screenshots.length > 0 && (
                    <div className={styles.detailGallery}>
                        {item.screenshots.map((shot, index) => (
                            <img key={shot?.id || shot?.src || index} src={shot?.src || shot?.dataUrl || shot} alt="" />
                        ))}
                    </div>
                )}
                {isOwner && onEditProject && (
                    <button type="button" className={styles.secondaryButton} onClick={() => onEditProject(item.id)}>Editar</button>
                )}
            </>
        );
    }

    function renderGroupDetail() {
        const item = detail.item;
        return (
            <>
                {item.banner && <img className={styles.detailCover} src={item.banner} alt="" />}
                <div className={styles.detailGroupHead}>
                    <span className={styles.groupLogo}>
                        {item.logo ? <img src={item.logo} alt="" /> : initialsFor({ displayName: item.name })}
                    </span>
                    <div>
                        <h2>{item.name}</h2>
                        {item.handle && <p className={styles.cardMeta}>@{item.handle}</p>}
                    </div>
                </div>
                {item.description && <p className={styles.detailText}>{item.description}</p>}
                <dl className={styles.detailList}>
                    <div><dt>Rol</dt><dd>{groupRole(item, profile)}</dd></div>
                    <div><dt>Miembros</dt><dd>{item.memberCount}</dd></div>
                    {item.createdAt && <div><dt>Creado</dt><dd>{formatDate(item.createdAt)}</dd></div>}
                </dl>
                {Array.isArray(item.members) && item.members.length > 0 && (
                    <ul className={styles.memberList}>
                        {item.members.map((member) => (
                            <li key={member.id}>{member.displayName || member.alias || member.username}</li>
                        ))}
                    </ul>
                )}
                {isOwner && item.inviteCode && (
                    <p className={styles.detailText}>{t("profile.inviteCodeLine", { code: item.inviteCode })}</p>
                )}
                {viewerCanAdminister && (
                    <button type="button" className={styles.secondaryButton} onClick={() => setGroupSuspendItem(item)}>
                        Suspender grupo…
                    </button>
                )}
            </>
        );
    }

    function renderDetail() {
        if (!detail) {
            return null;
        }
        const label = detail.kind === "post"
            ? t("profile.postDetail")
            : detail.kind === "mod" ? t("profile.modDetail") : t("profile.groupDetail");
        return (
            <div
                className={styles.detailBackdrop}
                onMouseDown={(event) => { if (event.target === event.currentTarget) setDetail(null); }}
            >
                <div
                    ref={detailWindow.panelRef}
                    className={styles.detailWindow}
                    style={detailWindow.style}
                >
                    <ResizeHandles onResizeStart={detailWindow.startResize} />
                    <DialogDragBar onPointerDown={detailWindow.startDrag} />
                    <section
                        className={styles.profileDetailPanel}
                        role="dialog"
                        aria-modal="true"
                        aria-label={label}
                    >
                        <div className={styles.detailHeader} onPointerDown={detailWindow.startDrag}>
                            <button ref={detailCloseRef} type="button" className={styles.detailClose} onClick={() => setDetail(null)}>
                                Cerrar
                            </button>
                        </div>
                        {detail.kind === "post" && (
                            <PostCard
                                post={detail.item}
                                session={session}
                                onProfile={(userId) => { setDetail(null); onOpenProfile && onOpenProfile(userId); }}
                                onChanged={() => setMuralReloadKey((value) => value + 1)}
                            />
                        )}
                        {detail.kind === "mod" && renderModDetail()}
                        {detail.kind === "group" && renderGroupDetail()}
                    </section>
                </div>
            </div>
        );
    }

    function renderFollowModal() {
        if (!followModal) {
            return null;
        }
        const title = followModal === "followers"
            ? t("profile.followersOf", { name: displayName })
            : t("profile.followingOf", { name: displayName });
        const emptyMessage = followModal === "followers"
            ? t("profile.noFollowers")
            : t("profile.noFollowing");

        return (
            <div
                className={styles.detailBackdrop}
                onMouseDown={(event) => { if (event.target === event.currentTarget) setFollowModal(null); }}
            >
                <div
                    ref={followWindow.panelRef}
                    className={styles.detailWindow}
                    style={followWindow.style}
                >
                    <ResizeHandles onResizeStart={followWindow.startResize} />
                    <DialogDragBar onPointerDown={followWindow.startDrag} />
                    <section
                        className={styles.followModal}
                        role="dialog"
                        aria-modal="true"
                        aria-label={title}
                    >
                        <div className={styles.detailHeader} onPointerDown={followWindow.startDrag}>
                            <h2>{title}</h2>
                            <button type="button" className={styles.detailClose} onClick={() => setFollowModal(null)}>Cerrar</button>
                        </div>

                        {followModal === "followers" && socialExtras.commonFollowers.length > 0 && (
                            <div className={styles.mutualsBlock}>
                                <button
                                    type="button"
                                    className={styles.mutualsToggle}
                                    aria-expanded={mutualsOpen}
                                    onClick={() => setMutualsOpen((value) => !value)}
                                >
                                    {t("profile.commonFollowers")} ({socialExtras.commonFollowers.length})
                                </button>
                                {mutualsOpen && (
                                    <div className={styles.followList}>
                                        {socialExtras.commonFollowers.map((user) => (
                                            <div key={user.id} className={styles.followEntry}>
                                                <Avatar user={user} className={styles.avatarSmall} />
                                                <div className={styles.followInfo}>
                                                    <strong>{user.displayName || user.alias || user.username}</strong>
                                                    <span>@{user.username}</span>
                                                </div>
                                                <button
                                                    type="button"
                                                    className={styles.secondaryButton}
                                                    onClick={() => { setFollowModal(null); onOpenProfile && onOpenProfile(user.id); }}
                                                >
                                                    Ver perfil
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        <label className={styles.searchField}>
                            <Icon name="search" />
                            <input
                                ref={followSearchRef}
                                type="search"
                                value={followSearch}
                                onChange={(event) => { setFollowSearch(event.target.value); setFollowLimit(10); }}
                                placeholder={t("profile.searchPeoplePlaceholder")}
                            />
                        </label>

                        {actionError && <p className={styles.errorState} role="alert">{actionError}</p>}
                        {followError && <p className={styles.errorState} role="alert">{followError}</p>}

                        {followLoading
                            ? renderSectionLoading()
                            : filteredFollowItems.length === 0
                                ? <EmptyState>{emptyMessage}</EmptyState>
                                : (
                                    <>
                                        <div className={styles.followList}>
                                            {filteredFollowItems.map((user) => (
                                                <div key={user.id} className={styles.followEntry}>
                                                    <Avatar user={user} className={styles.avatarSmall} />
                                                    <div className={styles.followInfo}>
                                                        <strong>{user.displayName || user.alias || user.username}</strong>
                                                        <span>@{user.username}</span>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className={styles.secondaryButton}
                                                        onClick={() => { setFollowModal(null); onOpenProfile && onOpenProfile(user.id); }}
                                                    >
                                                        Ver perfil
                                                    </button>
                                                    {canFollowUser(user, session) && (
                                                        <button
                                                            type="button"
                                                            className={user.followingByViewer ? styles.secondaryButton : styles.primaryButton}
                                                            disabled={followBusy}
                                                            onClick={() => handleFollow(user.id, !user.followingByViewer)}
                                                        >
                                                            {followBusy ? "Guardando…" : user.followingByViewer ? "Siguiendo" : "Seguir"}
                                                        </button>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                        {searchFollowUsers(followItems, followSearch).length > followLimit && (
                                            <button type="button" className={styles.secondaryButton} onClick={() => setFollowLimit((value) => value + 10)}>
                                                {t("profile.showMore")}
                                            </button>
                                        )}
                                    </>
                                )}
                    </section>
                </div>
            </div>
        );
    }

    if (headerLoading) {
        return <div className={styles.profile} aria-busy="true">{renderSkeleton()}</div>;
    }

    if (missing) {
        return (
            <div className={styles.profile}>
                <div className={styles.profileMissing}>
                    <h1>{t("profile.profileNotExist")}</h1>
                    <button type="button" className={styles.primaryButton} onClick={() => onBack && onBack()}>Volver</button>
                </div>
            </div>
        );
    }

    if (fatalError || !profile) {
        return (
            <div className={styles.profile}>
                <div className={styles.errorState} role="alert">
                    <p>{fatalError || t("profile.profileLoadError")}</p>
                    <button type="button" className={styles.primaryButton} onClick={() => setLocalReload((value) => value + 1)}>Reintentar</button>
                </div>
            </div>
        );
    }

    return (
        <div className={styles.profile}>
            {renderHeader()}

            {restricted ? (
                <div className={styles.emptyState}>
                    <p>{t("profile.profileInfoUnavailable")}</p>
                </div>
            ) : (
                <>
                    {renderStats()}

                    <div className={styles.profileTabs} role="tablist" aria-label={t("profile.tabsAria")}>
                        {PROFILE_TABS.map((tab) => (
                            <button
                                key={tab.id}
                                id={`profile-tab-${tab.id}`}
                                type="button"
                                role="tab"
                                aria-selected={activeTab === tab.id}
                                aria-controls={`profile-panel-${tab.id}`}
                                className={`${styles.tabButton} ${activeTab === tab.id ? styles.tabActive : ""}`}
                                onClick={() => goToTab(tab.id)}
                            >
                                {tab.label}
                            </button>
                        ))}
                    </div>

                    {renderTabContent()}
                    {renderComments()}
                </>
            )}

            {renderDetail()}
            {renderFollowModal()}

            {profileMenu && canModerateProfile && (
                <ContextMenu
                    x={profileMenu.x}
                    y={profileMenu.y}
                    onClose={() => setProfileMenu(null)}
                    items={[
                        ...(viewerIsFounder ? [{
                            key: "promote",
                            label: profile?.role === "administrator" ? "Quitar administrador" : "Hacer administrador",
                            onClick: () => handlePromoteProfile()
                        }] : []),
                        {
                            key: "suspend",
                            label: profile?.status === "suspended" ? "Reactivar cuenta" : "Suspender cuenta",
                            danger: profile?.status !== "suspended",
                            onClick: () => handleSuspendProfile()
                        },
                        {
                            key: "sanction",
                            label: "Sancionar funciones…",
                            onClick: () => setSanctionOpen(true)
                        }
                    ]}
                />
            )}

            {sanctionOpen && profile && (
                <SanctionModal
                    user={profile}
                    session={session}
                    onClose={() => setSanctionOpen(false)}
                    onApplied={() => refreshProfile()}
                />
            )}

            {groupSuspendItem && (
                <GroupSuspensionModal
                    groupKey={groupSuspendItem.id}
                    name={groupSuspendItem.name}
                    session={session}
                    onClose={() => setGroupSuspendItem(null)}
                />
            )}

            {moderationKind && profile && (
                <ModerationListModal
                    session={session}
                    profileUser={profile}
                    kind={moderationKind}
                    onClose={() => setModerationKind(null)}
                    onOpenMod={async (entry) => {
                        setModerationKind(null);
                        try {
                            const result = await fetchJson(`${CREATOR_API}/mods/${encodeURIComponent(entry.targetId)}`);
                            const item = result?.item || {};
                            openDetail("mod", {
                                id: item.m_id,
                                name: item.m_name,
                                cover: item.m_cover,
                                description: item.m_desc,
                                category: Array.isArray(item.m_tags) ? item.m_tags.join(", ") : "",
                                version: item.m_version,
                                publisherName: item.m_devgroupname,
                                visibility: item.m_status,
                                releasedate: item.m_releasedate
                            });
                        } catch {
                            setActionError(t("profile.modNoLongerExists"));
                        }
                    }}
                    onOpenGroup={(entry) => {
                        setModerationKind(null);
                        openDetail("group", { name: entry.targetName, description: entry.detail });
                    }}
                    onChanged={() => {
                        fetchModeration(profile.id, session?.username, "all")
                            .then((result) => {
                                if (result?.counts) {
                                    setModerationCounts({ user: 0, mod: 0, group: 0, ...result.counts });
                                }
                            })
                            .catch(() => {});
                    }}
                />
            )}
        </div>
    );
}
