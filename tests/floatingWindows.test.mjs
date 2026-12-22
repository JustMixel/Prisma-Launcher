import { readFileSync } from "node:fs";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) {
            console.log(`   ${detail}`);
        }
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const hook = source("../src/hooks/useFloatingWindow.js");
const handles = source("../src/components/ResizeHandles.jsx");
const handlesCss = source("../src/components/ResizeHandles.module.css");
const dragBar = source("../src/components/DialogDragBar.jsx");
const fileDialog = source("../src/components/CustomFileDialog.jsx");
const fileCss = source("../src/components/CustomFileDialog.module.css");
const community = source("../src/components/Community.jsx");
const postCard = source("../src/components/PostCard.jsx");
const userProfile = source("../src/components/UserProfile.jsx");
const userProfileCss = source("../src/components/UserProfile.module.css");
const testingReports = source("../src/components/UpdateMod/TestingReports.jsx");

record("useFloatingWindow exporta arrastre y redimensionado",
    hook.includes("export function useFloatingWindow")
    && hook.includes("const startDrag = useCallback")
    && hook.includes("const startResize = useCallback")
    && hook.includes('window.addEventListener("pointermove"')
    && hook.includes("panelRef")
    && hook.includes("return { panelRef, style, startDrag, startResize, size };"));

record("el panel flotante se posiciona sin transform y respeta el viewport",
    hook.includes('position: "relative"')
    && hook.includes("left: `${offset.x}px`")
    && !hook.includes("transform:")
    && hook.includes("MIN_VISIBLE_X")
    && hook.includes("MIN_VISIBLE_Y")
    && hook.includes("Math.min(initialWidth, viewport.width - VIEWPORT_MARGIN * 2)"));

record("el redimensionado compensa el recentrado y no baja del mínimo",
    hook.includes("clamp(width, Math.min(minWidth, maxWidth), maxWidth)")
    && hook.includes("clamp(height, Math.min(minHeight, maxHeight), maxHeight)")
    && hook.includes("const baseLeft = (viewport.width - width) / 2")
    && hook.includes("offsetRef.current = { x: left - baseLeft, y: top - baseTop }"));

record("la posición y el tamaño se recuerdan entre sesiones por clave de ventana",
    hook.includes("loadStoredWindow(storageKey)")
    && hook.includes("prisma-window-${storageKey}")
    && userProfile.includes('storageKey: "user-profile-detail"')
    && testingReports.includes('storageKey: "testing-compose"'));

record("ResizeHandles cubre los ocho bordes y esquinas",
    handles.includes('const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"]')
    && handles.includes("onPointerDown={(event) => onResizeStart(event, edge)}")
    && handlesCss.includes("cursor: nwse-resize")
    && handlesCss.includes("cursor: nesw-resize")
    && handlesCss.includes("cursor: ns-resize")
    && handlesCss.includes("cursor: ew-resize"));

record("DialogDragBar ofrece una franja de arrastre reutilizable",
    dragBar.includes("onPointerDown={onPointerDown}")
    && dragBar.includes("styles[\"grip\"]"));

record("el diálogo de archivos usa la ventana flotante y respeta el mínimo",
    fileDialog.includes("useFloatingWindow({ initialWidth: 760, initialHeight: 520")
    && fileDialog.includes("style={floating.style}")
    && fileDialog.includes("<ResizeHandles onResizeStart={floating.startResize} />")
    && fileDialog.includes("onPointerDown={floating.startDrag}")
    && fileDialog.includes("minWidth: 460"));

record("el explorador muestra miniaturas reales en lugar de iconos",
    fileDialog.includes("const IMAGE_EXTENSIONS")
    && fileDialog.includes("function ImageThumbnail")
    && fileDialog.includes('invoke("read_file_as_data_url"')
    && fileDialog.includes("new IntersectionObserver")
    && fileDialog.includes("thumb-image")
    && fileCss.includes(".thumb-image")
    && fileCss.includes("object-fit: cover"));

record("el explorador ofrece tamaños de vista y rejilla de iconos",
    fileDialog.includes("const VIEW_MODES")
    && fileDialog.includes('{ id: "xlarge", labelKey: "fileDialog.viewXLarge", thumb: 112 }')
    && fileDialog.includes('aria-label={t("fileDialog.itemSize")}')
    && fileDialog.includes("styles[\"file-grid\"]")
    && fileDialog.includes("styles[\"file-tile\"]")
    && fileCss.includes(".file-grid")
    && fileCss.includes("--thumb-size")
    && fileCss.includes(".file-tile-name"));

record("el explorador incluye panel de vista previa grande",
    fileDialog.includes("function ImagePreview")
    && fileDialog.includes("styles[\"preview-pane\"]")
    && fileDialog.includes("naturalWidth")
    && fileCss.includes(".preview-pane")
    && fileCss.includes(".preview-image"));

record("el diálogo se adapta al tamaño con container queries",
    fileCss.includes("container-type: inline-size")
    && fileCss.includes("@container (max-width: 640px)")
    && fileCss.includes("@container (max-width: 540px)"));

record("las ventanas de perfil apilan sus filas en paneles angostos",
    userProfileCss.includes("container-type: inline-size")
    && userProfileCss.includes("@container (max-width: 440px)")
    && userProfileCss.includes("flex-wrap: wrap"));

record("Community, PostCard, UserProfile y reportes usan ventanas flotantes",
    community.includes("useFloatingWindow({ initialWidth: 760")
    && postCard.includes("useFloatingWindow({ initialWidth: 460")
    && userProfile.includes("useFloatingWindow({ initialWidth: 760")
    && testingReports.includes("useFloatingWindow({ initialWidth: 1040")
    && community.includes("<ResizeHandles onResizeStart={detailWindow.startResize} />")
    && postCard.includes("<ResizeHandles onResizeStart={imageWindow.startResize} />")
    && userProfile.includes("<ResizeHandles onResizeStart={followWindow.startResize} />")
    && testingReports.includes("<ResizeHandles onResizeStart={composeWindow.startResize} />"));

if (failed) {
    process.exit(1);
}
