// Driver del flujo de alta derivado de la grabación real de Tigris.
// Traduce el perfil de navegación en un plan ordenado y en selectores
// priorizados; nunca guarda ni devuelve valores de campos, tokens ni correos.
// Es una pista: si no hay plan o un selector no existe, el agente conserva
// sus selectores fijos y sigue con el fallback.
"use strict";

const { selectorsFor, redactText } = require("./navigation-trace.cjs");

const PROVIDER_RE = /sign\s*up with email|continue with email|use email|sign up by email/i;
const FINAL_SUBMIT_RE = /create (your )?account|register|submit/i;
const SUBMIT_SHAPE_RE = /name=["']action["']|type=["']submit["']/i;
const PLAN_KINDS = new Set(["input", "change", "click", "submit"]);

function signupPlan(profile) {
    const source = Array.isArray(profile?.actions) ? profile.actions : [];
    return source
        .filter((step) => step && step.route === "signup" && PLAN_KINDS.has(String(step.kind || "")))
        .map((step, index) => ({
            order: Number(step.at) || index,
            kind: String(step.kind || ""),
            role: String(step.role || ""),
            selector: String(step.selector || ""),
            text: redactText(step.text || "")
        }))
        .filter((step) => step.selector)
        .sort((a, b) => a.order - b.order);
}

function providerSelectors(profile) {
    const clicks = profile?.routes?.signup?.clicks;
    if (!Array.isArray(clicks)) return [];
    return [...new Set(clicks
        .filter((item) => PROVIDER_RE.test(String(item?.text || "")))
        .map((item) => String(item?.selector || ""))
        .filter(Boolean))].slice(0, 4);
}

function submitSelectors(profile) {
    const clicks = Array.isArray(profile?.routes?.signup?.clicks)
        ? profile.routes.signup.clicks
        : [];
    const matched = clicks
        .filter((item) => FINAL_SUBMIT_RE.test(String(item?.text || ""))
            && !PROVIDER_RE.test(String(item?.text || "")))
        .map((item) => String(item?.selector || ""))
        .filter((selector) => /button|input/i.test(selector));
    const recorded = selectorsFor(profile, "signup", "submit")
        .filter((selector) => SUBMIT_SHAPE_RE.test(selector));
    return [...new Set([...matched, ...recorded])].slice(0, 4);
}

function fieldSelectors(profile, role) {
    return selectorsFor(profile, "signup", role);
}

function hasSignupPlan(profile) {
    return signupPlan(profile).length > 0;
}

function planSummary(plan) {
    const steps = Array.isArray(plan) ? plan : [];
    if (!steps.length) return "sin plan grabado";
    return steps.slice(0, 12)
        .map((step) => `${step.role || step.kind}:${redactText(step.text || step.selector).slice(0, 80)}`)
        .join(" > ");
}

module.exports = {
    signupPlan,
    providerSelectors,
    submitSelectors,
    fieldSelectors,
    hasSignupPlan,
    planSummary
};
