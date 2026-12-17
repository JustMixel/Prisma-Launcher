export const ARCHIVE_EXTENSIONS = ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "txz"];

export function archiveExtension(path)
{
    const clean = String(path || "").trim().split(/[?#]/, 1)[0];
    const match = clean.match(/\.([a-z0-9]+)$/i);
    if (!match) {
        return "";
    }
    const extension = match[1].toLowerCase();
    return ARCHIVE_EXTENSIONS.includes(extension) ? extension : "";
}

export function isArchivePath(path)
{
    return Boolean(archiveExtension(path));
}

export function archiveLabel(path)
{
    const clean = String(path || "").replace(/[\\/]+$/, "");
    const index = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
    return index >= 0 ? clean.slice(index + 1) : clean;
}
