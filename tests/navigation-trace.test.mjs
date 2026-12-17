import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { agentPath } from "./agent-root.mjs";

const require = createRequire(import.meta.url);
const trace = require(agentPath("provision/navigation-trace.cjs"));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nav-trace-"));
const out = path.join(dir, "trace.json");

const raw = {
  version: trace.TRACE_VERSION,
  events: [
    { at: 1, route: "/u/signup", kind: "input", selector: 'input[name="email"]', fieldType: "email", fieldName: "email", autocomplete: "email", placeholder: "", text: "" },
    { at: 2, route: "/u/signup", kind: "input", selector: 'input[name="password"]', fieldType: "password", fieldName: "password", autocomplete: "new-password", placeholder: "", text: "" },
    { at: 3, route: "/u/signup", kind: "input", selector: 'input[name="captcha"]', fieldType: "hidden", fieldName: "captcha", autocomplete: "", placeholder: "", text: "" },
    { at: 4, route: "/u/signup", kind: "click", selector: 'button[type="submit"]', tag: "button", text: "sign up usuario@correo.com token=0xABCDEF12345678", href: "" },
    { at: 5, route: "/u/login", kind: "input", selector: 'input[name="email"]', fieldType: "email", fieldName: "email", autocomplete: "username", placeholder: "", text: "" },
    { at: 6, route: "/to_test/buckets", kind: "click", selector: 'button[data-testid="create-bucket"]', tag: "button", text: "Create bucket", href: "" },
    { at: 7, route: "/to_test/buckets", kind: "click", selector: 'button[data-testid="grant"]', tag: "button", text: "Grant ReadWrite", href: "" }
  ]
};

trace.saveTrace(out, raw);
const loaded = trace.loadTrace(out);
assert.equal(loaded.events.length, raw.events.length);
const profile = trace.compileNavProfile(loaded);
assert(trace.selectorsFor(profile, "signup", "email").includes('input[name="email"]'));
assert(trace.selectorsFor(profile, "signup", "password").includes('input[name="password"]'));
assert(trace.selectorsFor(profile, "signup", "captcha").includes('input[name="captcha"]'));
assert(trace.selectorsFor(profile, "buckets", "createBucket").includes('button[data-testid="create-bucket"]'));
assert(trace.selectorsFor(profile, "buckets", "confirm").includes('button[data-testid="grant"]'));
assert.equal(profile.warnings.length, 1);
assert(profile.warnings[0].includes("password en el login"));

const dumped = JSON.stringify(profile);
assert(!dumped.includes("usuario@correo.com"));
assert(!dumped.includes("0xABCDEF12345678"));
assert(!dumped.includes("email=usuario"));

const script = trace.navigationRecorderScript();
assert(script.includes("__navRecorderInstalled"));
assert(script.includes("document.addEventListener(\"click\""));
assert(script.includes("valueLength"));
assert(!script.includes("node.value }"));

const boundScript = trace.navigationRecorderScript("__navRecordEvent");
assert(boundScript.includes("window[\"__navRecordEvent\"]"));
assert(boundScript.includes("window.__navTrace.push(record)"));
assert(boundScript.includes("replace(/\\b0x[A-Za-z0-9_-]{8,}\\b/g, \"[token]\")"));
assert(!boundScript.includes("node.value }"));
fs.rmSync(dir, { recursive: true, force: true });
console.log("ok - traza de navegación saneada y perfil derivado");
