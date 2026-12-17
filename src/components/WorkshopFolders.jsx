import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import CustomFileDialog from "./CustomFileDialog.jsx";
import styles from "./WorkshopFolders.module.css";
import { useWorkshopFolders } from "../hooks/useWorkshopFolders.js";
import { useNotifications } from "../context/NotificationsContext.jsx";
import {
    addWorkshopFolderToStore,
    removeWorkshopFolderFromStore,
    setActiveWorkshopFolder,
    updateWorkshopFolderPathInStore
} from "../utils/workshopFoldersStore.js";

function WorkshopFolders()
{
    const { folders, activeId } = useWorkshopFolders();
    const { notify } = useNotifications();
    const [dialogOpen, setDialogOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [confirmAction, setConfirmAction] = useState(null);
    const [relocateId, setRelocateId] = useState("");
    const [statuses, setStatuses] = useState({});

    // El estado de disco no se guarda: se consulta al montar y cuando cambia
    // la lista, para que una carpeta borrada por fuera se marque a tiempo.
    useEffect(() => {
        let cancelled = false;

        async function checkFolders()
        {
            const next = {};
            await Promise.all(folders.map(async (folder) => {
                try {
                    next[folder.id] = await invoke("workshop_folder_status", { path: folder.path });
                } catch {
                    next[folder.id] = null;
                }
            }));
            if (!cancelled) {
                setStatuses(next);
            }
        }

        checkFolders();
        return () => { cancelled = true; };
    }, [folders]);

    async function handleSelect(path)
    {
        setDialogOpen(false);
        if (!path || busy) {
            return;
        }

        setBusy(true);
        try {
            const resolved = await invoke("create_workshop_folder", { path });
            const folder = addWorkshopFolderToStore(resolved);
            notify({
                type: "success",
                category: "workshop",
                eventId: "workshop_created",
                title: "Carpeta Workshop lista",
                description: folder.path
            });
        } catch (selectError) {
            notify({
                type: "error",
                category: "workshop",
                eventId: "workshop_error",
                title: "No se pudo crear la Carpeta Workshop",
                description: String(selectError.message || selectError)
            });
        }
        setBusy(false);
    }

    // Desvincular: quita sólo el registro. Los archivos quedan en disco.
    function handleUnlink(folderId)
    {
        const folder = folders.find((entry) => entry.id === folderId);
        removeWorkshopFolderFromStore(folderId);
        setConfirmAction(null);
        notify({
            type: "info",
            category: "workshop",
            eventId: "workshop_removed",
            title: "Carpeta Workshop desvinculada",
            description: folder ? `${folder.label}. Los archivos no se tocaron.` : "Los archivos no se tocaron."
        });
    }

    // Eliminar: borra físicamente la carpeta y todo su contenido. Rust vuelve
    // a validar que la ruta sea una «Prisma Workshop Folder» antes de borrar.
    async function handleDeletePhysical(folder)
    {
        if (busy) {
            return;
        }
        setBusy(true);
        setConfirmAction(null);
        try {
            await invoke("delete_workshop_folder", { path: folder.path });
            removeWorkshopFolderFromStore(folder.id);
            notify({
                type: "info",
                category: "workshop",
                eventId: "workshop_removed",
                title: "Carpeta Workshop eliminada",
                description: `${folder.label} y todo su contenido se eliminaron de ${folder.path}.`
            });
        } catch (deleteError) {
            notify({
                type: "error",
                category: "workshop",
                eventId: "workshop_error",
                title: "No se pudo eliminar la Carpeta Workshop",
                description: String(deleteError.message || deleteError)
            });
        } finally {
            setBusy(false);
        }
    }

    // Re-localizar una carpeta perdida: se apunta el registro a la carpeta
    // existente elegida, validando en disco que sea usable.
    async function handleRelocateSelect(path)
    {
        const folderId = relocateId;
        setRelocateId("");
        if (!path || !folderId || busy) {
            return;
        }
        setBusy(true);
        try {
            const status = await invoke("workshop_folder_status", { path });
            if (!status?.exists || !status?.is_dir || !status?.writable) {
                throw new Error("La carpeta elegida no existe, no es una carpeta o no tiene permiso de escritura.");
            }
            updateWorkshopFolderPathInStore(folderId, path);
            notify({
                type: "success",
                category: "workshop",
                eventId: "workshop_created",
                title: "Carpeta Workshop relocalizada",
                description: path
            });
        } catch (relocateError) {
            notify({
                type: "error",
                category: "workshop",
                eventId: "workshop_error",
                title: "No se pudo relocalizar la Carpeta Workshop",
                description: String(relocateError.message || relocateError)
            });
        } finally {
            setBusy(false);
        }
    }

    function handleSetDefault(folder)
    {
        setActiveWorkshopFolder(folder.id);
        notify({
            type: "info",
            category: "workshop",
            eventId: "workshop_default_changed",
            title: "Carpeta Workshop predeterminada",
            description: `${folder.label} es ahora donde se instalan mods, actualizaciones y DLCs.`
        });
    }

    function statusLabel(folder)
    {
        const status = statuses[folder.id];
        if (!status) {
            return { text: "Comprobando…", tone: "pending", lost: false, usable: false };
        }
        if (!status.exists || !status.is_dir) {
            return { text: "Carpeta perdida", tone: "bad", lost: true, usable: false };
        }
        if (!status.writable) {
            return { text: "Sin permiso de escritura", tone: "bad", lost: false, usable: false };
        }
        return { text: "Listo", tone: "ok", lost: false, usable: true };
    }

    return (
        <div className={styles["workshop"]}>
            <div className={styles["heading"]}>
                <div>
                    <h3>Carpetas Workshop de Prisma</h3>
                    <p className={styles["hint"]}>
                        Los mods, actualizaciones y DLC se instalan en la Carpeta Workshop
                        predeterminada. Puedes crear varias en distintos discos y cambiar cuál
                        se usa. Al crear una se genera la carpeta «Prisma Workshop Folder» dentro
                        de la ubicación elegida.
                    </p>
                </div>
                <button
                    type="button"
                    className={styles["add-btn"]}
                    onClick={() => setDialogOpen(true)}
                    disabled={busy}
                >
                    {busy ? "Creando…" : "Añadir Carpeta Workshop"}
                </button>
            </div>

            {folders.length === 0 ? (
                <p className={styles["empty"]}>
                    No hay ninguna Carpeta Workshop. Si no creas una, cada descarga te
                    pedirá la carpeta donde instalar el mod.
                </p>
            ) : (
                <ul className={styles["list"]}>
                    {folders.map((folder) => {
                        const active = folder.id === activeId;
                        const status = statusLabel(folder);
                        return (
                            <li
                                key={folder.id}
                                className={`${styles["row"]} ${active ? styles["row-active"] : ""}`}
                            >
                                <div className={styles["row-main"]}>
                                    <div className={styles["row-title"]}>
                                        <span className={styles["name"]}>{folder.label}</span>
                                        {active && !status.lost && (
                                            <span className={styles["badge"]}>Predeterminada</span>
                                        )}
                                        <span className={`${styles["status"]} ${styles[`status-${status.tone}`]}`}>
                                            {status.text}
                                        </span>
                                    </div>
                                    <p className={styles["path"]} title={folder.path}>{folder.path}</p>
                                    {status.lost && (
                                        <p className={styles["lostHint"]}>
                                            Esta ruta ya no existe en disco. El registro se conserva:
                                            podés localizar la carpeta de nuevo o desvincularlo sin borrar archivos.
                                        </p>
                                    )}
                                </div>

                                <div className={styles["row-actions"]}>
                                    {!active && status.usable && (
                                        <button
                                            type="button"
                                            className={styles["ghost-btn"]}
                                            onClick={() => handleSetDefault(folder)}
                                        >
                                            Predeterminada
                                        </button>
                                    )}

                                    {status.lost && (
                                        <button
                                            type="button"
                                            className={styles["ghost-btn"]}
                                            onClick={() => setRelocateId(folder.id)}
                                            disabled={busy}
                                        >
                                            Localizar carpeta
                                        </button>
                                    )}

                                    {confirmAction?.id === folder.id && confirmAction.kind === "unlink" ? (
                                        <>
                                            <span className={styles["confirm-text"]}>¿Desvincular? Los archivos quedan en disco.</span>
                                            <button
                                                type="button"
                                                className={styles["danger-btn"]}
                                                onClick={() => handleUnlink(folder.id)}
                                            >
                                                Sí
                                            </button>
                                            <button
                                                type="button"
                                                className={styles["ghost-btn"]}
                                                onClick={() => setConfirmAction(null)}
                                            >
                                                No
                                            </button>
                                        </>
                                    ) : (
                                        <button
                                            type="button"
                                            className={styles["ghost-btn"]}
                                            onClick={() => setConfirmAction({ id: folder.id, kind: "unlink" })}
                                        >
                                            Desvincular
                                        </button>
                                    )}

                                    {status.usable && (
                                        confirmAction?.id === folder.id && confirmAction.kind === "delete" ? (
                                            <>
                                                <span className={styles["confirm-text"]}>
                                                    Se eliminará la carpeta y todo su contenido: {folder.path}
                                                </span>
                                                <button
                                                    type="button"
                                                    className={styles["danger-btn"]}
                                                    onClick={() => handleDeletePhysical(folder)}
                                                    disabled={busy}
                                                >
                                                    Eliminar todo
                                                </button>
                                                <button
                                                    type="button"
                                                    className={styles["ghost-btn"]}
                                                    onClick={() => setConfirmAction(null)}
                                                >
                                                    No
                                                </button>
                                            </>
                                        ) : (
                                            <button
                                                type="button"
                                                className={styles["danger-btn"]}
                                                onClick={() => setConfirmAction({ id: folder.id, kind: "delete" })}
                                            >
                                                Eliminar
                                            </button>
                                        )
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            {dialogOpen && (
                <CustomFileDialog
                    title="Elegir ubicación de la Carpeta Workshop"
                    selectFolders
                    onSelect={handleSelect}
                    onCancel={() => setDialogOpen(false)}
                />
            )}

            {relocateId && (
                <CustomFileDialog
                    title="Localizar la Carpeta Workshop perdida"
                    selectFolders
                    onSelect={handleRelocateSelect}
                    onCancel={() => setRelocateId("")}
                />
            )}
        </div>
    );
}

export default WorkshopFolders;
