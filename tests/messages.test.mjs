// Contratos de Prisma Newswire: migraciones, router, permisos, montaje,
// cliente, vista y botón de acceso dentro del recuadro de perfil.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import createMysqlMessagesRouter from "../server/Routes/mysqlMessagesRoutes.js";

const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const read = (relative) => readFileSync(path.join(root, relative), "utf8");

let failures = 0;
function record(name, fn) {
    try {
        fn();
        console.log(`  ✅ ${name}`);
    } catch (error) {
        failures += 1;
        console.log(`  ❌ ${name}: ${error.message}`);
    }
}

const migration = read("server/db/mysql/migrations/028_realm_messages.sql");
const newswireMigration = read("server/db/mysql/migrations/029_newswire.sql");
const router = read("server/Routes/mysqlMessagesRoutes.js");
const index = read("server/index.js");
const api = read("src/utils/messagesApi.js");
const component = read("src/components/Messages.jsx");
const css = read("src/components/Messages.module.css");
const app = read("src/App.jsx");
const appCss = read("src/App.css");
const tabs = read("src/utils/settings.js");

record("la migración base aísla mensajes y lecturas por reino", () => {
    assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS realm_messages"));
    assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS realm_message_reads"));
    assert.ok(migration.includes("server_id"));
    assert.ok(migration.includes("UNIQUE KEY uq_realm_messages_public"));
    assert.ok(migration.includes("REFERENCES servers(id)"));
    assert.ok(migration.includes("REFERENCES users(id)"));
});

record("la migración del Newswire agrega links, encuestas y reacciones", () => {
    assert.ok(newswireMigration.includes("ALTER TABLE realm_messages"));
    assert.ok(newswireMigration.includes("link_url"));
    assert.ok(newswireMigration.includes("poll_json"));
    assert.ok(newswireMigration.includes("realm_message_reactions"));
    assert.ok(newswireMigration.includes("realm_message_poll_votes"));
    assert.ok(/ENUM\('message','announcement','news','link','poll'\)/.test(newswireMigration));
});

record("el router exige sesión y admin para publicar", () => {
    assert.equal(typeof createMysqlMessagesRouter, "function");
    assert.ok(router.includes("requireSession"));
    assert.ok(router.includes("requireAdmin"));
    assert.ok(router.includes("isPrivilegedRole"));
    assert.ok(router.includes("rateLimit("));
});

record("el router expone canal, publicación, reacciones, votos y borrado", () => {
    assert.ok(router.includes("router.get('/messages'"));
    assert.ok(router.includes("router.post('/messages'"));
    assert.ok(router.includes("router.post('/messages/:publicId/read'"));
    assert.ok(router.includes("router.post('/messages/:publicId/reactions'"));
    assert.ok(router.includes("router.post('/messages/:publicId/poll-vote'"));
    assert.ok(router.includes("router.delete('/messages/:publicId'"));
    // Una sola vía: no hay ruta de respuesta ni hilo.
    assert.ok(!/messages\/:publicId\/(reply|comments?|respond)/.test(router));
});

record("la visibilidad cubre todos, rol y usuario y descarta vencidos", () => {
    assert.ok(router.includes("m.audience = 'all'"));
    assert.ok(router.includes("m.audience = 'role'"));
    assert.ok(router.includes("m.audience = 'user'"));
    assert.ok(router.includes("m.expires_at IS NULL OR m.expires_at > UTC_TIMESTAMP(3)"));
    assert.ok(router.includes("m.deleted_at IS NULL"));
});

record("la publicación valida texto, link y encuesta", () => {
    assert.ok(router.includes("invalid_body"));
    assert.ok(router.includes("invalid_link"));
    assert.ok(router.includes("invalid_poll"));
    assert.ok(router.includes("safeLink("));
    assert.ok(router.includes("normalizePoll("));
    assert.ok(router.includes("POLL_MAX_OPTIONS"));
    assert.ok(router.includes("invalid_emoji"));
    assert.ok(router.includes("invalid_option"));
});

record("reacciones y votos agregan conteos por usuario", () => {
    assert.ok(router.includes("realm_message_reactions"));
    assert.ok(router.includes("realm_message_poll_votes"));
    assert.ok(router.includes("MAX(user_id = ?) AS mine"));
    assert.ok(router.includes("ON DUPLICATE KEY UPDATE option_index"));
});

record("el router está montado en el server", () => {
    assert.ok(index.includes('import createMysqlMessagesRouter from "./Routes/mysqlMessagesRoutes.js"'));
    assert.ok(index.includes("createMysqlMessagesRouter(getTenant)"));
});

record("el cliente envuelve todas las operaciones", () => {
    for (const name of [
        "fetchMessages",
        "fetchSentMessages",
        "sendRealmMessage",
        "markRealmMessageRead",
        "toggleReaction",
        "votePoll",
        "deleteRealmMessage",
        "editRealmMessage"
    ]) {
        assert.ok(api.includes(`export function ${name}`), `falta ${name}`);
    }
});

record("el botón del Newswire vive dentro del recuadro de perfil con icono de periódico", () => {
    assert.ok(app.includes('import Messages from "./components/Messages.jsx"'));
    assert.ok(app.includes('className="newswire-btn"'));
    assert.ok(app.includes('aria-label="Prisma Newswire"'));
    assert.ok(app.includes('setActiveTab("messages")'));
    const userBox = app.slice(app.indexOf('className="user-box"'), app.indexOf('<nav className="nav">'));
    assert.ok(userBox.includes('className="newswire-btn"'), "el botón debe estar dentro de .user-box");
    assert.ok(userBox.includes("<svg"), "el botón lleva icono SVG de periódico");
    assert.ok(app.includes('{activeTab === "messages" && <Messages session={session} />}'));
    assert.ok(appCss.includes(".newswire-btn"));
    assert.ok(/\.newswire-btn\s*\{[^}]*width:\s*32px/s.test(appCss), "el botón mide 32px");
    assert.ok(appCss.includes(".newswire-dot"));
    assert.ok(tabs.includes('"messages"'));
});

record("la vista es un canal Prisma Newswire con editor según permisos del reino", () => {
    assert.ok(component.includes("Prisma Newswire"));
    assert.ok(component.includes("hasAdminPrivileges"));
    assert.ok(component.includes("canPost ? ("));
    assert.ok(component.includes("Sólo la administración del reino puede publicar"));
    assert.ok(component.includes("toggleReaction"));
    assert.ok(component.includes("votePoll"));
    assert.ok(component.includes("pollBuilder"));
    assert.ok(component.includes("QUICK_REACTIONS"));
    assert.ok(!component.includes("Nuevo mensaje"), "sin botón de nuevo mensaje");
    assert.ok(!component.includes("Enviados"), "sin pestaña de enviados en el canal");
});

record("el título va centrado arriba y el CSS usa tokens sin violeta", () => {
    assert.ok(/\.channelHead\s*\{[^}]*text-align:\s*center/s.test(css));
    assert.ok(css.includes("var(--accent"));
    assert.ok(css.includes("var(--c-caja-texto-1"));
    assert.ok(css.includes("var(--c-boton-7"));
    assert.ok(!/violet|#7c3aed|#8b5cf6/i.test(css));
});

record("el dueño del reino administra el Newswire con permisos por rol", () => {
    const migration030 = read("server/db/mysql/migrations/030_newswire_settings.sql");
    assert.ok(migration030.includes("CREATE TABLE IF NOT EXISTS newswire_settings"));
    assert.ok(migration030.includes("post_roles JSON NOT NULL"));
    assert.ok(migration030.includes("react_roles JSON NOT NULL"));
    assert.ok(migration030.includes("enabled"));
    assert.ok(migration030.includes("REFERENCES servers(id)"));
    // El dueño se reconoce por la cuenta fundadora protegida de la instancia.
    const sessionAuth = read("server/utils/sessionAuth.js");
    assert.ok(sessionAuth.includes("export function isRealmOwner(user)"));
    assert.ok(sessionAuth.includes("is_protected_founder"));
    assert.ok(read("server/services/authService.js").includes("u.is_protected_founder"));
    // Rutas: lectura de permisos para cualquiera, escritura sólo del dueño.
    assert.ok(router.includes("router.get('/messages/settings'"));
    assert.ok(router.includes("router.put('/messages/settings'"));
    assert.ok(router.includes("if (!isRealmOwner(user)) return res.status(403).json({ error: 'forbidden' })"));
    assert.ok(router.includes("newswire_settings"));
    assert.ok(router.includes("canPost("));
    assert.ok(router.includes("canReact("));
    // Cliente y panel.
    assert.ok(api.includes("export function fetchNewswireSettings"));
    assert.ok(api.includes("export function saveNewswireSettings"));
    assert.ok(component.includes("Configuración del Newswire"));
    assert.ok(component.includes("Pueden publicar"));
    assert.ok(component.includes("Pueden reaccionar y votar"));
    assert.ok(component.includes("isOwner && ("));
});

record("el Newswire muestra el avatar real, edita, borra con permisos de autor y enlaza mensajes", () => {
    const editingMigration = read("server/db/mysql/migrations/031_newswire_editing.sql");
    assert.ok(editingMigration.includes("image_url"));
    assert.ok(editingMigration.includes("edited_at"));
    assert.ok(router.includes("u.avatar_url AS author_avatar"));
    assert.ok(router.includes("authorAvatar: row.author_avatar"));
    assert.ok(router.includes("router.patch('/messages/:publicId'"));
    assert.ok(router.includes("const isAuthor = Number(target.author_id) === Number(user.id)"));
    assert.ok(component.includes("function AuthorAvatar"));
    assert.ok(component.includes("uploadImageAsset"));
    assert.ok(component.includes("#newswire-"));
    assert.ok(component.includes("editRealmMessage"));
    assert.ok(component.includes("renderSocialContent"));
    assert.ok(component.includes("function newswireMarkdown"));
    assert.ok(component.includes("EmojiPicker"));
    assert.ok(component.includes("GifPicker"));
    assert.ok(!component.includes("mdToolbar"), "sin barra de botones sobre el textarea");
    assert.ok(api.includes("export function editRealmMessage"));
});

record("el Newswire suma selector de emojis con búsqueda y GIFs con favoritos", () => {
    const emojiCatalog = read("src/utils/emojiCatalog.js");
    const emojiPicker = read("src/components/EmojiPicker.jsx");
    const gifPicker = read("src/components/GifPicker.jsx");
    const gifsApi = read("src/utils/gifsApi.js");
    const gifMigration = read("server/db/mysql/migrations/032_gif_favorites.sql");
    assert.ok(emojiCatalog.includes("EMOJI_GROUPS"));
    assert.ok(emojiCatalog.includes("export function searchEmojis"));
    assert.ok(emojiPicker.includes("Buscar emoji"));
    assert.ok(gifPicker.includes("Buscar GIFs"));
    assert.ok(gifPicker.includes("Favoritos"));
    assert.ok(gifsApi.includes("export function searchGifs"));
    assert.ok(gifsApi.includes("export function addFavoriteGif"));
    assert.ok(gifMigration.includes("CREATE TABLE IF NOT EXISTS gif_favorites"));
    assert.ok(gifMigration.includes("uq_gif_favorites_user_url"));
    assert.ok(router.includes("router.get('/gifs/search'"));
    assert.ok(router.includes("router.get('/gifs/categories'"));
    assert.ok(gifsApi.includes("export function fetchGifCategories"));
    assert.ok(gifPicker.includes("categories"));
    assert.ok(router.includes("GIPHY_API_KEY"));
    assert.ok(router.includes("api.giphy.com"));
    assert.ok(router.includes("router.get('/gifs/favorites'"));
    assert.ok(router.includes("router.post('/gifs/favorites'"));
    assert.ok(router.includes("router.delete('/gifs/favorites'"));
});

record("el Newswire gestiona personas con permisos individuales y el Founder no se configura", () => {
    const membersMigration = read("server/db/mysql/migrations/033_newswire_members.sql");
    const voteMigration = read("server/db/mysql/migrations/034_newswire_member_vote.sql");
    assert.ok(membersMigration.includes("CREATE TABLE IF NOT EXISTS newswire_members"));
    assert.ok(membersMigration.includes("can_post"));
    assert.ok(membersMigration.includes("can_react"));
    assert.ok(voteMigration.includes("can_vote"));
    assert.ok(router.includes("function canVote("));
    assert.ok(router.includes("router.put('/messages/members'"));
    assert.ok(router.includes("router.delete('/messages/members/:userId'"));
    // Ningún agregado puede agregar a otro: ambas rutas exigen al dueño del reino.
    assert.ok(router.includes("if (!isRealmOwner(user)) return res.status(403)"));
    assert.ok(router.includes("if (!isRealmOwner(req.sessionUser)) return res.status(403)"));
    assert.ok(router.includes("loadNewswireMembers"));
    assert.ok(router.includes("function isFounder(user)"));
    assert.ok(!router.includes("['founder', 'administrator']"), "el Founder no se lista como rol configurable");
    assert.ok(component.includes("Personas con acceso"));
    assert.ok(component.includes("Buscar usuario por nombre o @tag"));
    // El buscador no ofrece uno mismo, al Founder, ni a quien ya figura en la lista.
    assert.ok(component.includes("Number(session?.numericId)"));
    assert.ok(component.includes('candidate.role || "").toLowerCase() === "founder"'));
    // La lista muestra a todos con acceso (rol o personal) y el override manda.
    assert.ok(router.includes("const roleSet = new Set([...settings.postRoles, ...settings.reactRoles]);"));
    assert.ok(router.includes("if (override) return override.canPost;"));
    assert.ok(router.includes("if (override) return override.canReact;"));
    assert.ok(router.includes("if (override) return override.canVote;"));
    assert.ok(component.includes("roleGrants"));
    assert.ok(component.includes("Votar"));
    assert.ok(!component.includes("conserva el acceso aunque no marque su rol"));
});

if (failures > 0) {
    console.error(`\n${failures} messages checks failed`);
    process.exit(1);
}
console.log("\nmessages ok");
