import { readFileSync } from "node:fs";

// §2 de small_notes: registro por Display Name + Public ID, login por correo
// o @tag, cambio de Public ID una vez por mes y verificación de correo.

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) {
            console.log(`   ${detail}`);
        }
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const authRoutes = source("../server/Routes/mysqlAuthRoutes.js");
const migration = source("../server/db/mysql/migrations/023_public_id_changes.sql");
const creator = source("../src/components/Creator.jsx");
const profileEditor = source("../src/components/ProfileEditor.jsx");
const creatorApi = source("../src/utils/creatorApi.js");

record("el login acepta correo o @tag, no sólo el username interno",
    authRoutes.includes("identifier")
    && authRoutes.includes("(email = ? OR username = ? OR public_id = ?)")
    && creator.includes("identifier: accountUser.trim()"));

record("el registro pide Public ID y privacidad inicial, sin username tradicional",
    authRoutes.includes("PUBLIC_ID_PATTERN")
    && authRoutes.includes("invalid_public_id")
    && authRoutes.includes("privacyColumns")
    && authRoutes.includes("PROFILE_PRIVACY_COLUMNS")
    && creator.includes("publicId: regPublicId.trim().replace(/^@/, \"\")")
    && creator.includes("privacy: regPrivacy")
    && creator.includes("suggestPublicIds"));

record("el Public ID es único y se cambia una vez por mes (backend)",
    migration.includes("public_id_changed_at")
    && authRoutes.includes("public_id_change_too_soon")
    && authRoutes.includes("PUBLIC_ID_CHANGE_MS")
    && authRoutes.includes("ER_DUP_ENTRY")
    && authRoutes.includes("public_id = ?, public_id_changed_at = UTC_TIMESTAMP(3)")
    && profileEditor.includes("updatePublicId")
    && profileEditor.includes("profile.publicIdNextChange")
    && creatorApi.includes("export function updatePublicId"));

record("la bienvenida sin cuenta PCN ofrece registrarse o iniciar sesión",
    creator.includes('useState("welcome")')
    && creator.includes('t("account.welcomeTitle")')
    && creator.includes('t("account.welcomeRegister")')
    && creator.includes('t("account.welcomeSignIn")'));

record("la verificación de correo sigue siendo sólo del backend",
    authRoutes.includes("token_hash")
    && authRoutes.includes("used_at IS NULL")
    && authRoutes.includes("expires_at")
    && !creator.includes("email_verified_at"));

if (failed) {
    process.exit(1);
}
console.log("accounts identity ok");
