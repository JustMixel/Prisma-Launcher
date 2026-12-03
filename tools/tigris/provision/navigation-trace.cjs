// Grabador de interacciones reales sobre Tigris para derivar selectores.
// Captura el orden, la ruta y el selector estable de cada acción; nunca guarda
// valores de correo, password, token ni cabeceras. La traza sale a un archivo
// local y el agente la consume como perfil de navegación, no como secuencia
// reproducible ciega: si la página cambia, el selector falla y se aplica el
// fallback del agente.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const TRACE_VERSION = 1;
const MAX_EVENTS = 4000;
const MAX_TEXT = 240;

// El script viaja como texto: se inyecta con addInitScript antes de cualquier
// navegación para no perder los primeros clics ni el envío del formulario.
function navigationRecorderScript(bindingName = "") {
    const binding = typeof bindingName === "string" && bindingName ? bindingName : "";
    const emit = binding
        ? `if (typeof window[${JSON.stringify(binding)}] === "function") { try { window[${JSON.stringify(binding)}](record); } catch {} }`
        : "";
    return `(() => {
  if (window.__navRecorderInstalled) return;
  window.__navRecorderInstalled = true;
  window.__navTrace = [];

  const MAX = ${MAX_EVENTS};
  const MAX_TEXT = ${MAX_TEXT};
  const SKIP = new Set(["INPUT", "TEXTAREA", "SELECT", "SCRIPT", "STYLE", "SVG", "PATH"]);

  function escapeCss(value) {
    const raw = String(value || "");
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(raw);
    return raw.replace(/[^a-zA-Z0-9_-]/g, (c) => "\\\\" + c);
  }

  function stableSelector(node) {
    if (!node || node.nodeType !== 1) return "";
    const attrs = ["data-testid", "data-cy", "data-test", "name", "id", "aria-label"];
    for (const attr of attrs) {
      const value = node.getAttribute(attr);
      if (value && value.length <= 80) {
        return node.tagName.toLowerCase() + "[" + attr + "=\\\"" + escapeCss(value) + "\\\"]";
      }
    }
    const parts = [];
    let current = node;
    while (current && current.nodeType === 1 && parts.length < 6) {
      let part = current.tagName.toLowerCase();
      if (current.id) {
        part += "#" + escapeCss(current.id);
        parts.unshift(part);
        break;
      }
      const parent = current.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter((child) => child.tagName === current.tagName);
        if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")";
      }
      parts.unshift(part);
      current = parent;
      if (current === document.body) break;
    }
    return parts.join(" > ");
  }

  function shape(raw) {
    const clean = (value) => String(value || "").replace(/\\b0x[A-Za-z0-9_-]{8,}\\b/g, "[token]");
    try {
      const url = new URL(String(raw || ""), location.href);
      const path = clean(url.pathname);
      const keys = [...url.searchParams.keys()].map(clean).sort().join(",");
      return path + (url.search ? "?" + keys : "");
    } catch {
      return clean(raw).slice(0, MAX_TEXT);
    }
  }

  function text(value) {
    return String(value || "").replace(/\\s+/g, " ").trim().slice(0, MAX_TEXT);
  }

  function push(event) {
    if (window.__navTrace.length >= MAX) window.__navTrace.shift();
    const record = Object.assign({ at: Date.now(), route: shape(location.href) }, event);
    window.__navTrace.push(record);
    ${emit}
  }

  document.addEventListener("click", (event) => {
    const node = event.target && event.target.closest
      ? event.target.closest("button, a, input, select, [role=button], [data-testid]")
      : null;
    if (!node) return;
    push({
      kind: "click",
      selector: stableSelector(node),
      tag: node.tagName.toLowerCase(),
      text: SKIP.has(node.tagName) ? "" : text(node.innerText || node.getAttribute("aria-label") || ""),
      href: node.tagName === "A" ? shape(node.getAttribute("href") || "") : ""
    });
  }, true);

  function fieldEvent(event, kind) {
    const node = event.target;
    if (!node || !/^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)) return;
    push({
      kind,
      selector: stableSelector(node),
      tag: node.tagName.toLowerCase(),
      fieldType: String(node.type || "").toLowerCase(),
      fieldName: text(node.name || ""),
      autocomplete: text(node.getAttribute("autocomplete") || ""),
      placeholder: text(node.getAttribute("placeholder") || ""),
      // La longitud dice si el campo se rellenó sin exponer el contenido.
      valueLength: node.tagName === "SELECT" ? 0 : String(node.value || "").length,
      checked: node.tagName === "INPUT" && (node.type === "checkbox" || node.type === "radio") ? Boolean(node.checked) : null
    });
  }

  document.addEventListener("input", (event) => fieldEvent(event, "input"), true);
  document.addEventListener("change", (event) => fieldEvent(event, "change"), true);

  document.addEventListener("submit", (event) => {
    const form = event.target;
    push({
      kind: "submit",
      selector: stableSelector(form),
      // Sólo la ruta de action: sin query ni parámetros con tokens.
      action: form && form.getAttribute("action") ? shape(form.getAttribute("action")) : ""
    });
  }, true);

  const originalPush = history.pushState;
  const originalReplace = history.replaceState;
  history.pushState = function (...args) {
    push({ kind: "history", mode: "push" });
    return originalPush.apply(this, args);
  };
  history.replaceState = function (...args) {
    push({ kind: "history", mode: "replace" });
    return originalReplace.apply(this, args);
  };
  window.addEventListener("popstate", () => push({ kind: "history", mode: "pop" }));

  document.addEventListener("visibilitychange", () => {
    push({ kind: "visibility", state: document.visibilityState });
  });
})();`;
}

function redactText(value) {
    return String(value || "")
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
        .replace(/\b0x[A-Za-z0-9_-]{8,}\b/g, "[token]")
        .replace(/\btsec_[A-Za-z0-9_-]+\b/g, "[token]")
        .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
        .replace(/[?&](token|code|state|key|secret|password)=[^&\s]+/gi, "?$1=[redacted]")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_TEXT);
}

function routeKind(route) {
    const value = String(route || "");
    if (/\/u\/signup/i.test(value)) return "signup";
    if (/\/u\/login/i.test(value)) return "login";
    if (/\/u\//i.test(value)) return "auth";
    if (/\/?buckets/i.test(value)) return "buckets";
    if (/key|access|credential/i.test(value)) return "keys";
    if (/verify|mail|inbox/i.test(value)) return "mail";
    return "other";
}

function fieldRole(event) {
    const name = String(event.fieldName || "");
    const type = String(event.fieldType || "");
    const auto = String(event.autocomplete || "");
    const placeholder = String(event.placeholder || "");
    const haystack = `${name} ${auto} ${placeholder}`.toLowerCase();
    if (/captcha|turnstile|cf-turnstile/.test(name)) return "captcha";
    if (type === "password" || /password|current-password|new-password/.test(haystack)) return "password";
    if (type === "email" || /email|e-mail|username|user(name)?/.test(haystack)) return "email";
    if (/code|otp|verification/.test(haystack)) return "code";
    return "text";
}

function buttonRole(event) {
    const text = String(event.text || "").toLowerCase();
    if (/sign\s*up|create\s*account|register|continue|submit/.test(text)) return "submit";
    if (/log\s*in|sign\s*in/.test(text)) return "login";
    if (/create\s*bucket|new\s*bucket|add\s*bucket/.test(text)) return "createBucket";
    if (/access\s*key|create\s*key|new\s*key/.test(text)) return "createKey";
    if (/grant|permission|update|save/.test(text)) return "confirm";
    return "button";
}

function makeInitialTrace() {
    return { version: TRACE_VERSION, events: [] };
}

function loadTrace(filePath) {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!raw || raw.version !== TRACE_VERSION || !Array.isArray(raw.events)) {
        throw new Error("traza de navegación no válida");
    }
    return raw;
}

function saveTrace(filePath, trace) {
    const target = path.resolve(filePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(trace, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, target);
    return target;
}

// Deriva un perfil de navegación: selectores por ruta y rol, sin valores.
// Es una ayudas, no una verdad: el agente prueba el primer selector y conserva
// sus selectores actuales como fallback.
function compileNavProfile(trace) {
    const source = Array.isArray(trace?.events) ? trace.events : [];
    const routes = {};
    const actions = [];
    for (const event of source) {
        const kind = routeKind(event.route);
        const entry = routes[kind] || (routes[kind] = { selectors: {}, clicks: [], samples: [] });
        if (event.selector) {
            if (event.kind === "input" || event.kind === "change") {
                const role = fieldRole(event);
                const list = entry.selectors[role] || (entry.selectors[role] = []);
                if (!list.includes(event.selector)) list.push(event.selector);
            } else if (event.kind === "click") {
                const role = buttonRole(event);
                const list = entry.selectors[role] || (entry.selectors[role] = []);
                if (!list.includes(event.selector)) list.push(event.selector);
                if (!entry.clicks.some((item) => item.selector === event.selector)) {
                    entry.clicks.push({ selector: event.selector, role, text: redactText(event.text) });
                }
            } else if (event.kind === "submit" && event.selector) {
                const list = entry.selectors.submit || (entry.selectors.submit = []);
                if (!list.includes(event.selector)) list.push(event.selector);
            }
        }
        if (event.text && entry.samples.length < 12) entry.samples.push(redactText(event.text));
        actions.push({
            at: Number(event.at) || 0,
            route: kind,
            kind: String(event.kind || ""),
            selector: event.selector || "",
            role: event.kind === "click" ? buttonRole(event) : fieldRole(event),
            text: redactText(event.text)
        });
    }
    const profile = { version: TRACE_VERSION, routes, actions, warnings: [] };
    const needs = [
        ["signup", "email", "falta el campo de correo en el registro"],
        ["signup", "password", "falta el campo de password en el registro"],
        ["signup", "submit", "falta el envío del registro"],
        ["login", "email", "falta el campo de correo en el login"],
        ["login", "password", "falta el campo de password en el login"]
    ];
    for (const [route, role, warning] of needs) {
        if (!routes[route]?.selectors?.[role]?.length) profile.warnings.push(warning);
    }
    return profile;
}

function selectorsFor(profile, route, role) {
    const list = profile?.routes?.[route]?.selectors?.[role];
    return Array.isArray(list) ? list.slice() : [];
}

module.exports = {
    TRACE_VERSION,
    MAX_EVENTS,
    navigationRecorderScript,
    makeInitialTrace,
    loadTrace,
    saveTrace,
    compileNavProfile,
    selectorsFor,
    redactText,
    routeKind,
    fieldRole,
    buttonRole
};
