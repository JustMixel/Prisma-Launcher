// Provisión guiada de un reino nuevo (§231): valida el slug y el
// perfil y delega en server/db/mysql/seedFromMock.mjs (idempotente).
// Uso:
//   $env:MYSQL_PASSWORD="..."; node scripts/provision-realm.mjs --slug=mi-reino --name="Mi Reino" [--profile=prod]
// El fundador nace INACTIVO (sin contraseña) salvo que definas
// PRISMA_FOUNDER_PASSWORD (>=8): el reino principal lo arranca así desde el
// host con scripts/set-founder-password.mjs, y los demás reinos lo activan
// al entrar con la aserción firmada del reino principal
// (server/utils/globalFounder.js, §235). Usa --founder=dev para que
// coincida con el sujeto confiado que el emisor acuña
// (PRISMA_GLOBAL_FOUNDER_SUBJECT=dev).
import { spawn } from "node:child_process";

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"];
}));
const slug = (args.slug || "").trim().toLowerCase();
const profile = (args.profile || "prod").trim().toLowerCase();
const name = (args.name || slug).trim();
const founder = (args.founder || process.env.PRISMA_FOUNDER_USERNAME || "dev").trim();

function fail(message) {
    console.error(message);
    process.exit(1);
}

if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) {
    fail("Slug inválido: usa minúsculas, dígitos y guiones (2-49 caracteres), p. ej. --slug=mi-reino");
}
if (profile !== "dev" && profile !== "prod") {
    fail('Perfil inválido: --profile=dev|prod (prod por defecto).');
}
if (!process.env.MYSQL_PASSWORD) {
    fail("Falta MYSQL_PASSWORD en el entorno (la misma del server).");
}
if (profile === "prod") {
    if (!process.env.PRISMA_FOUNDER_PASSWORD) {
        console.log("[provision-realm] sin PRISMA_FOUNDER_PASSWORD: el fundador nace inactivo; se activa al entrar con la aserción del reino principal o con scripts/set-founder-password.mjs.");
    }
    if (founder !== "dev") {
        console.log(`[provision-realm] aviso: el fundador local será "${founder}", pero el sujeto confiado del fundador GLOBAL firmado es "dev": si este reino va a ser el emisor oficial, la aserción no se acuñará para "${founder}" (define PRISMA_GLOBAL_FOUNDER_SUBJECT en el emisor).`);
    }
}

const env = {
    ...process.env,
    PRISMA_SERVER_SLUG: slug,
    PRISMA_SERVER_NAME: name,
    PRISMA_SEED_PROFILE: profile,
    PRISMA_FOUNDER_USERNAME: founder
};
console.log(`[provision-realm] sembrando tenant ${slug} (perfil ${profile}, fundador ${founder})...`);
const child = spawn(process.execPath, ["server/db/mysql/seedFromMock.mjs"], { env, stdio: "inherit" });
child.on("close", (code) => process.exit(code ?? 1));
