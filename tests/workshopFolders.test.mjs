import { readFileSync } from "node:fs";
import {
    addWorkshopFolder,
    createWorkshopFolderRecord,
    normalizeWorkshopPath,
    parseStoredWorkshopFolders,
    removeWorkshopFolder,
    resolveWorkshopState,
    serializeWorkshopFolders,
    updateWorkshopFolderPath,
    workshopFolderLabel,
    workshopPathKey
} from "../src/utils/workshopFolders.js";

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

const store = source("../src/utils/workshopFoldersStore.js");
const hook = source("../src/hooks/useWorkshopFolders.js");
const component = source("../src/components/WorkshopFolders.jsx");
const componentCss = source("../src/components/WorkshopFolders.module.css");
const configuration = source("../src/components/Configuration.jsx");
const downloads = source("../src/context/DownloadsContext.jsx");
const modView = source("../src/components/ModView.jsx");
const settings = source("../src/utils/settings.js");
const workshopPure = source("../src/utils/workshopFolders.js");
const rust = source("../src-tauri/src/lib.rs");

record("normaliza rutas y conserva la raíz de disco",
    normalizeWorkshopPath("  D:/Games/Mods/  ") === "D:\\Games\\Mods"
    && normalizeWorkshopPath("D:\\Games\\Mods\\\\") === "D:\\Games\\Mods"
    && normalizeWorkshopPath("C:\\") === "C:\\"
    && normalizeWorkshopPath("") === ""
    && normalizeWorkshopPath("E:\\Juegos\\Prisma") === "E:\\Juegos\\Prisma");

record("la clave de ruta ignora mayúsculas y barras finales",
    workshopPathKey("D:/Games/Mods/") === workshopPathKey("d:\\games\\mods")
    && workshopFolderLabel("D:\\Games\\Mods\\") === "Mods");

record("el registro usa la ruta como id y marca la fecha",
    createWorkshopFolderRecord("D:\\Mods", 0).id === "d:\\mods"
    && createWorkshopFolderRecord("D:\\Mods", 0).label === "Mods"
    && createWorkshopFolderRecord("D:\\Mods", 0).createdAt.startsWith("1970-"));

record("parsea la lista persistida y descarta entradas inválidas o repetidas",
    (() => {
        const parsed = parseStoredWorkshopFolders(JSON.stringify([
            { path: "D:\\Mods", label: "Discos" },
            { path: "d:/mods/" },
            { path: "   " },
            { path: "E:\\Juegos\\Mods" },
            "basura"
        ]));
        return parsed.length === 2
            && parsed[0].label === "Discos"
            && parsed[1].label === "Mods"
            && parsed[0].id === "d:\\mods";
    })()
    && parseStoredWorkshopFolders("no-json").length === 0
    && parseStoredWorkshopFolders(null).length === 0);

record("serializa sólo los campos del modelo",
    serializeWorkshopFolders([
        { id: "d:\\mods", path: "D:\\Mods", label: "Mods", createdAt: "x", extra: true }
    ]) === JSON.stringify([{ id: "d:\\mods", path: "D:\\Mods", label: "Mods", createdAt: "x" }]));

record("agregar rechaza duplicados y respeta el orden",
    (() => {
        const first = addWorkshopFolder([], "D:\\Mods", 0);
        const second = addWorkshopFolder(first.folders, "E:\\Juegos", 0);
        let duplicate = false;
        try {
            addWorkshopFolder(second.folders, "d:/mods");
        } catch (error) {
            duplicate = error.code === "duplicate";
        }
        return duplicate && second.folders.length === 2 && second.folders[1].label === "Juegos";
    })());

record("el estado activo cae al primero si el id no existe",
    (() => {
        const { folders } = addWorkshopFolder([], "D:\\Mods", 0);
        const missing = resolveWorkshopState(folders, "otro");
        const empty = resolveWorkshopState([], "");
        return missing.activeId === folders[0].id
            && empty.activeId === ""
            && empty.folders.length === 0;
    })());

record("quitar sólo saca el registro y nunca toca el disco",
    (() => {
        const { folders } = addWorkshopFolder(addWorkshopFolder([], "D:\\Mods", 0).folders, "E:\\Juegos", 0);
        const remaining = removeWorkshopFolder(folders, workshopPathKey("D:\\Mods"));
        return remaining.length === 1
            && remaining[0].label === "Juegos"
            && store.includes("removeWorkshopFolder(current.folders, id)")
            && !store.includes("remove_dir")
            && !store.includes("fs::remove");
    })());

record("el store migra la carpeta legacy y notifica cambios",
    store.includes("SETTINGS_KEYS.modsPath")
    && store.includes("addWorkshopFolder([], legacy)")
    && store.includes("subscribeWorkshopState")
    && store.includes("listeners.forEach((listener) => listener())")
    && store.includes("store.setItem(SETTINGS_KEYS.workshopFolders")
    && hook.includes("useSyncExternalStore")
    && settings.includes("workshopFolders: \"prisma-workshop-folders\"")
    && settings.includes("activeWorkshopFolder: \"prisma-active-workshop-folder\""));

record("updateWorkshopFolderPath re-localiza sin duplicar ni perder el id",
    (() => {
        const folders = [
            { id: "a", path: "D:\\Mods\\Prisma Workshop Folder", label: "D:", createdAt: "x" },
            { id: "b", path: "E:\\Otros", label: "E:", createdAt: "y" }
        ];
        const moved = updateWorkshopFolderPath(folders, "a", "F:\\Games\\Prisma Workshop Folder");
        let duplicated = false;
        try {
            updateWorkshopFolderPath(folders, "a", "E:\\Otros");
        } catch {
            duplicated = true;
        }
        return moved[0].id === "a"
            && moved[0].path === "F:\\Games\\Prisma Workshop Folder"
            && moved[1].path === "E:\\Otros"
            && folders[0].path === "D:\\Mods\\Prisma Workshop Folder"
            && duplicated;
    })());

record("Rust crea la carpeta y prueba escritura real",
    rust.includes("fn create_workshop_folder(")
    && rust.includes("fs::create_dir_all(&target)")
    && rust.includes("fn workshop_folder_status(")
    && rust.includes(".prisma-workshop-probe")
    && rust.includes("fs::remove_file(&probe)")
    && rust.includes("create_workshop_folder,")
    && rust.includes("workshop_folder_status,")
    && rust.includes("normalize_windows_path"));

record("Configuración monta Workshop Folders en lugar del input único",
    configuration.includes("import WorkshopFolders")
    && configuration.includes("<WorkshopFolders />")
    && !configuration.includes("mods-path")
    && !configuration.includes("handleSaveModsPath")
    && component.includes("selectFolders")
    && component.includes("Carpetas Workshop de Prisma")
    && component.includes("add-btn")
    && component.includes("Predeterminada")
    && componentCss.includes(".row-active"));

record("la descarga resuelve el Workshop Folder y ModView lo pide si falta",
    downloads.includes("getActiveWorkshopFolder")
    && downloads.includes("options.installPath")
    && modView.includes("handleStartDownload")
    && modView.includes("activeWorkshopFolder(workshopState.folders, workshopState.activeId)")
    && modView.includes("setWorkshopDialog(true)")
    && modView.includes("create_workshop_folder")
    && modView.includes("addWorkshopFolderToStore")
    && modView.includes("¿Dónde instalar el mod?"));

record("Rust elimina físicamente sólo carpetas «Prisma Workshop Folder»",
    rust.includes("fn delete_workshop_folder(")
    && rust.includes("eq_ignore_ascii_case(\"Prisma Workshop Folder\")")
    && rust.includes("fs::remove_dir_all(&target)")
    && rust.includes("delete_workshop_folder,")
    && component.includes("delete_workshop_folder")
    && component.includes("Se eliminará la carpeta y todo su contenido"));

record("eliminar, desvincular y carpeta perdida son acciones distintas",
    component.includes("Carpeta perdida")
    && component.includes("Localizar carpeta")
    && component.includes("Desvincular")
    && component.includes("updateWorkshopFolderPathInStore")
    && component.includes("handleDeletePhysical")
    && component.includes("handleUnlink")
    && store.includes("updateWorkshopFolderPathInStore")
    && workshopPure.includes("export function updateWorkshopFolderPath("));

record("ModView no usa una ruta predeterminada que ya no existe",
    modView.includes("workshop_folder_status")
    && modView.includes("ya no está disponible"));

if (failed) {
    process.exit(1);
}

console.log("workshop folders ok");
