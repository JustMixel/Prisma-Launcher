import { useCallback, useEffect, useRef, useState } from "react";

// Ventana flotante para los diálogos del launcher: arrastre desde la cabecera
// y redimensionado desde los ocho bordes/esquinas. El panel sigue centrado por
// el overlay (flex) y el desplazamiento se aplica con left/top relativos, así
// que no se crea un containing block para los position: fixed internos. Al
// redimensionar desde el oeste o el norte se compensa el recentrado del flex
// para que el borde opuesto quede quieto.

const VIEWPORT_MARGIN = 12;
const MIN_VISIBLE_X = 140;
const MIN_VISIBLE_Y = 48;
const CURSORS = {
    n: "ns-resize",
    s: "ns-resize",
    e: "ew-resize",
    w: "ew-resize",
    ne: "nesw-resize",
    sw: "nesw-resize",
    nw: "nwse-resize",
    se: "nwse-resize"
};

function viewportSize()
{
    return { width: window.innerWidth, height: window.innerHeight };
}

function clamp(value, min, max)
{
    return Math.min(max, Math.max(min, value));
}

// Posición/tamaño recordados por ventana (clave estable por caller). Lo
// guardado se valida entero: cualquier basura vuelve al default centrado.
function loadStoredWindow(storageKey)
{
    if (!storageKey) {
        return null;
    }
    try {
        const parsed = JSON.parse(localStorage.getItem(`prisma-window-${storageKey}`) || "null");
        if (!parsed || typeof parsed !== "object") {
            return null;
        }
        const offset = parsed.offset && typeof parsed.offset === "object" ? parsed.offset : null;
        const size = parsed.size && typeof parsed.size === "object" ? parsed.size : null;
        const validOffset = offset && Number.isFinite(offset.x) && Number.isFinite(offset.y)
            ? { x: offset.x, y: offset.y }
            : { x: 0, y: 0 };
        const validSize = size && Number.isFinite(size.width) && Number.isFinite(size.height)
            ? { width: size.width, height: size.height }
            : null;
        return { offset: validOffset, size: validSize };
    } catch {
        return null;
    }
}

// Posición compartida entre todos los diálogos: al abrir uno sin posición
// propia aparece exactamente donde quedó el último que se movió.
const GLOBAL_POSITION_KEY = "prisma-window-last-position";

function loadGlobalPosition()
{
    try {
        const parsed = JSON.parse(localStorage.getItem(GLOBAL_POSITION_KEY) || "null");
        if (!parsed || !Number.isFinite(parsed.x) || !Number.isFinite(parsed.y)) {
            return null;
        }
        return { x: parsed.x, y: parsed.y };
    } catch {
        return null;
    }
}

function saveGlobalPosition(x, y)
{
    try {
        localStorage.setItem(GLOBAL_POSITION_KEY, JSON.stringify({ x, y }));
    } catch {
        // almacenamiento no disponible: la próxima ventana arranca centrada
    }
}

export function useFloatingWindow({ initialWidth = null, initialHeight = null, minWidth = 360, minHeight = 220, storageKey = null } = {})
{
    const panelRef = useRef(null);
    const [size, setSize] = useState(() => {
        const stored = loadStoredWindow(storageKey);
        if (stored?.size) {
            const viewport = typeof window === "undefined" ? { width: 1440, height: 900 } : viewportSize();
            return {
                width: clamp(stored.size.width, Math.min(minWidth, viewport.width - VIEWPORT_MARGIN * 2), viewport.width - VIEWPORT_MARGIN * 2),
                height: clamp(stored.size.height, Math.min(minHeight, viewport.height - VIEWPORT_MARGIN * 2), viewport.height - VIEWPORT_MARGIN * 2)
            };
        }
        if (initialWidth === null || initialHeight === null) {
            return null;
        }
        const viewport = typeof window === "undefined" ? { width: 1440, height: 900 } : viewportSize();
        return {
            width: Math.min(initialWidth, viewport.width - VIEWPORT_MARGIN * 2),
            height: Math.min(initialHeight, viewport.height - VIEWPORT_MARGIN * 2)
        };
    });
    const [offset, setOffset] = useState(() => loadStoredWindow(storageKey)?.offset || { x: 0, y: 0 });
    const offsetRef = useRef(offset);
    const sizeRef = useRef(size);
    const dragRef = useRef(null);
    const resizeRef = useRef(null);

    const handlePointerMove = useCallback((event) => {
        const drag = dragRef.current;
        if (drag) {
            const viewport = viewportSize();
            const nextX = drag.originX + (event.clientX - drag.startX);
            const nextY = drag.originY + (event.clientY - drag.startY);
            const nextOffset = {
                x: clamp(
                    nextX,
                    MIN_VISIBLE_X - drag.width - drag.baseLeft,
                    viewport.width - MIN_VISIBLE_X - drag.baseLeft
                ),
                y: clamp(
                    nextY,
                    -drag.baseTop,
                    viewport.height - MIN_VISIBLE_Y - drag.baseTop
                )
            };
            offsetRef.current = nextOffset;
            setOffset(nextOffset);
            return;
        }

        const resize = resizeRef.current;
        if (!resize) {
            return;
        }

        const viewport = viewportSize();
        const dx = event.clientX - resize.startX;
        const dy = event.clientY - resize.startY;
        const maxWidth = viewport.width - VIEWPORT_MARGIN * 2;
        const maxHeight = viewport.height - VIEWPORT_MARGIN * 2;

        let width = resize.width;
        let height = resize.height;
        let left = resize.left;
        let top = resize.top;

        if (resize.edge.includes("e")) {
            width = resize.width + dx;
        }
        if (resize.edge.includes("s")) {
            height = resize.height + dy;
        }
        if (resize.edge.includes("w")) {
            width = resize.width - dx;
        }
        if (resize.edge.includes("n")) {
            height = resize.height - dy;
        }

        width = clamp(width, Math.min(minWidth, maxWidth), maxWidth);
        height = clamp(height, Math.min(minHeight, maxHeight), maxHeight);

        if (resize.edge.includes("w")) {
            left = resize.left + (resize.width - width);
        }
        if (resize.edge.includes("n")) {
            top = resize.top + (resize.height - height);
        }

        left = clamp(left, VIEWPORT_MARGIN - width + MIN_VISIBLE_X, viewport.width - MIN_VISIBLE_X);
        top = clamp(top, VIEWPORT_MARGIN, viewport.height - MIN_VISIBLE_Y);

        const baseLeft = (viewport.width - width) / 2;
        const baseTop = (viewport.height - height) / 2;
        sizeRef.current = { width, height };
        offsetRef.current = { x: left - baseLeft, y: top - baseTop };
        setSize({ width, height });
        setOffset(offsetRef.current);
    }, [minWidth, minHeight]);

    const handlePointerUp = useCallback(() => {
        if (!dragRef.current && !resizeRef.current) {
            return;
        }
        dragRef.current = null;
        resizeRef.current = null;
        if (storageKey) {
            try {
                localStorage.setItem(
                    `prisma-window-${storageKey}`,
                    JSON.stringify({ offset: offsetRef.current, size: sizeRef.current })
                );
            } catch {
                // almacenamiento no disponible: la ventana igual se mueve
            }
        }
        // Todas las ventanas comparten la última posición absoluta: el próximo
        // diálogo sin posición propia aparece exactamente donde quedó este.
        if (panelRef.current) {
            const rect = panelRef.current.getBoundingClientRect();
            saveGlobalPosition(rect.left, rect.top);
        }
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerUp);
    }, [handlePointerMove]);

    // Al montar: si el diálogo no tiene posición propia, hereda la última
    // posición usada por cualquier otro diálogo; después se ajusta lo mínimo
    // para seguir siendo visible en la ventana actual.
    useEffect(() => {
        if (!panelRef.current) {
            return;
        }
        const viewport = viewportSize();
        const rect = panelRef.current.getBoundingClientRect();
        const baseLeft = rect.left - offsetRef.current.x;
        const baseTop = rect.top - offsetRef.current.y;
        const own = storageKey ? loadStoredWindow(storageKey) : null;
        let left = rect.left;
        let top = rect.top;
        if (!own) {
            const last = loadGlobalPosition();
            if (last) {
                left = last.x;
                top = last.y;
            }
        }
        let dx = 0;
        let dy = 0;
        if (left < VIEWPORT_MARGIN) {
            dx = VIEWPORT_MARGIN - left;
        } else if (left + rect.width > viewport.width - VIEWPORT_MARGIN) {
            dx = (viewport.width - VIEWPORT_MARGIN) - (left + rect.width);
        }
        if (top < VIEWPORT_MARGIN) {
            dy = VIEWPORT_MARGIN - top;
        } else if (top + rect.height < MIN_VISIBLE_Y) {
            dy = MIN_VISIBLE_Y - (top + rect.height);
        }
        const next = { x: left + dx - baseLeft, y: top + dy - baseTop };
        if (next.x !== offsetRef.current.x || next.y !== offsetRef.current.y) {
            offsetRef.current = next;
            setOffset(next);
        }
    }, [storageKey]);

    useEffect(() => () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
    }, [handlePointerMove, handlePointerUp]);

    const listen = useCallback(() => {
        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", handlePointerUp);
    }, [handlePointerMove, handlePointerUp]);

    const startDrag = useCallback((event) => {
        if (event.button !== 0 || !panelRef.current) {
            return;
        }
        if (event.target.closest("button, input, select, textarea, a, [data-no-drag]")) {
            return;
        }
        const rect = panelRef.current.getBoundingClientRect();
        dragRef.current = {
            startX: event.clientX,
            startY: event.clientY,
            originX: offset.x,
            originY: offset.y,
            baseLeft: rect.left - offset.x,
            baseTop: rect.top - offset.y,
            width: rect.width,
            height: rect.height
        };
        document.body.style.cursor = "move";
        document.body.style.userSelect = "none";
        listen();
        event.preventDefault();
    }, [offset.x, offset.y, listen]);

    const startResize = useCallback((event, edge) => {
        if (event.button !== 0 || !panelRef.current) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const rect = panelRef.current.getBoundingClientRect();
        resizeRef.current = {
            edge,
            startX: event.clientX,
            startY: event.clientY,
            width: rect.width,
            height: rect.height,
            left: rect.left,
            top: rect.top
        };
        document.body.style.cursor = CURSORS[edge] || "default";
        document.body.style.userSelect = "none";
        listen();
    }, [listen]);

    const style = {
        position: "relative",
        left: `${offset.x}px`,
        top: `${offset.y}px`,
        ...(size ? { width: `${size.width}px`, height: `${size.height}px` } : {})
    };

    return { panelRef, style, startDrag, startResize, size };
}

export default useFloatingWindow;
