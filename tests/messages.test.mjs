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
        "deleteRealmMessage"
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

record("la vista es un canal Prisma Newswire con editor solo para administración", () => {
    assert.ok(component.includes("Prisma Newswire"));
    assert.ok(component.includes("hasAdminPrivileges"));
    assert.ok(component.includes("isAdmin ? ("));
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

if (failures > 0) {
    console.error(`\n${failures} messages checks failed`);
    process.exit(1);
}
console.log("\nmessages ok");
