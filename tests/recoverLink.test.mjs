import assert from "node:assert/strict";
import { parseRecoverLink } from "../src/utils/recoverLink.js";

let failures = 0;

async function record(name, fn) {
    try {
        await fn();
        console.log(`  ✅ ${name}`);
    } catch (error) {
        failures += 1;
        console.log(`  ❌ ${name}: ${error.message}`);
    }
}

await record("parseRecoverLink: prisma://recover?mode=pass&token=...", () => {
    const parsed = parseRecoverLink("prisma://recover?mode=pass&token=abc123");
    assert.deepEqual(parsed, { mode: "pass", token: "abc123", scope: "pcn" });
});

await record("parseRecoverLink: prisma://recover/?... normalizado por Windows (barra opcional)", () => {
    const parsed = parseRecoverLink("prisma://recover/?mode=user&token=xyz789");
    assert.deepEqual(parsed, { mode: "user", token: "xyz789", scope: "pcn" });
});

await record("parseRecoverLink: ?recover=<url codificada>", () => {
    const inner = "prisma://recover?mode=pass&token=tok%40value";
    const parsed = parseRecoverLink(`?recover=${encodeURIComponent(inner)}`);
    assert.deepEqual(parsed, { mode: "pass", token: "tok@value", scope: "pcn" });
});

await record("parseRecoverLink: scope=worker se respeta", () => {
    const parsed = parseRecoverLink("prisma://recover?mode=pass&token=abc&scope=worker");
    assert.deepEqual(parsed, { mode: "pass", token: "abc", scope: "worker" });
});

await record("parseRecoverLink: modo inválido cae a both", () => {
    const parsed = parseRecoverLink("prisma://recover?mode=foo&token=abc");
    assert.equal(parsed.mode, "both");
    assert.equal(parsed.token, "abc");
});

await record("parseRecoverLink: sin token devuelve null", () => {
    assert.equal(parseRecoverLink("prisma://recover?mode=pass"), null);
});

await record("parseRecoverLink: vacío devuelve null", () => {
    assert.equal(parseRecoverLink(""), null);
    assert.equal(parseRecoverLink(null), null);
});

await record("parseRecoverLink: URL externa devuelve null", () => {
    assert.equal(parseRecoverLink("https://ejemplo.com/recover?x=1"), null);
    assert.equal(parseRecoverLink("prisma://otro?mode=pass&token=abc"), null);
});

if (failures > 0) {
    console.error(`\n${failures} recoverLink checks failed`);
    process.exit(1);
}

console.log("\nrecoverLink checks passed");
