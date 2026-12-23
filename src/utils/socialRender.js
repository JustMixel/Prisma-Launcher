import { marked } from "marked";
import createDOMPurify from "dompurify";

export const SOCIAL_ALLOWED_TAGS = [
    "div", "span", "p", "h1", "h2", "h3", "h4", "h5", "h6",
    "strong", "em", "b", "i", "u", "s", "blockquote", "pre", "code",
    "ul", "ol", "li", "input", "table", "thead", "tbody", "tr", "th", "td",
    "a", "img", "hr", "br", "figure", "figcaption", "details", "summary"
];

const DROP_TAGS = [
    "script", "style", "iframe", "object", "embed", "form", "button",
    "select", "textarea", "svg", "math", "link", "meta", "base", "template",
    "applet", "frame", "frameset", "portal", "video", "audio", "source",
    "track", "canvas", "noscript"
];

const VOID_TAGS = new Set(["br", "hr", "img", "input"]);

const ALLOWED_ATTRS = {
    a: ["href", "title"],
    img: ["src", "alt", "title", "width", "height", "align"],
    input: ["type", "checked", "disabled"],
    code: ["class"],
    td: ["colspan", "rowspan"],
    th: ["colspan", "rowspan"],
    details: ["open"],
    div: ["align"],
    p: ["align"],
    h1: ["align"],
    h2: ["align"],
    h3: ["align"],
    h4: ["align"],
    h5: ["align"],
    h6: ["align"],
    table: ["align"],
    figure: ["align"]
};

const ALLOWED_ATTR_LIST = [...new Set([
    ...Object.values(ALLOWED_ATTRS).flat(),
    "rel", "target", "loading"
])];

const DECODE_NAMED = {
    amp: "&", quot: '"', apos: "'", colon: ":", sol: "/", tab: "\t", newline: "\n", nbsp: " "
};

const PURIFY_CONFIG = {
    // DOMPurify descarta los nodos de texto sin #text; KEEP_CONTENT queda false para no recuperar contenido de etiquetas prohibidas.
    ALLOWED_TAGS: [...SOCIAL_ALLOWED_TAGS, "#text"],
    ALLOWED_ATTR: ALLOWED_ATTR_LIST,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    KEEP_CONTENT: false,
    FORBID_TAGS: DROP_TAGS,
    FORBID_ATTR: ["style", "srcset", "formaction", "srcdoc"],
    USE_PROFILES: false
};

let purifier = null;

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function decodeEntities(value) {
    let decoded = String(value || "");
    for (let pass = 0; pass < 3; pass += 1) {
        const next = decoded.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity) => {
            const key = entity.toLowerCase();
            if (key.startsWith("#x")) {
                return String.fromCodePoint(Number.parseInt(key.slice(2), 16));
            }
            if (key.startsWith("#")) {
                return String.fromCodePoint(Number.parseInt(key.slice(1), 10));
            }
            return DECODE_NAMED[key] ?? whole;
        });
        if (next === decoded) {
            break;
        }
        decoded = next;
    }
    return decoded;
}

export function safeSocialUrl(value, kind = "link") {
    if (typeof value !== "string") {
        return null;
    }
    const normalized = decodeEntities(value)
        .replace(/[\u0000-\u0020\u007f]/g, "")
        .trim();
    if (!normalized || normalized.length > 2048) {
        return null;
    }
    if (/^(?:javascript|data|vbscript|file):/i.test(normalized)) {
        return null;
    }
    if (kind === "image") {
        return /^(?:https?:\/\/|\/(?!\/))/i.test(normalized) ? normalized : null;
    }
    if (/^(?:mailto:|#)/i.test(normalized)) {
        return normalized;
    }
    return /^(?:https?:\/\/|\/(?!\/))/i.test(normalized) ? normalized : null;
}

function isExternalHttp(value) {
    return /^https?:\/\//i.test(value);
}

function afterSanitizeAttributes(node) {
    if (node.nodeType !== 1) {
        return;
    }
    const tag = node.tagName.toLowerCase();

    if (tag === "a" && node.hasAttribute("href")) {
        const href = safeSocialUrl(node.getAttribute("href"), "link");
        if (!href) {
            node.removeAttribute("href");
            return;
        }
        node.setAttribute("href", href);
        node.setAttribute("rel", "nofollow noopener noreferrer");
        if (isExternalHttp(href)) {
            node.setAttribute("target", "_blank");
        } else {
            node.removeAttribute("target");
        }
    }

    if (tag === "img" && node.hasAttribute("src")) {
        const raw = String(node.getAttribute("src") || "").trim();
        // Las imágenes del cuerpo de un reporte viajan como data URL mientras
        // se editan; el servidor las extrae a galería antes de guardar.
        const dataImage = /^data:image\/(?:png|jpe?g|webp|gif|svg\+xml)(?:;base64)?,/i.test(raw);
        const src = dataImage ? raw : safeSocialUrl(raw, "image");
        if (!src) {
            node.removeAttribute("src");
            return;
        }
        node.setAttribute("src", src);
        node.setAttribute("loading", "lazy");
    }
}

function getPurifier() {
    if (purifier) {
        return purifier;
    }
    if (typeof window === "undefined" || !window.document) {
        return null;
    }
    purifier = createDOMPurify(window);
    purifier.addHook("afterSanitizeAttributes", afterSanitizeAttributes);
    return purifier;
}

function sanitizeAttributesFallback(tag, raw) {
    const allowed = ALLOWED_ATTRS[tag] || [];
    const attrs = [];
    const attrPattern = /([^\s=/>]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let match;

    while ((match = attrPattern.exec(raw))) {
        const name = match[1].replace(/^\/+/, "").toLowerCase();
        if (!allowed.includes(name) || name.startsWith("on") || name === "style") {
            continue;
        }
        const value = match[2] ?? match[3] ?? match[4] ?? "";

        if (name === "href") {
            const url = safeSocialUrl(value, "link");
            if (!url) {
                continue;
            }
            attrs.push(`href="${escapeHtml(url)}"`, 'rel="nofollow noopener noreferrer"');
            if (isExternalHttp(url)) {
                attrs.push('target="_blank"');
            }
            continue;
        }
        if (name === "src") {
            const url = safeSocialUrl(value, "image");
            if (!url) {
                continue;
            }
            attrs.push(`src="${escapeHtml(url)}"`, 'loading="lazy"');
            continue;
        }
        if (tag === "input" && (name === "checked" || name === "disabled")) {
            attrs.push(name);
            continue;
        }
        if (tag === "input" && name === "type") {
            if (value.toLowerCase() === "checkbox") {
                attrs.push('type="checkbox"');
            }
            continue;
        }
        if (name === "open") {
            attrs.push("open");
            continue;
        }
        if (["width", "height", "colspan", "rowspan"].includes(name)) {
            if (!/^\d{1,4}$/.test(value)) {
                continue;
            }
            attrs.push(`${name}="${value}"`);
            continue;
        }
        if (name === "align") {
            if (!["left", "center", "right"].includes(value.toLowerCase())) {
                continue;
            }
            attrs.push(`align="${value.toLowerCase()}"`);
            continue;
        }
        if (name === "class" && tag === "code") {
            if (!/^language-[a-z0-9+#-]{1,30}$/i.test(value)) {
                continue;
            }
            attrs.push(`class="${escapeHtml(value)}"`);
            continue;
        }
        // Única clase admitida fuera de <code>: el spoiler del Newswire.
        if (name === "class" && tag === "span") {
            if (value !== "spoiler") {
                continue;
            }
            attrs.push('class="spoiler"');
            continue;
        }
        attrs.push(`${name}="${escapeHtml(value.slice(0, 200))}"`);
    }

    return attrs.length ? ` ${attrs.join(" ")}` : "";
}

function stripDangerousFallback(html) {
    let output = html.replace(/<!--[\s\S]*?-->/g, "");
    for (const tag of DROP_TAGS) {
        const paired = new RegExp(`<\\s*${tag}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${tag}\\s*>`, "gi");
        const unclosed = new RegExp(`<\\s*${tag}\\b[^>]*>`, "gi");
        const closing = new RegExp(`<\\s*\\/\\s*${tag}\\s*>`, "gi");
        output = output.replace(paired, "").replace(unclosed, "").replace(closing, "");
    }
    return output;
}

export function sanitizeSocialHtmlFallback(html) {
    if (typeof html !== "string" || !html.trim()) {
        return "";
    }
    const cleaned = stripDangerousFallback(html);
    const tagPattern = /<(\/?)([A-Za-z][A-Za-z0-9-]*)\b([^>]*)>/g;
    const stack = [];
    let output = "";
    let lastIndex = 0;
    let match;

    while ((match = tagPattern.exec(cleaned))) {
        output += escapeHtml(cleaned.slice(lastIndex, match.index));
        const closing = match[1] === "/";
        const tag = match[2].toLowerCase();
        const rawAttrs = match[3] || "";

        if (!SOCIAL_ALLOWED_TAGS.includes(tag)) {
            output += escapeHtml(match[0]);
            lastIndex = match.index + match[0].length;
            continue;
        }

        if (closing) {
            const index = stack.lastIndexOf(tag);
            if (index !== -1) {
                for (let i = stack.length - 1; i >= index; i -= 1) {
                    output += `</${stack[i]}>`;
                }
                stack.length = index;
            }
        } else {
            output += `<${tag}${sanitizeAttributesFallback(tag, rawAttrs)}>`;
            if (!VOID_TAGS.has(tag)) {
                stack.push(tag);
            }
        }

        lastIndex = match.index + match[0].length;
    }

    output += escapeHtml(cleaned.slice(lastIndex));
    for (let i = stack.length - 1; i >= 0; i -= 1) {
        output += `</${stack[i]}>`;
    }
    return output;
}

export function renderSocialHtml(html) {
    const source = typeof html === "string" ? html : "";
    const activePurifier = getPurifier();
    return activePurifier ? activePurifier.sanitize(source, PURIFY_CONFIG) : sanitizeSocialHtmlFallback(source);
}

export function renderSocialContent(value) {
    if (value && typeof value === "object") {
        if (value.format === "html") {
            return renderSocialHtml(value.html || value.source || "");
        }
        if (typeof value.source !== "string" && typeof value.html === "string") {
            return renderSocialHtml(value.html);
        }
        try {
            const source = String(value.source || "");
            return renderSocialHtml(marked.parse(source, { gfm: true, breaks: true }));
        } catch {
            return "";
        }
    }

    try {
        const source = String(value || "");
        return renderSocialHtml(marked.parse(source, { gfm: true, breaks: true }));
    } catch {
        return "";
    }
}

function normalizeMarkdown(value) {
    return String(value || "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function childrenMarkdown(node) {
    return Array.from(node.childNodes || []).map((child) => nodeToMarkdown(child)).join("");
}

function blockLines(value) {
    return `\n\n${String(value).trim()}\n\n`;
}

function nodeToMarkdown(node) {
    if (!node) {
        return "";
    }
    if (node.nodeType === 3) {
        return node.nodeValue
            .replace(/\\/g, "\\\\")
            .replace(/([*_`\[\]])/g, "\\$1");
    }
    if (node.nodeType !== 1) {
        return "";
    }

    const tag = node.tagName.toLowerCase();
    const children = childrenMarkdown(node);
    const heading = /^h([1-6])$/.exec(tag);

    if (tag === "br") {
        return "\n";
    }
    if (tag === "hr") {
        return blockLines("---");
    }
    if (heading) {
        return blockLines(`${"#".repeat(Number(heading[1]))} ${children.replace(/\n/g, " ").trim()}`);
    }
    if (tag === "p" || tag === "div" || tag === "figure" || tag === "figcaption") {
        return blockLines(children.trim());
    }
    if (tag === "strong" || tag === "b") {
        return `**${children.trim()}**`;
    }
    if (tag === "em" || tag === "i") {
        return `*${children.trim()}*`;
    }
    if (tag === "s") {
        return `~~${children.trim()}~~`;
    }
    if (tag === "blockquote") {
        const lines = children.trim().split("\n").map((line) => `> ${line}`).join("\n");
        return blockLines(lines);
    }
    if (tag === "pre") {
        const language = /language-([a-z0-9+#-]+)/i.exec(node.firstChild?.className || node.className || "")?.[1] || "";
        const text = node.textContent || "";
        return blockLines(`\`\`\`${language}\n${text.trim()}\n\`\`\``);
    }
    if (tag === "code") {
        if (node.parentElement?.tagName.toLowerCase() === "pre") {
            return node.textContent || "";
        }
        return `\`${node.textContent || ""}\``;
    }
    if (tag === "input") {
        return node.getAttribute("checked") !== null || node.checked ? "[x]" : "[ ]";
    }
    if (tag === "li") {
        if (node.parentElement?.tagName.toLowerCase() === "ul" || node.parentElement?.tagName.toLowerCase() === "ol") {
            return "";
        }
        return `- ${children.trim()}`;
    }
    if (tag === "ul" || tag === "ol") {
        const ordered = tag === "ol";
        const lines = Array.from(node.children)
            .filter((child) => child.tagName.toLowerCase() === "li")
            .map((child, index) => {
                const checkbox = child.querySelector("input[type='checkbox']");
                const text = childrenMarkdown(child)
                    .replace(/^\[[ x]\]\s*/i, "")
                    .replace(/\n+/g, " ")
                    .trim();
                const marker = ordered ? `${index + 1}.` : "-";
                const task = checkbox
                    ? `${marker} [${checkbox.hasAttribute("checked") ? "x" : " "}] ${text}`
                    : `${marker} ${text}`;
                return task;
            })
            .join("\n");
        return blockLines(lines);
    }
    if (tag === "a") {
        const href = safeSocialUrl(node.getAttribute("href"), "link") || "";
        return `[${children.trim()}](${href})`;
    }
    if (tag === "img") {
        const src = safeSocialUrl(node.getAttribute("src"), "image") || "";
        const alt = String(node.getAttribute("alt") || "").replace(/]/g, "");
        return `![${alt}](${src})`;
    }
    if (tag === "table") {
        const rows = Array.from(node.querySelectorAll("tr")).map((row) =>
            Array.from(row.querySelectorAll("th, td")).map((cell) => childrenMarkdown(cell).replace(/\n/g, " ").trim())
        );
        if (rows.length === 0) {
            return "";
        }
        const width = Math.max(...rows.map((row) => row.length));
        const padded = rows.map((row) => [...row, ...Array(width - row.length).fill("")]);
        const divider = padded[0].map(() => "---");
        return blockLines([
            `| ${padded[0].join(" | ")} |`,
            `| ${divider.join(" | ")} |`,
            ...padded.slice(1).map((row) => `| ${row.join(" | ")} |`)
        ].join("\n"));
    }
    return children;
}

function htmlToMarkdownFallback(html) {
    return normalizeMarkdown(html
        .replace(/<input\b[^>]*checked[^>]*>/gi, "[x]")
        .replace(/<input\b[^>]*>/gi, "[ ]")
        .replace(/<\/(h[1-6]|p|div|blockquote|li|tr)>/gi, "\n\n")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<strong\b[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**")
        .replace(/<b\b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**")
        .replace(/<em\b[^>]*>([\s\S]*?)<\/em>/gi, "*$1*")
        .replace(/<i\b[^>]*>([\s\S]*?)<\/i>/gi, "*$1*")
        .replace(/<s\b[^>]*>([\s\S]*?)<\/s>/gi, "~~$1~~")
        .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => `[${text}](${href})`)
        .replace(/<img\b[^>]*src="([^"]+)"[^>]*alt="([^"]*)"[^>]*>/gi, "![$2]($1)")
        .replace(/<img\b[^>]*src="([^"]+)"[^>]*>/gi, "![]($1)")
        .replace(/<li\b[^>]*>/gi, "- ")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/gi, " "));
}

export function htmlToMarkdown(html) {
    const safeHtml = renderSocialHtml(html);
    if (typeof window === "undefined" || !window.DOMParser) {
        return htmlToMarkdownFallback(safeHtml);
    }
    const parsed = new window.DOMParser().parseFromString(safeHtml, "text/html");
    return normalizeMarkdown(childrenMarkdown(parsed.body));
}

export function formatSocialDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return "";
    }
    return new Intl.DateTimeFormat("es-AR", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    }).format(date);
}
