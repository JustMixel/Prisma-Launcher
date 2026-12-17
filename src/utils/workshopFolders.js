// Modelo de los Prisma Workshop Folders: directorios de instalación elegidos
// por el usuario, con uno predeterminado. Módulo puro (sin React ni storage)
// para poder probarlo en Node.
export function normalizeWorkshopPath(value)
{
    const raw = String(value || "").trim().replace(/\//g, "\\");
    if (!raw) {
        return "";
    }

    // "C:\" y las raíces UNC conservan su barra final; el resto la pierde.
    if (/^[a-zA-Z]:\\$/.test(raw)) {
        return raw;
    }

    const trimmed = raw.replace(/\\+$/, "");
    return trimmed || raw;
}

export function workshopPathKey(value)
{
    return normalizeWorkshopPath(value).toLowerCase();
}

export function workshopFolderLabel(value)
{
    const normalized = normalizeWorkshopPath(value).replace(/\\+$/, "");
    const parts = normalized.split("\\").filter(Boolean);
    if (parts.length === 0) {
        return normalized || "Carpeta Workshop";
    }
    return parts[parts.length - 1];
}

export function createWorkshopFolderRecord(path, now = Date.now())
{
    const normalized = normalizeWorkshopPath(path);
    const label = workshopFolderLabel(normalized);
    return {
        id: workshopPathKey(normalized),
        path: normalized,
        label,
        createdAt: new Date(now).toISOString()
    };
}

export function parseStoredWorkshopFolders(raw)
{
    let parsed = [];
    try {
        parsed = JSON.parse(raw || "[]");
    } catch {
        parsed = [];
    }
    if (!Array.isArray(parsed)) {
        return [];
    }

    const seen = new Set();
    const folders = [];

    parsed.forEach((entry) => {
        const path = normalizeWorkshopPath(entry?.path);
        if (!path) {
            return;
        }
        const key = workshopPathKey(path);
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        folders.push({
            id: key,
            path,
            label: String(entry?.label || "").trim() || workshopFolderLabel(path),
            createdAt: typeof entry?.createdAt === "string" ? entry.createdAt : ""
        });
    });

    return folders;
}

export function serializeWorkshopFolders(folders)
{
    return JSON.stringify((Array.isArray(folders) ? folders : []).map((folder) => ({
        id: folder.id,
        path: folder.path,
        label: folder.label,
        createdAt: folder.createdAt
    })));
}

// Garantiza que el folder activo exista; si no, cae al primero.
export function resolveWorkshopState(folders, activeId)
{
    const list = Array.isArray(folders) ? folders : [];
    const active = list.find((folder) => folder.id === activeId) || list[0] || null;
    return { folders: list, activeId: active ? active.id : "" };
}

export function activeWorkshopFolder(folders, activeId)
{
    const list = Array.isArray(folders) ? folders : [];
    return list.find((folder) => folder.id === activeId) || list[0] || null;
}

export function addWorkshopFolder(folders, path, now = Date.now())
{
    const record = createWorkshopFolderRecord(path, now);
    if (!record.path) {
        throw new Error("La ruta de la Carpeta Workshop está vacía.");
    }

    const list = Array.isArray(folders) ? folders : [];
    if (list.some((folder) => workshopPathKey(folder.path) === record.id)) {
        const error = new Error("Esa Carpeta Workshop ya existe.");
        error.code = "duplicate";
        throw error;
    }

    return { folders: [...list, record], folder: record };
}

// Quitar un Workshop Folder sólo lo saca de la lista: nunca borra archivos.
export function removeWorkshopFolder(folders, id)
{
    return (Array.isArray(folders) ? folders : []).filter((folder) => folder.id !== id);
}

// Re-localiza un registro cuya carpeta se perdió: apunta el mismo id a la
// ruta recuperada, sin tocar los demás folders ni el predeterminado.
export function updateWorkshopFolderPath(folders, id, nextPath)
{
    const clean = normalizeWorkshopPath(nextPath);
    if (!clean) {
        throw new Error("La ruta elegida no es válida.");
    }
    const list = Array.isArray(folders) ? folders : [];
    if (!list.some((folder) => folder.id === id)) {
        throw new Error("Esa Carpeta Workshop ya no está registrada.");
    }
    if (list.some((folder) => folder.id !== id && workshopPathKey(folder.path) === workshopPathKey(clean))) {
        throw new Error("Esa carpeta ya está registrada como otra Carpeta Workshop.");
    }
    return list.map((folder) => (folder.id === id
        ? { ...folder, path: clean, label: workshopFolderLabel(clean) }
        : folder));
}
