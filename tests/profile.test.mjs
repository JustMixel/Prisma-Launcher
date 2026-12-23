import { readFileSync } from "node:fs";
import {
    CREATOR_API,
    addProfileComment,
    fetchFollowList,
    fetchProfile,
    fetchProfileComments,
    jsonOptions,
    mapApiError,
    removeProfileComment,
    setFollowState,
    updateProfile
} from "../src/utils/creatorApi.js";
import {
    PROFILE_TABS,
    buildRecentActivity,
    canCommentOn,
    canDeleteComment,
    canFollowUser,
    canSeeProject,
    isOwnProfile,
    normalizedPrivacy,
    searchFollowUsers,
    sortedComments,
    visibleGroups,
    visibleProjects
} from "../src/utils/profile.js";
import { PROFILE_IMAGE_EXTENSIONS, isProfileImagePath } from "../src/utils/profileAssets.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "✅" : "❌"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function cssBlock(css, selector) {
    let index = css.indexOf(`${selector} {`);
    if (index === -1) {
        index = css.indexOf(`${selector},`);
        if (index === -1) {
            return "";
        }
        index = css.indexOf("{", index);
    }
    const open = css.indexOf("{", index);
    const close = css.indexOf("}", open);
    return open === -1 || close === -1 ? "" : css.slice(open + 1, close);
}

record("La API de perfil apunta al mock Express local",
    CREATOR_API === "http://localhost:3000/api"
    && mapApiError(new Error("cannot_follow_self")) === "No podés seguirte a vos mismo."
    && mapApiError(new Error("comments_disabled")) === "Este usuario no acepta comentarios.");

record("jsonOptions serializa follow, comentarios y edición",
    jsonOptions("POST", { creator: "dev" }).method === "POST"
    && jsonOptions("DELETE", { creator: "dev" }).body === '{"creator":"dev"}'
    && jsonOptions("PATCH", { bio: "hola" }).method === "PATCH");

const originalFetch = globalThis.fetch;
const captured = [];
globalThis.fetch = async (url, options) => {
    captured.push({ url, options });
    return { ok: true, json: async () => ({ ok: true }) };
};

await fetchProfile(2, "dev");
await fetchFollowList(2, "followers", "dev");
await fetchFollowList(2, "following", "dev");
await fetchProfileComments(2, "dev");
await addProfileComment(2, "dev", "hola");
await removeProfileComment(2, "dev", "cmt-1");
await updateProfile(2, "dev", { bio: "hola" });
await setFollowState(2, "dev", true);
await setFollowState(2, "dev", false);
globalThis.fetch = originalFetch;

record("Los wrappers construyen las rutas reales de perfil",
    captured.map((entry) => entry.url).join("|") === [
        `${CREATOR_API}/users/2/profile?creator=dev`,
        `${CREATOR_API}/users/2/followers?creator=dev`,
        `${CREATOR_API}/users/2/following?creator=dev`,
        `${CREATOR_API}/users/2/comments?creator=dev`,
        `${CREATOR_API}/users/2/comments`,
        `${CREATOR_API}/users/2/comments`,
        `${CREATOR_API}/users/2/profile`,
        `${CREATOR_API}/users/2/follow`,
        `${CREATOR_API}/users/2/follow`
    ].join("|")
    && captured[4].options.method === "POST"
    && captured[5].options.method === "DELETE"
    && captured[6].options.method === "PATCH");

const viewerSession = { id: 1, username: "dev", role: "developer" };
const owner = { id: 1, username: "dev" };
const visitor = { id: 2, username: "tester" };

record("Los helpers puros respetan propiedad, visibilidad y búsqueda",
    isOwnProfile(owner, viewerSession)
    && !isOwnProfile({ id: 2 }, viewerSession)
    && canFollowUser({ id: 2, activated: true, status: "active" }, viewerSession)
    && !canFollowUser(owner, viewerSession)
    && !canFollowUser({ id: 2, activated: true, status: "suspended" }, viewerSession)
    && visibleProjects([{ visibility: "draft" }, { visibility: "published" }], { privileged: false }).length === 1
    && visibleProjects([{ visibility: "draft" }, { visibility: "published" }], { privileged: true }).length === 2
    && searchFollowUsers([{ displayName: "Tester Dos", alias: "dos" }], "@dos").length === 1);

const visibilityProjects = [
    { id: "public", visibility: "published" },
    { id: "tester", visibility: "hidden", testers: [{ id: 2 }] },
    { id: "group", visibility: "draft", publishAs: "grp-1" },
    { id: "private", visibility: "hidden" }
];
const visibilityGroups = [{ id: "grp-1", ownerId: 1, members: [{ id: 4 }] }];

record("Mods destacados muestran públicos y sólo ocultos a testers, miembros y dueños",
    visibleProjects(visibilityProjects, { viewer: { id: 3 }, groups: visibilityGroups }).map((project) => project.id).join(",") === "public"
    && visibleProjects(visibilityProjects, { viewer: { id: 2 }, groups: visibilityGroups }).map((project) => project.id).join(",") === "public,tester"
    && visibleProjects(visibilityProjects, { viewer: { id: 4 }, groups: visibilityGroups }).map((project) => project.id).join(",") === "public,group"
    && visibleProjects(visibilityProjects, { viewer: { id: 1 }, privileged: true, groups: visibilityGroups }).map((project) => project.id).join(",") === "public,tester,group,private"
    && visibleProjects(visibilityProjects, { viewer: { id: 9, role: "founder" }, groups: visibilityGroups }).length === 4
    && canSeeProject(visibilityProjects[3], { privileged: true })
    && !canSeeProject(visibilityProjects[3], { viewer: null }));

record("avatar y banner de usuario aceptan GIF animado",
    PROFILE_IMAGE_EXTENSIONS.join(",") === "png,jpg,jpeg,webp,gif"
    && isProfileImagePath("foto.gif")
    && isProfileImagePath("banner.GIF"));

record("El perfil expone Resumen, Mural, Mods y Grupos",
    PROFILE_TABS.map((tab) => tab.id).join(",") === "summary,mural,mods,groups");

const groups = [
    {
        id: "private",
        ownerId: 1,
        members: [],
        visibility: "private",
        inviteCode: "PCN-PRIVATE"
    },
    {
        id: "public",
        ownerId: 1,
        members: [],
        visibility: "public",
        inviteCode: "PCN-PUBLIC"
    }
];

const visitorGroups = visibleGroups(groups, false, visitor, false);
const ownerGroups = visibleGroups(groups, true, viewerSession, false);
const revealedGroups = visibleGroups(groups, true, viewerSession, true);

record("visibleGroups oculta privados y nunca filtra inviteCode en tarjetas",
    visitorGroups.length === 1
    && visitorGroups[0].id === "public"
    && !("inviteCode" in visitorGroups[0])
    && ownerGroups.length === 2
    && ownerGroups.every((group) => !("inviteCode" in group))
    && revealedGroups.length === 2
    && revealedGroups.every((group) => group.inviteCode));

record("sortedComments ordena por fecha descendente",
    sortedComments([
        { id: "old", createdAt: "2026-11-01T10:00:00.000Z" },
        { id: "new", createdAt: "2026-12-01T10:00:00.000Z" }
    ]).map((comment) => comment.id).join(",") === "new,old");

record("Los permisos de comentario respetan autor, dueño y privacidad",
    canDeleteComment({ author: { id: 2 } }, owner, { id: 2 })
    && canDeleteComment({ author: { id: 2 } }, owner, viewerSession)
    && !canDeleteComment({ author: { id: 2 } }, owner, { id: 4 })
    && canCommentOn({ status: "active", activated: true, privacy: { allowComments: true } }, viewerSession)
    && !canCommentOn({ status: "active", activated: true, privacy: { allowComments: false } }, viewerSession)
    && canCommentOn({ id: 1, status: "active", activated: true, privacy: { allowComments: false } }, viewerSession));

record("normalizedPrivacy aplica defaults reales",
    JSON.stringify(normalizedPrivacy(null)) === JSON.stringify({ showBio: true, showFollowers: true, allowComments: true, allowGroupInvites: true, allowTestingInvites: true })
    && normalizedPrivacy({ showBio: false }).showBio === false
    && normalizedPrivacy({ showBio: false }).allowComments === true
    && normalizedPrivacy({ allowGroupInvites: false }).allowGroupInvites === false
    && normalizedPrivacy({ allowGroupInvites: false }).allowTestingInvites === true);

record("buildRecentActivity deriva eventos de proyectos y grupos",
    buildRecentActivity(
        [{ id: "p1", name: "Mod", createdAt: "2026-11-02T10:00:00.000Z" }],
        [{ id: "g1", name: "Grupo", createdAt: "2026-11-03T10:00:00.000Z" }]
    ).every((event) => !/sesión/i.test(event.text)));

const creator = source("../src/components/Creator.jsx");
const userProfile = source("../src/components/UserProfile.jsx");
const userProfileCss = source("../src/components/UserProfile.module.css");
const profileEditor = source("../src/components/ProfileEditor.jsx");
const profileEditorCss = source("../src/components/ProfileEditor.module.css");
const profileAssets = source("../src/utils/profileAssets.js");
const creatorCss = source("../src/components/Creator.module.css");
const creatorApiSource = source("../src/utils/creatorApi.js");
const profileUtilSource = source("../src/utils/profile.js");
const backendSource = source("../server/mock/creatorRoutes.snapshot.js");
const appSource = source("../src/App.jsx");
const sessionSource = source("../src/utils/session.js");
const packageJson = JSON.parse(source("../package.json"));

const statsStart = userProfile.indexOf("function renderStats()");
const statsEnd = userProfile.indexOf("function renderActions()", statsStart);
const statsBlock = statsStart === -1 || statsEnd === -1 ? "" : userProfile.slice(statsStart, statsEnd);
const summaryStart = userProfile.indexOf("function renderSummary()");
const summaryEnd = userProfile.indexOf("function renderMural()", summaryStart);
const summaryBlock = summaryStart === -1 || summaryEnd === -1 ? "" : userProfile.slice(summaryStart, summaryEnd);

record("Los seguidores en común salieron de las tarjetas de estadísticas",
    !statsBlock.includes('id: "commonFollowers"')
    && cssBlock(userProfileCss, ".profileStats").includes("grid-template-columns: repeat(5, minmax(0, 1fr))")
    && !userProfile.includes("renderCommonFollowers")
    && !summaryBlock.includes("Seguidores en común")
    && !userProfileCss.includes(".commonFollowersCard")
    && !userProfileCss.includes(".profileTopRow"));

record("Los seguidores en común se despliegan dentro del modal de Seguidores",
    !statsBlock.includes("commonFollowers")
    && !statsBlock.includes("Avatar user=")
    && userProfile.includes('followModal === "followers" && socialExtras.commonFollowers.length > 0')
    && userProfile.includes("setMutualsOpen((value) => !value)")
    && userProfile.includes("aria-expanded={mutualsOpen}")
    && userProfile.includes("socialExtras.commonFollowers.map((user)")
    && userProfileCss.includes(".mutualsToggle")
    && !userProfileCss.includes(".commonFollowerList")
    && !userProfileCss.includes(".commonFollower {"));

const configButton = creator.match(/title=\{t\("creator\.accountSettings"\)\}[\s\S]*?<\/button>/)?.[0] ?? "";

record("El encabezado de Creator Network ya no expone el botón Perfil",
    !creator.includes('title="Perfil"')
    && !creator.includes('aria-label="Perfil"')
    && configButton.includes('setView("accountSettings")')
    && creator.includes('const [profileId, setProfileId] = useState(() => profileRequest?.userId ?? null);')
    && creator.includes('const [profileReloadKey, setProfileReloadKey] = useState(0);')
    && creator.includes("function openProfile(userId = session?.id)"));

record("El perfil ya no muestra el ID público",
    !userProfile.includes("ID público")
    && !userProfile.includes("publicId"));

record("El recuadro de usuario abre el perfil propio y cambia la foto desde el diálogo",
    appSource.includes('<div className="user-box" onClick={openOwnProfile}>')
    && appSource.includes('className="profile-pic-button"')
    && appSource.includes('aria-label="Cambiar foto de perfil"')
    && /onClick=\{\(event\) => \{ event\.stopPropagation\(\); openPictureDialog\(\); \}\}/.test(appSource)
    && appSource.includes('const displayName = session?.displayName || userName || "User Name";')
    && appSource.includes("const roleText = roleLabel(activeRole);")
    && appSource.includes("useEffect(() => onSessionChange(() => setSession(getSession())), []);")
    && /function openOwnProfile\(\)[\s\S]*?setProfileRequest\(\{ userId: current\.id, token: Date\.now\(\) \}\)[\s\S]*?setActiveTab\("creator"\)/.test(appSource)
    && /handleSelectProfilePicture[\s\S]*?invoke\("read_file_as_data_url"[\s\S]*?if \(current\?\.id != null && current\.username\) \{[\s\S]*?updateProfile\(current\.id, current\.username, \{ avatar: dataUrl \}\)[\s\S]*?\} else \{[\s\S]*?writeStoredPicture\(dataUrl\)/.test(appSource)
    && appSource.includes('title="Selecciona tu foto de perfil"')
    && sessionSource.includes('const SESSION_EVENT = "prisma-session-changed";')
    && sessionSource.includes("export function onSessionChange(handler)"));

record("El botón PCN del sidebar vuelve a la vista principal del PCN",
    appSource.includes("setCreatorHomeRequest((count) => count + 1)")
    && appSource.includes("homeRequest={creatorHomeRequest}")
    && creator.includes("const lastHomeRequest = useRef(homeRequest);")
    && creator.includes("lastHomeRequest.current = homeRequest;"));


const profileBranchIndex = creator.search(/if \(view === "profile"\) \{[\s\S]*?<UserProfile/);
const editorBranchIndex = creator.search(/if \(view === "profileEdit"\) \{[\s\S]*?<ProfileEditor/);
const formBranchIndex = creator.search(/if \(view === "form"\) \{\s*return \(/);

record("Creator cablea perfil, editor dedicado y las ramas existentes",
    /if \(view === "profile"\)[\s\S]*?<UserProfile[\s\S]*?onEditProfile=\{\(\) => \{ setError\(""\); setView\("profileEdit"\); \}\}/.test(creator)
    && editorBranchIndex !== -1
    && /onBack=\{\(\) => openProfile\(profileId \?\? session\?\.id\)\}/.test(creator)
    && /onSaved=\{\(\) => openProfile\(profileId \?\? session\?\.id\)\}/.test(creator)
    && profileBranchIndex !== -1
    && formBranchIndex !== -1
    && profileBranchIndex < editorBranchIndex
    && editorBranchIndex < formBranchIndex);

record("UserProfile usa datos reales, comentarios y no depende de Testing.jsx ni localStorage",
    userProfile.includes("fetchProfile(targetId, session?.username)")
    && userProfile.includes("setFollowState(userId, session.username, nextFollowing)")
    && userProfile.includes("fetchProfileComments(targetId, session?.username)")
    && userProfile.includes("addProfileComment(targetId, session.username")
    && userProfile.includes("removeProfileComment(targetId, session.username")
    && userProfile.includes('id="profile-comments"')
    && userProfile.includes('role="tablist"')
    && userProfile.includes('role="dialog"')
    && !userProfile.includes("Testing.jsx")
    && !userProfile.includes("localStorage")
    && !userProfile.includes("password"));

record("El perfil pasa viewer y grupos al filtro de mods",
    userProfile.includes("visibleProjects(projects, { privileged, viewer: session, groups })")
    && userProfile.includes("creator/projects?creator=${encoded}${viewerQuery}")
    && profileUtilSource.includes("export function canSeeProject")
    && backendSource.includes("function canViewProject")
    && backendSource.includes("findUserByUsername(viewerName)"));

record("El perfil no menciona sesiones de testeo",
    !/Sesiones de Testeo|fetchTestSessions|test-sessions|testSessions|sessionStatus|visibleSessions/i.test(userProfile)
    && !/Sesiones de Testeo|fetchTestSessions|test-sessions|testSessions|SESSION_STATUS/i.test(profileUtilSource)
    && !/test-sessions|testSessions|TEST_SESSION|mapTestSession/i.test(backendSource));

record("El encabezado del perfil no muestra estado ni activación; el rol sólo como badge de administración",
    !userProfile.includes("statusBadge")
    && !userProfile.includes("activatedBadge")
    && !userProfile.includes("ROLE_LABELS")
    && !userProfile.includes("roleLabel(")
    && !userProfile.includes("statusLabel(")
    && !userProfileCss.includes(".statusBadge")
    && !userProfileCss.includes(".activatedBadge")
    && userProfile.includes('profile?.role === "Founder" || profile?.role === "administrator"')
    && userProfile.includes("roleBadgeFounder")
    && userProfileCss.includes(".roleBadge"));

record("visibleGroups expone revealInvite explícito",
    /export function visibleGroups\(groups, privileged, viewer, revealInvite = false\)/.test(profileUtilSource)
    && userProfile.includes("visibleGroups(groups, privileged, session, isOwner)"));

record("Siguiendo abre un menú accesible y el error no se duplica",
    userProfile.includes('aria-haspopup="menu"')
    && /aria-expanded=\{followMenuOpen\}/.test(userProfile)
    && userProfile.includes('role="menu"')
    && userProfile.includes('role="menuitem"')
    && userProfile.includes('t("profile.unfollow")')
    && userProfile.includes("followMenuRef.current?.contains(event.target)")
    && userProfile.includes("actionError && !followModal")
    && userProfile.includes('<Icon name="userPlus" />')
    && userProfile.includes('<Icon name="userCheck" />'));

const requiredCssClasses = [
    "profile", "profileBanner", "profileAvatar", "profileIdentity", "profileName",
    "profileHandle", "profileMeta", "profileBio", "profileActions", "profileStats",
    "statCard", "profileTabs", "tabButton", "tabPanel", "sectionHead", "sectionHint",
    "profileModGrid", "profileGroupGrid", "profileModCard", "profileGroupCard",
    "commentsSection", "commentComposer", "commentInput", "commentActions", "commentList",
    "commentEntry", "commentHead", "commentBody", "commentDate", "profileDetailPanel",
    "detailBackdrop", "detailClose", "followModal", "followList", "followEntry",
    "followingButton", "followMenu", "followMenuItem", "emptyState", "errorState",
    "loadingState", "profileMissing", "skeleton", "skeletonBanner", "skeletonAvatar",
    "skeletonLine", "skeletonCard"
];

const panelSelectors = [
    ".profileDetailPanel",
    ".followMenu",
    ".followModal",
    ".statCard",
    ".profileModCard",
    ".profileGroupCard",
    ".commentsSection",
    ".commentComposer",
    ".commentEntry",
    ".emptyState",
    ".errorState",
    ".loadingState",
    ".profileMissing"
];

record("El CSS cubre el spec sin violeta, sombras ni radios en paneles",
    requiredCssClasses.every((className) => userProfileCss.includes(`.${className}`))
    && !/#7c3aed|#8b5cf6|box-shadow/i.test(userProfileCss)
    && panelSelectors.every((selector) => !cssBlock(userProfileCss, selector).includes("border-radius"))
    && userProfileCss.includes("border: 1px solid rgba(255, 255, 255, 0.12);")
    && userProfileCss.includes("border-color: rgba(255, 255, 255, 0.32);")
    && userProfileCss.includes("var(--accent, #d9cd00)")
    && userProfileCss.includes("@media (max-width: 1099px)")
    && userProfileCss.includes("@media (max-width: 719px)")
    && userProfileCss.includes("@media (prefers-reduced-motion: reduce)"));

record("El perfil ocupa todo el main sin tocar la sidebar",
    !cssBlock(userProfileCss, ".profile").includes("max-width")
    && !cssBlock(userProfileCss, ".profile").includes("margin: 0 auto")
    && cssBlock(userProfileCss, ".profile").includes("width: 100%")
    && cssBlock(creatorCss, ".creatorProfile").includes("padding: 0")
    && creator.includes('styles["creator"]} ${styles["creatorProfile"]}'));

record("El menú de seguimiento usa el token de cancelación y conserva el foco visible",
    cssBlock(userProfileCss, ".followMenuItem").includes("var(--c-boton-7")
    && cssBlock(userProfileCss, ".followMenuItem:focus-visible").includes("var(--c-boton-7")
    && !cssBlock(userProfileCss, ".followMenu").includes("box-shadow"));

record("El editor usa diálogo nativo, Stronghold-free y validación de imagen",
    profileEditor.includes("CustomFileDialog")
    && profileEditor.includes('invoke("read_file_as_data_url", { path })')
    && profileEditor.includes("updateProfile(targetId, session.username")
    && !profileEditor.includes("renderToggle(")
    && profileEditor.includes("updateAccountPassword")
    && profileEditor.includes("handlePasswordSubmit")
    && profileAssets.includes("readImageDimensions(dataUrl)")
    && profileAssets.includes("PROFILE_AVATAR_MIN_SIZE = 128")
    && profileAssets.includes("PROFILE_BANNER_MIN_RATIO = 1.3")
    && profileEditor.includes("Nombre visible")
    && profileEditor.includes("displayName: nextName")
    && profileEditor.includes("saveSession({ ...current, displayName: nextName, avatar: images.avatar || \"\" })")
    && !profileEditor.includes("writeStoredPicture")
    && backendSource.includes("const PROFILE_NAME_MAX = 80;")
    && backendSource.includes("invalid_display_name")
    && !profileEditor.includes("localStorage"));

record("El CSS del editor sigue el patrón sin violeta ni sombras",
    !/#7c3aed|#8b5cf6|box-shadow/i.test(profileEditorCss)
    && profileEditorCss.includes("var(--accent, #d9cd00)")
    && cssBlock(profileEditorCss, ".previewCard").includes("border: 1px solid rgba(255, 255, 255, 0.12)")
    && !cssBlock(profileEditorCss, ".previewCard").includes("border-radius")
    && profileEditorCss.includes("@media (max-width: 719px)"));

record("El backend declara comentarios, privacidad y saneado del perfil público",
    [
        "/users/:userId/profile",
        "/users/:userId/followers",
        "/users/:userId/following",
        "/users/:userId/comments",
        "router.patch('/users/:userId/profile'"
    ].every((path) => backendSource.includes(path))
    && backendSource.includes("const { password, ...rest } = user;")
    && backendSource.includes("function canManageProfile(target, viewer)")
    && backendSource.includes("function profilePrivacy(user)")
    && !backendSource.includes("testSessions")
    && creatorApiSource.includes("http://localhost:3000/api")
    && !creatorApiSource.includes("workers.dev"));

record("package.json registra el test de perfil en npm test",
    packageJson.scripts.test.includes("node tests/profile.test.mjs"));

const router = (await import("../server/mock/creatorRoutes.snapshot.js")).default;

async function callRoute(method, path, { body = {}, query = {}, params = {} } = {}) {
    const layer = router.stack.find((entry) =>
        entry.route?.path === path && entry.route.methods[method] === true
    );
    if (!layer) {
        throw new Error(`Ruta no encontrada: ${method} ${path}`);
    }

    return new Promise((resolve, reject) => {
        const res = {
            statusCode: 200,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                resolve({ status: this.statusCode, payload });
                return this;
            }
        };
        try {
            layer.route.stack[0].handle({ body, query, params }, res, reject);
        } catch (error) {
            reject(error);
        }
    });
}

const devProfile = await callRoute("get", "/users/:userId/profile", {
    query: { creator: "tester" },
    params: { userId: "1" }
});

record("GET /profile devuelve identidad, contadores de comentarios y seguimiento",
    devProfile.status === 200
    && devProfile.payload.profile.username === "dev"
    && devProfile.payload.profile.status === "active"
    && devProfile.payload.profile.privacy.showBio === true
    && !JSON.stringify(devProfile.payload).includes("password")
    && devProfile.payload.stats.followers === 1
    && devProfile.payload.stats.comments === 1
    && !("testSessions" in devProfile.payload.stats)
    && devProfile.payload.viewer.following === true);

const missingProfile = await callRoute("get", "/users/:userId/profile", {
    params: { userId: "999" }
});

record("GET /profile con usuario inexistente devuelve 404 user_not_found",
    missingProfile.status === 404 && missingProfile.payload.error === "user_not_found");

const followDev = await callRoute("post", "/users/:userId/follow", {
    body: { creator: "tester2" },
    params: { userId: "1" }
});
const afterFollow = await callRoute("get", "/users/:userId/profile", {
    query: { creator: "tester2" },
    params: { userId: "1" }
});

record("POST follow crea la relación y el contador vuelve del backend",
    followDev.status === 200
    && followDev.payload.following === true
    && followDev.payload.followers === 2
    && afterFollow.payload.stats.followers === 2
    && afterFollow.payload.viewer.following === true);

const selfFollow = await callRoute("post", "/users/:userId/follow", {
    body: { creator: "dev" },
    params: { userId: "1" }
});
const duplicateFollow = await callRoute("post", "/users/:userId/follow", {
    body: { creator: "tester2" },
    params: { userId: "1" }
});
const inactiveFollow = await callRoute("post", "/users/:userId/follow", {
    body: { creator: "dev" },
    params: { userId: "3" }
});

record("POST follow rechaza self, duplicados y usuarios inactivos",
    selfFollow.status === 400 && selfFollow.payload.error === "cannot_follow_self"
    && duplicateFollow.status === 400 && duplicateFollow.payload.error === "already_following"
    && inactiveFollow.status === 400 && inactiveFollow.payload.error === "not_activated");

const followTester = await callRoute("post", "/users/:userId/follow", {
    body: { creator: "tester2" },
    params: { userId: "2" }
});
const followingList = await callRoute("get", "/users/:userId/following", {
    query: { creator: "tester2" },
    params: { userId: "4" }
});

record("GET following devuelve followingByViewer correcto sin password",
    followTester.status === 200
    && followingList.status === 200
    && followingList.payload.length === 2
    && followingList.payload.every((user) => user.followingByViewer === true)
    && !JSON.stringify(followingList.payload).includes("password"));

const followerList = await callRoute("get", "/users/:userId/followers", {
    query: { creator: "tester" },
    params: { userId: "1" }
});

record("GET followers devuelve seguidores públicos",
    followerList.status === 200
    && followerList.payload.some((user) => user.username === "tester")
    && followerList.payload.some((user) => user.username === "tester2")
    && !JSON.stringify(followerList.payload).includes("password"));

const unfollowTester = await callRoute("delete", "/users/:userId/follow", {
    body: { creator: "tester2" },
    params: { userId: "2" }
});
const unfollowDev = await callRoute("delete", "/users/:userId/follow", {
    body: { creator: "tester2" },
    params: { userId: "1" }
});
const afterUnfollow = await callRoute("get", "/users/:userId/profile", {
    query: { creator: "tester2" },
    params: { userId: "1" }
});
const missingUnfollow = await callRoute("delete", "/users/:userId/follow", {
    body: { creator: "tester2" },
    params: { userId: "1" }
});

record("DELETE follow elimina la relación, decrementa y rechaza duplicados",
    unfollowTester.status === 200 && unfollowTester.payload.following === false
    && unfollowDev.status === 200 && unfollowDev.payload.followers === 1
    && afterUnfollow.payload.stats.followers === 1
    && afterUnfollow.payload.viewer.following === false
    && missingUnfollow.status === 404 && missingUnfollow.payload.error === "not_following");

const commentsResponse = await callRoute("get", "/users/:userId/comments", {
    query: { creator: "tester" },
    params: { userId: "1" }
});

record("GET /comments devuelve autor público, texto y fecha sin password",
    commentsResponse.status === 200
    && commentsResponse.payload.enabled === true
    && commentsResponse.payload.comments.length === 1
    && commentsResponse.payload.comments[0].author.username === "tester"
    && Boolean(commentsResponse.payload.comments[0].createdAt)
    && !JSON.stringify(commentsResponse.payload).includes("password"));

const emptyComment = await callRoute("post", "/users/:userId/comments", {
    body: { creator: "tester2", body: "   " },
    params: { userId: "1" }
});
const addedComment = await callRoute("post", "/users/:userId/comments", {
    body: { creator: "tester2", body: "Buen trabajo con el perfil." },
    params: { userId: "1" }
});
const afterAdd = await callRoute("get", "/users/:userId/profile", {
    query: { creator: "tester" },
    params: { userId: "1" }
});

record("POST /comments valida texto y actualiza el contador del perfil",
    emptyComment.status === 400 && emptyComment.payload.error === "invalid_comment"
    && addedComment.status === 201
    && addedComment.payload.comment.author.username === "tester2"
    && addedComment.payload.count === 2
    && afterAdd.payload.stats.comments === 2);

const foreignDelete = await callRoute("delete", "/users/:userId/comments", {
    body: { creator: "user", commentId: addedComment.payload.comment.id },
    params: { userId: "1" }
});
const missingDelete = await callRoute("delete", "/users/:userId/comments", {
    body: { creator: "tester2", commentId: "cmt-does-not-exist" },
    params: { userId: "1" }
});
const ownerDelete = await callRoute("delete", "/users/:userId/comments", {
    body: { creator: "dev", commentId: addedComment.payload.comment.id },
    params: { userId: "1" }
});

record("DELETE /comments permite al dueño y rechaza ajenos e inexistentes",
    foreignDelete.status === 403 && foreignDelete.payload.error === "forbidden"
    && missingDelete.status === 404 && missingDelete.payload.error === "comment_not_found"
    && ownerDelete.status === 200 && ownerDelete.payload.deleted === true
    && ownerDelete.payload.count === 1);

const forbiddenPatch = await callRoute("patch", "/users/:userId/profile", {
    body: { creator: "tester", bio: "intruso" },
    params: { userId: "1" }
});
const invalidAvatarPatch = await callRoute("patch", "/users/:userId/profile", {
    body: { creator: "dev", avatar: "javascript:alert(1)" },
    params: { userId: "1" }
});
const invalidPrivacyPatch = await callRoute("patch", "/users/:userId/profile", {
    body: { creator: "dev", privacy: { showBio: "si" } },
    params: { userId: "1" }
});
const emptyNamePatch = await callRoute("patch", "/users/:userId/profile", {
    body: { creator: "dev", displayName: "   " },
    params: { userId: "1" }
});
const longNamePatch = await callRoute("patch", "/users/:userId/profile", {
    body: { creator: "dev", displayName: "x".repeat(81) },
    params: { userId: "1" }
});

record("PATCH /profile rechaza ajenos, avatares inválidos y privacidad no booleana",
    forbiddenPatch.status === 403 && forbiddenPatch.payload.error === "forbidden"
    && invalidAvatarPatch.status === 400 && invalidAvatarPatch.payload.error === "invalid_avatar"
    && invalidPrivacyPatch.status === 400 && invalidPrivacyPatch.payload.error === "invalid_privacy"
    && emptyNamePatch.status === 400 && emptyNamePatch.payload.error === "invalid_display_name"
    && longNamePatch.status === 400 && longNamePatch.payload.error === "invalid_display_name");

const privacyPatch = await callRoute("patch", "/users/:userId/profile", {
    body: {
        creator: "dev",
        bio: "Perfil privado de prueba.",
        avatar: "data:image/png;base64,iVBORw0KGgo=",
        privacy: { showBio: false, showFollowers: false, allowComments: false }
    },
    params: { userId: "1" }
});
const privateProfile = await callRoute("get", "/users/:userId/profile", {
    query: { creator: "tester" },
    params: { userId: "1" }
});
const ownPrivateProfile = await callRoute("get", "/users/:userId/profile", {
    query: { creator: "dev" },
    params: { userId: "1" }
});
const privateComments = await callRoute("get", "/users/:userId/comments", {
    query: { creator: "tester" },
    params: { userId: "1" }
});
const disabledFollowers = await callRoute("get", "/users/:userId/followers", {
    query: { creator: "tester" },
    params: { userId: "1" }
});
const disabledCommentPost = await callRoute("post", "/users/:userId/comments", {
    body: { creator: "tester", body: "No debería publicarse" },
    params: { userId: "1" }
});

record("PATCH /profile aplica identidad y privacidad real",
    privacyPatch.status === 200
    && privacyPatch.payload.profile.bio === "Perfil privado de prueba."
    && privacyPatch.payload.profile.avatar === "data:image/png;base64,iVBORw0KGgo="
    && privacyPatch.payload.profile.privacy.showBio === false
    && privateProfile.payload.profile.bio === null
    && privateProfile.payload.stats.followers === null
    && privateProfile.payload.stats.comments === 0
    && ownPrivateProfile.payload.profile.bio === "Perfil privado de prueba."
    && ownPrivateProfile.payload.stats.followers === 1
    && ownPrivateProfile.payload.stats.comments === 1
    && privateComments.payload.enabled === false
    && privateComments.payload.comments.length === 0
    && disabledFollowers.status === 403 && disabledFollowers.payload.error === "forbidden"
    && disabledCommentPost.status === 403 && disabledCommentPost.payload.error === "comments_disabled");

const releasePrivate = await callRoute("patch", "/users/:userId/profile", {
    body: {
        creator: "dev",
        bio: "Desarrollador de Prisma Launcher.\nHerramientas y testeo de la Creator Network.",
        avatar: null,
        privacy: { showBio: true, showFollowers: true, allowComments: true }
    },
    params: { userId: "1" }
});

record("PATCH /profile puede restaurar valores por defecto",
    releasePrivate.status === 200
    && releasePrivate.payload.profile.avatar === null
    && releasePrivate.payload.profile.privacy.allowComments === true);

const gifAvatar = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const gifBanner = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const gifProfile = await callRoute("patch", "/users/:userId/profile", {
    body: { creator: "dev", avatar: gifAvatar, banner: gifBanner },
    params: { userId: "1" }
});
record("PATCH /profile acepta avatar y banner en GIF",
    gifProfile.status === 200
    && gifProfile.payload.profile.avatar === gifAvatar
    && gifProfile.payload.profile.banner === gifBanner);
await callRoute("patch", "/users/:userId/profile", {
    body: { creator: "dev", avatar: null, banner: null },
    params: { userId: "1" }
});

const renamedProfile = await callRoute("patch", "/users/:userId/profile", {
    body: { creator: "dev", displayName: "Erick Prisma" },
    params: { userId: "1" }
});
const renamedLookup = await callRoute("get", "/users/:userId/profile", { params: { userId: "1" } });

record("PATCH /profile actualiza el nombre visible y lo refleja en la identidad pública",
    renamedProfile.status === 200
    && renamedProfile.payload.profile.displayName === "Erick Prisma"
    && renamedProfile.payload.profile.alias === "Erick Prisma"
    && renamedLookup.payload.profile.displayName === "Erick Prisma");

await callRoute("patch", "/users/:userId/profile", {
    body: { creator: "dev", displayName: "Prisma Dev" },
    params: { userId: "1" }
});

const visitorProjects = await callRoute("get", "/creator/projects", { query: { creator: "dev" } });
const testerProjects = await callRoute("get", "/creator/projects", { query: { creator: "dev", viewer: "tester" } });
const memberProjects = await callRoute("get", "/creator/projects", { query: { creator: "dev", viewer: "tester2" } });
const strangerProjects = await callRoute("get", "/creator/projects", { query: { creator: "dev", viewer: "user" } });
const visitorProfile = await callRoute("get", "/users/:userId/profile", { params: { userId: "1" } });
const testerProfile = await callRoute("get", "/users/:userId/profile", {
    query: { viewer: "tester" },
    params: { userId: "1" }
});

record("GET /creator/projects filtra ocultos por tester, miembro de grupo y dueño",
    visitorProjects.payload.length === 0
    && testerProjects.payload.length === 1
    && memberProjects.payload.length === 1
    && strangerProjects.payload.length === 0
    && testerProfile.payload.stats.mods === 1
    && visitorProfile.payload.stats.mods === 0);

const usersResponse = await callRoute("get", "/users");
const projectsResponse = await callRoute("get", "/creator/projects", { query: { creator: "dev" } });
const groupsResponse = await callRoute("get", "/creator/groups", { query: { creator: "dev" } });

record("Los endpoints reutilizados siguen respondiendo",
    usersResponse.status === 200
    && Array.isArray(usersResponse.payload)
    && projectsResponse.status === 200
    && Array.isArray(projectsResponse.payload)
    && groupsResponse.status === 200
    && Array.isArray(groupsResponse.payload));

record("El medidor de contraseña es compartido entre registro y cambio de clave",
    (() => {
        const shared = source("../src/components/PasswordStrength.jsx");
        const rules = source("../src/utils/passwordStrength.js");
        return rules.includes("export function passwordStrength")
            && rules.includes("PASSWORD_RULES")
            && shared.includes("account.passwordStrength")
            && shared.includes("account.passwordRule${check.key}")
            // Registro y edición de perfil montan el mismo componente, sin copias locales.
            && creator.includes('import PasswordStrength from "./PasswordStrength.jsx"')
            && creator.includes("<PasswordStrength value={accountPass} />")
            && !creator.includes("function passwordStrength(")
            && profileEditor.includes('import PasswordStrength from "./PasswordStrength.jsx"')
            && profileEditor.includes("<PasswordStrength value={newPassword} />");
    })());

record("El resumen compacta insignias, actividad y actividad social en recuadros desplegables",
    (() => {
        return userProfile.includes("function CollapsibleSection")
            && userProfile.includes('aria-expanded={open}')
            && userProfile.includes('<CollapsibleSection title="Actividad"')
            && userProfile.includes('<h3 className={styles.subTitle}>{t("profile.recentActivity")}</h3>')
            && userProfile.includes("<h3 className={styles.subTitle}>Actividad social</h3>")
            && userProfile.includes('<CollapsibleSection title={t("profile.badgesTitle")}')
            && userProfileCss.includes(".collapsibleHead")
            && userProfileCss.includes(".subTitle")
            && userProfileCss.includes(".collapsibleBody");
    })());

record("El perfil cuenta los comentarios hechos por el usuario en toda la red",
    (() => {
        const auth = source("../server/Routes/mysqlAuthRoutes.js");
        return auth.includes("commentsMade")
            && auth.includes("FROM user_profile_comments WHERE author_id = ? AND deleted_at IS NULL")
            && auth.includes("FROM user_profile_comments WHERE profile_user_id = ? AND deleted_at IS NULL")
            && userProfile.includes("value: stats.commentsMade")
            && userProfile.includes("commentsMade: 0");
    })());

if (failed) {
    process.exitCode = 1;
}
