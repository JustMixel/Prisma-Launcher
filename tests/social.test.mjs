import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    CREATOR_API,
    addSocialReaction,
    createSocialPost,
    fetchCommonFollowers,
    fetchFeaturedPosts,
    fetchSocialActivity,
    fetchSocialBadges,
    fetchSocialNotifications,
    fetchSocialPermalink,
    fetchSocialPosts,
    fetchSocialRecommendations,
    mapApiError,
    markSocialNotificationsRead
} from "../src/utils/creatorApi.js";

const socialStorePath = join(tmpdir(), `prisma-social-${process.pid}-${Date.now()}.json`);
process.env.SOCIAL_STORE_PATH = socialStorePath;
process.on("exit", () => {
    rmSync(socialStorePath, { force: true });
    rmSync(`${socialStorePath}.tmp`, { force: true });
});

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

record("La API social apunta al mock local y traduce errores",
    CREATOR_API === "http://localhost:3000/api"
    && mapApiError(new Error("post_not_found")) === "La publicación ya no está disponible."
    && mapApiError(new Error("already_reported")) === "Ya reportaste este contenido."
    && mapApiError(new Error("rate_limited")) === "Demasiadas acciones seguidas. Esperá un momento.");

const originalFetch = globalThis.fetch;
const captured = [];
globalThis.fetch = async (url, options) => {
    captured.push({ url: String(url), options });
    return { ok: true, json: async () => ({ ok: true }) };
};

try {
    await fetchSocialPosts({ creator: "dev", scope: "mine", page: 2 });
    await createSocialPost({ creator: "dev", source: "hola", format: "markdown" });
    await addSocialReaction("post-x", { creator: "tester", kind: "like" });
    await fetchSocialNotifications({ creator: "dev", page: 2 });
    await markSocialNotificationsRead({ creator: "dev" });
    await fetchSocialBadges("1", { creator: "dev" });
    await fetchSocialActivity("1", { creator: "dev" });
    await fetchCommonFollowers("1", { creator: "dev" });
    await fetchSocialRecommendations({ creator: "dev" });
    await fetchFeaturedPosts({ creator: "dev" });
    await fetchSocialPermalink("post-x", { creator: "dev" });
} finally {
    globalThis.fetch = originalFetch;
}

record("Los wrappers sociales construyen URLs y cuerpos correctos",
    captured[0].url === `${CREATOR_API}/social/posts?creator=dev&scope=mine&page=2`
    && captured[1].url === `${CREATOR_API}/social/posts`
    && captured[1].options.method === "POST"
    && captured[1].options.body.includes('"source":"hola"')
    && captured[2].url === `${CREATOR_API}/social/posts/post-x/reactions`
    && captured[2].options.method === "POST");

record("Los wrappers sociales avanzados construyen URLs y cuerpos correctos",
    captured[3].url === `${CREATOR_API}/social/notifications?creator=dev&page=2`
    && captured[4].url === `${CREATOR_API}/social/notifications/read`
    && captured[4].options.method === "POST"
    && captured[4].options.body.includes('"creator":"dev"')
    && captured[5].url === `${CREATOR_API}/social/users/1/badges?creator=dev`
    && captured[6].url === `${CREATOR_API}/social/users/1/activity?creator=dev`
    && captured[7].url === `${CREATOR_API}/social/users/1/common-followers?creator=dev`
    && captured[8].url === `${CREATOR_API}/social/recommendations?creator=dev`
    && captured[9].url === `${CREATOR_API}/social/featured?creator=dev`
    && captured[10].url === `${CREATOR_API}/social/posts/post-x/permalink?creator=dev`);

const backendSource = source("../server/mock/creatorRoutes.snapshot.js");
const serviceSource = source("../server/services/socialService.js");
const sanitizeSource = source("../server/utils/socialSanitize.js");
const creatorApiSource = source("../src/utils/creatorApi.js");
const packageJson = JSON.parse(source("../package.json"));

record("El router social expone el contrato completo",
    [
        "router.get('/social/posts'",
        "router.post('/social/posts'",
        "router.get('/social/users/:userId/posts'",
        "router.get('/social/posts/:id'",
        "router.patch('/social/posts/:id'",
        "router.delete('/social/posts/:id'",
        "router.get('/social/posts/:id/comments'",
        "router.post('/social/posts/:id/comments'",
        "router.post('/social/posts/:id/reactions'",
        "router.delete('/social/posts/:id/reactions'",
        "router.patch('/social/comments/:id'",
        "router.delete('/social/comments/:id'",
        "router.post('/social/reports'",
        "router.post('/social/users/:userId/block'",
        "router.delete('/social/users/:userId/block'",
        "router.post('/social/posts/:id/moderate'"
    ].every((entry) => backendSource.includes(entry))
    && backendSource.includes("createSocialService")
    && backendSource.includes("socialErrorStatus")
    && !backendSource.includes("testSessions"));

record("El router social expone notificaciones, insignias, actividad y recomendaciones",
    [
        "router.get('/social/notifications'",
        "router.post('/social/notifications/read'",
        "router.get('/social/users/:userId/badges'",
        "router.get('/social/users/:userId/activity'",
        "router.get('/social/users/:userId/common-followers'",
        "router.get('/social/recommendations'",
        "router.get('/social/featured'",
        "router.get('/social/posts/:id/permalink'"
    ].every((entry) => backendSource.includes(entry)));

record("El servicio social usa un solo modelo con visibilidad y sanitización",
    serviceSource.includes("export function createSocialService")
    && serviceSource.includes("const POST_VISIBILITIES = new Set(['public', 'followers', 'private'])")
    && serviceSource.includes("function canViewPost")
    && serviceSource.includes("function normalizeAttachments")
    && serviceSource.includes("function reactionCounts")
    && serviceSource.includes("function reportTarget")
    && serviceSource.includes("function moderatePost")
    && serviceSource.includes("const FEED_SORTS = new Set(['recent', 'popular', 'for-you', 'discussed'])")
    && serviceSource.includes("function interestProfile")
    && serviceSource.includes("function rankPost")
    && serviceSource.includes("rank: rank ? { score: rank.score, reasons: [...rank.reasons] } : null")
    && serviceSource.includes("return ok({ ...paginate(items.map((post) => mapPost(post, viewer)), query), scope, sort });")
    && sanitizeSource.includes("export function safeSocialUrl")
    && sanitizeSource.includes("export function sanitizeSocialHtml")
    && sanitizeSource.includes("export function sanitizeCommentHtml")
    && sanitizeSource.includes("const DROP_TAGS"));

record("El servicio social persiste el estado y calcula señales sociales",
    [
        "function hydrate",
        "function snapshot",
        "function persist",
        "function listNotifications",
        "function markNotificationsRead",
        "function listBadges",
        "function listActivity",
        "function commonFollowers",
        "function recommendations",
        "function featuredPosts",
        "function postPermalink",
        "function notifyFollow"
    ].every((symbol) => serviceSource.includes(symbol))
    && source("../server/services/socialStore.js").includes("export function createSocialStore")
    && source("../server/services/socialStore.js").includes("renameSync(temporary, file)")
    && source("../.gitignore").includes("server/data/"));

record("El cliente cubre todas las operaciones sociales",
    [
        "fetchSocialPosts",
        "fetchUserSocialPosts",
        "fetchSocialPost",
        "createSocialPost",
        "updateSocialPost",
        "deleteSocialPost",
        "listSocialComments",
        "addSocialComment",
        "updateSocialComment",
        "deleteSocialComment",
        "addSocialReaction",
        "removeSocialReaction",
        "reportSocialContent",
        "blockSocialUser",
        "unblockSocialUser",
        "moderateSocialPost",
        "fetchSocialNotifications",
        "markSocialNotificationsRead",
        "fetchSocialBadges",
        "fetchSocialActivity",
        "fetchCommonFollowers",
        "fetchSocialRecommendations",
        "fetchFeaturedPosts",
        "fetchSocialPermalink"
    ].every((symbol) => creatorApiSource.includes(`export function ${symbol}`))
    && packageJson.scripts.test.includes("node tests/social.test.mjs"));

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

const invalidFormat = await callRoute("post", "/social/posts", {
    body: { creator: "dev", source: "hola", format: "js" }
});
const invalidVisibility = await callRoute("post", "/social/posts", {
    body: { creator: "dev", source: "hola", visibility: "cualquiera" }
});
const invalidAttachment = await callRoute("post", "/social/posts", {
    body: {
        creator: "dev",
        source: "hola",
        attachments: [{
            kind: "image",
            url: "data:image/png;base64,AAAA",
            mime: "image/png",
            width: 1,
            height: 1
        }]
    }
});
const inactiveCreator = await callRoute("post", "/social/posts", {
    body: { creator: "user", source: "hola" }
});
const unknownCreator = await callRoute("post", "/social/posts", {
    body: { creator: "no-existe", source: "hola" }
});

record("POST /social/posts rechaza format, visibilidad, adjuntos y creadores inválidos",
    invalidFormat.status === 400 && invalidFormat.payload.error === "invalid_format"
    && invalidVisibility.status === 400 && invalidVisibility.payload.error === "invalid_visibility"
    && invalidAttachment.status === 400 && invalidAttachment.payload.error === "invalid_attachments"
    && inactiveCreator.status === 400 && inactiveCreator.payload.error === "not_activated"
    && unknownCreator.status === 401 && unknownCreator.payload.error === "unknown_creator");

const publicPostResult = await callRoute("post", "/social/posts", {
    body: {
        creator: "dev",
        source: "# Avance\n\n[link](javascript:alert(1)) <img src=x onerror=alert(1)> <script>alert(2)</script> ![ok](/static/cover.png)",
        tags: ["Prisma", "#avance"],
        attachments: [{
            kind: "image",
            url: "/static/cover.png",
            mime: "image/png",
            alt: "Portada",
            width: 640,
            height: 360
        }]
    }
});
const publicPost = publicPostResult.payload.post;

record("POST /social/posts sanea HTML, etiquetas y adjuntos",
    publicPostResult.status === 201
    && publicPost.format === "markdown"
    && publicPost.html.includes("Avance")
    && publicPost.html.includes("/static/cover.png")
    && !publicPost.html.includes("<script")
    && !publicPost.html.includes("onerror")
    && !publicPost.html.includes("javascript:")
    && publicPost.tags.includes("Prisma")
    && publicPost.tags.includes("avance")
    && publicPost.attachments[0].url === "/static/cover.png"
    && !JSON.stringify(publicPostResult.payload).includes("password"));

const followersPostResult = await callRoute("post", "/social/posts", {
    body: { creator: "dev", source: "Solo seguidores", visibility: "followers" }
});
const privatePostResult = await callRoute("post", "/social/posts", {
    body: { creator: "dev", source: "Borrador privado", visibility: "private" }
});
const moderationPostResult = await callRoute("post", "/social/posts", {
    body: { creator: "dev", source: "Publicación para moderar" }
});
const deleteTargetResult = await callRoute("post", "/social/posts", {
    body: { creator: "tester2", source: "Publicación a borrar" }
});
const testerPostResult = await callRoute("post", "/social/posts", {
    body: { creator: "tester2", source: "Publicación de tester dos" }
});

const followersPost = followersPostResult.payload.post;
const privatePost = privatePostResult.payload.post;
const moderationPost = moderationPostResult.payload.post;
const deleteTarget = deleteTargetResult.payload.post;

record("Las publicaciones se crean en el sistema único para mural y Comunidad",
    followersPostResult.status === 201
    && privatePostResult.status === 201
    && moderationPostResult.status === 201
    && deleteTargetResult.status === 201
    && testerPostResult.status === 201
    && publicPost.author.username === "dev"
    && deleteTarget.author.username === "tester2"
    && publicPost.permalink === `/pcn/post/${publicPost.id}`);

const publicFromTester = await callRoute("get", "/social/posts/:id", {
    params: { id: publicPost.id },
    query: { creator: "tester" }
});
const followersFromFollower = await callRoute("get", "/social/posts/:id", {
    params: { id: followersPost.id },
    query: { creator: "tester" }
});
const followersFromStranger = await callRoute("get", "/social/posts/:id", {
    params: { id: followersPost.id },
    query: { creator: "tester2" }
});
const privateFromAuthor = await callRoute("get", "/social/posts/:id", {
    params: { id: privatePost.id },
    query: { creator: "dev" }
});
const privateFromVisitor = await callRoute("get", "/social/posts/:id", {
    params: { id: privatePost.id },
    query: { creator: "tester" }
});

record("La visibilidad se valida en backend",
    publicFromTester.status === 200
    && followersFromFollower.status === 200
    && followersFromStranger.status === 404
    && followersFromStranger.payload.error === "post_not_found"
    && privateFromAuthor.status === 200
    && privateFromVisitor.status === 404);

const forbiddenEdit = await callRoute("patch", "/social/posts/:id", {
    params: { id: publicPost.id },
    body: { creator: "tester2", source: "Edito ajeno" }
});
const editedPost = await callRoute("patch", "/social/posts/:id", {
    params: { id: publicPost.id },
    body: { creator: "dev", source: "# Avance editado", tags: ["Editado"] }
});

record("PATCH /social/posts/:id permite solo al autor y marca edición",
    forbiddenEdit.status === 403 && forbiddenEdit.payload.error === "forbidden"
    && editedPost.status === 200
    && editedPost.payload.post.html.includes("Avance editado")
    && editedPost.payload.post.editedAt !== null
    && editedPost.payload.post.tags.includes("Editado")
    && editedPost.payload.post.attachments.length === 1);

const deletedPost = await callRoute("delete", "/social/posts/:id", {
    params: { id: deleteTarget.id },
    body: { creator: "tester2" }
});
const missingDeletedPost = await callRoute("get", "/social/posts/:id", {
    params: { id: deleteTarget.id },
    query: { creator: "dev" }
});

record("DELETE /social/posts/:id retira la publicación del feed y de la lectura",
    deletedPost.status === 200
    && deletedPost.payload.deleted === true
    && missingDeletedPost.status === 404);

const invalidReaction = await callRoute("post", "/social/posts/:id/reactions", {
    params: { id: publicPost.id },
    body: { creator: "tester", kind: "hate" }
});
const like = await callRoute("post", "/social/posts/:id/reactions", {
    params: { id: publicPost.id },
    body: { creator: "tester", kind: "like" }
});
const duplicateLike = await callRoute("post", "/social/posts/:id/reactions", {
    params: { id: publicPost.id },
    body: { creator: "tester", kind: "like" }
});
const unlike = await callRoute("delete", "/social/posts/:id/reactions", {
    params: { id: publicPost.id },
    body: { creator: "tester", kind: "like" }
});

record("Las reacciones son únicas por usuario y publicación",
    invalidReaction.status === 400 && invalidReaction.payload.error === "invalid_reaction"
    && like.status === 200 && like.payload.reactionCounts.like === 1
    && like.payload.viewerReaction === "like"
    && duplicateLike.payload.reactionCounts.like === 1
    && unlike.payload.reactionCounts.like === 0
    && unlike.payload.viewerReaction === null);

const comment = await callRoute("post", "/social/posts/:id/comments", {
    params: { id: publicPost.id },
    body: { creator: "tester", body: "Buen avance https://example.com <script>alert(1)</script>" }
});
const invalidParent = await callRoute("post", "/social/posts/:id/comments", {
    params: { id: publicPost.id },
    body: { creator: "tester2", body: "Respuesta huérfana", parentId: "no-existe" }
});
const reply = await callRoute("post", "/social/posts/:id/comments", {
    params: { id: publicPost.id },
    body: { creator: "tester2", body: "Gracias", parentId: comment.payload.comment.id }
});
const listedComments = await callRoute("get", "/social/posts/:id/comments", {
    params: { id: publicPost.id },
    query: { creator: "tester" }
});

record("Los comentarios sanitizan HTML, enlazan URLs y conservan respuestas",
    comment.status === 201
    && comment.payload.comment.html.includes('<a href="https://example.com"')
    && !comment.payload.comment.html.includes("<script")
    && invalidParent.status === 400 && invalidParent.payload.error === "invalid_parent"
    && reply.status === 201 && reply.payload.comment.parentId === comment.payload.comment.id
    && listedComments.status === 200 && listedComments.payload.total === 2);

const forbiddenCommentEdit = await callRoute("patch", "/social/comments/:id", {
    params: { id: comment.payload.comment.id },
    body: { creator: "tester2", body: "Ajeno" }
});
const editedComment = await callRoute("patch", "/social/comments/:id", {
    params: { id: comment.payload.comment.id },
    body: { creator: "tester", body: "Avance corregido" }
});
const forbiddenCommentDelete = await callRoute("delete", "/social/comments/:id", {
    params: { id: comment.payload.comment.id },
    body: { creator: "tester2" }
});
const removedComment = await callRoute("delete", "/social/comments/:id", {
    params: { id: comment.payload.comment.id },
    body: { creator: "tester" }
});
const afterRemove = await callRoute("get", "/social/posts/:id/comments", {
    params: { id: publicPost.id },
    query: { creator: "tester" }
});

record("La edición y el borrado de comentarios validan autoría",
    forbiddenCommentEdit.status === 403 && forbiddenCommentEdit.payload.error === "forbidden"
    && editedComment.status === 200
    && editedComment.payload.comment.body === "Avance corregido"
    && editedComment.payload.comment.editedAt !== null
    && forbiddenCommentDelete.status === 403
    && removedComment.status === 200
    && removedComment.payload.deleted === true
    && afterRemove.payload.total === 1);

const report = await callRoute("post", "/social/reports", {
    body: { creator: "tester2", targetType: "post", targetId: publicPost.id, reason: "Contenido duplicado" }
});
const duplicateReport = await callRoute("post", "/social/reports", {
    body: { creator: "tester2", targetType: "post", targetId: publicPost.id, reason: "Otro motivo" }
});
const invalidReport = await callRoute("post", "/social/reports", {
    body: { creator: "tester2", targetType: "otro", targetId: publicPost.id, reason: "x" }
});
const missingReportTarget = await callRoute("post", "/social/reports", {
    body: { creator: "tester2", targetType: "post", targetId: "no-existe", reason: "x" }
});

record("Los reportes son únicos y exigen un objetivo visible",
    report.status === 201 && report.payload.report.status === "open"
    && duplicateReport.status === 409 && duplicateReport.payload.error === "already_reported"
    && invalidReport.status === 400 && invalidReport.payload.error === "invalid_report"
    && missingReportTarget.status === 404 && missingReportTarget.payload.error === "post_not_found");

const selfBlock = await callRoute("post", "/social/users/:userId/block", {
    params: { userId: "4" },
    body: { creator: "tester2" }
});
const blocked = await callRoute("post", "/social/users/:userId/block", {
    params: { userId: "1" },
    body: { creator: "tester2" }
});
const blockedRead = await callRoute("get", "/social/posts/:id", {
    params: { id: publicPost.id },
    query: { creator: "tester2" }
});
const unblocked = await callRoute("delete", "/social/users/:userId/block", {
    params: { userId: "1" },
    body: { creator: "tester2" }
});
const restoredRead = await callRoute("get", "/social/posts/:id", {
    params: { id: publicPost.id },
    query: { creator: "tester2" }
});

record("Los bloqueos son bilaterales y pueden revertirse",
    selfBlock.status === 400 && selfBlock.payload.error === "cannot_block_self"
    && blocked.status === 200 && blocked.payload.blocked === true
    && blockedRead.status === 404
    && unblocked.status === 200 && unblocked.payload.blocked === false
    && restoredRead.status === 200);

const hide = await callRoute("post", "/social/posts/:id/moderate", {
    params: { id: moderationPost.id },
    body: { creator: "dev", action: "hide" }
});
const hiddenForVisitor = await callRoute("get", "/social/posts/:id", {
    params: { id: moderationPost.id },
    query: { creator: "tester" }
});
const hiddenForManager = await callRoute("get", "/social/posts/:id", {
    params: { id: moderationPost.id },
    query: { creator: "dev" }
});
const unhide = await callRoute("post", "/social/posts/:id/moderate", {
    params: { id: moderationPost.id },
    body: { creator: "dev", action: "unhide" }
});
const restoredForVisitor = await callRoute("get", "/social/posts/:id", {
    params: { id: moderationPost.id },
    query: { creator: "tester" }
});

record("La moderación oculta y restaura sin borrar la publicación",
    hide.status === 200 && hide.payload.post.hidden === true
    && hiddenForVisitor.status === 404
    && hiddenForManager.status === 200 && hiddenForManager.payload.post.hidden === true
    && unhide.status === 200 && unhide.payload.post.hidden === false
    && restoredForVisitor.status === 200);

const page1 = await callRoute("get", "/social/posts", {
    query: { creator: "dev", page: "1", pageSize: "2" }
});
const page2 = await callRoute("get", "/social/posts", {
    query: { creator: "dev", page: "2", pageSize: "2" }
});
const mine = await callRoute("get", "/social/posts", {
    query: { creator: "dev", scope: "mine", pageSize: "20" }
});
const following = await callRoute("get", "/social/posts", {
    query: { creator: "tester", scope: "following", pageSize: "20" }
});
const tagFeed = await callRoute("get", "/social/posts", {
    query: { creator: "dev", tag: "Editado", pageSize: "20" }
});
const searchFeed = await callRoute("get", "/social/posts", {
    query: { creator: "dev", q: "moderar", pageSize: "20" }
});
const userPosts = await callRoute("get", "/social/users/:userId/posts", {
    params: { userId: "4" },
    query: { creator: "dev", pageSize: "20" }
});

record("El feed pagina, filtra por alcance, tag, búsqueda y usuario",
    page1.status === 200 && page1.payload.page === 1
    && page1.payload.pageSize === 2 && page1.payload.items.length === 2
    && page2.status === 200 && page2.payload.page === 2
    && page2.payload.items.length === 2
    && page2.payload.total === page1.payload.total
    && page1.payload.total >= 5
    && mine.payload.items.every((item) => item.author.username === "dev")
    && following.payload.items.length >= 2
    && following.payload.items.every((item) => item.author.username === "dev")
    && tagFeed.payload.items.length === 1
    && tagFeed.payload.items[0].id === publicPost.id
    && searchFeed.payload.items.length === 1
    && searchFeed.payload.items[0].id === moderationPost.id
    && userPosts.status === 200 && userPosts.payload.scope === "user"
    && userPosts.payload.total === 1
    && userPosts.payload.items[0].author.username === "tester2");

const forYouFeed = await callRoute("get", "/social/posts", {
    query: { creator: "tester", sort: "for-you", pageSize: "20" }
});
const friendsFeed = await callRoute("get", "/social/posts", {
    query: { creator: "tester", scope: "following", sort: "for-you", pageSize: "20" }
});
const discussedFeed = await callRoute("get", "/social/posts", {
    query: { creator: "dev", sort: "discussed", pageSize: "20" }
});

record("El feed personalizado puntúa seguidos, conversación y motivos visibles",
    forYouFeed.status === 200 && forYouFeed.payload.sort === "for-you"
    && forYouFeed.payload.items.length > 0
    && forYouFeed.payload.items[0].author.username === "dev"
    && forYouFeed.payload.items[0].rank.reasons.includes("Autor que seguís")
    && forYouFeed.payload.items.every((item) =>
        typeof item.rank?.score === "number" && Array.isArray(item.rank?.reasons)
        && item.rank.reasons.length > 0)
    && friendsFeed.status === 200 && friendsFeed.payload.scope === "following"
    && friendsFeed.payload.items.length >= 2
    && friendsFeed.payload.items.every((item) => item.author.username === "dev")
    && discussedFeed.status === 200 && discussedFeed.payload.sort === "discussed"
    && discussedFeed.payload.items[0].id === publicPost.id
    && discussedFeed.payload.items[0].rank.reasons.includes("Conversación activa"));

const testerNotifications = await callRoute("get", "/social/notifications", {
    query: { creator: "tester", pageSize: "20" }
});
const firstNotification = testerNotifications.payload.items?.[0];
const markedNotification = await callRoute("post", "/social/notifications/read", {
    body: { creator: "tester", ids: [firstNotification?.id] }
});
const notificationsAfterRead = await callRoute("get", "/social/notifications", {
    query: { creator: "tester", pageSize: "20" }
});

record("Las notificaciones se listan y se marcan como leídas sin exponer secretos",
    testerNotifications.status === 200
    && testerNotifications.payload.unread >= 1
    && testerNotifications.payload.items.some((item) =>
        item.type === "post" && item.actor?.username === "dev")
    && testerNotifications.payload.items.every((item) =>
        item.message && !JSON.stringify(item).includes("password"))
    && markedNotification.status === 200
    && markedNotification.payload.updated >= 1
    && notificationsAfterRead.payload.unread
        === testerNotifications.payload.unread - markedNotification.payload.updated
    && notificationsAfterRead.payload.items.find((item) => item.id === firstNotification?.id)?.read === true);

const devBadges = await callRoute("get", "/social/users/:userId/badges", {
    params: { userId: "1" },
    query: { creator: "dev" }
});
const publicBadges = await callRoute("get", "/social/users/:userId/badges", {
    params: { userId: "1" },
    query: {}
});

record("Las insignias publican catálogo, progreso para el dueño y estado público",
    devBadges.status === 200
    && devBadges.payload.items.some((item) => item.key === "first_post")
    && devBadges.payload.catalog.some((item) => item.key === "five_posts" && item.progress === 4)
    && devBadges.payload.items.every((item) => typeof item.progress === "number")
    && publicBadges.status === 200
    && publicBadges.payload.catalog.every((item) => item.progress === null));

const devActivity = await callRoute("get", "/social/users/:userId/activity", {
    params: { userId: "1" },
    query: { creator: "tester", pageSize: "20" }
});

record("La actividad social registra publicaciones, ediciones y moderación",
    devActivity.status === 200
    && devActivity.payload.total >= 6
    && devActivity.payload.items.some((item) =>
        item.type === "post" && item.label === "Publicaste una novedad")
    && devActivity.payload.items.every((item) => !JSON.stringify(item).includes("password")));

const followTester2 = await callRoute("post", "/users/:userId/follow", {
    params: { userId: "4" },
    body: { creator: "tester" }
});
const sharedFollowers = await callRoute("get", "/social/users/:userId/common-followers", {
    params: { userId: "1" },
    query: { creator: "tester2" }
});
const anonymousShared = await callRoute("get", "/social/users/:userId/common-followers", {
    params: { userId: "1" },
    query: {}
});
const followNotification = await callRoute("get", "/social/notifications", {
    query: { creator: "tester2", pageSize: "20" }
});
const recommendations = await callRoute("get", "/social/recommendations", {
    query: { creator: "dev", pageSize: "20" }
});

record("El follow alimenta notificaciones, seguidores en común y recomendaciones",
    followTester2.status === 200 && followTester2.payload.following === true
    && followNotification.payload.items.some((item) =>
        item.type === "follow" && item.actor?.username === "tester")
    && sharedFollowers.status === 200
    && sharedFollowers.payload.total === 1
    && sharedFollowers.payload.items[0].username === "tester"
    && anonymousShared.payload.total === 0
    && recommendations.status === 200
    && recommendations.payload.items.some((item) =>
        item.username === "tester2" && item.mutualFollowers >= 1)
    && recommendations.payload.items.every((item) => !JSON.stringify(item).includes("password")));

const featured = await callRoute("get", "/social/featured", {
    query: { creator: "tester", pageSize: "20" }
});
const permalink = await callRoute("get", "/social/posts/:id/permalink", {
    params: { id: publicPost.id },
    query: { creator: "tester" }
});
const hiddenPermalink = await callRoute("get", "/social/posts/:id/permalink", {
    params: { id: privatePost.id },
    query: { creator: "tester" }
});

record("Los destacados y permalinks respetan la visibilidad backend",
    featured.status === 200
    && featured.payload.items.some((item) => item.id === publicPost.id)
    && featured.payload.items.every((item) =>
        item.visibility === "public" && !item.hidden && !item.deleted)
    && permalink.status === 200
    && permalink.payload.permalink === `/pcn/post/${publicPost.id}`
    && hiddenPermalink.status === 404);

const persisted = existsSync(socialStorePath)
    ? JSON.parse(readFileSync(socialStorePath, "utf8"))
    : null;

record("El store JSON persiste el snapshot social tras las mutaciones",
    persisted !== null
    && Array.isArray(persisted.posts)
    && persisted.posts.some((post) => post.id === publicPost.id)
    && Array.isArray(persisted.postComments)
    && persisted.postComments.some((comment) => comment.postId === publicPost.id)
    && Array.isArray(persisted.reactions)
    && Array.isArray(persisted.reports) && persisted.reports.length >= 1
    && Array.isArray(persisted.blocks)
    && Array.isArray(persisted.rateEvents)
    && Array.isArray(persisted.notifications)
    && persisted.notifications.some((entry) => entry.type === "follow")
    && Array.isArray(persisted.badges)
    && persisted.badges.some((badge) => badge.userId === 1 && badge.key === "first_post")
    && Array.isArray(persisted.activity)
    && persisted.activity.some((entry) => entry.type === "post_edit"));

if (failed) {
    process.exitCode = 1;
}
