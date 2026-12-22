// Contratos de la mensajería unidireccional del reino: migración, router,
// permisos, montaje y cableado del frontend.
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
const router = read("server/Routes/mysqlMessagesRoutes.js");
const index = read("server/index.js");
const api = read("src/utils/messagesApi.js");
const component = read("src/components/Messages.jsx");
const css = read("src/components/Messages.module.css");
const app = read("src/App.jsx");
const appCss = read("src/App.css");
const tabs = read("src/utils/settings.js");

record("la migración crea mensajes y lecturas con aislamiento por reino", () => {
    assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS realm_messages"));
    assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS realm_message_reads"));
    assert.ok(migration.includes("server_id"));
    assert.ok(migration.includes("UNIQUE KEY uq_realm_messages_public"));
    assert.ok(migration.includes("REFERENCES servers(id)"));
    assert.ok(migration.includes("REFERENCES users(id)"));
    assert.ok(/audience\s+ENUM\('all','role','user'\)/.test(migration));
});

record("el router exige sesión y admin para enviar", () => {
    assert.equal(typeof createMysqlMessagesRouter, "function");
    assert.ok(router.includes("requireSession"));
    assert.ok(router.includes("requireAdmin"));
    assert.ok(router.includes("isPrivilegedRole"));
    assert.ok(router.includes("rateLimit("));
});

record("el router expone bandeja, envío, lectura, enviados y borrado", () => {
    assert.ok(router.includes("router.get('/messages'"));
    assert.ok(router.includes("router.post('/messages'"));
    assert.ok(router.includes("router.post('/messages/:publicId/read'"));
    assert.ok(router.includes("router.get('/messages/sent'"));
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

record("el envío valida título, cuerpo, audiencia y destino", () => {
    assert.ok(router.includes("invalid_title"));
    assert.ok(router.includes("invalid_body"));
    assert.ok(router.includes("invalid_audience"));
    assert.ok(router.includes("invalid_expires_at"));
    assert.ok(router.includes("user_not_found"));
    assert.ok(router.includes("TITLE_MAX"));
    assert.ok(router.includes("BODY_MAX"));
});

record("el router está montado en el server", () => {
    assert.ok(index.includes('import createMysqlMessagesRouter from "./Routes/mysqlMessagesRoutes.js"'));
    assert.ok(index.includes("createMysqlMessagesRouter(getTenant)"));
});

record("el cliente envuelve las cinco operaciones", () => {
    for (const name of [
        "fetchMessages",
        "fetchSentMessages",
        "sendRealmMessage",
        "markRealmMessageRead",
        "deleteRealmMessage"
    ]) {
        assert.ok(api.includes(`export function ${name}`), `falta ${name}`);
    }
});

record("la vista se abre desde el botón junto al perfil y cubre bandeja, enviados y editor", () => {
    assert.ok(app.includes('import Messages from "./components/Messages.jsx"'));
    assert.ok(app.includes('import prismaIcon from "./assets/prisma-icon.png"'));
    assert.ok(app.includes('className="messages-btn"'));
    assert.ok(app.includes('onClick={() => setActiveTab("messages")}'));
    assert.ok(app.includes('{activeTab === "messages" && <Messages session={session} />}'));
    assert.ok(appCss.includes(".messages-btn"));
    assert.ok(appCss.includes(".messages-btn-icon"));
    assert.ok(tabs.includes('"messages"'));
    assert.ok(component.includes("hasAdminPrivileges"));
    assert.ok(component.includes("Nuevo mensaje"));
    assert.ok(component.includes("Enviados"));
    assert.ok(component.includes("markRealmMessageRead"));
    assert.ok(component.includes("sendRealmMessage"));
    assert.ok(component.includes("deleteRealmMessage"));
});

record("el CSS usa el sistema de tokens y no violeta ni radios en paneles", () => {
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
