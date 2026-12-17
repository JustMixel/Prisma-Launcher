import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { agentPath } from "./agent-root.mjs";

// El libro se prueba con STATE_DIR aislado: nunca se lee ni se escribe el pool
// real, y el archivo resultante no puede contener direcciones completas.
const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prov-domains-"));
fs.mkdirSync(path.join(dir, "items"), { recursive: true });
fs.writeFileSync(path.join(dir, "proxies.txt"), "\n");
process.env.PROVISION_STATE_DIR = dir;
process.env.PROVISION_PROXY_LIST_PATH = path.join(dir, "proxies.txt");
process.env.PROVISION_PROXIES = "http://exit.test:8000";
process.env.WORKER_SECRETS_PATH = path.join(dir, "worker-secrets.json");
const agent = require(agentPath("provision-agent.cjs"));

let passed = 0;
function test(name, fn) {
  return Promise.resolve(fn()).then(() => { passed += 1; console.log(`ok - ${name}`); });
}

await test("emailDomain devuelve sólo el dominio normalizado", () => {
  assert.equal(agent.emailDomain("MiX.123@Sub.Example.COM"), "sub.example.com");
  assert.equal(agent.emailDomain("sin-arroba"), "");
  assert.equal(agent.emailDomain("x@bad domain"), "");
  assert.equal(agent.emailDomain("x@dominio..com"), "");
});

await test("el último desenlace decide y el libro no guarda correos", () => {
  assert.equal(agent.recordDomainOutcome("User1@Good.test", "accepted", {
    bucket: "prisma-mods-1",
    reason: "bucket registrado"
  }), "good.test");
  let ledger = agent.loadDomainLedger();
  assert.equal(ledger.accepted["good.test"].count, 1);
  assert.equal(ledger.accepted["good.test"].lastBucket, "prisma-mods-1");
  assert.deepEqual(agent.preferredEmailDomains(), ["good.test"]);

  agent.recordDomainOutcome("user2@good.test", "rejected", {
    bucket: "prisma-mods-2",
    reason: "signup; invalid request"
  });
  ledger = agent.loadDomainLedger();
  assert.equal(ledger.accepted["good.test"], undefined);
  assert.equal(ledger.rejected["good.test"].count, 1);
  assert.deepEqual(agent.preferredEmailDomains(), []);

  const raw = fs.readFileSync(path.join(dir, "email-domains.json"), "utf8");
  assert(!raw.includes("user1@"));
  assert(!raw.includes("user2@"));
  assert(raw.includes("good.test"));
});

await test("el backfill incorpora buckets completados sin exponer direcciones", () => {
  fs.writeFileSync(path.join(dir, "items", "item-1.json"), JSON.stringify({
    stage: "completed",
    bucket: "prisma-mods-9",
    email: "abc@history.test"
  }));
  assert.equal(agent.backfillDomainLedger(), 1);
  assert.deepEqual(agent.preferredEmailDomains(), ["history.test"]);
  const raw = fs.readFileSync(path.join(dir, "email-domains.json"), "utf8");
  assert(!raw.includes("abc@"));
});

await test("sólo Invalid Request explícito marca el dominio", () => {
  const message = new Error("verify: auth0: Something went wrong! Invalid Request");
  assert(agent.signupDomainRejection(message).includes("Invalid Request"));
  assert.equal(agent.signupDomainRejection("Please try again later"), "");
  assert.equal(agent.signupDomainRejection("turnstile invalid request token"), "");
});

await test("Noximail elige dominios con MX y respeta el libro de rechazados", () => {
  const active = [
    { name: "noximail.com", active: true },
    { name: "kenhgenz.com", active: true },
    { name: "noximail.pics", active: true }
  ];
  assert.equal(agent.selectNoximailDomain(active, "noximail.com"), "noximail.com");
  assert.equal(agent.selectNoximailDomain(active, "gloatinggoat.com"), "noximail.com");
  agent.recordDomainOutcome("x@noximail.com", "rejected", { reason: "signup; invalid request" });
  assert.equal(agent.selectNoximailDomain(active, "noximail.com"), "noximail.pics");
  assert.equal(agent.selectNoximailDomain([{ name: "kenhgenz.com", active: true }]), "");
  agent.recordDomainOutcome("x@noximail.pics", "accepted", { bucket: "prisma-mods-9" });
  assert.equal(agent.selectNoximailDomain(active), "noximail.pics");
});

console.log(`provision-domain-ledger: ${passed} checks`);
