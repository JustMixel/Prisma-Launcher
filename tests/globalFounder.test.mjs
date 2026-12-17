import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import {
    GLOBAL_FOUNDER_ISSUER,
    mintGlobalFounderAssertion,
    parseAssertionClaims,
    verifyGlobalFounderAssertion
} from "../server/utils/globalFounder.js";
import {
    GLOBAL_FOUNDER_PUBLIC_KEY_X,
    isGlobalFounder,
    parseFounderAssertionClaims,
    verifyGlobalFounderAssertion as verifyClientAssertion
} from "../src/utils/roles.js";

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

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicX = publicKey.export({ format: "jwk" }).x;
const now = Date.now();
const issuer = { privateKey, subject: "dev", issuer: GLOBAL_FOUNDER_ISSUER, now };

const assertion = mintGlobalFounderAssertion({ username: "dev" }, issuer);
const claims = parseAssertionClaims(assertion);

record("el emisor oficial acuña y verifica una aserción del sujeto confiado",
    typeof assertion === "string" && assertion.split(".").length === 3
    && claims?.sub === "dev" && claims?.iss === GLOBAL_FOUNDER_ISSUER
    && verifyGlobalFounderAssertion(assertion, { publicKey, now })?.sub === "dev"
    && verifyGlobalFounderAssertion(assertion, { publicKeyX: publicX, now })?.sub === "dev");

record("sin clave privada o sin sujeto confiado no se acuña nada",
    mintGlobalFounderAssertion({ username: "dev" }, { env: {} }) === null
    && mintGlobalFounderAssertion({ username: "otro" }, issuer) === null
    && mintGlobalFounderAssertion({ username: "dev" }, { ...issuer, subject: "" }) === null);

const parts = assertion.split(".");
const tamperedPayload = Buffer.from(JSON.stringify({ ...claims, sub: "otro" })).toString("base64url");
const tampered = `${parts[0]}.${tamperedPayload}.${parts[2]}`;

record("una aserción alterada, vencida o de otro emisor no verifica",
    verifyGlobalFounderAssertion(tampered, { publicKey, now }) === null
    && verifyGlobalFounderAssertion(assertion, { publicKey, now: now + 8 * 24 * 60 * 60 * 1000 }) === null
    && verifyGlobalFounderAssertion(assertion, { publicKey, now, issuer: "otro-emisor" }) === null
    && verifyGlobalFounderAssertion("no-es-una-asercion", { publicKey, now }) === null);

record("el núcleo embebe la pública del emisor y el cliente verifica la firma",
    GLOBAL_FOUNDER_PUBLIC_KEY_X.length === 43
    && parseFounderAssertionClaims(assertion)?.sub === "dev"
    && parseFounderAssertionClaims("x.y") === null);

const clientOk = await verifyClientAssertion(assertion, publicX);
const clientTampered = await verifyClientAssertion(tampered, publicX);

record("WebCrypto del cliente acepta la firma buena y rechaza la alterada",
    clientOk === true && clientTampered === false);

const futureClaims = Buffer.from(JSON.stringify({
    iss: GLOBAL_FOUNDER_ISSUER, sub: "dev", scope: "global-founder",
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600
})).toString("base64url");
const shapedAssertion = `h.${futureClaims}.s`;

record("isGlobalFounder exige claims vigentes, sujeto y verificación de firma",
    isGlobalFounder({ username: "dev", globalFounderAssertion: shapedAssertion, globalFounderVerified: true }) === true
    && isGlobalFounder({ username: "dev", globalFounderAssertion: shapedAssertion, globalFounderVerified: false }) === false
    && isGlobalFounder({ username: "otro", globalFounderAssertion: shapedAssertion, globalFounderVerified: true }) === false
    && isGlobalFounder({ username: "dev", globalFounder: true, role: "Founder" }) === false
    && isGlobalFounder(null) === false);

const authRoutes = source("../server/Routes/mysqlAuthRoutes.js");
const authService = source("../server/services/authService.js");
const creator = source("../src/components/Creator.jsx");
const session = source("../src/utils/session.js");

record("login y /auth/me sólo adjuntan la aserción del emisor; el cliente la verifica al entrar",
    authRoutes.includes("mintGlobalFounderAssertion(user)")
    && authRoutes.includes("mintGlobalFounderAssertion(session)")
    && authService.includes("isTrustedFounderSubject(row.username)")
    && !authService.includes("row.username === 'dev'")
    && creator.includes("verifyGlobalFounderAssertion(data.globalFounderAssertion)")
    && session.includes("globalFounderAssertion")
    && session.includes("globalFounderVerified"));

if (failed) {
    process.exit(1);
}
console.log("global founder ok");
