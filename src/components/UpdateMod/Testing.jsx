import { useEffect, useRef, useState } from "react";
import ProjectCard from "./ProjectCard.jsx";
import TestingReports from "./TestingReports.jsx";
import { DELETE_ICON, FOLDER_ICON, RENAME_ICON } from "./icons.jsx";
import {
    createKanbanSection,
    createProjectCode,
    deleteKanbanSection,
    fetchKanban,
    mapApiError,
    saveKanbanTasks,
    updateKanbanSection,
    updateProjectCode
} from "../../utils/creatorApi.js";
import styles from "./Testing.module.css";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const TABS = [
    { id: "codigos", label: "Códigos" },
    { id: "reportes", label: "Reportes" },
    { id: "todo", label: "To-do" }
];

const COLUMNS = [
    { id: "pendiente", label: "Pendiente" },
    { id: "progreso", label: "En progreso" },
    { id: "hecho", label: "Hecho" }
];

const INITIAL_ACTIVE_CODES = [
    { id: "active-1", code: "K7M2-9QX4-TP8N", createdAt: "20/11/2026 · 14:32" },
    { id: "active-2", code: "B4D8-R2V6-M9ZL", createdAt: "23/11/2026 · 09:15" },
    { id: "active-3", code: "H3N5-W7Y2-C6KP", createdAt: "25/11/2026 · 18:40" }
];

const INITIAL_CLAIMED_CODES = [
    { id: "claimed-1", code: "P6T9-Q1A5-X8WE", tester: "Lucía Ferrer", claimedAt: "24/11/2026 · 11:07" },
    { id: "claimed-2", code: "M2K7-Z4S0-J9VD", tester: "Diego Ramos", claimedAt: "26/11/2026 · 16:53" }
];

const INITIAL_TESTERS = [
    { id: "tester-1", name: "Lucía Ferrer" },
    { id: "tester-2", name: "Diego Ramos" },
    { id: "tester-3", name: "Sofía Vidal" }
];

function randomCode() {
    let code = "";
    for (let index = 0; index < 12; index += 1) {
        if (index === 4 || index === 8) {
            code += "-";
        } else {
            code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
        }
    }
    return code;
}

function timestamp() {
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    return `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()} · ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function formatCodeDate(value) {
    const time = Date.parse(value || "");
    if (!Number.isFinite(time)) {
        return "—";
    }
    const date = new Date(time);
    const pad = (entry) => String(entry).padStart(2, "0");
    return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} · ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Códigos reales del proyecto (backend): usos, expiración y estado de
// revocación por código. Sin proyecto (vista previa) se usan las semillas.
function normalizeProjectCodes(list) {
    return (Array.isArray(list) ? list : []).map((entry) => ({
        id: String(entry.code),
        code: String(entry.code || ""),
        maxUses: Math.max(1, Number(entry.maxUses) || 1),
        used: Math.max(0, Number(entry.used) || 0),
        expiresAt: entry.expiresAt || null,
        active: entry.active !== false,
        createdAt: entry.createdAt ? formatCodeDate(entry.createdAt) : "—"
    })).filter((entry) => entry.code);
}

function codeStatus(entry, now = Date.now()) {
    if (!entry.active) {
        return "revoked";
    }
    if (entry.expiresAt && Date.parse(entry.expiresAt) < now) {
        return "expired";
    }
    if (entry.used >= entry.maxUses) {
        return "exhausted";
    }
    return "active";
}

const CODE_STATUS_LABELS = {
    active: "Activo",
    revoked: "Revocado",
    expired: "Expirado",
    exhausted: "Agotado"
};

function newId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function Testing({
    project = {},
    projectId = "",
    viewer = null,
    creatorId = null,
    projectTesters = [],
    projectCodes = [],
    onCodesChanged = null,
    canManage = true
}) {
    // El tester ve Reportes (con sus tareas) y el To-do en solo lectura;
    // nunca la pestaña de Códigos.
    const visibleTabs = canManage ? TABS : TABS.filter((entry) => entry.id === "reportes" || entry.id === "todo");
    const [tab, setTab] = useState(canManage ? "codigos" : "reportes");
    const [activeCodes, setActiveCodes] = useState(() => (projectId
        ? normalizeProjectCodes(projectCodes)
        : INITIAL_ACTIVE_CODES.map((entry) => ({
            ...entry,
            maxUses: 1,
            used: 0,
            expiresAt: null,
            active: true
        }))));
    const [newCodeUses, setNewCodeUses] = useState("1");
    const [newCodeExpires, setNewCodeExpires] = useState("");
    const [codesBusy, setCodesBusy] = useState(false);
    const [codesError, setCodesError] = useState("");
    const [claimedCodes] = useState(INITIAL_CLAIMED_CODES);
    const [testerInput, setTesterInput] = useState("");
    const [testers, setTesters] = useState(INITIAL_TESTERS);
    const [sections, setSections] = useState([]);
    const [activeSectionId, setActiveSectionId] = useState(null);
    const [sectionsOpen, setSectionsOpen] = useState(false);
    const [kanbanLoading, setKanbanLoading] = useState(false);
    const [kanbanSaving, setKanbanSaving] = useState(false);
    const [kanbanError, setKanbanError] = useState("");
    const [creatingSection, setCreatingSection] = useState(false);
    const [newSectionName, setNewSectionName] = useState("");
    const [renamingSectionId, setRenamingSectionId] = useState(null);
    const [renameValue, setRenameValue] = useState("");
    const [deleteSectionTarget, setDeleteSectionTarget] = useState(null);
    const [addingColumn, setAddingColumn] = useState(null);
    const [newTask, setNewTask] = useState("");
    const [dragging, setDragging] = useState(false);
    const [draggingId, setDraggingId] = useState(null);
    const [ghost, setGhost] = useState(null);
    const dragRef = useRef(null);
    const columnRefs = useRef({});
    const taskRefs = useRef({});
    const saveTokenRef = useRef(0);

    const activeSection = sections.find((section) => section.id === activeSectionId) || null;
    const tasks = activeSection ? activeSection.tasks : [];

    // Los códigos viven en el proyecto: cuando Creator recarga, esta lista
    // se resincroniza con la versión del backend.
    useEffect(() => {
        if (projectId) {
            setActiveCodes(normalizeProjectCodes(projectCodes));
        }
    }, [projectId, projectCodes]);

    function applyKanbanData(data) {
        const list = Array.isArray(data?.sections) ? data.sections : [];
        setSections(list);
        setActiveSectionId((previous) => (
            list.some((section) => section.id === previous) ? previous : (list[0]?.id || null)
        ));
    }

    useEffect(() => {
        if (!projectId) {
            setSections([]);
            setActiveSectionId(null);
            return undefined;
        }

        let cancelled = false;
        setKanbanLoading(true);
        setKanbanError("");
        fetchKanban(projectId)
            .then((data) => {
                if (!cancelled) {
                    applyKanbanData(data);
                }
            })
            .catch((error) => {
                if (!cancelled) {
                    setKanbanError(mapApiError(error));
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setKanbanLoading(false);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [projectId]);

    useEffect(() => {
        if (!dragging) {
            return undefined;
        }

        function findTarget(x, y, movingId) {
            let columnId = null;
            for (const column of COLUMNS) {
                const node = columnRefs.current[column.id];
                if (!node) {
                    continue;
                }
                const rect = node.getBoundingClientRect();
                if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
                    columnId = column.id;
                    break;
                }
            }
            if (!columnId) {
                return { columnId: null, beforeId: null };
            }
            let beforeId = null;
            for (const task of tasks) {
                if (task.column !== columnId || task.id === movingId) {
                    continue;
                }
                const node = taskRefs.current[task.id];
                if (!node) {
                    continue;
                }
                const rect = node.getBoundingClientRect();
                if (y < rect.top + rect.height / 2) {
                    beforeId = task.id;
                    break;
                }
            }
            return { columnId, beforeId };
        }

        function handlePointerMove(event) {
            const current = dragRef.current;
            if (!current) {
                return;
            }
            if (!current.active) {
                if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < 5) {
                    return;
                }
                current.active = true;
                document.body.style.userSelect = "none";
            }
            event.preventDefault();
            const target = findTarget(event.clientX, event.clientY, current.id);
            setGhost({
                id: current.id,
                title: current.title,
                x: event.clientX - current.offsetX,
                y: event.clientY - current.offsetY,
                width: current.width,
                overColumn: target.columnId,
                beforeId: target.beforeId
            });
        }

        function handlePointerUp(event) {
            const current = dragRef.current;
            if (!current) {
                return;
            }
            if (current.active) {
                event.preventDefault();
                const target = findTarget(event.clientX, event.clientY, current.id);
                if (target.columnId) {
                    moveTask(current.id, target.columnId, target.beforeId);
                }
            }
            finishDrag();
        }

        window.addEventListener("pointermove", handlePointerMove, { passive: false });
        window.addEventListener("pointerup", handlePointerUp, { passive: false });
        window.addEventListener("pointercancel", handlePointerUp, { passive: false });
        return () => {
            window.removeEventListener("pointermove", handlePointerMove);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", handlePointerUp);
            document.body.style.userSelect = "";
        };
    }, [dragging, tasks]);

    async function handleCreateCode() {
        if (codesBusy) {
            return;
        }
        const maxUses = Math.floor(Number(newCodeUses));
        if (!Number.isFinite(maxUses) || maxUses < 1) {
            setCodesError("La cantidad de usos debe ser al menos 1.");
            return;
        }
        const expiresAt = newCodeExpires ? new Date(newCodeExpires).toISOString() : null;

        if (!projectId) {
            setActiveCodes((previous) => [
                ...previous,
                {
                    id: newId("active"),
                    code: randomCode(),
                    createdAt: timestamp(),
                    maxUses,
                    used: 0,
                    expiresAt,
                    active: true
                }
            ]);
            return;
        }

        setCodesBusy(true);
        setCodesError("");
        try {
            const data = await createProjectCode(projectId, { maxUses, expiresAt });
            if (Array.isArray(data?.codes)) {
                setActiveCodes(normalizeProjectCodes(data.codes));
            }
            onCodesChanged?.();
        } catch (error) {
            setCodesError(mapApiError(error));
        } finally {
            setCodesBusy(false);
        }
    }

    async function handleToggleCode(entry) {
        if (codesBusy) {
            return;
        }
        if (!projectId) {
            setActiveCodes((previous) => previous.map((candidate) => (
                candidate.code === entry.code ? { ...candidate, active: !candidate.active } : candidate
            )));
            return;
        }

        setCodesBusy(true);
        setCodesError("");
        try {
            const data = await updateProjectCode(projectId, entry.code, { active: !entry.active });
            if (Array.isArray(data?.codes)) {
                setActiveCodes(normalizeProjectCodes(data.codes));
            }
            onCodesChanged?.();
        } catch (error) {
            setCodesError(mapApiError(error));
        } finally {
            setCodesBusy(false);
        }
    }

    function copyCode(code) {
        if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(code).catch(() => {});
        }
    }

    function addTester() {
        const name = testerInput.trim();
        if (!name) {
            return;
        }
        setTesters((previous) => [...previous, { id: newId("tester"), name }]);
        setTesterInput("");
    }

    function removeTester(id) {
        setTesters((previous) => previous.filter((tester) => tester.id !== id));
    }

    function reloadKanban() {
        if (!projectId) {
            return Promise.resolve();
        }
        return fetchKanban(projectId)
            .then(applyKanbanData)
            .catch((error) => setKanbanError(mapApiError(error)));
    }

    async function persistTasks(sectionId, nextTasks) {
        if (!projectId) {
            return;
        }
        const token = saveTokenRef.current + 1;
        saveTokenRef.current = token;
        setKanbanSaving(true);
        setKanbanError("");
        try {
            const data = await saveKanbanTasks(projectId, sectionId, nextTasks);
            if (saveTokenRef.current !== token) {
                return;
            }
            if (data?.section && Array.isArray(data.section.tasks)) {
                setSections((previous) => previous.map((section) => (
                    section.id === sectionId ? { ...section, tasks: data.section.tasks } : section
                )));
            }
        } catch (error) {
            if (saveTokenRef.current !== token) {
                return;
            }
            setKanbanError(mapApiError(error));
            await reloadKanban();
        } finally {
            if (saveTokenRef.current === token) {
                setKanbanSaving(false);
            }
        }
    }

    function applyTasks(nextTasks) {
        if (!activeSection) {
            return;
        }
        const sectionId = activeSection.id;
        setSections((previous) => previous.map((section) => (
            section.id === sectionId ? { ...section, tasks: nextTasks } : section
        )));
        persistTasks(sectionId, nextTasks);
    }

    function toggleSections() {
        setSectionsOpen((previous) => !previous);
    }

    function startSectionCreate() {
        setSectionsOpen(true);
        setCreatingSection(true);
        setNewSectionName("");
        setRenamingSectionId(null);
        setDeleteSectionTarget(null);
        setKanbanError("");
    }

    function cancelSectionCreate() {
        setCreatingSection(false);
        setNewSectionName("");
    }

    function handleSectionCreateKeyDown(event) {
        if (event.key === "Enter") {
            event.preventDefault();
            commitSectionCreate();
        } else if (event.key === "Escape") {
            event.preventDefault();
            cancelSectionCreate();
        }
    }

    async function commitSectionCreate() {
        const name = newSectionName.trim();
        if (!name || !projectId || kanbanSaving) {
            return;
        }
        setKanbanSaving(true);
        setKanbanError("");
        try {
            const data = await createKanbanSection(projectId, name);
            if (data?.section) {
                setSections((previous) => [...previous, data.section]);
                setActiveSectionId(data.section.id);
            }
            setCreatingSection(false);
            setNewSectionName("");
            setAddingColumn(null);
            setNewTask("");
        } catch (error) {
            setKanbanError(mapApiError(error));
        } finally {
            setKanbanSaving(false);
        }
    }

    function selectSection(sectionId) {
        if (sectionId === activeSectionId) {
            return;
        }
        setActiveSectionId(sectionId);
        setAddingColumn(null);
        setNewTask("");
        setRenamingSectionId(null);
        setDeleteSectionTarget(null);
        setKanbanError("");
    }

    function startSectionRename(section) {
        setRenamingSectionId(section.id);
        setRenameValue(section.name);
        setDeleteSectionTarget(null);
        setKanbanError("");
    }

    function cancelSectionRename() {
        setRenamingSectionId(null);
        setRenameValue("");
    }

    function handleSectionRenameKeyDown(event) {
        if (event.key === "Enter") {
            event.preventDefault();
            commitSectionRename();
        } else if (event.key === "Escape") {
            event.preventDefault();
            cancelSectionRename();
        }
    }

    async function commitSectionRename() {
        const section = sections.find((entry) => entry.id === renamingSectionId);
        if (!section) {
            cancelSectionRename();
            return;
        }
        const name = renameValue.trim();
        if (!name || name === section.name) {
            cancelSectionRename();
            return;
        }
        if (!projectId || kanbanSaving) {
            return;
        }
        setKanbanSaving(true);
        setKanbanError("");
        try {
            const data = await updateKanbanSection(projectId, section.id, name);
            if (data?.section) {
                setSections((previous) => previous.map((entry) => (
                    entry.id === section.id ? { ...entry, name: data.section.name } : entry
                )));
            }
            cancelSectionRename();
        } catch (error) {
            setKanbanError(mapApiError(error));
        } finally {
            setKanbanSaving(false);
        }
    }

    function requestDeleteSection(section) {
        if (section.tasks.length === 0) {
            confirmDeleteSection(section);
            return;
        }
        setDeleteSectionTarget(section);
        setRenamingSectionId(null);
        setKanbanError("");
    }

    async function confirmDeleteSection(section) {
        if (!projectId || kanbanSaving) {
            return;
        }
        setKanbanSaving(true);
        setKanbanError("");
        try {
            await deleteKanbanSection(projectId, section.id);
            const remaining = sections.filter((entry) => entry.id !== section.id);
            setSections(remaining);
            if (activeSectionId === section.id) {
                setActiveSectionId(remaining[0]?.id || null);
                setAddingColumn(null);
                setNewTask("");
                finishDrag();
            }
            setDeleteSectionTarget(null);
            setRenamingSectionId(null);
        } catch (error) {
            setKanbanError(mapApiError(error));
        } finally {
            setKanbanSaving(false);
        }
    }

    function cancelDeleteSection() {
        setDeleteSectionTarget(null);
    }

    function startTask(columnId) {
        if (!activeSection) {
            return;
        }
        setAddingColumn(columnId);
        setNewTask("");
    }

    function commitTask() {
        const title = newTask.trim();
        if (!title || !addingColumn || !activeSection) {
            return;
        }
        applyTasks([
            ...tasks,
            { id: newId("task"), column: addingColumn, title: title.slice(0, 240) }
        ]);
        setNewTask("");
        setAddingColumn(null);
    }

    function cancelTask() {
        setAddingColumn(null);
        setNewTask("");
    }

    function handleTaskKeyDown(event) {
        if (event.key === "Enter") {
            event.preventDefault();
            commitTask();
        } else if (event.key === "Escape") {
            event.preventDefault();
            cancelTask();
        }
    }

    function finishDrag() {
        dragRef.current = null;
        setDragging(false);
        setDraggingId(null);
        setGhost(null);
        document.body.style.userSelect = "";
    }

    function moveTask(id, columnId, beforeId) {
        if (id === beforeId) {
            return;
        }
        const moving = tasks.find((task) => task.id === id);
        if (!moving) {
            return;
        }
        const rest = tasks.filter((task) => task.id !== id);
        const moved = { ...moving, column: columnId };
        const index = beforeId ? rest.findIndex((task) => task.id === beforeId) : -1;
        applyTasks(index < 0
            ? [...rest, moved]
            : [...rest.slice(0, index), moved, ...rest.slice(index)]);
    }

    function handleTaskPointerDown(event, task) {
        if (!canManage || event.button !== 0 || event.target.closest("button")) {
            return;
        }
        const rect = event.currentTarget.getBoundingClientRect();
        event.preventDefault();
        dragRef.current = {
            id: task.id,
            title: task.title,
            startX: event.clientX,
            startY: event.clientY,
            offsetX: event.clientX - rect.left,
            offsetY: event.clientY - rect.top,
            width: rect.width,
            active: false
        };
        setDraggingId(task.id);
        setDragging(true);
    }

    function removeTask(id) {
        applyTasks(tasks.filter((task) => task.id !== id));
    }

    return (
        <div className={styles.testing}>
            <header className={styles.header}>
                <h1 className={styles.title}>Testing</h1>
                <p className={styles.subtitle}>
                    {canManage
                        ? "Gestiona la fase de testeo de tu proyecto."
                        : "Envía reportes del proyecto en testeo."}
                </p>
            </header>

            <ProjectCard
                projectName={project.projectName}
                developer={project.developer}
                currentVersion={project.currentVersion}
                thumbnail={project.thumbnail}
            />

            <section className={styles.panel}>
                <div className={styles.tabBar} role="tablist" aria-label="Secciones de testing">
                    {visibleTabs.map((entry) => (
                        <button
                            key={entry.id}
                            type="button"
                            role="tab"
                            aria-selected={tab === entry.id}
                            className={`${styles.tab} ${tab === entry.id ? styles["tab-active"] : ""}`}
                            onClick={() => setTab(entry.id)}
                        >
                            {entry.label}
                        </button>
                    ))}
                </div>

                <div className={styles.tabContent} role="tabpanel">
                    {tab === "codigos" && (
                        <div className={styles.startGrid}>
                            <section className={styles.sectionBox}>
                                <h2 className={styles.sectionTitle}>Códigos de testeo</h2>

                                <div className={styles.codeForm}>
                                    <label className={styles.codeField}>
                                        <span>Usos por código</span>
                                        <input
                                            className={styles.input}
                                            type="number"
                                            min="1"
                                            step="1"
                                            value={newCodeUses}
                                            onChange={(event) => setNewCodeUses(event.target.value)}
                                            aria-label="Cantidad de usos del código"
                                        />
                                    </label>
                                    <label className={styles.codeField}>
                                        <span>Expira el (opcional)</span>
                                        <input
                                            className={styles.input}
                                            type="datetime-local"
                                            value={newCodeExpires}
                                            onChange={(event) => setNewCodeExpires(event.target.value)}
                                            aria-label="Fecha de expiración del código"
                                        />
                                    </label>
                                    <button
                                        type="button"
                                        className={styles.generateButton}
                                        onClick={handleCreateCode}
                                        disabled={codesBusy}
                                    >
                                        {codesBusy ? "Generando…" : "Generar código"}
                                    </button>
                                </div>
                                {codesError && <p className={styles.codesError} role="alert">{codesError}</p>}

                                <h3 className={styles.listTitle}>Códigos del proyecto</h3>
                                <ul className={styles.list}>
                                    {activeCodes.map((entry) => {
                                        const status = codeStatus(entry);
                                        return (
                                            <li key={entry.id} className={styles.listItem}>
                                                <span className={styles.code}>{entry.code}</span>
                                                <span className={styles.codeMeta}>
                                                    {entry.used}/{entry.maxUses} usos · {entry.expiresAt ? `expira ${formatCodeDate(entry.expiresAt)}` : "sin expiración"} · creado {entry.createdAt}
                                                </span>
                                                <span className={`${styles.codeBadge} ${styles[`codeBadge-${status}`]}`}>
                                                    {CODE_STATUS_LABELS[status]}
                                                </span>
                                                <button type="button" className={styles.smallButton} onClick={() => copyCode(entry.code)}>
                                                    Copiar
                                                </button>
                                                <button
                                                    type="button"
                                                    className={entry.active ? styles.revokeButton : styles.smallButton}
                                                    disabled={codesBusy}
                                                    onClick={() => handleToggleCode(entry)}
                                                >
                                                    {entry.active ? "Revocar" : "Reactivar"}
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                                {activeCodes.length === 0 && (
                                    <p className={styles.codeDate}>Todavía no hay códigos. Generá el primero arriba.</p>
                                )}

                                <h3 className={styles.listTitle}>Códigos reclamados</h3>
                                <ul className={styles.list}>
                                    {claimedCodes.map((entry) => (
                                        <li key={entry.id} className={styles.listItem}>
                                            <span className={styles.code}>{entry.code}</span>
                                            <span className={styles.claimedBy}>{entry.tester}</span>
                                            <span className={styles.codeDate}>{entry.claimedAt}</span>
                                        </li>
                                    ))}
                                </ul>
                            </section>

                            <section className={styles.sectionBox}>
                                <h2 className={styles.sectionTitle}>Testers</h2>
                                <div className={styles.testerForm}>
                                    <input
                                        className={styles.input}
                                        type="text"
                                        placeholder="Usuario"
                                        aria-label="Usuario tester"
                                        value={testerInput}
                                        onChange={(event) => setTesterInput(event.target.value)}
                                    />
                                    <button type="button" className={styles.addButton} onClick={addTester}>
                                        Añadir
                                    </button>
                                </div>

                                <h3 className={styles.listTitle}>Testers activos</h3>
                                <ul className={styles.list}>
                                    {testers.map((tester) => (
                                        <li key={tester.id} className={styles.testerRow}>
                                            <span className={styles.avatar} aria-hidden="true">{tester.name.charAt(0)}</span>
                                            <span className={styles.testerName}>{tester.name}</span>
                                            <button type="button" className={styles.smallButton} onClick={() => removeTester(tester.id)}>
                                                Quitar
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        </div>
                    )}

                    {tab === "reportes" && (
                        <TestingReports
                            projectId={projectId}
                            viewer={viewer}
                            creatorId={creatorId}
                            testers={projectTesters}
                            canManage={canManage}
                            onKanbanChange={reloadKanban}
                        />
                    )}

                    {tab === "todo" && (
                        <div className={styles.todoLayout}>
                            <div className={styles.todoMain}>
                                <div className={styles.boardToolbar}>
                                    <button
                                        type="button"
                                        className={`${styles.folderButton} ${sectionsOpen ? styles["folderButton-active"] : ""}`}
                                        aria-label={sectionsOpen ? "Compactar secciones" : "Desplegar secciones"}
                                        aria-expanded={sectionsOpen}
                                        title={sectionsOpen ? "Compactar secciones" : "Desplegar secciones"}
                                        onClick={toggleSections}
                                    >
                                        {FOLDER_ICON}
                                    </button>
                                    {activeSection && <h2 className={styles.boardTitle}>{activeSection.name}</h2>}
                                    <span className={styles.saveState} aria-live="polite">
                                        {kanbanLoading ? "Cargando…" : kanbanSaving ? "Guardando…" : ""}
                                    </span>
                                </div>

                                {kanbanError && <p className={styles.boardError}>{kanbanError}</p>}

                                {kanbanLoading ? (
                                    <p className={styles.boardEmptyText}>Cargando el Kanban…</p>
                                ) : sections.length === 0 ? (
                                    <div className={styles.boardEmpty}>
                                        <p className={styles.boardEmptyTitle}>Todavía no hay un Kanban</p>
                                        <p className={styles.boardEmptyText}>
                                            {canManage
                                                ? "Creá una sección para empezar tu to-do list. Cada sección tiene su propio tablero."
                                                : "El creador todavía no creó secciones en este tablero."}
                                        </p>
                                        {canManage && (
                                            <button type="button" className={styles.newSectionButton} onClick={startSectionCreate}>
                                                Crear nueva sección
                                            </button>
                                        )}
                                    </div>
                                ) : !activeSection ? (
                                    <p className={styles.boardEmptyText}>Elegí una sección para ver su tablero.</p>
                                ) : (
                                    <div className={styles.board}>
                                        {COLUMNS.map((column) => {
                                            const columnTasks = tasks.filter((task) => task.column === column.id);
                                            return (
                                                <section
                                                    key={column.id}
                                                    ref={(node) => { columnRefs.current[column.id] = node; }}
                                                    className={`${styles.column} ${ghost?.overColumn === column.id ? styles["column-over"] : ""}`}
                                                >
                                                    <header className={styles.columnHead}>
                                                        <h2 className={styles.columnTitle}>{column.label}</h2>
                                                        <span className={styles.counter}>{columnTasks.length}</span>
                                                    </header>

                                                    <div className={styles.columnBody}>
                                                        {columnTasks.map((task) => (
                                                            <article
                                                                key={task.id}
                                                                ref={(node) => { taskRefs.current[task.id] = node; }}
                                                                className={`${styles.taskCard} ${draggingId === task.id && ghost ? styles["task-dragging"] : ""} ${ghost?.beforeId === task.id ? styles["task-over"] : ""}`}
                                                                title={canManage ? "Arrastrar tarea" : undefined}
                                                                onPointerDown={canManage ? (event) => handleTaskPointerDown(event, task) : undefined}
                                                            >
                                                                {canManage && <span className={styles.dragHandle} aria-hidden="true">⋮⋮</span>}
                                                                <span className={styles.taskTitle}>{task.title}</span>
                                                                {canManage && (
                                                                    <button
                                                                        type="button"
                                                                        className={styles.taskRemove}
                                                                        aria-label={`Eliminar ${task.title}`}
                                                                        onClick={() => removeTask(task.id)}
                                                                    >
                                                                        x
                                                                    </button>
                                                                )}
                                                            </article>
                                                        ))}
                                                    </div>

                                                    {!canManage ? null : addingColumn === column.id ? (
                                                        <div className={styles.taskComposer}>
                                                            <input
                                                                className={styles.input}
                                                                type="text"
                                                                autoFocus
                                                                aria-label={`Nueva tarea en ${column.label}`}
                                                                value={newTask}
                                                                onChange={(event) => setNewTask(event.target.value)}
                                                                onKeyDown={handleTaskKeyDown}
                                                            />
                                                            <button type="button" className={styles.smallButton} onClick={commitTask}>
                                                                Guardar
                                                            </button>
                                                            <button type="button" className={styles.smallButton} onClick={cancelTask}>
                                                                Cancelar
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <button type="button" className={styles.addTask} onClick={() => startTask(column.id)}>
                                                            + Añadir tarea
                                                        </button>
                                                    )}
                                                </section>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>

                            {sectionsOpen && (
                                <aside className={styles.sectionSidebar} aria-label="Secciones del Kanban">
                                    {canManage && (
                                        <button type="button" className={styles.newSectionButton} onClick={startSectionCreate}>
                                            Crear nueva sección
                                        </button>
                                    )}

                                    {canManage && creatingSection && (
                                        <div className={styles.sectionComposer}>
                                            <input
                                                className={styles.input}
                                                type="text"
                                                autoFocus
                                                maxLength={80}
                                                placeholder="Nombre de la sección"
                                                aria-label="Nombre de la nueva sección"
                                                value={newSectionName}
                                                onChange={(event) => setNewSectionName(event.target.value)}
                                                onKeyDown={handleSectionCreateKeyDown}
                                            />
                                            <div className={styles.sectionComposerActions}>
                                                <button
                                                    type="button"
                                                    className={styles.smallButton}
                                                    onClick={commitSectionCreate}
                                                    disabled={!newSectionName.trim() || kanbanSaving}
                                                >
                                                    Crear
                                                </button>
                                                <button type="button" className={styles.smallButton} onClick={cancelSectionCreate}>
                                                    Cancelar
                                                </button>
                                            </div>
                                        </div>
                                    )}

                                    {sections.length > 0 ? (
                                        <ul className={styles.sectionList}>
                                            {sections.map((section) => (
                                                <li key={section.id} className={styles.sectionItem}>
                                                    {renamingSectionId === section.id ? (
                                                        <div className={styles.sectionRename}>
                                                            <input
                                                                className={styles.input}
                                                                type="text"
                                                                autoFocus
                                                                maxLength={80}
                                                                aria-label={`Nuevo nombre para ${section.name}`}
                                                                value={renameValue}
                                                                onChange={(event) => setRenameValue(event.target.value)}
                                                                onKeyDown={handleSectionRenameKeyDown}
                                                            />
                                                            <div className={styles.sectionComposerActions}>
                                                                <button type="button" className={styles.smallButton} onClick={commitSectionRename}>
                                                                    Guardar
                                                                </button>
                                                                <button type="button" className={styles.smallButton} onClick={cancelSectionRename}>
                                                                    Cancelar
                                                                </button>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <>
                                                            <button
                                                                type="button"
                                                                className={`${styles.sectionButton} ${section.id === activeSectionId ? styles["sectionButton-active"] : ""}`}
                                                                aria-pressed={section.id === activeSectionId}
                                                                onClick={() => selectSection(section.id)}
                                                            >
                                                                <span className={styles.sectionName}>{section.name}</span>
                                                                <span className={styles.sectionCount}>{section.tasks.length}</span>
                                                            </button>
                                                            {canManage && (
                                                                <div className={styles.sectionActions}>
                                                                    <button
                                                                        type="button"
                                                                        className={styles.iconButton}
                                                                        aria-label={`Renombrar ${section.name}`}
                                                                        title="Renombrar sección"
                                                                        onClick={() => startSectionRename(section)}
                                                                    >
                                                                        {RENAME_ICON}
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        className={styles.iconButton}
                                                                        aria-label={`Borrar ${section.name}`}
                                                                        title="Borrar sección"
                                                                        onClick={() => requestDeleteSection(section)}
                                                                    >
                                                                        {DELETE_ICON}
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </>
                                                    )}
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <p className={styles.sidebarEmpty}>Todavía no hay secciones.</p>
                                    )}
                                </aside>
                            )}
                        </div>
                    )}
                </div>
            </section>

            {deleteSectionTarget && (
                <div
                    className={styles.modalOverlay}
                    role="presentation"
                    onMouseDown={(event) => {
                        if (event.target === event.currentTarget && !kanbanSaving) {
                            cancelDeleteSection();
                        }
                    }}
                >
                    <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="kanban-section-delete-title">
                        <h2 id="kanban-section-delete-title" className={styles.modalTitle}>Borrar sección</h2>
                        <p className={styles.modalText}>
                            La sección «{deleteSectionTarget.name}» tiene {deleteSectionTarget.tasks.length} tarea{deleteSectionTarget.tasks.length === 1 ? "" : "s"}.
                            {" "}Si la borrás, esas tareas se eliminan junto con la sección.
                        </p>
                        {kanbanError && <p className={styles.modalError} role="alert">{kanbanError}</p>}
                        <footer className={styles.modalActions}>
                            <button
                                type="button"
                                className={styles.dangerButton}
                                onClick={() => confirmDeleteSection(deleteSectionTarget)}
                                disabled={kanbanSaving}
                            >
                                {kanbanSaving ? "Borrando…" : "Borrar sección"}
                            </button>
                            <button
                                type="button"
                                className={styles.smallButton}
                                onClick={cancelDeleteSection}
                                disabled={kanbanSaving}
                            >
                                Cancelar
                            </button>
                        </footer>
                    </div>
                </div>
            )}

            {ghost && (
                <div
                    className={styles.dragGhost}
                    style={{ left: ghost.x, top: ghost.y, width: ghost.width }}
                    aria-hidden="true"
                >
                    <span className={styles.dragHandle}>⋮⋮</span>
                    <span className={styles.taskTitle}>{ghost.title}</span>
                </div>
            )}
        </div>
    );
}

export default Testing;
