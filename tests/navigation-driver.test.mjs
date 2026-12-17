import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { agentFile, agentPath } from "./agent-root.mjs";

const require = createRequire(import.meta.url);
const driver = require(agentPath("provision/navigation-driver.cjs"));

let failed = false;
function record(name, ok) {
    if (!ok) failed = true;
    console.log(`${ok ? "✅" : "❌"} ${name}`);
}

const providerSelector = "main > section > div > div > div > button";
const finalSelector = 'button[name="action"]';
const profile = {
    version: 1,
    routes: {
        signup: {
            selectors: {
                submit: [providerSelector, finalSelector, "form > button"],
                button: ['input[name="email"]', 'input[name="password"]'],
                email: ['input[name="email"]'],
                password: ['input[name="password"]']
            },
            clicks: [
                { selector: providerSelector, role: "submit", text: "Sign up with email" },
                { selector: 'input[name="email"]', role: "button", text: "" },
                { selector: 'input[name="password"]', role: "button", text: "" },
                { selector: finalSelector, role: "submit", text: "Create Account" }
            ],
            samples: ["Sign up with email", "Create Account"]
        },
        login: {
            selectors: { submit: ["div > div > p > a"] },
            clicks: [],
            samples: []
        }
    },
    actions: [
        { at: 100, route: "signup", kind: "click", selector: providerSelector, role: "submit", text: "Sign up with email" },
        { at: 200, route: "signup", kind: "input", selector: 'input[name="email"]', role: "email", text: "" },
        { at: 300, route: "signup", kind: "input", selector: 'input[name="password"]', role: "password", text: "" },
        { at: 400, route: "signup", kind: "submit", selector: "form", role: "submit", text: "" },
        { at: 500, route: "signup", kind: "click", selector: finalSelector, role: "submit", text: "Create Account" },
        { at: 600, route: "login", kind: "click", selector: "div > div > p > a", role: "submit", text: "Sign up" }
    ],
    warnings: []
};

const plan = driver.signupPlan(profile);
record("plan de alta ordenado por evento y limitado a signup",
    plan.length === 5 &&
    plan.map((step) => step.role).join(",") === "submit,email,password,submit,submit" &&
    plan.every((step, index) => index === 0 || step.order >= plan[index - 1].order));

record("proveedor se elige por texto grabado y no por el submit final",
    driver.providerSelectors(profile).includes(providerSelector) &&
    !driver.providerSelectors(profile).includes(finalSelector));

record("submit final se elige por texto y por forma name=action",
    driver.submitSelectors(profile).includes(finalSelector) &&
    !driver.submitSelectors(profile).includes(providerSelector));

record("campos del perfil se consultan por rol sin valores",
    driver.fieldSelectors(profile, "email").includes('input[name="email"]') &&
    driver.fieldSelectors(profile, "password").includes('input[name="password"]'));

record("perfil ausente devuelve plan vacío y deja el fallback al agente",
    driver.signupPlan({}).length === 0 &&
    driver.providerSelectors({}).length === 0 &&
    driver.submitSelectors({}).length === 0 &&
    !driver.hasSignupPlan(null));

record("resumen del plan sanea correos y valores de challenge",
    (() => {
        const dirty = {
            actions: [{
                at: 1,
                route: "signup",
                kind: "click",
                selector: "button",
                role: "submit",
                text: "killywilly@example.test 0x1234567890abcdef tsec_ABCDEF"
            }]
        };
        const summary = driver.planSummary(driver.signupPlan(dirty));
        return !/example\.test|0x1234567890abcdef|tsec_ABCDEF/.test(summary);
    })());

const realProfile = path.join(
    process.env.PROVISION_STATE_DIR ||
    "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-agent",
    "navigation.profile.json"
);
if (fs.existsSync(realProfile)) {
    const recorded = JSON.parse(fs.readFileSync(realProfile, "utf8"));
    record("perfil grabado real entrega proveedor y submit",
        driver.providerSelectors(recorded).length > 0 &&
        driver.submitSelectors(recorded).length > 0 &&
        driver.hasSignupPlan(recorded));
}

const driverSource = fs.readFileSync(
    agentFile("provision/navigation-driver.cjs"),
    "utf8"
);
record("driver no lee ni conserva valores de campos",
    !driverSource.includes("inputValue") &&
    !driverSource.includes("valueLength") &&
    !driverSource.includes("password"));

if (failed) process.exitCode = 1;
