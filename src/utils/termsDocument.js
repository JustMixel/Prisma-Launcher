// Parser puro del documento de términos: sin imports de Vite, para poder
// probarlo en Node y reutilizarlo cuando exista un visor de documentos.
export function parseTermsDocument(text)
{
    const blocks = [];
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    let paragraph = [];

    function flushParagraph()
    {
        if (paragraph.length === 0) {
            return;
        }
        blocks.push({ type: "text", text: paragraph.join(" ") });
        paragraph = [];
    }

    lines.forEach((rawLine) => {
        const line = rawLine.trim();
        if (!line) {
            flushParagraph();
            return;
        }

        if (blocks.length === 0) {
            blocks.push({ type: "title", text: line });
            return;
        }

        if (/^\d+\.\s/.test(line)) {
            flushParagraph();
            blocks.push({ type: "heading", text: line });
            return;
        }

        if (/^[-*]\s/.test(line)) {
            flushParagraph();
            blocks.push({ type: "bullet", text: line.replace(/^[-*]\s+/, "") });
            return;
        }

        if (/^(versión del documento|document version|vigente desde|effective)\b/i.test(line)) {
            flushParagraph();
            blocks.push({ type: "meta", text: line });
            return;
        }

        if (/^(contacto|contact)\b/i.test(line)) {
            flushParagraph();
            blocks.push({ type: "contact", text: line });
            return;
        }

        paragraph.push(line);
    });

    flushParagraph();
    return blocks;
}
