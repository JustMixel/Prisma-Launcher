import { readFileSync } from "node:fs";
import {
    LIBRARY_FOLDERS_KEY,
    MAX_FOLDER_NAME,
    MAX_FOLDERS,
    FOLDER_COLOR_PRESETS,
    normalizeFolderName,
    isValidFolderName,
    isValidFolderColor,
    folderColorFor,
    createFolder,
    normalizeFolder,
    normalizeFolders,
    parseStoredLibraryFolders,
    serializeLibraryFolders,
    setModFolder,
    removeModFolder,
    removeFolderFromState,
    collectFolderSubtree,
    folderChildren,
    modsInFolderSubtree,
    moveFolderToParent,
    deleteFolderFromState,
    setFolderColor,
    setFolderIcon,
    resetFolderAppearance
} from "../src/utils/libraryFolders.js";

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

// ---------------------------------------------------------------------------
// Contrato del modelo de carpetas
// ---------------------------------------------------------------------------

record("la clave de almacenamiento de carpetas está definida",
    LIBRARY_FOLDERS_KEY === "prisma-library-folders");

record("los limites de nombre y cantidad de carpetas están definidos",
    MAX_FOLDER_NAME === 60 && MAX_FOLDERS === 50);

record("normalizeFolderName recorta y valida el nombre",
    normalizeFolderName("  Base  ") === "Base"
    && normalizeFolderName("") === ""
    && normalizeFolderName("   ") === ""
    && normalizeFolderName("x".repeat(MAX_FOLDER_NAME + 1)) === "");

record("isValidFolderName acepta nombres válidos y rechaza vacíos",
    isValidFolderName("Base") === true
    && isValidFolderName("  ") === false);

record("folderColorFor devuelve un hex y es determinista por nombre",
    /^#[0-9a-f]{6}$/.test(folderColorFor("Base"))
    && folderColorFor("Base") === folderColorFor("Base"));

record("createFolder genera id, nombre y color derivado del nombre",
    (() => {
        const folder = createFolder("Base", []);
        return folder.id === "fld-1"
            && folder.name === "Base"
            && folder.color === folderColorFor("Base");
    })());

record("createFolder con ids existentes sigue generando ids únicos",
    createFolder("Base", [{ id: "fld-1" }]).id === "fld-2");

record("createFolder guarda el parentId de la carpeta contenedora",
    (() => {
        const root = createFolder("Base", []);
        const child = createFolder("Dentro", [{ id: root.id }], root.id);
        return root.parentId === null && child.parentId === root.id;
    })());

record("normalizeFolder rechaza entradas inválidas y re-deriva el color",
    normalizeFolder(null) === null
    && normalizeFolder({ id: "fld-1" }) === null
    && normalizeFolder({ id: "fld-1", name: "" }) === null
    && normalizeFolder({ id: "fld-1", name: "Base" }).color === folderColorFor("Base"));

record("la paleta predeterminada expone colores hex válidos",
    FOLDER_COLOR_PRESETS.length > 0
    && FOLDER_COLOR_PRESETS.every((color) => isValidFolderColor(color))
    && !isValidFolderColor("rojo")
    && !isValidFolderColor("#fff"));

record("normalizeFolder conserva color e imagen personalizados",
    (() => {
        const folder = normalizeFolder({ id: "fld-1", name: "Base", color: "#7aa7d8", icon: "data:image/png;base64,AA" });
        return folder.color === "#7aa7d8"
            && folder.icon === "data:image/png;base64,AA";
    })());

record("normalizeFolder descarta color inválido y vuelve al derivado",
    (() => {
        const folder = normalizeFolder({ id: "fld-1", name: "Base", color: "azul" });
        return folder.color === folderColorFor("Base") && folder.icon === null;
    })());

record("setFolderColor y setFolderIcon actualizan solo la carpeta objetivo",
    (() => {
        const folders = [
            { id: "fld-1", name: "Base" },
            { id: "fld-2", name: "Dos" }
        ];
        const colored = setFolderColor(folders, "fld-1", "#e07878");
        const iconic = setFolderIcon(colored, "fld-1", "data:image/png;base64,AA");
        return colored[0].color === "#e07878"
            && iconic[0].icon === "data:image/png;base64,AA"
            && !iconic[1].icon;
    })());

record("resetFolderAppearance devuelve color derivado y quita la imagen",
    (() => {
        const folders = [{ id: "fld-1", name: "Base", color: "#e07878", icon: "data:x" }];
        const reset = resetFolderAppearance(folders, "fld-1");
        return reset[0].color === folderColorFor("Base") && reset[0].icon === null;
    })());

record("normalizeFolders deduplica ids y respeta el límite",
    (() => {
        const list = [];
        for (let i = 0; i < MAX_FOLDERS + 5; i++) {
            list.push({ id: `fld-${i}`, name: `Carpeta ${i}` });
        }
        const result = normalizeFolders(list);
        return result.length === MAX_FOLDERS && new Set(result.map((f) => f.id)).size === MAX_FOLDERS;
    })());

record("parseStoredLibraryFolders lee carpetas y asignaciones",
    (() => {
        const stored = JSON.stringify({
            folders: [{ id: "fld-1", name: "Base" }],
            modFolders: { "mod-1": "fld-1" }
        });
        const parsed = parseStoredLibraryFolders(stored);
        return parsed.folders.length === 1
            && parsed.modFolders["mod-1"] === "fld-1"
            && parsed.folders[0].color === folderColorFor("Base");
    })());

record("parseStoredLibraryFolders tolera entrada inválida",
    (() => {
        const parsed = parseStoredLibraryFolders("no json");
        return parsed.folders.length === 0 && Object.keys(parsed.modFolders).length === 0;
    })());

record("serializeLibraryFolders y parseStoredLibraryFolders son inversos",
    (() => {
        const folders = [{ id: "fld-1", name: "Base", color: folderColorFor("Base") }];
        const modFolders = { "mod-1": "fld-1" };
        const parsed = parseStoredLibraryFolders(serializeLibraryFolders({ folders, modFolders }));
        return parsed.modFolders["mod-1"] === "fld-1";
    })());

record("serializeLibraryFolders persiste orden raíz y por carpeta",
    (() => {
        const state = {
            folders: [{ id: "fld-1", name: "Base" }],
            modFolders: { "mod-1": "fld-1" },
            order: ["folder:fld-1", "mod:mod-2"],
            folderOrders: { "fld-1": ["mod:mod-1"] }
        };
        const parsed = parseStoredLibraryFolders(serializeLibraryFolders(state));
        return parsed.order.length === 2
            && parsed.order[1] === "mod:mod-2"
            && parsed.folderOrders["fld-1"][0] === "mod:mod-1";
    })());

record("parseStoredLibraryFolders tolera orden inválido",
    (() => {
        const parsed = parseStoredLibraryFolders(JSON.stringify({
            folders: [],
            order: [1, "", "mod:mod-1", "mod:mod-1"],
            folderOrders: { "fld-1": [null, "mod:mod-2"] }
        }));
        return parsed.order.length === 1
            && parsed.folderOrders["fld-1"].length === 1;
    })());

record("setModFolder asigna y elimina la asignación",
    (() => {
        let state = setModFolder({}, "mod-1", "fld-1");
        if (state["mod-1"] !== "fld-1") return false;
        state = setModFolder(state, "mod-1", null);
        return !("mod-1" in state);
    })());

record("removeModFolder borra la asignación del mod",
    (() => {
        let state = setModFolder({}, "mod-1", "fld-1");
        state = removeModFolder(state, "mod-1");
        return !("mod-1" in state);
    })());

record("removeFolderFromState elimina la carpeta y sus asignaciones",
    (() => {
        const folders = [{ id: "fld-1", name: "Base", color: folderColorFor("Base") }, { id: "fld-2", name: "Dos" }];
        const modFolders = { "mod-1": "fld-1", "mod-2": "fld-2" };
        const next = removeFolderFromState(folders, modFolders, "fld-1");
        return next.folders.length === 1
            && next.modFolders["mod-2"] === "fld-2"
            && !("mod-1" in next.modFolders);
    })());

record("normalizeFolder conserva el parentId válido y descarta el propio id",
    (() => {
        const child = normalizeFolder({ id: "fld-2", name: "Dos", parentId: "fld-1" });
        const self = normalizeFolder({ id: "fld-2", name: "Dos", parentId: "fld-2" });
        return child.parentId === "fld-1" && self.parentId === null;
    })());

record("normalizeFolders repara padres inexistentes y ciclos",
    (() => {
        const result = normalizeFolders([
            { id: "fld-1", name: "Uno", parentId: "fld-9" },
            { id: "fld-2", name: "Dos", parentId: "fld-3" },
            { id: "fld-3", name: "Tres", parentId: "fld-2" }
        ]);
        return result[0].parentId === null
            && result[1].parentId === null
            && result[2].parentId === null;
    })());

record("collectFolderSubtree incluye descendientes en profundidad",
    (() => {
        const folders = [
            { id: "fld-1", name: "Uno" },
            { id: "fld-2", name: "Dos", parentId: "fld-1" },
            { id: "fld-3", name: "Tres", parentId: "fld-2" },
            { id: "fld-4", name: "Cuatro" }
        ];
        const subtree = collectFolderSubtree(folders, "fld-1");
        return subtree.size === 3 && subtree.has("fld-3") && !subtree.has("fld-4");
    })());

record("folderChildren separa raíz y nivel anidado",
    (() => {
        const folders = [
            { id: "fld-1", name: "Uno" },
            { id: "fld-2", name: "Dos", parentId: "fld-1" }
        ];
        return folderChildren(folders, null).length === 1
            && folderChildren(folders, "fld-1")[0].id === "fld-2";
    })());

record("moveFolderToParent anida y rechaza ciclos",
    (() => {
        const folders = [
            { id: "fld-1", name: "Uno" },
            { id: "fld-2", name: "Dos", parentId: "fld-1" }
        ];
        const nested = moveFolderToParent(folders, "fld-2", null);
        const cycle = moveFolderToParent(folders, "fld-1", "fld-2");
        return nested[1].parentId === null && cycle === folders;
    })());

record("modsInFolderSubtree lista los mods propios y de subcarpetas",
    (() => {
        const folders = [
            { id: "fld-1", name: "Uno" },
            { id: "fld-2", name: "Dos", parentId: "fld-1" }
        ];
        const modFolders = { "mod-1": "fld-1", "mod-2": "fld-2", "mod-3": "fld-9" };
        const list = modsInFolderSubtree(folders, modFolders, "fld-1");
        return list.length === 2 && list.includes("mod-2") && !list.includes("mod-3");
    })());

record("deleteFolderFromState elimina el subárbol y saca sus mods del escritorio",
    (() => {
        const state = {
            folders: [
                { id: "fld-1", name: "Uno" },
                { id: "fld-2", name: "Dos", parentId: "fld-1" },
                { id: "fld-3", name: "Tres", parentId: "fld-2" }
            ],
            modFolders: { "mod-1": "fld-3", "mod-2": "fld-1" },
            order: ["folder:fld-1", "mod:mod-9"],
            folderOrders: {
                "fld-1": ["folder:fld-2", "mod:mod-2"],
                "fld-2": ["folder:fld-3"],
                "fld-3": ["mod:mod-1"]
            }
        };
        const next = deleteFolderFromState(state, "fld-2");
        return next.folders.length === 1
            && !("mod-1" in next.modFolders)
            && next.modFolders["mod-2"] === "fld-1"
            && next.removedMods.length === 1
            && next.removedMods[0] === "mod-1"
            && !next.folderOrders["fld-2"]
            && !next.folderOrders["fld-3"]
            && next.folderOrders["fld-1"].includes("mod:mod-2")
            && !next.folderOrders["fld-1"].includes("folder:fld-2");
    })());

// ---------------------------------------------------------------------------
// Contrato de Library, LibraryCard y Home
// ---------------------------------------------------------------------------

const library = source("../src/components/Library.jsx");
const libraryCard = source("../src/components/LibraryCard.jsx");
const home = source("../src/components/Home.jsx");
const homeCss = source("../src/components/Home.module.css");
const packageJson = JSON.parse(source("../package.json"));

record("Library conserva el contrato de horas jugadas",
    library.includes("prisma-library-playtime")
    && library.includes("showPlaytime")
    && library.includes("aria-pressed={!showPlaytime}")
    && library.includes("showPlaytime={showPlaytime}"));

record("Library no expone la UI de carpetas",
    !library.includes("parseStoredLibraryFolders")
    && !library.includes("createFolder(")
    && !library.includes("folder-zone")
    && !library.includes("handleZoneDrop"));

record("Home carga, crea, renombra y elimina carpetas desde la utilidad",
    home.includes("parseStoredLibraryFolders")
    && home.includes("serializeLibraryFolders")
    && home.includes("createFolder(")
    && home.includes("normalizeFolder(")
    && home.includes("removeFolderFromState")
    && home.includes("setModFolder")
    && home.includes("removeModFolder")
    && home.includes("folderById"));

record("Home implementa arrastre real con puntero y swap de posiciones",
    home.includes("beginPointerDrag")
    && home.includes("handlePointerMove")
    && home.includes("handlePointerUp")
    && home.includes("swapEntries")
    && home.includes("insertEntry")
    && home.includes("resolveDrop")
    && home.includes("nearestInsertion")
    && !home.includes("dataTransfer"));

record("Home previsualiza el drop y distingue swap, dentro y hueco",
    home.includes("dropPreview")
    && home.includes("previewKindFor")
    && home.includes("previewInsertIndex")
    && home.includes("renderDropPlaceholder")
    && home.includes("\"into\"")
    && home.includes("\"swap\"")
    && home.includes("\"insert\"")
    && home.includes("\"parent\"")
    && home.includes("draggingKey")
    && homeCss.includes(".drop-placeholder")
    && homeCss.includes(".drop-into")
    && homeCss.includes(".drop-swap")
    && homeCss.includes(".tile-dragging")
    && homeCss.includes(".drop-invalid"));

record("Home anida carpetas y crea subcarpetas con parentId",
    home.includes("folderComposer")
    && home.includes("parentId")
    && home.includes("folderChildren")
    && home.includes("collectFolderSubtree")
    && home.includes("moveFolderBetweenParents")
    && home.includes("deleteFolderFromState")
    && home.includes("Nueva subcarpeta")
    && home.includes("applyFolderParent"));

record("Home intercala mods y carpetas en el grid del escritorio",
    home.includes("desktopEntries")
    && home.includes("orderDesktopEntries")
    && home.includes("renderFolderTile")
    && home.includes("entryKey")
    && home.includes("dragOverKey")
    && home.includes("folderState.order"));

record("Home mueve mods a carpetas, renombra, elimina y usa Delete",
    home.includes("assignModToFolder")
    && home.includes("removeMod(")
    && home.includes("openModContextMenu")
    && home.includes("handleModKeyDown")
    && home.includes("event.key === \"Delete\"")
    && home.includes("commitRenameFolder")
    && home.includes("requestDeleteFolder")
    && home.includes("confirmDeleteFolder"));

record("Home expone menú contextual de mods y carpetas",
    home.includes("Renombrar")
    && home.includes("Eliminar mod")
    && home.includes("Mover a ")
    && home.includes("Quitar de carpeta")
    && home.includes("context-menu")
    && home.includes("confirm-overlay")
    && home.includes("folderNameFor"));

record("Home crea carpetas con nombre; el color deriva del nombre",
    home.includes("handleCreateFolder")
    && home.includes("Crear nueva carpeta")
    && !home.includes("+ Nueva carpeta")
    && home.includes("renderFolderCreateComposer")
    && homeCss.includes(".folder-create-btn"));

record("Home permite personalizar color e imagen de la carpeta",
    home.includes("FOLDER_COLOR_PRESETS")
    && home.includes("changeFolderColor")
    && home.includes("changeFolderIcon")
    && home.includes("resetFolderLook")
    && home.includes("pickFolderIcon")
    && home.includes("CustomFileDialog")
    && home.includes("IMAGE_FILTERS")
    && home.includes('invoke("read_file_as_data_url"')
    && home.includes("shrinkFolderIcon")
    && !home.includes('type="file"')
    && home.includes("folder-art-img")
    && homeCss.includes(".context-menu-palette")
    && homeCss.includes(".context-menu-swatch")
    && homeCss.includes(".folder-art-img"));

record("Home muestra un icono distinto para carpetas pobladas",
    home.includes("FolderGlyph")
    && home.includes("renderFolderGlyph")
    && home.includes("folder-icon-populated")
    && homeCss.includes(".folder-icon")
    && homeCss.includes(".folder-icon-populated"));

record("Home transfiere mods a la carpeta y los saca del grid raíz",
    home.includes("!folderState.modFolders[String(item.id)]")
    && home.includes("folderEntries")
    && home.includes("String(folderState.modFolders[String(item.id)]) === parent")
    && home.includes("folderOrders")
    && home.includes("assignModToFolder"));

record("Home abre carpetas como segundo escritorio",
    home.includes("activeFolderId")
    && home.includes("openFolder")
    && home.includes("closeFolder")
    && home.includes("CARPETA ")
    && home.includes("← Escritorio")
    && home.includes("folder-watermark")
    && home.includes("folder-open")
    && homeCss.includes(".folder-watermark")
    && homeCss.includes(".folder-open")
    && homeCss.includes(".back-btn")
    && homeCss.includes(".drag-ghost"));

record("LibraryCard conserva el contrato de horas jugadas",
    libraryCard.includes("showPlaytime && Number(item.playSeconds) > 0")
    && libraryCard.includes("formatPlaytime(item.playSeconds)"));

record("los estilos de carpetas y menú contextual existen en Home",
    homeCss.includes(".folder-tile")
    && homeCss.includes(".folder-tile-drop")
    && homeCss.includes(".folder-art")
    && homeCss.includes(".context-menu")
    && homeCss.includes(".confirm-panel")
    && homeCss.includes(".folder-create-btn"));

record("Home oculta la carpeta actual en «Mover a» y reduce el watermark al 50%",
    home.includes('String(folder.id) !== String(folderState.modFolders[String(contextMenu.modId)] || "")')
    && home.includes("size={74}")
    && homeCss.includes("min(9.5%, 87px)"));

record("Home permite soltar en el nivel superior desde la cabecera",
    home.includes("data-drop-parent")
    && home.includes("drop-parent")
    && home.includes("goDesktop")
    && home.includes("Volver al escritorio")
    && home.includes("grid-drop-active"));

record("Home ofrece color personalizado y advierte el borrado de ejecutables",
    home.includes('type="color"')
    && home.includes("context-menu-custom")
    && home.includes("context-menu-swatch-active")
    && home.includes("aria-pressed={active}")
    && home.includes("modsInFolderSubtree")
    && home.includes("se eliminarán los")
    && home.includes("no se puede deshacer")
    && home.includes("removedModIds")
    && homeCss.includes(".context-menu-color-input")
    && homeCss.includes(".context-menu-swatch-active")
    && homeCss.includes(".context-menu-custom"));

record("la suite queda registrada en npm test",
    packageJson.scripts.test.includes("node tests/libraryFolders.test.mjs"));

if (failed) {
    process.exit(1);
}
