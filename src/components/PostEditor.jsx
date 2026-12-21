import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import { createSocialPost, mapApiError, updateSocialPost } from "../utils/creatorApi.js";
import {
    htmlToMarkdown,
    renderSocialContent,
    renderSocialHtml,
    safeSocialUrl
} from "../utils/socialRender.js";
import styles from "./PostEditor.module.css";

const VISIBILITY_OPTIONS = [
    { value: "public", labelKey: "post.visPublic", hintKey: "post.visPublicHint" },
    { value: "followers", labelKey: "post.visFollowers", hintKey: "post.visFollowersHint" },
    { value: "private", labelKey: "post.visPrivate", hintKey: "post.visPrivateHint" }
];

const MIME_OPTIONS = ["image/png", "image/jpeg", "image/webp", "image/gif"];

function imageTokenEntries(list) {
    return (Array.isArray(list) ? list : [])
        .filter((entry) => entry && entry.id && entry.url)
        .map((entry) => ({
            token: `report-image://${entry.id}`,
            url: String(entry.url),
            name: String(entry.name || entry.alt || "Imagen")
        }));
}

function escapeImageAttribute(value) {
    return String(value || "")
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

function escapeImageRegExp(value) {
    return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// El source guarda tokens cortos; la imagen real solo vive en la galería y en
// el DOM del editor visual.
function expandImageTokens(html, entries) {
    let output = String(html || "");
    entries.forEach((entry) => {
        output = output.split(`src="${entry.token}"`).join(`src="${entry.url}"`);
    });
    entries.forEach((entry) => {
        const image = `<img src="${escapeImageAttribute(entry.url)}" alt="${escapeImageAttribute(entry.name)}">`;
        output = output.split(entry.token).join(image);
    });
    return output;
}

function tokenizeImageSources(html, entries) {
    let output = String(html || "");
    entries.forEach((entry) => {
        output = output.split(`src="${entry.url}"`).join(`src="${entry.token}"`);
        output = output.split(`src="${escapeImageAttribute(entry.url)}"`).join(`src="${entry.token}"`);
    });
    return output;
}

function tokenizeImageTags(html, entries) {
    let output = String(html || "");
    entries.forEach((entry) => {
        const tokenSource = escapeImageRegExp(entry.token);
        const urlSource = escapeImageRegExp(entry.url);
        output = output.replace(new RegExp(`<img\\b[^>]*\\bsrc="${urlSource}"[^>]*>`, "gi"), entry.token);
        output = output.replace(new RegExp(`<img\\b[^>]*\\bsrc="${tokenSource}"[^>]*>`, "gi"), entry.token);
    });
    return output;
}

function expandMarkdownTokens(markdown, entries) {
    let output = String(markdown || "");
    entries.forEach((entry) => {
        const image = `<img src="${escapeImageAttribute(entry.url)}" alt="${escapeImageAttribute(entry.name)}">`;
        output = output.split(entry.token).join(image);
    });
    return output;
}

const EMPTY_ATTACHMENT_DRAFT = {
    url: "",
    alt: "",
    mime: "image/png",
    width: "",
    height: ""
};

const TOOLS = [
    { id: "bold", labelKey: "post.toolbarBold", symbol: "B" },
    { id: "italic", labelKey: "post.toolbarItalic", symbol: "I" },
    { id: "strike", labelKey: "post.toolbarStrike", symbol: "S" },
    { id: "heading", label: "Encabezado", symbol: "H2" },
    { id: "list", label: "Lista", symbol: "•" },
    { id: "ordered", label: "Lista numerada", symbol: "1." },
    { id: "task", labelKey: "post.toolbarTask", symbol: "☑" },
    { id: "quote", labelKey: "post.insertQuote", symbol: "❝" },
    { id: "code", labelKey: "post.toolbarCode", symbol: "</>" },
    { id: "link", label: "Enlace", symbol: "↗" },
    { id: "image", labelKey: "post.toolbarImage", symbol: "▧" },
    { id: "table", label: "Tabla", symbol: "▦" }
];

function parseTags(value) {
    const seen = new Set();
    const tags = [];
    for (const raw of String(value || "").split(",")) {
        const tag = raw.trim().replace(/^#+/, "").slice(0, 32);
        if (!tag || seen.has(tag.toLowerCase())) {
            continue;
        }
        seen.add(tag.toLowerCase());
        tags.push(tag);
        if (tags.length === 10) {
            break;
        }
    }
    return tags;
}

function inferMime(url) {
    if (/\.jpe?g(?:$|[?#])/i.test(url)) return "image/jpeg";
    if (/\.webp(?:$|[?#])/i.test(url)) return "image/webp";
    if (/\.gif(?:$|[?#])/i.test(url)) return "image/gif";
    return "image/png";
}

function probeImage(url) {
    return new Promise((resolve) => {
        if (typeof window === "undefined" || !window.Image) {
            resolve({ width: 0, height: 0 });
            return;
        }
        const image = new window.Image();
        let settled = false;
        const timer = window.setTimeout(() => finish(0, 0), 6000);
        function finish(width, height) {
            if (settled) {
                return;
            }
            settled = true;
            window.clearTimeout(timer);
            resolve({ width, height });
        }
        image.onload = () => finish(image.naturalWidth || 0, image.naturalHeight || 0);
        image.onerror = () => finish(0, 0);
        image.src = url;
    });
}

function initialState(initialPost, defaultFormat = null) {
    if (!initialPost) {
        return { format: defaultFormat === "html" ? "html" : "markdown", source: "" };
    }
    if (initialPost.format === "html") {
        return { format: "html", source: renderSocialHtml(initialPost.html || initialPost.source || "") };
    }
    return { format: "markdown", source: String(initialPost.source || "") };
}

function PostEditor({
    creator,
    initialPost = null,
    onPublished,
    onCancel,
    onError,
    onSubmit = null,
    heading = undefined,
    hint = undefined,
    submitLabel = undefined,
    busyLabel = undefined,
    successNotice = undefined,
    resetOnSubmit = true,
    headerFields = null,
    footerFields = null,
    showVisibility = true,
    showAttachments = true,
    allowDataImages = false,
    imageTokens = [],
    defaultFormat = null,
    ref = null
}) {
    const { t, language } = useLanguage();
    const headingText = heading ?? t("post.editorHeading");
    const hintText = hint ?? t("post.editorHint");
    const submitText = submitLabel ?? t("post.submitLabel");
    const busyText = busyLabel ?? t("post.submittingLabel");
    const successText = successNotice ?? t("post.published");
    const initial = useMemo(() => initialState(initialPost, defaultFormat), [initialPost, defaultFormat]);
    const entries = useMemo(() => imageTokenEntries(imageTokens), [imageTokens]);
    const [format, setFormat] = useState(initial.format);
    const [source, setSource] = useState(initial.source);
    const [visibility, setVisibility] = useState(initialPost?.visibility || "public");
    const [tagsText, setTagsText] = useState((initialPost?.tags || []).join(", "));
    const [attachments, setAttachments] = useState(
        Array.isArray(initialPost?.attachments)
            ? initialPost.attachments.map((entry) => ({ ...entry }))
            : []
    );
    const [attachmentDraft, setAttachmentDraft] = useState({ ...EMPTY_ATTACHMENT_DRAFT });
    const [insertMode, setInsertMode] = useState(null);
    const [linkText, setLinkText] = useState("");
    const [linkUrl, setLinkUrl] = useState("");
    const [showPreview, setShowPreview] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const textareaRef = useRef(null);
    const visualRef = useRef(null);
    const touchedRef = useRef(false);
    const savedRangeRef = useRef(null);

    function rememberCaret() {
        if (typeof window === "undefined") {
            return;
        }
        const selection = window.getSelection?.();
        if (!selection || selection.rangeCount === 0) {
            return;
        }
        const range = selection.getRangeAt(0);
        const node = visualRef.current;
        if (node && node.contains(range.commonAncestorContainer)) {
            savedRangeRef.current = range.cloneRange();
        }
    }

    useEffect(() => {
        const next = initialState(initialPost, defaultFormat);
        setFormat(next.format);
        setSource(next.source);
        setVisibility(initialPost?.visibility || "public");
        setTagsText((initialPost?.tags || []).join(", "));
        setAttachments(Array.isArray(initialPost?.attachments)
            ? initialPost.attachments.map((entry) => ({ ...entry }))
            : []);
        setInsertMode(null);
        setNotice("");
    }, [initialPost?.id]);

    useEffect(() => {
        const node = visualRef.current;
        const expanded = expandImageTokens(source, entries);
        if (format === "html" && node && node.innerHTML !== expanded) {
            node.innerHTML = expanded;
        }
    }, [format, initialPost?.id]);

    const previewHtml = useMemo(() => (format === "markdown"
        ? renderSocialContent({ format: "markdown", source: expandMarkdownTokens(source, entries) })
        : renderSocialHtml(expandImageTokens(source, entries))), [format, source, entries]);

    function caretRange() {
        const node = textareaRef.current;
        const useCaret = touchedRef.current
            || (typeof document !== "undefined" && node && node === document.activeElement);
        if (!useCaret || !node) {
            return { start: source.length, end: source.length };
        }
        const start = node.selectionStart ?? source.length;
        const end = node.selectionEnd ?? start;
        return { start, end };
    }

    function insertIntoTextarea(before, after, placeholder) {
        setShowPreview(false);
        const node = textareaRef.current;
        const { start, end } = caretRange();
        const selected = source.slice(start, end) || placeholder;
        const next = `${source.slice(0, start)}${before}${selected}${after}${source.slice(end)}`;
        setSource(next);
        touchedRef.current = true;
        requestAnimationFrame(() => {
            node?.focus();
            node?.setSelectionRange(start + before.length, start + before.length + selected.length);
        });
    }

    function insertLiteral(text) {
        setShowPreview(false);
        const node = textareaRef.current;
        const { start, end } = caretRange();
        const next = `${source.slice(0, start)}${text}${source.slice(end)}`;
        setSource(next);
        touchedRef.current = true;
        requestAnimationFrame(() => {
            node?.focus();
            const caret = start + text.length;
            node?.setSelectionRange(caret, caret);
        });
    }

    function applyHtmlInsert(html, append = false, transform = null) {
        const node = visualRef.current;
        node?.focus();
        if (node && !append && savedRangeRef.current) {
            const selection = typeof window === "undefined" ? null : window.getSelection?.();
            if (selection) {
                try {
                    selection.removeAllRanges();
                    selection.addRange(savedRangeRef.current);
                } catch {
                    savedRangeRef.current = null;
                }
            }
        }
        if (node && append) {
            node.innerHTML = `${node.innerHTML}${html}`;
        } else if (typeof document !== "undefined" && document.execCommand) {
            document.execCommand("insertHTML", false, html);
        }
        touchedRef.current = true;
        const next = node?.innerHTML || `${source}${html}`;
        setSource(transform ? transform(next) : next);
    }

    function insertHtml(html, append = false, transform = null) {
        if (showPreview) {
            setShowPreview(false);
            requestAnimationFrame(() => applyHtmlInsert(html, append, transform));
            return;
        }
        applyHtmlInsert(html, append, transform);
    }

    // Inserción de una imagen en la posición del cursor. En Markdown queda el
    // token corto (la imagen real vive en la galería); en Visual se inserta un
    // <img> real y el source guarda el token, así el base64 nunca aparece en el
    // texto editable.
    function insertImageAtCursor({ url, alt, token } = {}) {
        const raw = String(url || "").trim();
        const isDataImage = /^data:image\/(?:png|jpe?g|webp|gif|svg\+xml)(?:;base64)?,/i.test(raw);
        const safe = isDataImage && allowDataImages ? raw : safeSocialUrl(raw, "image");
        if (!safe) {
            setError(t("post.imageUrlError"));
            return false;
        }
        const text = String(alt || "").replace(/[[\]"]/g, "").trim().slice(0, 200);
        const imageToken = typeof token === "string" && /^report-image:\/\/[A-Za-z0-9_-]{1,64}$/.test(token)
            ? token
            : null;
        setError("");
        setNotice("");
        if (format === "markdown") {
            insertLiteral(imageToken || `![${text || "Imagen"}](${safe})`);
            return true;
        }
        const localEntries = imageToken
            ? [...entries.filter((entry) => entry.token !== imageToken), { token: imageToken, url: safe, name: text || "Imagen" }]
            : entries;
        const html = `<img src="${safe.replace(/"/g, "&quot;")}" alt="${text.replace(/"/g, "&quot;")}">`;
        insertHtml(html, !touchedRef.current, (value) => tokenizeImageSources(value, localEntries));
        return true;
    }

    function removeImageFromSource(url) {
        const raw = String(url || "").trim();
        if (!raw) {
            return;
        }
        const entry = entries.find((item) => item.url === raw);
        const token = entry?.token || "";
        const matches = (value) => value === raw || (token && value === token);
        if (visualRef.current) {
            const node = visualRef.current;
            node.querySelectorAll("img").forEach((image) => {
                if (matches(String(image.getAttribute("src") || ""))) {
                    image.remove();
                }
            });
            setSource(tokenizeImageSources(node.innerHTML, entries));
            return;
        }
        const escapedUrl = escapeImageRegExp(raw);
        const escapedToken = token ? escapeImageRegExp(token) : "";
        setSource((current) => {
            let next = current
                .replace(new RegExp(`!\\[[^\\]]*\\]\\(${escapedUrl}\\)`, "g"), "")
                .replace(new RegExp(`<img[^>]*src="${escapedUrl}"[^>]*>`, "gi"), "");
            if (escapedToken) {
                next = next.replace(new RegExp(escapedToken, "g"), "");
            }
            return next;
        });
    }

    useImperativeHandle(ref, () => ({
        insertImage: (image) => insertImageAtCursor(image),
        removeImage: (url) => removeImageFromSource(url),
        focus: () => {
            setShowPreview(false);
            requestAnimationFrame(() => {
                (format === "markdown" ? textareaRef.current : visualRef.current)?.focus();
            });
        }
    }));

    function insertLink() {
        const url = safeSocialUrl(linkUrl, "link");
        if (!url) {
            setError(t("post.linkUrlError"));
            return;
        }
        const text = linkText.trim() || url;
        if (format === "markdown") {
            insertIntoTextarea("[", `](${url})`, text);
        } else {
            insertHtml(`<a href="${url}">${text.replace(/</g, "&lt;")}</a>`);
        }
        setLinkText("");
        setLinkUrl("");
        setInsertMode(null);
        setError("");
    }

    function insertImageLink() {
        const url = safeSocialUrl(linkUrl, "image");
        if (!url) {
            setError(t("post.imageUrlErrorShort"));
            return;
        }
        const alt = linkText.trim().replace(/]/g, "");
        if (format === "markdown") {
            insertIntoTextarea("![", `](${url})`, alt || "Imagen");
        } else {
            insertHtml(`<img src="${url}" alt="${alt.replace(/"/g, "&quot;")}">`);
        }
        setLinkText("");
        setLinkUrl("");
        setInsertMode(null);
        setError("");
    }

    function runTool(tool) {
        setNotice("");
        if (tool === "link" || tool === "image") {
            setInsertMode((current) => current === tool ? null : tool);
            setLinkText("");
            setLinkUrl("");
            return;
        }
        if (format === "html") {
            if (tool === "bold") {
                visualRef.current?.focus();
                document.execCommand?.("bold");
                setSource(visualRef.current?.innerHTML || source);
                return;
            }
            if (tool === "italic") {
                visualRef.current?.focus();
                document.execCommand?.("italic");
                setSource(visualRef.current?.innerHTML || source);
                return;
            }
            if (tool === "strike") {
                visualRef.current?.focus();
                document.execCommand?.("strikeThrough");
                setSource(visualRef.current?.innerHTML || source);
                return;
            }
            const htmlByTool = {
                heading: `<h2>${t("post.insertHeading")}</h2>`,
                list: `<ul><li>${t("post.insertItem")}</li></ul>`,
                ordered: `<ol><li>${t("post.insertItem")}</li></ol>`,
                task: `<ul><li><input type="checkbox" disabled> ${t("post.insertTask")}</li></ul>`,
                quote: `<blockquote>${t("post.insertQuote")}</blockquote>`,
                code: `<pre><code class="language-js">${t("post.insertCode")}</code></pre>`,
                table: `<table><thead><tr><th>${t("post.insertColumn")}</th></tr></thead><tbody><tr><td>${t("post.insertValue")}</td></tr></tbody></table>`
            };
            insertHtml(htmlByTool[tool] || "");
            return;
        }

        const markdownByTool = {
            bold: ["**", "**", t("post.insertText")],
            italic: ["*", "*", t("post.insertText")],
            strike: ["~~", "~~", t("post.insertText")],
            heading: ["## ", "", t("post.insertHeading")],
            list: ["- ", "", t("post.insertItem")],
            ordered: ["1. ", "", t("post.insertItem")],
            task: ["- [ ] ", "", t("post.insertTask")],
            quote: ["> ", "", t("post.insertQuote")],
            code: ["```js\n", "\n```", t("post.insertCode")],
            table: [`| ${t("post.insertColumn")} | ${t("post.insertValue")} |\n| --- | --- |\n| `, ` | ${t("post.insertData")} |\n`, t("post.insertData")]
        };
        const snippet = markdownByTool[tool];
        if (snippet) {
            insertIntoTextarea(snippet[0], snippet[1], snippet[2]);
        }
    }

    function switchMode(next) {
        if (next === format) {
            return;
        }
        setShowPreview(false);
        if (next === "markdown") {
            setSource(htmlToMarkdown(tokenizeImageTags(source, entries)));
        } else {
            setSource(tokenizeImageSources(
                renderSocialContent({ format: "markdown", source: expandMarkdownTokens(source, entries) }),
                entries
            ));
        }
        setFormat(next);
        setInsertMode(null);
        setError("");
    }

    async function addAttachment() {
        const url = safeSocialUrl(attachmentDraft.url, "image");
        if (!url) {
            setError(t("post.imageUrlErrorShort"));
            return;
        }
        if (attachments.length >= 8) {
            setError(t("post.maxImagesError"));
            return;
        }
        setError("");
        const probed = await probeImage(url);
        const width = Number(attachmentDraft.width) || probed.width;
        const height = Number(attachmentDraft.height) || probed.height;
        if (!Number.isInteger(width) || !Number.isInteger(height)
            || width < 1 || height < 1 || width > 8192 || height > 8192) {
            setError(t("post.imageSizeError"));
            return;
        }
        const entry = {
            kind: "image",
            url,
            mime: attachmentDraft.mime || inferMime(url),
            alt: attachmentDraft.alt.trim().slice(0, 200),
            width,
            height
        };
        setAttachments((current) => [...current, entry]);
        setAttachmentDraft({ ...EMPTY_ATTACHMENT_DRAFT });
        setNotice("Imagen agregada como adjunto.");
    }

    function removeAttachment(index) {
        setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index));
    }

    async function handlePublish(event) {
        event.preventDefault();
        if (busy) {
            return;
        }
        const tags = parseTags(tagsText);
        if (!source.trim()) {
            setError(t("post.emptyContentError"));
            return;
        }
        if (tags.length === 0 && tagsText.trim()) {
            setError(t("post.invalidTagsError"));
            return;
        }
        if (attachments.length > 8) {
            setError(t("post.maxImagesError"));
            return;
        }

        setBusy(true);
        setError("");
        setNotice("");
        try {
            const payload = {
                creator,
                source,
                format,
                visibility: showVisibility ? visibility : "public",
                tags,
                attachments: showAttachments ? attachments : []
            };
            if (typeof onSubmit === "function") {
                await onSubmit(payload);
                if (resetOnSubmit) {
                    setSource("");
                    setVisibility("public");
                    setTagsText("");
                    setAttachments([]);
                    setShowPreview(false);
                    if (visualRef.current) {
                        visualRef.current.innerHTML = "";
                    }
                }
                setNotice(successText);
                return;
            }
            const result = initialPost
                ? await updateSocialPost(initialPost.id, payload)
                : await createSocialPost(payload);
            const published = result?.post || result;
            onPublished?.(published);
            if (initialPost) {
                setNotice("Publicación actualizada.");
            } else {
                setSource("");
                setVisibility("public");
                setTagsText("");
                setAttachments([]);
                setShowPreview(false);
                if (visualRef.current) {
                    visualRef.current.innerHTML = "";
                }
                setNotice("Publicación publicada.");
            }
        } catch (publishError) {
            const message = mapApiError(publishError);
            setError(message);
            onError?.(message);
        } finally {
            setBusy(false);
        }
    }

    const visibilityHint = VISIBILITY_OPTIONS.find((entry) => entry.value === visibility)?.hint || "";

    return (
        <form className={styles.editor} onSubmit={handlePublish}>
            {headerFields}

            <div className={styles.editorHeader}>
                <div>
                    <h2>{headingText}</h2>
                    <p className={styles.sectionHint}>{hintText}</p>
                </div>
                <div className={styles.editorModeSwitch} role="group" aria-label={t("post.editorModeAria")}>
                    <button
                        type="button"
                        className={`${styles.modeButton} ${format === "markdown" ? styles.modeActive : ""}`}
                        aria-pressed={format === "markdown"}
                        onClick={() => switchMode("markdown")}
                    >
                        Markdown
                    </button>
                    <button
                        type="button"
                        className={`${styles.modeButton} ${format === "html" ? styles.modeActive : ""}`}
                        aria-pressed={format === "html"}
                        onClick={() => switchMode("html")}
                    >
                        Visual
                    </button>
                </div>
            </div>

            <div className={styles.editorToolbar} role="toolbar" aria-label={t("post.editorToolsAria")}>
                {TOOLS.map((tool) => (
                    <button
                        key={tool.id}
                        type="button"
                        className={styles.toolButton}
                        title={tool.labelKey ? t(tool.labelKey) : tool.label}
                        aria-label={tool.labelKey ? t(tool.labelKey) : tool.label}
                        onClick={() => runTool(tool.id)}
                    >
                        {tool.symbol}
                    </button>
                ))}
                <button
                    type="button"
                    className={`${styles.toolButton} ${showPreview ? styles.modeActive : ""}`}
                    aria-pressed={showPreview}
                    title={showPreview ? t("post.backToText") : t("post.viewRendered")}
                    onClick={() => setShowPreview((value) => !value)}
                >
                    {showPreview ? "Editar" : "Vista previa"}
                </button>
            </div>

            {insertMode && (
                <div className={styles.insertPanel}>
                    <input
                        className={styles.editorInput}
                        value={linkText}
                        onChange={(event) => setLinkText(event.target.value)}
                        placeholder={insertMode === "link" ? t("post.linkText") : t("post.altText")}
                        aria-label={insertMode === "link" ? t("post.linkText") : t("post.altText")}
                    />
                    <input
                        className={styles.editorInput}
                        value={linkUrl}
                        onChange={(event) => setLinkUrl(event.target.value)}
                        placeholder={insertMode === "link" ? "https://..." : "https://.../imagen.png"}
                        aria-label="URL"
                    />
                    <button type="button" className={styles.secondaryButton} onClick={insertMode === "link" ? insertLink : insertImageLink}>
                        Insertar
                    </button>
                    <button type="button" className={styles.textButton} onClick={() => setInsertMode(null)}>Cancelar</button>
                </div>
            )}

            <div className={styles.editorFields}>
                <div className={showPreview ? styles.editorPaneHidden : styles.editorPane}>
                    {format === "markdown"
                        ? (
                            <textarea
                                ref={textareaRef}
                                className={styles.editorTextarea}
                                value={source}
                                rows={9}
                                placeholder={t("post.contentPlaceholder")}
                                aria-label={t("post.contentMarkdownAria")}
                                onChange={(event) => { setSource(event.target.value); setNotice(""); }}
                                onFocus={() => { touchedRef.current = true; }}
                            />
                        )
                        : (
                            <div
                                ref={visualRef}
                                className={styles.visualEditor}
                                contentEditable
                                suppressContentEditableWarning
                                role="textbox"
                                aria-multiline="true"
                                aria-label={t("post.contentVisualAria")}
                                data-placeholder={t("post.contentPlaceholder")}
                                onInput={(event) => {
                                    setSource(tokenizeImageSources(event.currentTarget.innerHTML, entries));
                                    setNotice("");
                                    rememberCaret();
                                }}
                                onBlur={() => {
                                    rememberCaret();
                                    setSource((current) => tokenizeImageSources(renderSocialHtml(expandImageTokens(current, entries)), entries));
                                }}
                                onFocus={() => { touchedRef.current = true; }}
                                onKeyUp={rememberCaret}
                                onMouseUp={rememberCaret}
                            />
                        )}
                </div>

                {showPreview && (
                    <div className={styles.previewPane} role="region" aria-label={t("post.previewAria")}>
                        <span className={styles.previewLabel}>Vista previa</span>
                        <div className={styles.richContent} dangerouslySetInnerHTML={{ __html: previewHtml }} />
                    </div>
                )}
            </div>

            <div className={showVisibility ? styles.editorRow : `${styles.editorRow} ${styles.editorRowTagsOnly}`}>
                {showVisibility && (
                    <>
                        <label className={styles.fieldLabel}>
                            Visibilidad
                            <select
                                className={styles.editorSelect}
                                value={visibility}
                                onChange={(event) => setVisibility(event.target.value)}
                            >
                                {VISIBILITY_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>{t(option.labelKey)}</option>
                                ))}
                            </select>
                        </label>
                        <span className={styles.sectionHint}>{visibilityHint}</span>
                    </>
                )}
                <label className={styles.fieldLabel}>
                    Etiquetas
                    <input
                        className={styles.editorInput}
                        value={tagsText}
                        onChange={(event) => setTagsText(event.target.value)}
                        placeholder="Prisma, avances, mods"
                        aria-label={t("post.tagsAria")}
                    />
                </label>
            </div>

            {showAttachments && (
                <div className={styles.attachmentForm}>
                    <span className={styles.previewLabel}>{t("post.attachedImages")}</span>
                    <div className={styles.attachmentFields}>
                        <input
                            className={styles.editorInput}
                            value={attachmentDraft.url}
                            onChange={(event) => setAttachmentDraft((current) => ({
                                ...current,
                                url: event.target.value,
                                mime: current.mime === inferMime(current.url) ? inferMime(event.target.value) : current.mime
                            }))}
                            placeholder={t("post.imageUrlPlaceholder")}
                            aria-label={t("post.imageUrlAria")}
                        />
                        <input
                            className={styles.editorInput}
                            value={attachmentDraft.alt}
                            maxLength={200}
                            onChange={(event) => setAttachmentDraft((current) => ({ ...current, alt: event.target.value }))}
                            placeholder={t("post.altText")}
                            aria-label="Texto alternativo de la imagen"
                        />
                        <select
                            className={styles.editorSelect}
                            value={attachmentDraft.mime}
                            onChange={(event) => setAttachmentDraft((current) => ({ ...current, mime: event.target.value }))}
                            aria-label={t("post.imageMimeAria")}
                        >
                            {MIME_OPTIONS.map((mime) => <option key={mime} value={mime}>{mime}</option>)}
                        </select>
                        <input
                            className={styles.editorInput}
                            type="number"
                            min="1"
                            max="8192"
                            value={attachmentDraft.width}
                            onChange={(event) => setAttachmentDraft((current) => ({ ...current, width: event.target.value }))}
                            placeholder="Ancho"
                            aria-label={t("post.imageWidthAria")}
                        />
                        <input
                            className={styles.editorInput}
                            type="number"
                            min="1"
                            max="8192"
                            value={attachmentDraft.height}
                            onChange={(event) => setAttachmentDraft((current) => ({ ...current, height: event.target.value }))}
                            placeholder="Alto"
                            aria-label={t("post.imageHeightAria")}
                        />
                        <button type="button" className={styles.secondaryButton} onClick={addAttachment}>Agregar imagen</button>
                    </div>
                    {attachments.length > 0 && (
                        <ul className={styles.attachmentList}>
                            {attachments.map((entry, index) => (
                                <li key={entry.id || `${entry.url}-${index}`} className={styles.attachmentEntry}>
                                    <img className={styles.attachmentThumb} src={entry.url} alt={entry.alt || ""} loading="lazy" />
                                    <span className={styles.attachmentMeta}>
                                        {entry.alt || "Imagen"} · {entry.width}×{entry.height}
                                    </span>
                                    <button type="button" className={styles.textButton} onClick={() => removeAttachment(index)}>Quitar</button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}

            {footerFields}

            {error && <p className={styles.editorError} role="alert">{error}</p>}
            {notice && <p className={styles.editorNotice}>{notice}</p>}

            <div className={styles.editorActions}>
                <span className={styles.sectionHint}>{source.length} caracteres · {parseTags(tagsText).length}/10 etiquetas</span>
                <button type="button" className={styles.secondaryButton} onClick={onCancel || (() => {
                    setSource("");
                    setTagsText("");
                    setAttachments([]);
                })}>
                    Cancelar
                </button>
                <button type="submit" className={styles.primaryButton} disabled={busy}>
                    {busy ? busyText : initialPost ? t("modconfig.save") : submitText}
                </button>
            </div>
        </form>
    );
}

export default PostEditor;
