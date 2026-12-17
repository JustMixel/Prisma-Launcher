import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { agentPath } from "./agent-root.mjs";

// Los módulos leen el entorno en cada llamada. Se aísla el archivo de secretos
// para que la suite nunca dependa de la máquina del operador.
const require = createRequire(import.meta.url);
const secretsDir = fs.mkdtempSync(path.join(os.tmpdir(), "mail-secrets-"));
process.env.MAIL_SECRETS_PATH = path.join(secretsDir, "missing.json");
delete process.env.GMAIL_USER;
delete process.env.GMAIL_APP_PASSWORD;
delete process.env.PROVISION_GMAIL_PLUS_BASE;

const api = require(agentPath("provision/api-signup.cjs"));
const gmail = require(agentPath("provision/gmail-mailbox.cjs"));
const signupMode = require(agentPath("provision/signup-mode.cjs"));

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

await test("signupFailureKind clasifica el contrato del tenant", () => {
  assert.equal(api.signupFailureKind({ ok: true, status: 200 }), "created");
  assert.equal(api.signupFailureKind({ ok: false, status: 400, code: "user_exists" }), "exists");
  assert.equal(api.signupFailureKind({ ok: false, status: 403, code: "signup_disabled" }), "disabled");
  assert.equal(api.signupFailureKind({ ok: false, status: 429, code: "too_many_requests" }), "rate_limited");
  assert.equal(api.signupFailureKind({ ok: false, status: 404, code: "connection not found" }), "connection");
  assert.equal(api.signupFailureKind({ ok: false, status: 0, code: "timeout" }), "timeout");
  assert.equal(api.signupFailureKind({ ok: false, status: 0, code: "network" }), "network");
  assert.equal(api.signupFailureKind({ ok: false, status: 400, code: "invalid_signup" }), "rejected");
  assert.equal(api.signupFailureKind(null), "network");
});

await test("createAlias normaliza la base y añade plus-addressing único", () => {
  assert.equal(
    gmail.createAlias({ base: "Bench.User", tag: "tigris-abc123" }),
    "bench.user+tigris-abc123@gmail.com"
  );
  const first = gmail.createAlias({ base: "bench" });
  const second = gmail.createAlias({ base: "bench" });
  assert.notEqual(first, second);
  assert.match(first, /^bench\+tigris-[a-z0-9-]+@gmail\.com$/);
  assert.throws(() => gmail.createAlias({ base: "bad base" }), /base inválida/);
});

await test("gmailPlusBase ignora el dominio y el sufijo previo", () => {
  assert.equal(gmail.gmailPlusBase({ user: "Bench.User+tigris@gmail.com" }), "bench.user");
  assert.equal(gmail.gmailPlusBase({ user: "bench.user@gmail.com" }), "bench.user");
  assert.equal(gmail.gmailPlusBase({ user: "" }), "");
});

await test("gmailConfig acepta el app password con espacios", () => {
  process.env.GMAIL_USER = "Bench.User@gmail.com";
  process.env.GMAIL_APP_PASSWORD = "abcd efgh ijkl mnop";
  const config = gmail.gmailConfig();
  assert.equal(config.user, "bench.user@gmail.com");
  assert.equal(config.pass, "abcdefghijklmnop");
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
});

await test("extractVerificationLink decodifica quoted-printable y &amp;", async () => {
  const raw = Buffer.from(
    "Verifica: https://auth.storage.tigrisdata.io/u/email-verification?ticket=abc=3Ddef&amp;x=1\r\n"
  );
  assert.equal(
    await gmail.extractVerificationLink(raw),
    "https://auth.storage.tigrisdata.io/u/email-verification?ticket=abc=def"
  );
});

await test("extractVerificationLink parsea un MIME completo", async () => {
  const mime = [
    "From: Tigris <no-reply@tigrisdata.io>",
    "To: bench+tigris-abc@gmail.com",
    "Subject: Verify your email",
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "<a href=3D\"https://auth.storage.tigrisdata.io/u/email-verification?ticket=v1.xyz=3D=3D\">Verify</a>"
  ].join("\r\n");
  assert.equal(
    await gmail.extractVerificationLink(Buffer.from(mime)),
    "https://auth.storage.tigrisdata.io/u/email-verification?ticket=v1.xyz=="
  );
});

await test("extractVerificationLink no inventa enlaces", async () => {
  assert.equal(await gmail.extractVerificationLink(Buffer.from("sin enlace aquí")), "");
  assert.equal(await gmail.extractVerificationLink(null), "");
});

await test("messageMatchesAddress mira To: y no sólo delivered-to", () => {
  const address = "bench+tigris-abc123@gmail.com";
  // Gmail propio: envelope vacío, la dirección vive en la cabecera To.
  const headerOnly = {
    envelope: { to: [] },
    headers: Buffer.from("To: Bench <bench+tigris-abc123@gmail.com>\r\nSubject: Verify\r\n")
  };
  assert.equal(gmail.messageMatchesAddress(headerOnly, address), true);
  // Envelope normal de imapflow.
  const enveloped = {
    envelope: { to: [{ address: "bench+tigris-abc123@gmail.com" }] }
  };
  assert.equal(gmail.messageMatchesAddress(enveloped, address), true);
  // Otro alias no debe coincidir.
  const other = {
    envelope: { to: [{ address: "bench+tigris-zzz999@gmail.com" }] },
    headers: Buffer.from("To: bench+tigris-zzz999@gmail.com\r\n")
  };
  assert.equal(gmail.messageMatchesAddress(other, address), false);
  assert.equal(gmail.messageMatchesAddress(headerOnly, ""), false);
  assert.equal(gmail.messageMatchesAddress(null, address), false);
});

await test("resolveSignupMode: env, archivo y default", () => {
  const readFrom = (body) => () => body;
  // La env manda sobre el archivo.
  assert.deepEqual(
    signupMode.resolveSignupMode(
      { PROVISION_SIGNUP_MODE: "browser", PROVISION_SIGNUP_MODE_PATH: "x.json" },
      readFrom('{"signupMode":"api"}')
    ).mode,
    "browser"
  );
  // Sin env, el archivo decide y se reporta la fuente.
  const fromFile = signupMode.resolveSignupMode({ PROVISION_SIGNUP_MODE_PATH: "x.json" }, readFrom('{"signupMode":"api"}'));
  assert.equal(fromFile.mode, "api");
  assert.equal(fromFile.source, "file");
  // Archivo ausente: comportamiento histórico, sin ruido.
  const missing = () => {
    const error = new Error("no such file");
    error.code = "ENOENT";
    throw error;
  };
  const fallback = signupMode.resolveSignupMode({ PROVISION_SIGNUP_MODE_PATH: "x.json" }, missing);
  assert.equal(fallback.mode, "browser");
  assert.equal(fallback.source, "default");
  assert.equal(fallback.error, "");
  // JSON roto: vuelve a browser pero deja aviso.
  const broken = signupMode.resolveSignupMode({ PROVISION_SIGNUP_MODE_PATH: "x.json" }, readFrom("{oops"));
  assert.equal(broken.mode, "browser");
  assert.match(broken.error, /JSON|position|token/i);
  // Valor inválido: browser con aviso.
  const invalid = signupMode.resolveSignupMode({ PROVISION_SIGNUP_MODE_PATH: "x.json" }, readFrom('{"signupMode":"turbo"}'));
  assert.equal(invalid.mode, "browser");
  assert.match(invalid.error, /signupMode/);
});

console.log(`\n${passed} pruebas de api-signup/gmail-plus completadas`);