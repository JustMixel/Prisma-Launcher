import { readFileSync } from "node:fs";

// §7 de small_notes: privacidad con efecto real en backend, contraseña en la
// edición de perfil (sin duplicar) y estado de cuenta centrado en el creador.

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

const migration = source("../server/db/mysql/migrations/022_privacy_invites.sql");
const privacyUtil = source("../server/utils/profilePrivacy.js");
const authRoutes = source("../server/Routes/mysqlAuthRoutes.js");
const socialRoutes = source("../server/Routes/mysqlSocialRoutes.js");
const projectsRoutes = source("../server/Routes/mysqlProjectsRoutes.js");
const testingRoutes = source("../server/Routes/mysqlTestingRoutes.js");
const accountSettings = source("../src/components/AccountSettings.jsx");
const profileEditor = source("../src/components/ProfileEditor.jsx");
const imageCropper = source("../src/components/ImageCropperDialog.jsx");

record("privacidad de invitaciones con efecto real en el backend",
    migration.includes("allow_group_invites")
    && migration.includes("allow_testing_invites")
    && projectsRoutes.includes("target.allow_group_invites === 0")
    && projectsRoutes.includes("'invites_blocked'")
    && testingRoutes.includes("user.allow_testing_invites === 0")
    && socialRoutes.includes("PROFILE_PRIVACY_COLUMNS"));

record("el perfil devuelve la privacidad real, no null",
    authRoutes.includes("privacy: profilePrivacyOf(user)")
    && privacyUtil.includes("allowGroupInvites")
    && privacyUtil.includes("allowTestingInvites"));

record("la contraseña se cambia en el perfil y la privacidad en la cuenta",
    !accountSettings.includes("updateAccountPassword")
    && accountSettings.includes("updateProfile(targetId, session.username, { privacy })")
    && accountSettings.includes("allowGroupInvites")
    && profileEditor.includes("updateAccountPassword")
    && !profileEditor.includes("renderToggle("));

record("el estado de cuenta muestra creador desde y quitó usuario/id/miembro desde",
    !accountSettings.includes("<dt>Usuario</dt>")
    && !accountSettings.includes("Miembro desde")
    && !accountSettings.includes('t("accountSettings.publicId")')
    && accountSettings.includes("creatorSince")
    && accountSettings.includes('t("accountSettings.creatorSince")'));

record("las imágenes de perfil se recortan en vez de rechazarse por proporción",
    profileEditor.includes("ImageCropperDialog")
    && profileEditor.includes("setCropDialog({ kind, path")
    && !profileEditor.includes("await applyImage(kind, path, dataUrl)")
    && imageCropper.includes("avatar: { width: 512, height: 512, square: true }")
    && imageCropper.includes("banner: { width: 1280, height: 720, square: false }")
    && imageCropper.includes("canvas.toDataURL"));

if (failed) {
    process.exit(1);
}
console.log("account privacy ok");
