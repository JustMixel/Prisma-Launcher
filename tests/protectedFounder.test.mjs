import { readFileSync } from "node:fs";
import { engineFromVersion } from "../server/db/mysql/engine.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const migration = source("../server/db/mysql/migrations/018_protected_founder.sql");
const triggers = source("../server/db/mysql/migrations/019_protected_founder_triggers.sql");
const migrationsRunner = source("../server/db/mysql/runMigrations.js");
const seed = source("../server/db/mysql/seedFromMock.mjs");
const moderation = source("../server/Routes/mysqlModerationRoutes.js");
const social = source("../server/Routes/mysqlSocialRoutes.js");
const authRoutes = source("../server/Routes/mysqlAuthRoutes.js");
const founderUtil = source("../server/utils/globalFounder.js");
const provision = source("../scripts/provision-realm.mjs");
const founderCli = source("../scripts/set-founder-password.mjs");
const clientSession = source("../src/utils/session.js");
const creatorClient = source("../src/components/Creator.jsx");

record("la migración 018 marca la fila fundadora y bloquea UPDATE/DELETE por trigger",
    migration.includes("ADD COLUMN is_protected_founder")
    && triggers.includes("trg_users_protected_update")
    && triggers.includes("trg_users_protected_delete")
    && triggers.includes("SIGNAL SQLSTATE '45000'")
    && triggers.includes("@prisma_allow_protected_founder_change")
    && migration.includes("TRUNCATE TABLE no dispara triggers"));

record("en TiDB se omiten los triggers y la protección queda en la aplicación",
    migrationsRunner.includes("SKIP_ON_TIDB")
    && migrationsRunner.includes("019_protected_founder_triggers")
    && migrationsRunner.includes("engineFromVersion")
    && migrationsRunner.includes("migración omitida en TiDB")
    && triggers.includes("Se omite en TiDB")
    && moderation.includes("founderChangeBlocked(req, target)")
    && social.includes("req.sessionUser.id !== target.id"));

record("la detección de motor distingue TiDB de MySQL",
    engineFromVersion("8.0.36") === "mysql"
    && engineFromVersion("8.4.0") === "mysql"
    && engineFromVersion("TiDB-v8.5.3-TiDB-server-8.5.3") === "tidb"
    && engineFromVersion("") === "mysql");

record("el rol no es único: la protección es de la fila marcada, no del rol Founder",
    migration.includes("username = 'dev' AND role = 'Founder'")
    && seed.includes("is_protected_founder = 1")
    && seed.includes("profile === 'prod' ? FOUNDER_USERNAME : 'dev'")
    && !migration.includes("UNIQUE KEY") && !migration.includes("UNIQUE("));

const blocks = (text) => (text.match(/protected_founder/g) || []).length;

record("las rutas de moderación bloquean estado, sanciones y rol sin aserción firmada",
    blocks(moderation) >= 3
    && moderation.includes("founderChangeBlocked(req, target)")
    && moderation.includes("validFounderAssertionFromRequest(req)")
    && moderation.includes("SET @prisma_allow_protected_founder_change = 1")
    && moderation.includes("getPool().getConnection()"));

record("perfil y contraseña de la protegida sólo responden a su sesión o a la aserción",
    blocks(social) >= 2
    && social.includes("req.sessionUser.id !== target.id")
    && social.includes("validFounderAssertionFromRequest(req)")
    && social.includes("SET @prisma_allow_protected_founder_change = 1"));

record("ningún rol inferior toca a un Founder: guarda por objetivo en moderación y perfil (§238)",
    (moderation.match(/lowerRoleCannotTouchFounder\(viewer, target, req\)/g) || []).length === 2
    && moderation.includes("String(actor?.role || '').toLowerCase() !== 'founder'")
    && (social.match(/founderTargetBlocked\(target, req\.sessionUser, req\)/g) || []).length === 2
    && social.includes("String(target.role || '').toLowerCase() !== 'founder'"));

record("el developer del PCN no gestiona cuentas ajenas: helpers sólo-Founder (§239)",
    !social.includes("role === 'developer' || role === 'founder'")
    && (social.match(/return role === 'founder';/g) || []).length === 2);

record("la ruta de rol resuelve el actor desde la sesión, no desde el body (§237)",
    moderation.includes("const viewer = req.sessionUser || await userByUsername(req.tenant.id, creator)"));

record("la cabecera de aserción se verifica server-side contra la pública del reino",
    founderUtil.includes("x-prisma-founder-assertion")
    && founderUtil.includes("verifyGlobalFounderAssertion(String(header).trim(), options)"));

record("el fundador sin contraseña nace inactivo y el login pide activarlo",
    seed.includes("FOUNDER_ACTIVATION_PENDING")
    && seed.includes("pendingActivation")
    && seed.includes("'inactive'")
    && authRoutes.includes("founder_activation_required")
    && authRoutes.includes("user.is_protected_founder && user.status === 'inactive' && !user.activated_at"));

record("la activación del fundador exige la aserción firmada del reino principal",
    authRoutes.includes("/auth/founder-activate")
    && authRoutes.includes("validFounderAssertionFromRequest(req)")
    && authRoutes.includes("claims.sub || '') !== user.username")
    && authRoutes.includes("founder_assertion_required")
    && authRoutes.includes("SET @prisma_allow_protected_founder_change = 1"));

record("el reino principal arranca con la CLI y sembrar ya no exige contraseña",
    !provision.includes("define PRISMA_FOUNDER_PASSWORD")
    && founderCli.includes("askHidden")
    && founderCli.includes("is_protected_founder = 1")
    && founderCli.includes("SET @prisma_allow_protected_founder_change = 1")
    && founderCli.includes("status = 'active'"));

record("la aserción del fundador sobrevive al logout para activar otros reinos",
    clientSession.includes("prisma-founder-assertion")
    && clientSession.includes("export function getFounderAssertion")
    && creatorClient.includes("founder_activation_required")
    && creatorClient.includes("x-prisma-founder-assertion"));

if (failed) {
    process.exit(1);
}
console.log("protected founder ok");
