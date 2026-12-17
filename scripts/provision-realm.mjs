// Provisión guiada de un reino nuevo (§231): valida el slug y el
// perfil y delega en server/db/mysql/seedFromMock.mjs (idempotente).
// Uso:
//   $env:MYSQL_PASSWORD="..."; $env:PRISMA_FOUNDER_PASSWORD="..."  (perfil prod)
//   node scripts/provision-realm.mjs --slug=mi-reino --name="Mi Reino" [--profile=prod]
// En prod, el Fundador global sigue siendo el username de la lista del
// núcleo (hoy "dev"): usa --founder=dev si quieres ese privilegio.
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
    if (!process.env.PRISMA_FOUNDER_PASSWORD || process.env.PRISMA_FOUNDER_PASSWORD.length < 8) {
        fail("Perfil prod: define PRISMA_FOUNDER_PASSWORD (>=8 caracteres). Nada se sembró.");
    }
    if (founder !== "dev") {
        console.log(`[provision-realm] aviso: el fundador local será "${founder}", pero el fundador GLOBAL hoy es el username "dev" (lista del núcleo): este reino no tendrá privilegio global hasta atar la identidad a un IdP firmado.`);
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
