const ALLOWED_TAGS = new Set([
    'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'strong', 'em', 'b', 'i', 'u', 's', 'blockquote', 'pre', 'code',
    'ul', 'ol', 'li', 'input', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'a', 'img', 'hr', 'br', 'figure', 'figcaption', 'details', 'summary'
]);

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input']);

const DROP_TAGS = [
    'script', 'style', 'iframe', 'object', 'embed', 'form', 'button',
    'select', 'textarea', 'svg', 'math', 'link', 'meta', 'base', 'template',
    'applet', 'frame', 'frameset', 'portal', 'video', 'audio', 'source',
    'track', 'canvas', 'noscript'
];

const ALLOWED_ATTRS = {
    a: ['href', 'title'],
    img: ['src', 'alt', 'title', 'width', 'height', 'align'],
    input: ['type', 'checked', 'disabled'],
    code: ['class'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan'],
    details: ['open'],
    div: ['align'],
    p: ['align'],
    h1: ['align'],
    h2: ['align'],
    h3: ['align'],
    h4: ['align'],
    h5: ['align'],
    h6: ['align'],
    table: ['align'],
    figure: ['align']
};

const DECODE_NAMED = {
    amp: '&',
    quot: '"',
    apos: "'",
    colon: ':',
    sol: '/',
    tab: '\t',
    newline: '\n',
    nbsp: ' '
};

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function decodeEntities(value) {
    let decoded = String(value || '');
    for (let pass = 0; pass < 3; pass += 1) {
        const next = decoded.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity) => {
            const key = entity.toLowerCase();
            if (key.startsWith('#x')) {
                return String.fromCodePoint(Number.parseInt(key.slice(2), 16));
            }
            if (key.startsWith('#')) {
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

export function safeSocialUrl(value, kind = 'link') {
    if (typeof value !== 'string') {
        return null;
    }
    const normalized = decodeEntities(value)
        .replace(/[\u0000-\u0020\u007f]/g, '')
        .trim();
    if (!normalized || normalized.length > 2048) {
        return null;
    }
    if (/^(?:javascript|data|vbscript|file):/i.test(normalized)) {
        return null;
    }
    if (kind === 'image') {
        return /^(?:https?:\/\/|\/(?!\/))/i.test(normalized) ? normalized : null;
    }
    if (/^(?:mailto:|#)/i.test(normalized)) {
        return normalized;
    }
    return /^(?:https?:\/\/|\/(?!\/))/i.test(normalized) ? normalized : null;
}

function escapeAttr(value) {
    return escapeHtml(value);
}

function stripDangerousHtml(html) {
    let output = html.replace(/<!--[\s\S]*?-->/g, '');
    for (const tag of DROP_TAGS) {
        const paired = new RegExp(`<\\s*${tag}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${tag}\\s*>`, 'gi');
        const unclosed = new RegExp(`<\\s*${tag}\\b[^>]*>`, 'gi');
        const closing = new RegExp(`<\\s*\\/\\s*${tag}\\s*>`, 'gi');
        output = output.replace(paired, '').replace(unclosed, '').replace(closing, '');
    }
    return output;
}

function sanitizeAttributes(tag, raw) {
    const allowed = ALLOWED_ATTRS[tag] || [];
    const attrs = [];
    const attrPattern = /([^\s=/>]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let match;

    while ((match = attrPattern.exec(raw))) {
        const name = match[1].replace(/^\/+/, '').toLowerCase();
        if (!allowed.includes(name) || name.startsWith('on') || name === 'style') {
            continue;
        }
        const value = match[2] ?? match[3] ?? match[4] ?? '';

        if (name === 'href') {
            const url = safeSocialUrl(value, 'link');
            if (!url) {
                continue;
            }
            attrs.push(`href="${escapeAttr(url)}"`, 'rel="nofollow noopener noreferrer"');
            continue;
        }
        if (name === 'src') {
            const url = safeSocialUrl(value, 'image');
            if (!url) {
                continue;
            }
            attrs.push(`src="${escapeAttr(url)}"`);
            continue;
        }
        if (tag === 'input' && (name === 'checked' || name === 'disabled')) {
            attrs.push(name);
            continue;
        }
        if (tag === 'input' && name === 'type') {
            if (value.toLowerCase() === 'checkbox') {
                attrs.push('type="checkbox"');
            }
            continue;
        }
        if (name === 'open') {
            attrs.push('open');
            continue;
        }
        if (['width', 'height', 'colspan', 'rowspan'].includes(name)) {
            if (!/^\d{1,4}$/.test(value)) {
                continue;
            }
            attrs.push(`${name}="${value}"`);
            continue;
        }
        if (name === 'align') {
            if (!['left', 'center', 'right'].includes(value.toLowerCase())) {
                continue;
            }
            attrs.push(`align="${value.toLowerCase()}"`);
            continue;
        }
        if (name === 'class' && tag === 'code') {
            if (!/^language-[a-z0-9+#-]{1,30}$/i.test(value)) {
                continue;
            }
            attrs.push(`class="${escapeAttr(value)}"`);
            continue;
        }
        attrs.push(`${name}="${escapeAttr(value.slice(0, 200))}"`);
    }

    return attrs.length ? ` ${attrs.join(' ')}` : '';
}

export function sanitizeSocialHtml(html) {
    if (typeof html !== 'string' || !html.trim()) {
        return '';
    }

    const cleaned = stripDangerousHtml(html);
    const tagPattern = /<(\/?)([A-Za-z][A-Za-z0-9-]*)\b([^>]*)>/g;
    const stack = [];
    let output = '';
    let lastIndex = 0;
    let match;

    while ((match = tagPattern.exec(cleaned))) {
        output += escapeHtml(cleaned.slice(lastIndex, match.index));
        const closing = match[1] === '/';
        const tag = match[2].toLowerCase();
        const rawAttrs = match[3] || '';

        if (!ALLOWED_TAGS.has(tag)) {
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
            output += `<${tag}${sanitizeAttributes(tag, rawAttrs)}>`;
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

export function cleanSocialText(value, maxLength) {
    if (typeof value !== 'string') {
        return null;
    }
    const cleaned = value
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim();
    return cleaned ? cleaned.slice(0, maxLength) : null;
}

export function sanitizeCommentHtml(body) {
    const text = cleanSocialText(body, 1000);
    if (!text) {
        return '';
    }
    const linkPattern = /(https?:\/\/[^\s<]+)/gi;
    let output = '';
    let lastIndex = 0;
    let match;

    while ((match = linkPattern.exec(text))) {
        output += escapeHtml(text.slice(lastIndex, match.index));
        const url = safeSocialUrl(match[0], 'link');
        output += url
            ? `<a href="${escapeAttr(url)}" rel="nofollow noopener noreferrer">${escapeHtml(match[0])}</a>`
            : escapeHtml(match[0]);
        lastIndex = match.index + match[0].length;
    }
    output += escapeHtml(text.slice(lastIndex));
    return output;
}

export { ALLOWED_TAGS };
