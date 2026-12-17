import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import CustomFileDialog from "./CustomFileDialog.jsx";
import { useLanguage } from "../hooks/useLanguage.js";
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
    const { t } = useLanguage();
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
                title: t("workshop.createdTitle"),
                description: folder.path
            });
        } catch (selectError) {
            notify({
                type: "error",
                category: "workshop",
                eventId: "workshop_error",
                title: t("workshop.createFailed"),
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
            title: t("workshop.unlinkedTitle"),
            description: folder ? t("workshop.unlinkedDesc", { label: folder.label }) : t("workshop.filesUntouched")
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
                title: t("workshop.deletedTitle"),
                description: t("workshop.deletedDesc", { label: folder.label, path: folder.path })
            });
        } catch (deleteError) {
            notify({
                type: "error",
                category: "workshop",
                eventId: "workshop_error",
                title: t("workshop.deleteFailed"),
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
                throw new Error(t("workshop.relocateInvalid"));
            }
            updateWorkshopFolderPathInStore(folderId, path);
            notify({
                type: "success",
                category: "workshop",
                eventId: "workshop_created",
                title: t("workshop.relocatedTitle"),
                description: path
            });
        } catch (relocateError) {
            notify({
                type: "error",
                category: "workshop",
                eventId: "workshop_error",
                title: t("workshop.relocateFailed"),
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
            title: t("workshop.defaultTitle"),
            description: t("workshop.defaultDesc", { label: folder.label })
        });
    }

    function statusLabel(folder)
    {
        const status = statuses[folder.id];
        if (!status) {
            return { text: t("workshop.checking"), tone: "pending", lost: false, usable: false };
        }
        if (!status.exists || !status.is_dir) {
            return { text: t("workshop.lost"), tone: "bad", lost: true, usable: false };
        }
        if (!status.writable) {
            return { text: t("workshop.notWritable"), tone: "bad", lost: false, usable: false };
        }
        return { text: t("workshop.ready"), tone: "ok", lost: false, usable: true };
    }

    return (
        <div className={styles["workshop"]}>
            <div className={styles["heading"]}>
                <div>
                    <h3>{t("workshop.heading")}</h3>
                    <p className={styles["hint"]}>
                        {t("workshop.hint")}
                    </p>
                </div>
                <button
                    type="button"
                    className={styles["add-btn"]}
                    onClick={() => setDialogOpen(true)}
                    disabled={busy}
                >
                    {busy ? t("workshop.creating") : t("workshop.add")}
                </button>
            </div>

            {folders.length === 0 ? (
                <p className={styles["empty"]}>
                    {t("workshop.empty")}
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
                                            <span className={styles["badge"]}>{t("workshop.defaultBadge")}</span>
                                        )}
                                        <span className={`${styles["status"]} ${styles[`status-${status.tone}`]}`}>
                                            {status.text}
                                        </span>
                                    </div>
                                    <p className={styles["path"]} title={folder.path}>{folder.path}</p>
                                    {status.lost && (
                                        <p className={styles["lostHint"]}>
                                            {t("workshop.lostHint")}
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
                                            {t("workshop.setDefault")}
                                        </button>
                                    )}

                                    {status.lost && (
                                        <button
                                            type="button"
                                            className={styles["ghost-btn"]}
                                            onClick={() => setRelocateId(folder.id)}
                                            disabled={busy}
                                        >
                                            {t("workshop.locate")}
                                        </button>
                                    )}

                                    {confirmAction?.id === folder.id && confirmAction.kind === "unlink" ? (
                                        <>
                                            <span className={styles["confirm-text"]}>{t("workshop.unlinkConfirm")}</span>
                                            <button
                                                type="button"
                                                className={styles["danger-btn"]}
                                                onClick={() => handleUnlink(folder.id)}
                                            >
                                                {t("dlcPublish.yes")}
                                            </button>
                                            <button
                                                type="button"
                                                className={styles["ghost-btn"]}
                                                onClick={() => setConfirmAction(null)}
                                            >
                                                {t("dlcPublish.no")}
                                            </button>
                                        </>
                                    ) : (
                                        <button
                                            type="button"
                                            className={styles["ghost-btn"]}
                                            onClick={() => setConfirmAction({ id: folder.id, kind: "unlink" })}
                                        >
                                            {t("workshop.unlink")}
                                        </button>
                                    )}

                                    {status.usable && (
                                        confirmAction?.id === folder.id && confirmAction.kind === "delete" ? (
                                            <>
                                                <span className={styles["confirm-text"]}>
                                                    {t("workshop.deleteConfirm", { path: folder.path })}
                                                </span>
                                                <button
                                                    type="button"
                                                    className={styles["danger-btn"]}
                                                    onClick={() => handleDeletePhysical(folder)}
                                                    disabled={busy}
                                                >
                                                    {t("workshop.deleteAll")}
                                                </button>
                                                <button
                                                    type="button"
                                                    className={styles["ghost-btn"]}
                                                    onClick={() => setConfirmAction(null)}
                                                >
                                                    {t("dlcPublish.no")}
                                                </button>
                                            </>
                                        ) : (
                                            <button
                                                type="button"
                                                className={styles["danger-btn"]}
                                                onClick={() => setConfirmAction({ id: folder.id, kind: "delete" })}
                                            >
                                                {t("common.delete")}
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
                    title={t("workshop.dialogTitle")}
                    selectFolders
                    onSelect={handleSelect}
                    onCancel={() => setDialogOpen(false)}
                />
            )}

            {relocateId && (
                <CustomFileDialog
                    title={t("workshop.relocateTitle")}
                    selectFolders
                    onSelect={handleRelocateSelect}
                    onCancel={() => setRelocateId("")}
                />
            )}
        </div>
    );
}

export default WorkshopFolders;
