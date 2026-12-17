import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import CustomFileDialog, { IMAGE_FILTERS } from "../CustomFileDialog.jsx";
import PostEditor from "../PostEditor.jsx";
import {
    bulkReports,
    createReport,
    createReportSection,
    deleteReport,
    deleteReportSection,
    fetchKanban,
    fetchReports,
    mapApiError,
    moveReport,
    updateReportSection
} from "../../utils/creatorApi.js";
import { DELETE_ICON, RENAME_ICON } from "./icons.jsx";
import ResizeHandles from "../ResizeHandles.jsx";
import useFloatingWindow from "../../hooks/useFloatingWindow.js";
import styles from "./Testing.module.css";
import { shrinkImageDataUrl } from "../../utils/imageResize.js";

const REPORT_PLACEHOLDER = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='360'%3E%3Crect width='640' height='360' fill='%23111111'/%3E%3Ctext x='320' y='188' fill='%23777777' font-family='sans-serif' font-size='24' text-anchor='middle'%3ESin%20imagen%3C/text%3E%3C/svg%3E";

// Mismo tope que REPORT_IMAGE_DATA_MAX del backend: una data URL más larga no
// entra en el reporte y el alta entera sería rechazada.
const REPORT_IMAGE_MAX_CHARS = 3_000_000;

const ALL_SECTIONS = "all";
const NO_SECTION = "none";

const SEARCH_FIELDS = [
    { value: "name", label: "Nombre" },
    { value: "tester", label: "Usuario" },
    { value: "body", label: "Descripción" },
    { value: "tags", label: "Tags/Etiquetas" },
    { value: "date", label: "Fecha" }
];

const INLINE_IMAGE_MD = /!\[([^\]]*)\]\((data:image\/[^)\s]+)\)/g;
const INLINE_IMAGE_HTML = /<img\b[^>]*\bsrc="(data:image\/[^"]+)"[^>]*>/gi;
const TOKEN_IMAGE_HTML = /<img\b[^>]*\bsrc="report-image:\/\/([A-Za-z0-9_-]{1,64})"[^>]*>/gi;
const REPORT_IMAGE_TOKEN = /report-image:\/\/([A-Za-z0-9_-]{1,64})/g;

function pad(value) {
    return String(value).padStart(2, "0");
}

function formatReportDate(value) {
    if (!value) {
        return "";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return String(value);
    }
    return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} · ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function reportDateInput(value) {
    if (!value) {
        return "";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return "";
    }
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function reportCountLabel(count) {
    return `${count} reporte${count === 1 ? "" : "s"}`;
}

function createLocalId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function imageExtension(url) {
    const value = String(url || "");
    const mime = /^data:image\/(png|jpe?g|webp|gif|svg\+xml)/i.exec(value)?.[1];
    if (mime) {
        const normalized = mime.toLowerCase();
        return normalized === "jpeg" ? "jpg" : normalized === "svg+xml" ? "svg" : normalized;
    }
    const ext = /\.(png|jpe?g|webp|gif|svg)(?:$|[?#])/i.exec(value)?.[1]?.toLowerCase();
    if (ext) {
        return ext === "jpeg" ? "jpg" : ext;
    }
    return "png";
}

function defaultImageName(index, url) {
    return `Imagen${index}.${imageExtension(url)}`;
}

function nextImageIndex(list) {
    let max = 0;
    (Array.isArray(list) ? list : []).forEach((entry) => {
        const match = /^Imagen(\d+)\./i.exec(String(entry?.name || ""));
        if (match) {
            max = Math.max(max, Number(match[1]));
        }
    });
    return max + 1;
}

function normalizeImageDescription(value) {
    const text = String(value || "").trim().slice(0, 400);
    return text || "Sin descripción";
}

// El texto guarda tokens cortos (report-image://id); la galería conserva la
// imagen real. Acá se registran los tokens referenciados, se convierten los
// <img src="token"> en texto que el servidor pueda expandir y todavía se
// extraen data URLs incrustadas a mano para que el source no cargue base64.
function collectInlineImages(sourceText, format, library) {
    const text = String(sourceText || "");
    const list = Array.isArray(library) ? library : [];
    const byId = new Map();
    const byUrl = new Map();
    list.forEach((entry) => {
        if (!entry?.url) {
            return;
        }
        byId.set(entry.id, entry);
        if (!byUrl.has(entry.url)) {
            byUrl.set(entry.url, entry);
        }
    });

    const images = [];
    const inserted = new Set();

    function register(id, url, name, description) {
        if (!id || !url || inserted.has(id)) {
            return;
        }
        inserted.add(id);
        const fallback = defaultImageName(images.length + 1, url);
        images.push({
            id,
            url,
            name: String(name || fallback).trim().slice(0, 120) || fallback,
            description: normalizeImageDescription(description)
        });
    }

    function tokenFor(url, alt) {
        const libraryEntry = byUrl.get(url);
        const id = libraryEntry?.id || createLocalId("rimg");
        register(
            id,
            url,
            libraryEntry?.name || alt || defaultImageName(images.length + 1, url),
            libraryEntry?.description
        );
        return `report-image://${id}`;
    }

    let nextSource = text.replace(TOKEN_IMAGE_HTML, (match, id) => `report-image://${id}`);

    if (format === "html") {
        nextSource = nextSource.replace(INLINE_IMAGE_HTML, (match, url) => {
            const alt = /alt="([^"]*)"/i.exec(match)?.[1] || "";
            return tokenFor(url, alt);
        });
    } else {
        nextSource = nextSource.replace(INLINE_IMAGE_MD, (match, alt, url) => tokenFor(url, alt));
    }

    for (const match of nextSource.matchAll(REPORT_IMAGE_TOKEN)) {
        const entry = byId.get(match[1]);
        if (entry) {
            register(entry.id, entry.url, entry.name, entry.description);
        }
    }

    return { source: nextSource, images };
}

function TestingReports({
    projectId = "",
    viewer = null,
    creatorId = null,
    testers = [],
    canManage = false,
    onKanbanChange
}) {
    const [sections, setSections] = useState([]);
    const [reports, setReports] = useState([]);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    const [activeSectionId, setActiveSectionId] = useState(ALL_SECTIONS);
    const [reportDate, setReportDate] = useState("");
    const [searchField, setSearchField] = useState("name");
    const [searchTerm, setSearchTerm] = useState("");

    const [selectedIds, setSelectedIds] = useState([]);
    const [moveTarget, setMoveTarget] = useState("");

    const [detailId, setDetailId] = useState(null);
    const [detailSectionId, setDetailSectionId] = useState(NO_SECTION);
    const [detailError, setDetailError] = useState("");

    const [deleteReports, setDeleteReports] = useState(null);
    const [deleteSectionTarget, setDeleteSectionTarget] = useState(null);
    const [confirmError, setConfirmError] = useState("");

    const [creatingSection, setCreatingSection] = useState(false);
    const [newSectionName, setNewSectionName] = useState("");
    const [renamingSectionId, setRenamingSectionId] = useState(null);
    const [renameValue, setRenameValue] = useState("");

    const [todoIds, setTodoIds] = useState([]);
    const [todoTitle, setTodoTitle] = useState("");
    const [todoSectionId, setTodoSectionId] = useState("");
    const [todoCreateSection, setTodoCreateSection] = useState(false);
    const [todoNewSectionName, setTodoNewSectionName] = useState("");
    const [kanbanSections, setKanbanSections] = useState([]);
    const [kanbanLoading, setKanbanLoading] = useState(false);
    const [todoError, setTodoError] = useState("");
    const [savingTodo, setSavingTodo] = useState(false);

    // Alta de reportes: la portada y la galería del cuerpo acompañan al editor
    // de Comunidad reutilizado.
    const [composerOpen, setComposerOpen] = useState(false);
    const [composerName, setComposerName] = useState("");
    const [composerSectionId, setComposerSectionId] = useState(NO_SECTION);
    const [composerCover, setComposerCover] = useState("");
    const [composerImages, setComposerImages] = useState([]);
    const [composerDraft, setComposerDraft] = useState({ url: "", name: "", description: "" });
    const [composerError, setComposerError] = useState("");
    const [fileTarget, setFileTarget] = useState(null);
    const editorRef = useRef(null);
    const composeWindow = useFloatingWindow({ initialWidth: 1040, initialHeight: 720, minWidth: 460, minHeight: 340, storageKey: "testing-compose" });
    const detailWindow = useFloatingWindow({ initialWidth: 760, initialHeight: 680, minWidth: 420, minHeight: 320, storageKey: "testing-detail" });
    const todoWindow = useFloatingWindow({ initialWidth: 520, initialHeight: 440, minWidth: 380, minHeight: 280, storageKey: "testing-todo" });

    const viewerId = viewer?.id === undefined || viewer?.id === null ? null : Number(viewer.id);
    const viewerUsername = String(viewer?.username || "");
    const isOwner = Boolean(canManage)
        || (viewerId !== null && creatorId !== null && viewerId === Number(creatorId));
    const isViewerTester = Boolean(viewer) && Array.isArray(testers) && testers.some((tester) => {
        if (tester === null || tester === undefined) {
            return false;
        }
        if (typeof tester === "object") {
            return (viewerId !== null && Number(tester.id) === viewerId)
                || (viewerUsername !== "" && String(tester.username || "") === viewerUsername);
        }
        return (viewerId !== null && Number(tester) === viewerId)
            || (viewerUsername !== "" && String(tester) === viewerUsername);
    });
    const canCreateReport = Boolean(viewer) && (
        (viewerId !== null && creatorId !== null && viewerId === Number(creatorId))
        || isViewerTester
    );

    const detailReport = reports.find((report) => report.id === detailId) || null;
    const selectedReports = reports.filter((report) => selectedIds.includes(report.id));
    const todoReports = reports.filter((report) => todoIds.includes(report.id));
    const hasFilters = Boolean(reportDate || searchTerm.trim() || activeSectionId !== ALL_SECTIONS);

    function sectionLabel(sectionId) {
        return sections.find((section) => section.id === sectionId)?.name || "Sin sección";
    }

    function reportsInSection(sectionId) {
        return reports.filter((report) => (report.sectionId || null) === sectionId).length;
    }

    const visibleReports = useMemo(() => {
        const needle = searchTerm.trim().replace(/^#+/, "").toLocaleLowerCase("es");
        return reports.filter((report) => {
            if (activeSectionId === NO_SECTION && report.sectionId) {
                return false;
            }
            if (activeSectionId !== ALL_SECTIONS && activeSectionId !== NO_SECTION && report.sectionId !== activeSectionId) {
                return false;
            }
            if (reportDate && reportDateInput(report.createdAt) !== reportDate) {
                return false;
            }
            if (!needle) {
                return true;
            }
            let haystack = report.name;
            if (searchField === "tester") {
                haystack = report.tester;
            } else if (searchField === "body") {
                haystack = report.body;
            } else if (searchField === "tags") {
                haystack = Array.isArray(report.tags) ? report.tags.join(" ") : "";
            } else if (searchField === "date") {
                haystack = `${formatReportDate(report.createdAt)} ${report.createdAt || ""}`;
            }
            return String(haystack || "").toLocaleLowerCase("es").includes(needle);
        });
    }, [reports, activeSectionId, reportDate, searchField, searchTerm]);

    const allVisibleSelected = visibleReports.length > 0
        && visibleReports.every((report) => selectedIds.includes(report.id));

    useEffect(() => {
        if (!projectId) {
            setSections([]);
            setReports([]);
            return undefined;
        }

        let cancelled = false;
        setLoading(true);
        setError("");
        fetchReports(projectId)
            .then((data) => {
                if (cancelled) {
                    return;
                }
                setSections(Array.isArray(data?.sections) ? data.sections : []);
                setReports(Array.isArray(data?.reports) ? data.reports : []);
            })
            .catch((loadError) => {
                if (!cancelled) {
                    setError(mapApiError(loadError));
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setLoading(false);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [projectId]);

    useEffect(() => {
        setSelectedIds((previous) => {
            const next = previous.filter((id) => reports.some((report) => report.id === id));
            return next.length === previous.length ? previous : next;
        });
    }, [reports]);

    // Si la vista deja de ser la del propietario, no queda abierta ninguna
    // acción de gestión a medio camino.
    useEffect(() => {
        if (isOwner) {
            return;
        }
        setSelectedIds([]);
        setMoveTarget("");
        setDeleteReports(null);
        setDeleteSectionTarget(null);
        setTodoIds([]);
        setCreatingSection(false);
        setRenamingSectionId(null);
    }, [isOwner]);

    useEffect(() => {
        if (!notice) {
            return undefined;
        }
        const timer = window.setTimeout(() => setNotice(""), 4500);
        return () => window.clearTimeout(timer);
    }, [notice]);

    useEffect(() => {
        function handleKeyDown(event) {
            if (event.key !== "Escape") {
                return;
            }
            if (fileTarget) {
                setFileTarget(null);
                return;
            }
            if (composerOpen) {
                closeComposer();
                return;
            }
            if (todoIds.length > 0) {
                closeTodo();
                return;
            }
            if (deleteReports) {
                setDeleteReports(null);
                setConfirmError("");
                return;
            }
            if (deleteSectionTarget) {
                setDeleteSectionTarget(null);
                setConfirmError("");
                return;
            }
            if (detailId) {
                setDetailId(null);
                setDetailError("");
            }
        }
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [fileTarget, composerOpen, todoIds.length, deleteReports, deleteSectionTarget, detailId]);

    function reloadReports() {
        if (!projectId) {
            return Promise.resolve();
        }
        setError("");
        return fetchReports(projectId)
            .then((data) => {
                setSections(Array.isArray(data?.sections) ? data.sections : []);
                setReports(Array.isArray(data?.reports) ? data.reports : []);
            })
            .catch((loadError) => setError(mapApiError(loadError)));
    }

    function clearFilters() {
        setReportDate("");
        setSearchField("name");
        setSearchTerm("");
        setActiveSectionId(ALL_SECTIONS);
    }

    function selectSection(sectionId) {
        setActiveSectionId(sectionId);
        setSelectedIds([]);
        setMoveTarget("");
        setRenamingSectionId(null);
        setCreatingSection(false);
        setNewSectionName("");
    }

    // -----------------------------------------------------------------------
    // Secciones de reportes
    // -----------------------------------------------------------------------

    function startSectionCreate() {
        if (!isOwner) {
            return;
        }
        setCreatingSection(true);
        setNewSectionName("");
        setRenamingSectionId(null);
        setError("");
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
        if (!isOwner || !name || !projectId || saving) {
            return;
        }
        setSaving(true);
        setError("");
        try {
            const data = await createReportSection(projectId, name);
            if (data?.section) {
                setSections((previous) => [...previous, data.section]);
                setNotice(`Sección «${data.section.name}» creada.`);
            }
            setCreatingSection(false);
            setNewSectionName("");
        } catch (createError) {
            setError(mapApiError(createError));
        } finally {
            setSaving(false);
        }
    }

    function startSectionRename(section) {
        if (!isOwner) {
            return;
        }
        setRenamingSectionId(section.id);
        setRenameValue(section.name);
        setCreatingSection(false);
        setError("");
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
        if (!isOwner) {
            return;
        }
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
        if (!projectId || saving) {
            return;
        }
        setSaving(true);
        setError("");
        try {
            const data = await updateReportSection(projectId, section.id, name);
            if (data?.section) {
                setSections((previous) => previous.map((entry) => (
                    entry.id === section.id ? { ...entry, name: data.section.name } : entry
                )));
            }
            cancelSectionRename();
        } catch (renameError) {
            setError(mapApiError(renameError));
        } finally {
            setSaving(false);
        }
    }

    function requestDeleteSection(section) {
        if (!isOwner) {
            return;
        }
        const count = reportsInSection(section.id);
        setConfirmError("");
        if (count === 0) {
            runDeleteSection(section);
            return;
        }
        setDeleteSectionTarget({ section, count });
        setRenamingSectionId(null);
    }

    async function runDeleteSection(section) {
        if (!isOwner || !projectId || saving) {
            return;
        }
        setSaving(true);
        setError("");
        setConfirmError("");
        try {
            await deleteReportSection(projectId, section.id);
            setSections((previous) => previous.filter((entry) => entry.id !== section.id));
            setReports((previous) => previous.map((report) => (
                report.sectionId === section.id ? { ...report, sectionId: null } : report
            )));
            if (activeSectionId === section.id) {
                setActiveSectionId(ALL_SECTIONS);
            }
            setDeleteSectionTarget(null);
            setRenamingSectionId(null);
            setNotice(`Sección «${section.name}» eliminada.`);
        } catch (deleteError) {
            setConfirmError(mapApiError(deleteError));
            setError(mapApiError(deleteError));
        } finally {
            setSaving(false);
        }
    }

    // -----------------------------------------------------------------------
    // Alta de reportes
    // -----------------------------------------------------------------------

    function openComposer() {
        if (!canCreateReport) {
            return;
        }
        setComposerOpen(true);
        setComposerName("");
        setComposerSectionId(
            activeSectionId !== ALL_SECTIONS && activeSectionId !== NO_SECTION
                ? activeSectionId
                : NO_SECTION
        );
        setComposerCover("");
        setComposerImages([]);
        setComposerDraft({ url: "", name: "", description: "" });
        setComposerError("");
        setFileTarget(null);
    }

    function closeComposer() {
        setComposerOpen(false);
        setComposerName("");
        setComposerSectionId(NO_SECTION);
        setComposerCover("");
        setComposerImages([]);
        setComposerDraft({ url: "", name: "", description: "" });
        setComposerError("");
        setFileTarget(null);
    }

    async function handleFileSelected(path) {
        const target = fileTarget;
        setFileTarget(null);
        try {
            let dataUrl = await invoke("read_file_as_data_url", { path });
            if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
                setComposerError("El archivo elegido no es una imagen válida.");
                return;
            }
            if (dataUrl.length > REPORT_IMAGE_MAX_CHARS) {
                dataUrl = await shrinkImageDataUrl(dataUrl, { max: 1920, quality: 0.88, type: dataUrl.startsWith("data:image/png") ? "image/png" : "image/jpeg" }) || dataUrl;
            }
            if (dataUrl.length > REPORT_IMAGE_MAX_CHARS) {
                setComposerError("La imagen es demasiado grande para un reporte (máximo 3 MB).");
                return;
            }
            if (target === "cover") {
                setComposerCover(dataUrl);
                setComposerError("");
            } else if (target === "body") {
                // Subir una imagen la inserta en el cursor sin pasos extra.
                if (insertBodyImage(dataUrl, {
                    name: composerDraft.name,
                    description: composerDraft.description
                })) {
                    setComposerDraft({ url: "", name: "", description: "" });
                }
            }
        } catch (fileError) {
            setComposerError(String(fileError?.message || fileError));
        }
    }

    function insertBodyImage(url, details = {}) {
        const raw = String(url || "").trim();
        if (!raw) {
            setComposerError("Elegí un archivo o pegá la URL de una imagen.");
            return false;
        }
        if (composerImages.length >= 8) {
            setComposerError("El cuerpo del reporte admite hasta 8 imágenes.");
            return false;
        }
        const entry = {
            id: createLocalId("rimg"),
            url: raw,
            name: String(details.name || "").trim().slice(0, 120)
                || defaultImageName(nextImageIndex(composerImages), raw),
            description: normalizeImageDescription(details.description)
        };
        if (editorRef.current?.insertImage({
            url: entry.url,
            alt: entry.name,
            token: `report-image://${entry.id}`
        }) === false) {
            setComposerError("La imagen no se pudo insertar en el texto.");
            return false;
        }
        setComposerImages((previous) => [...previous, entry]);
        setComposerError("");
        return true;
    }

    function addBodyImageByUrl() {
        if (!insertBodyImage(composerDraft.url, {
            name: composerDraft.name,
            description: composerDraft.description
        })) {
            return;
        }
        setComposerDraft({ url: "", name: "", description: "" });
    }

    function insertBodyImageAgain(image) {
        if (editorRef.current?.insertImage({
            url: image.url,
            alt: image.name,
            token: `report-image://${image.id}`
        }) === false) {
            setComposerError("La imagen no se pudo insertar en el texto.");
            return;
        }
        setComposerError("");
    }

    function removeBodyImage(imageId) {
        const target = composerImages.find((image) => image.id === imageId);
        if (target) {
            editorRef.current?.removeImage(target.url);
        }
        setComposerImages((previous) => previous.filter((image) => image.id !== imageId));
    }

    async function submitReport(payload) {
        if (!canCreateReport) {
            throw new Error("Solo el creador del proyecto y sus testers agregados pueden reportar.");
        }
        const name = composerName.trim();
        if (!name) {
            throw new Error("Escribí un nombre para el reporte.");
        }
        if (!payload.source.trim()) {
            throw new Error("Escribí el contenido del reporte.");
        }
        const inline = collectInlineImages(payload.source, payload.format, composerImages);
        const data = await createReport(projectId, {
            authorId: viewer?.id ?? null,
            author: viewer?.username || "",
            name,
            sectionId: composerSectionId === NO_SECTION ? null : composerSectionId,
            cover: composerCover || null,
            images: inline.images,
            source: inline.source,
            format: payload.format,
            visibility: "public",
            tags: payload.tags,
            attachments: payload.attachments
        });
        if (data?.report) {
            setReports((previous) => [
                data.report,
                ...previous.filter((report) => report.id !== data.report.id)
            ]);
            setNotice(`Reporte «${data.report.name}» creado.`);
        }
        closeComposer();
    }

    // -----------------------------------------------------------------------
    // Selección y acciones masivas
    // -----------------------------------------------------------------------

    function toggleSelected(reportId) {
        if (!isOwner) {
            return;
        }
        setSelectedIds((previous) => (
            previous.includes(reportId)
                ? previous.filter((id) => id !== reportId)
                : [...previous, reportId]
        ));
    }

    function toggleSelectAll() {
        if (!isOwner) {
            return;
        }
        if (allVisibleSelected) {
            setSelectedIds((previous) => previous.filter((id) => !visibleReports.some((report) => report.id === id)));
            return;
        }
        setSelectedIds((previous) => {
            const next = [...previous];
            visibleReports.forEach((report) => {
                if (!next.includes(report.id)) {
                    next.push(report.id);
                }
            });
            return next;
        });
    }

    function clearSelection() {
        setSelectedIds([]);
        setMoveTarget("");
    }

    async function moveSelected() {
        if (!isOwner || !moveTarget || selectedIds.length === 0 || !projectId || saving) {
            return;
        }
        const sectionId = moveTarget === NO_SECTION ? null : moveTarget;
        setSaving(true);
        setError("");
        try {
            const data = await bulkReports(projectId, {
                action: "move",
                reportIds: selectedIds,
                sectionId
            });
            setReports((previous) => previous.map((report) => (
                selectedIds.includes(report.id) ? { ...report, sectionId } : report
            )));
            setNotice(`${reportCountLabel(data?.moved || selectedIds.length)} movidos a «${sectionLabel(sectionId)}».`);
            clearSelection();
        } catch (moveError) {
            setError(mapApiError(moveError));
        } finally {
            setSaving(false);
        }
    }

    function askDeleteReports(ids) {
        if (!isOwner || !ids.length) {
            return;
        }
        setDeleteReports([...ids]);
        setConfirmError("");
        setDetailId(null);
        setDetailError("");
    }

    async function confirmDeleteReports() {
        if (!isOwner || !deleteReports || !deleteReports.length || !projectId || saving) {
            return;
        }
        setSaving(true);
        setConfirmError("");
        setError("");
        try {
            if (deleteReports.length === 1) {
                await deleteReport(projectId, deleteReports[0]);
            } else {
                await bulkReports(projectId, { action: "delete", reportIds: deleteReports });
            }
            const removing = new Set(deleteReports);
            setReports((previous) => previous.filter((report) => !removing.has(report.id)));
            setSelectedIds((previous) => previous.filter((id) => !removing.has(id)));
            setNotice(`${reportCountLabel(removing.size)} eliminado${removing.size === 1 ? "" : "s"}.`);
            setDeleteReports(null);
        } catch (deleteError) {
            setConfirmError(mapApiError(deleteError));
        } finally {
            setSaving(false);
        }
    }

    // -----------------------------------------------------------------------
    // Detalle del reporte
    // -----------------------------------------------------------------------

    function openDetail(report) {
        setDetailId(report.id);
        setDetailSectionId(report.sectionId || NO_SECTION);
        setDetailError("");
    }

    function closeDetail() {
        setDetailId(null);
        setDetailSectionId(NO_SECTION);
        setDetailError("");
    }

    async function saveDetailSection() {
        if (!isOwner || !detailReport || !projectId || saving) {
            return;
        }
        const sectionId = detailSectionId === NO_SECTION ? null : detailSectionId;
        if (sectionId === (detailReport.sectionId || null)) {
            return;
        }
        setSaving(true);
        setDetailError("");
        try {
            const data = await moveReport(projectId, detailReport.id, sectionId);
            if (data?.report) {
                setReports((previous) => previous.map((report) => (
                    report.id === detailReport.id ? { ...report, sectionId: data.report.sectionId } : report
                )));
            }
            setNotice(`Reporte movido a «${sectionLabel(sectionId)}».`);
        } catch (moveError) {
            setDetailError(mapApiError(moveError));
        } finally {
            setSaving(false);
        }
    }

    // -----------------------------------------------------------------------
    // Añadir a To-Do List
    // -----------------------------------------------------------------------

    function openTodo(ids) {
        if (!isOwner) {
            return;
        }
        const targets = reports.filter((report) => ids.includes(report.id));
        if (!projectId || targets.length === 0) {
            return;
        }
        setTodoIds(targets.map((report) => report.id));
        setTodoTitle(targets.length === 1 ? targets[0].name : "");
        setTodoNewSectionName("");
        setTodoError("");
        setKanbanSections([]);
        setTodoSectionId("");
        setTodoCreateSection(false);
        setKanbanLoading(true);
        fetchKanban(projectId)
            .then((data) => {
                const list = Array.isArray(data?.sections) ? data.sections : [];
                setKanbanSections(list);
                setTodoSectionId(list[0]?.id || "");
                setTodoCreateSection(list.length === 0);
            })
            .catch((kanbanError) => setTodoError(mapApiError(kanbanError)))
            .finally(() => setKanbanLoading(false));
    }

    function closeTodo() {
        setTodoIds([]);
        setTodoTitle("");
        setTodoSectionId("");
        setTodoCreateSection(false);
        setTodoNewSectionName("");
        setTodoError("");
        setKanbanSections([]);
        setKanbanLoading(false);
    }

    function toggleTodoCreateSection() {
        setTodoCreateSection((previous) => !previous);
        setTodoError("");
    }

    async function submitTodo() {
        if (!isOwner || todoIds.length === 0 || !projectId || savingTodo || kanbanLoading) {
            return;
        }
        const wantsNewSection = todoCreateSection || kanbanSections.length === 0;
        if (wantsNewSection && !todoNewSectionName.trim()) {
            setTodoError("Escribí un nombre para la nueva sección del Kanban.");
            return;
        }
        if (!wantsNewSection && !todoSectionId) {
            setTodoError("Elegí una sección del Kanban.");
            return;
        }
        setSavingTodo(true);
        setTodoError("");
        try {
            const payload = { action: "todo", reportIds: todoIds };
            if (todoTitle.trim()) {
                payload.taskTitle = todoTitle.trim();
            }
            if (wantsNewSection) {
                payload.newSectionName = todoNewSectionName.trim();
            } else {
                payload.kanbanSectionId = todoSectionId;
            }
            const data = await bulkReports(projectId, payload);
            setNotice(`${data?.created || todoIds.length} tarea${(data?.created || todoIds.length) === 1 ? "" : "s"} añadida${(data?.created || todoIds.length) === 1 ? "" : "s"} al Kanban.`);
            setSelectedIds((previous) => previous.filter((id) => !todoIds.includes(id)));
            closeTodo();
            if (typeof onKanbanChange === "function") {
                onKanbanChange();
            }
        } catch (todoSubmitError) {
            setTodoError(mapApiError(todoSubmitError));
        } finally {
            setSavingTodo(false);
        }
    }

    const wantsNewKanbanSection = todoCreateSection || kanbanSections.length === 0;
    const todoSubmitDisabled = savingTodo
        || kanbanLoading
        || todoReports.length === 0
        || (wantsNewKanbanSection ? !todoNewSectionName.trim() : !todoSectionId);

    return (
        <div className={styles.reportsShell}>
            {error && (
                <div className={styles.reportErrorBar} role="alert">
                    <span>{error}</span>
                    <button type="button" className={styles.smallButton} onClick={reloadReports}>
                        Reintentar
                    </button>
                </div>
            )}
            {notice && <p className={styles.reportNotice} role="status">{notice}</p>}

            <div className={styles.reportsLayout}>
                <div className={styles.reportsMain}>
                    <div className={styles.reportsToolbar}>
                        <div className={styles.filterGroup}>
                            <label className={styles.filterField}>
                                <span>Fecha</span>
                                <input
                                    className={styles.input}
                                    type="date"
                                    value={reportDate}
                                    onChange={(event) => setReportDate(event.target.value)}
                                />
                            </label>
                            <label className={styles.filterField}>
                                <span>Buscar por</span>
                                <select
                                    className={styles.select}
                                    value={searchField}
                                    onChange={(event) => setSearchField(event.target.value)}
                                >
                                    {SEARCH_FIELDS.map((field) => (
                                        <option key={field.value} value={field.value}>{field.label}</option>
                                    ))}
                                </select>
                            </label>
                            {hasFilters && (
                                <button type="button" className={styles.clearFilters} onClick={clearFilters}>
                                    Limpiar filtros
                                </button>
                            )}
                        </div>
                        <div className={styles.reportsToolbarActions}>
                            <div className={styles.searchBox}>
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                                    <circle cx="11" cy="11" r="7" />
                                    <path d="M20 20l-4-4" />
                                </svg>
                                <input
                                    className={styles.searchInput}
                                    type="search"
                                    placeholder={`Buscar por: ${SEARCH_FIELDS.find((field) => field.value === searchField)?.label || "Reportes"}`}
                                    aria-label={`Buscar por ${SEARCH_FIELDS.find((field) => field.value === searchField)?.label || "reportes"}`}
                                    value={searchTerm}
                                    onChange={(event) => setSearchTerm(event.target.value)}
                                />
                            </div>
                            {canCreateReport && (
                                <button type="button" className={styles.primaryButton} onClick={openComposer}>
                                    Crear reporte
                                </button>
                            )}
                        </div>
                    </div>

                    {isOwner && selectedReports.length > 0 && (
                        <div className={styles.selectionBar}>
                            <span className={styles.selectionCount}>
                                {selectedReports.length} seleccionado{selectedReports.length === 1 ? "" : "s"}
                            </span>
                            <div className={styles.selectionActions}>
                                <button
                                    type="button"
                                    className={styles.selectionButton}
                                    onClick={() => openTodo(selectedReports.map((report) => report.id))}
                                >
                                    Añadir a To-Do List
                                </button>
                                <select
                                    className={styles.selectionSelect}
                                    aria-label="Sección de destino"
                                    value={moveTarget}
                                    onChange={(event) => setMoveTarget(event.target.value)}
                                >
                                    <option value="">Mover a…</option>
                                    <option value={NO_SECTION}>Sin sección</option>
                                    {sections.map((section) => (
                                        <option key={section.id} value={section.id}>{section.name}</option>
                                    ))}
                                </select>
                                <button
                                    type="button"
                                    className={styles.smallButton}
                                    onClick={moveSelected}
                                    disabled={!moveTarget || saving}
                                >
                                    Mover
                                </button>
                                <button
                                    type="button"
                                    className={styles.dangerButton}
                                    onClick={() => askDeleteReports(selectedReports.map((report) => report.id))}
                                >
                                    Eliminar reporte
                                </button>
                                <button type="button" className={styles.smallButton} onClick={clearSelection}>
                                    Limpiar
                                </button>
                            </div>
                        </div>
                    )}

                    <div className={styles.reportListHead}>
                        {isOwner ? (
                            <label className={styles.selectAll}>
                                <input
                                    className={styles.reportCheckbox}
                                    type="checkbox"
                                    checked={allVisibleSelected}
                                    onChange={toggleSelectAll}
                                    disabled={visibleReports.length === 0}
                                />
                                <span>Seleccionar visibles</span>
                            </label>
                        ) : (
                            <span className={styles.reportCount}>Reportes de testeo</span>
                        )}
                        <span className={styles.reportCount}>{reportCountLabel(visibleReports.length)}</span>
                    </div>

                    {loading ? (
                        <p className={styles.boardEmptyText}>Cargando reportes…</p>
                    ) : visibleReports.length === 0 ? (
                        <div className={styles.reportEmpty}>
                            <p className={styles.boardEmptyTitle}>
                                {reports.length === 0 ? "Todavía no hay reportes" : "Sin coincidencias"}
                            </p>
                            <p className={styles.boardEmptyText}>
                                {reports.length === 0
                                    ? (isOwner
                                        ? "Los reportes que envíen los testers aparecerán acá."
                                        : "Cuando envíes un reporte, aparecerá acá.")
                                    : "Probá con otra búsqueda, otra fecha u otra sección."}
                            </p>
                            {hasFilters && (
                                <button type="button" className={styles.smallButton} onClick={clearFilters}>
                                    Limpiar filtros
                                </button>
                            )}
                        </div>
                    ) : (
                        <div className={styles.reportList}>
                            {visibleReports.map((report) => {
                                const selected = selectedIds.includes(report.id);
                                return (
                                    <article
                                        key={report.id}
                                        className={`${styles.reportCard} ${selected ? styles["reportCard-selected"] : ""}`}
                                        role="button"
                                        tabIndex={0}
                                        aria-label={`Abrir reporte ${report.name}`}
                                        onClick={() => openDetail(report)}
                                        onKeyDown={(event) => {
                                            if (event.target !== event.currentTarget) {
                                                return;
                                            }
                                            if (event.key === "Enter" || event.key === " ") {
                                                event.preventDefault();
                                                openDetail(report);
                                            }
                                        }}
                                    >
                                        {isOwner && (
                                            <label
                                                className={styles.reportCheck}
                                                onClick={(event) => event.stopPropagation()}
                                            >
                                                <input
                                                    className={styles.reportCheckbox}
                                                    type="checkbox"
                                                    checked={selected}
                                                    aria-label={`Seleccionar ${report.name}`}
                                                    onChange={() => toggleSelected(report.id)}
                                                />
                                            </label>
                                        )}
                                        <img
                                            className={styles.reportImage}
                                            src={report.image || REPORT_PLACEHOLDER}
                                            alt=""
                                            onError={(event) => { event.currentTarget.src = REPORT_PLACEHOLDER; }}
                                        />
                                        <div className={styles.reportInfo}>
                                            <h3 className={styles.reportName}>{report.name}</h3>
                                            <p className={styles.reportMeta}>
                                                {report.tester || "Usuario"} · {formatReportDate(report.createdAt)}
                                            </p>
                                            <span className={styles.reportSectionTag}>{sectionLabel(report.sectionId)}</span>
                                            {Array.isArray(report.tags) && report.tags.length > 0 && (
                                                <div className={styles.reportCardTags}>
                                                    {report.tags.slice(0, 4).map((tag) => (
                                                        <span key={tag} className={styles.reportCardTag}>#{tag}</span>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    </article>
                                );
                            })}
                        </div>
                    )}
                </div>

                <aside className={styles.sectionSidebar} aria-label="Secciones de reportes">
                    {isOwner && (
                        <button type="button" className={styles.newSectionButton} onClick={startSectionCreate}>
                            Crear nueva sección
                        </button>
                    )}

                    {isOwner && creatingSection && (
                        <div className={styles.sectionComposer}>
                            <input
                                className={styles.input}
                                type="text"
                                autoFocus
                                maxLength={80}
                                placeholder="Nombre de la sección"
                                aria-label="Nombre de la nueva sección de reportes"
                                value={newSectionName}
                                onChange={(event) => setNewSectionName(event.target.value)}
                                onKeyDown={handleSectionCreateKeyDown}
                            />
                            <div className={styles.sectionComposerActions}>
                                <button
                                    type="button"
                                    className={styles.smallButton}
                                    onClick={commitSectionCreate}
                                    disabled={!newSectionName.trim() || saving}
                                >
                                    Crear
                                </button>
                                <button type="button" className={styles.smallButton} onClick={cancelSectionCreate}>
                                    Cancelar
                                </button>
                            </div>
                        </div>
                    )}

                    <ul className={styles.sectionList}>
                        <li className={styles.sectionItem}>
                            <button
                                type="button"
                                className={`${styles.sectionButton} ${activeSectionId === ALL_SECTIONS ? styles["sectionButton-active"] : ""}`}
                                aria-pressed={activeSectionId === ALL_SECTIONS}
                                onClick={() => selectSection(ALL_SECTIONS)}
                            >
                                <span className={styles.sectionName}>Todas</span>
                                <span className={styles.sectionCount}>{reports.length}</span>
                            </button>
                        </li>
                        <li className={styles.sectionItem}>
                            <button
                                type="button"
                                className={`${styles.sectionButton} ${activeSectionId === NO_SECTION ? styles["sectionButton-active"] : ""}`}
                                aria-pressed={activeSectionId === NO_SECTION}
                                onClick={() => selectSection(NO_SECTION)}
                            >
                                <span className={styles.sectionName}>Sin sección</span>
                                <span className={styles.sectionCount}>{reportsInSection(null)}</span>
                            </button>
                        </li>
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
                                            <span className={styles.sectionCount}>{reportsInSection(section.id)}</span>
                                        </button>
                                        <div className={styles.sectionActions}>
                                            {isOwner && (
                                                <>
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
                                                </>
                                            )}
                                        </div>
                                    </>
                                )}
                            </li>
                        ))}
                    </ul>

                    {sections.length === 0 && (
                        <p className={styles.sidebarEmpty}>Todavía no hay secciones personalizadas.</p>
                    )}
                </aside>
            </div>

            {composerOpen && (
                <div
                    className={styles.modalOverlay}
                    role="presentation"
                    onMouseDown={(event) => { if (event.target === event.currentTarget) closeComposer(); }}
                >
                    <div
                        ref={composeWindow.panelRef}
                        className={styles.modalWindow}
                        style={composeWindow.style}
                    >
                        <ResizeHandles onResizeStart={composeWindow.startResize} />
                        <div
                            className={`${styles.modal} ${styles.modalFill} ${styles.reportComposeModal}`}
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="report-compose-title"
                        >
                        <header className={styles.modalHeader} onPointerDown={composeWindow.startDrag}>
                            <div>
                                <p className={styles.modalKicker}>
                                    Nuevo reporte de {viewer?.displayName || viewer?.username || "usuario"}
                                </p>
                                <h2 id="report-compose-title" className={styles.modalTitle}>Crear reporte</h2>
                            </div>
                            <button type="button" className={styles.modalClose} aria-label="Cerrar formulario" onClick={closeComposer}>
                                ×
                            </button>
                        </header>

                        {composerError && <p className={styles.modalError} role="alert">{composerError}</p>}

                        <PostEditor
                            ref={editorRef}
                            creator={viewer?.username || ""}
                            onSubmit={submitReport}
                            onCancel={closeComposer}
                            onError={() => {}}
                            heading="Contenido del reporte"
                            hint="Markdown o HTML con vista previa. Las imágenes del cuerpo se insertan en la posición del cursor; en modo Visual podés arrastrarlas dentro del texto."
                            submitLabel="Crear reporte"
                            busyLabel="Creando…"
                            successNotice="Reporte creado."
                            resetOnSubmit={false}
                            showVisibility={false}
                            showAttachments={false}
                            allowDataImages
                            imageTokens={composerImages}
                            defaultFormat="html"
                            headerFields={(
                                <div className={styles.composeFields}>
                                    <label className={styles.composeField}>
                                        <span>Nombre del reporte</span>
                                        <input
                                            className={styles.input}
                                            type="text"
                                            maxLength={240}
                                            placeholder="Resumen del problema o sugerencia"
                                            value={composerName}
                                            onChange={(event) => setComposerName(event.target.value)}
                                        />
                                    </label>

                                    <label className={styles.composeField}>
                                        <span>Sección</span>
                                        <select
                                            className={styles.select}
                                            value={composerSectionId}
                                            onChange={(event) => setComposerSectionId(event.target.value)}
                                        >
                                            <option value={NO_SECTION}>Sin sección</option>
                                            {sections.map((section) => (
                                                <option key={section.id} value={section.id}>{section.name}</option>
                                            ))}
                                        </select>
                                    </label>

                                    <div className={styles.composeField}>
                                        <span>Portada principal</span>
                                        <div className={styles.coverRow}>
                                            {composerCover ? (
                                                <img
                                                    className={styles.coverPreview}
                                                    src={composerCover}
                                                    alt="Portada del reporte"
                                                />
                                            ) : (
                                                <div className={styles.coverEmpty}>Sin portada</div>
                                            )}
                                            <div className={styles.coverActions}>
                                                <button
                                                    type="button"
                                                    className={styles.smallButton}
                                                    onClick={() => setFileTarget("cover")}
                                                >
                                                    Elegir imagen
                                                </button>
                                                {composerCover && (
                                                    <button
                                                        type="button"
                                                        className={styles.textButton}
                                                        onClick={() => setComposerCover("")}
                                                    >
                                                        Quitar
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}
                            footerFields={(
                                <div className={styles.composeImages}>
                                    <div className={styles.composeImagesHead}>
                                        <span>Imágenes del cuerpo</span>
                                        <span className={styles.sectionHint}>
                                            {composerImages.length}/8 · se insertan donde está el cursor, en el orden que quieras.
                                        </span>
                                    </div>
                                    <div className={styles.composeImageForm}>
                                        <input
                                            className={styles.input}
                                            type="text"
                                            value={composerDraft.url}
                                            onChange={(event) => setComposerDraft((previous) => ({ ...previous, url: event.target.value }))}
                                            placeholder="https://…/imagen.png (opcional)"
                                            aria-label="URL de la imagen del cuerpo"
                                        />
                                        <button
                                            type="button"
                                            className={styles.smallButton}
                                            onClick={() => setFileTarget("body")}
                                        >
                                            Subir imagen
                                        </button>
                                        <input
                                            className={styles.input}
                                            type="text"
                                            maxLength={120}
                                            value={composerDraft.name}
                                            onChange={(event) => setComposerDraft((previous) => ({ ...previous, name: event.target.value }))}
                                            placeholder="Nombre (opcional)"
                                            aria-label="Nombre de la imagen del cuerpo"
                                        />
                                        <input
                                            className={styles.input}
                                            type="text"
                                            maxLength={400}
                                            value={composerDraft.description}
                                            onChange={(event) => setComposerDraft((previous) => ({ ...previous, description: event.target.value }))}
                                            placeholder="Descripción (opcional)"
                                            aria-label="Descripción de la imagen del cuerpo"
                                        />
                                        {composerDraft.url.trim() && !composerDraft.url.startsWith("data:") && (
                                            <button type="button" className={styles.smallButton} onClick={addBodyImageByUrl}>
                                                Insertar en el texto
                                            </button>
                                        )}
                                    </div>
                                    {composerImages.length > 0 && (
                                        <ul className={styles.composeImageList}>
                                            {composerImages.map((image) => (
                                                <li key={image.id} className={styles.composeImageItem}>
                                                    <img src={image.url} alt={image.name} />
                                                    <div>
                                                        <strong>{image.name}</strong>
                                                        {image.description && <span>{image.description}</span>}
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className={styles.textButton}
                                                        onClick={() => insertBodyImageAgain(image)}
                                                    >
                                                        Insertar de nuevo
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={styles.textButton}
                                                        onClick={() => removeBodyImage(image.id)}
                                                    >
                                                        Quitar
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    <p className={styles.sectionHint}>
                                        En modo Visual, arrastrá una imagen dentro del texto para moverla. En Markdown, cortá y pegá su bloque.
                                    </p>
                                </div>
                            )}
                        />
                        </div>
                    </div>
                </div>
            )}

            {detailReport && (
                <div
                    className={styles.modalOverlay}
                    role="presentation"
                    onMouseDown={(event) => { if (event.target === event.currentTarget) closeDetail(); }}
                >
                    <div
                        ref={detailWindow.panelRef}
                        className={styles.modalWindow}
                        style={detailWindow.style}
                    >
                        <ResizeHandles onResizeStart={detailWindow.startResize} />
                        <div
                            className={`${styles.modal} ${styles.modalFill} ${styles.reportDetailModal}`}
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="report-detail-title"
                        >
                        <header className={styles.modalHeader} onPointerDown={detailWindow.startDrag}>
                            <div>
                                <p className={styles.modalKicker}>Reporte de {detailReport.tester || "usuario"}</p>
                                <h2 id="report-detail-title" className={styles.modalTitle}>{detailReport.name}</h2>
                                <p className={styles.reportDetailMeta}>
                                    {formatReportDate(detailReport.createdAt)} · {sectionLabel(detailReport.sectionId)}
                                </p>
                            </div>
                            <button type="button" className={styles.modalClose} aria-label="Cerrar reporte" onClick={closeDetail}>
                                ×
                            </button>
                        </header>

                        <img
                            className={styles.reportDetailImage}
                            src={detailReport.image || REPORT_PLACEHOLDER}
                            alt=""
                            onError={(event) => { event.currentTarget.src = REPORT_PLACEHOLDER; }}
                        />

                        {Array.isArray(detailReport.tags) && detailReport.tags.length > 0 && (
                            <div className={styles.reportTagRow}>
                                {detailReport.tags.map((tag) => (
                                    <span key={tag} className={styles.reportTag}>#{tag}</span>
                                ))}
                            </div>
                        )}

                        {detailReport.html ? (
                            <div
                                className={styles.reportRichBody}
                                dangerouslySetInnerHTML={{ __html: detailReport.html }}
                            />
                        ) : (
                            <p className={styles.reportDetailBody}>{detailReport.body || "Sin descripción."}</p>
                        )}

                        {(() => {
                            const inlineHtml = String(detailReport.html || "");
                            const gallery = [
                                ...(Array.isArray(detailReport.images) ? detailReport.images : [])
                                    .filter((image) => image?.url && !inlineHtml.includes(image.url))
                                    .map((image) => ({
                                        key: image.id || image.url,
                                        url: image.url,
                                        name: image.name,
                                        description: image.description || ""
                                    })),
                                ...(Array.isArray(detailReport.attachments) ? detailReport.attachments : [])
                                    .map((attachment, index) => ({
                                        key: attachment.id || `attachment-${index}`,
                                        url: attachment.url,
                                        name: attachment.alt || "Imagen adjunta",
                                        description: ""
                                    }))
                            ].filter((entry) => entry.url);
                            if (gallery.length === 0) {
                                return null;
                            }
                            return (
                                <div className={styles.reportBodyImages}>
                                    {gallery.map((entry) => (
                                        <figure key={entry.key} className={styles.reportBodyFigure}>
                                            <img
                                                src={entry.url}
                                                alt={entry.name}
                                                loading="lazy"
                                                onError={(event) => { event.currentTarget.src = REPORT_PLACEHOLDER; }}
                                            />
                                            <figcaption>
                                                <strong>{entry.name}</strong>
                                                {entry.description && <span>{entry.description}</span>}
                                            </figcaption>
                                        </figure>
                                    ))}
                                </div>
                            );
                        })()}

                        {isOwner && (
                            <div className={styles.reportDetailMove}>
                                <label className={styles.filterField}>
                                    <span>Sección</span>
                                    <select
                                        className={styles.select}
                                        value={detailSectionId}
                                        onChange={(event) => setDetailSectionId(event.target.value)}
                                    >
                                        <option value={NO_SECTION}>Sin sección</option>
                                        {sections.map((section) => (
                                            <option key={section.id} value={section.id}>{section.name}</option>
                                        ))}
                                    </select>
                                </label>
                                <button
                                    type="button"
                                    className={styles.smallButton}
                                    onClick={saveDetailSection}
                                    disabled={saving || detailSectionId === (detailReport.sectionId || NO_SECTION)}
                                >
                                    Mover
                                </button>
                            </div>
                        )}

                        {detailError && <p className={styles.modalError} role="alert">{detailError}</p>}

                        {isOwner && (
                            <footer className={styles.modalActions}>
                                <button
                                    type="button"
                                    className={styles.primaryButton}
                                    onClick={() => openTodo([detailReport.id])}
                                >
                                    Añadir a To-Do List
                                </button>
                                <button
                                    type="button"
                                    className={styles.dangerButton}
                                    onClick={() => askDeleteReports([detailReport.id])}
                                >
                                    Eliminar reporte
                                </button>
                            </footer>
                        )}
                    </div>
                    </div>
                </div>
            )}

            {todoIds.length > 0 && (
                <div
                    className={styles.modalOverlay}
                    role="presentation"
                    onMouseDown={(event) => { if (event.target === event.currentTarget) closeTodo(); }}
                >
                    <div
                        ref={todoWindow.panelRef}
                        className={styles.modalWindow}
                        style={todoWindow.style}
                    >
                        <ResizeHandles onResizeStart={todoWindow.startResize} />
                        <div
                            className={`${styles.modal} ${styles.modalFill} ${styles.todoModal}`}
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="report-todo-title"
                        >
                        <header className={styles.modalHeader} onPointerDown={todoWindow.startDrag}>
                            <div>
                                <h2 id="report-todo-title" className={styles.modalTitle}>Añadir a To-Do List</h2>
                                <p className={styles.modalText}>
                                    {todoReports.length === 1
                                        ? `Se creará una tarea para «${todoReports[0].name}».`
                                        : `Se creará una tarea por cada uno de los ${todoReports.length} reportes seleccionados.`}
                                </p>
                            </div>
                            <button type="button" className={styles.modalClose} aria-label="Cerrar" onClick={closeTodo}>
                                ×
                            </button>
                        </header>

                        <label className={styles.todoField}>
                            <span>{todoReports.length === 1 ? "Nombre de la tarea" : "Nombre base de las tareas (opcional)"}</span>
                            <input
                                className={styles.input}
                                type="text"
                                maxLength={240}
                                placeholder={todoReports.length === 1 ? "Nombre de la tarea" : "Se usa el nombre de cada reporte si queda vacío"}
                                value={todoTitle}
                                onChange={(event) => setTodoTitle(event.target.value)}
                            />
                        </label>

                        <div className={styles.todoField}>
                            <span>Sección del Kanban</span>
                            {kanbanLoading ? (
                                <p className={styles.sidebarEmpty}>Cargando secciones del Kanban…</p>
                            ) : wantsNewKanbanSection ? (
                                <input
                                    className={styles.input}
                                    type="text"
                                    autoFocus
                                    maxLength={80}
                                    placeholder="Nombre de la nueva sección"
                                    aria-label="Nombre de la nueva sección del Kanban"
                                    value={todoNewSectionName}
                                    onChange={(event) => setTodoNewSectionName(event.target.value)}
                                />
                            ) : (
                                <select
                                    className={styles.select}
                                    value={todoSectionId}
                                    onChange={(event) => setTodoSectionId(event.target.value)}
                                >
                                    {kanbanSections.map((section) => (
                                        <option key={section.id} value={section.id}>{section.name}</option>
                                    ))}
                                </select>
                            )}
                            {kanbanSections.length > 0 && (
                                <button type="button" className={styles.textButton} onClick={toggleTodoCreateSection}>
                                    {todoCreateSection ? "Usar una sección existente" : "Crear nueva sección"}
                                </button>
                            )}
                        </div>

                        {todoError && <p className={styles.modalError} role="alert">{todoError}</p>}

                        <footer className={styles.modalActions}>
                            <button
                                type="button"
                                className={styles.primaryButton}
                                onClick={submitTodo}
                                disabled={todoSubmitDisabled}
                            >
                                {savingTodo ? "Añadiendo…" : "Añadir a To-Do List"}
                            </button>
                            <button type="button" className={styles.smallButton} onClick={closeTodo}>
                                Cancelar
                            </button>
                        </footer>
                    </div>
                    </div>
                </div>
            )}

            {deleteReports && (
                <div
                    className={styles.modalOverlay}
                    role="presentation"
                    onMouseDown={(event) => { if (event.target === event.currentTarget) { setDeleteReports(null); setConfirmError(""); } }}
                >
                    <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="report-delete-title">
                        <h2 id="report-delete-title" className={styles.modalTitle}>
                            {deleteReports.length === 1 ? "Eliminar reporte" : "Eliminar reportes"}
                        </h2>
                        <p className={styles.modalText}>
                            {deleteReports.length === 1
                                ? `¿Eliminar «${reports.find((report) => report.id === deleteReports[0])?.name || "este reporte"}»?`
                                : `¿Eliminar ${deleteReports.length} reportes seleccionados?`}
                            {" "}Esta acción no se puede deshacer.
                        </p>
                        {confirmError && <p className={styles.modalError} role="alert">{confirmError}</p>}
                        <footer className={styles.modalActions}>
                            <button
                                type="button"
                                className={styles.dangerButton}
                                onClick={confirmDeleteReports}
                                disabled={saving}
                            >
                                {saving ? "Eliminando…" : "Eliminar"}
                            </button>
                            <button
                                type="button"
                                className={styles.smallButton}
                                onClick={() => { setDeleteReports(null); setConfirmError(""); }}
                            >
                                Cancelar
                            </button>
                        </footer>
                    </div>
                </div>
            )}

            {deleteSectionTarget && (
                <div
                    className={styles.modalOverlay}
                    role="presentation"
                    onMouseDown={(event) => { if (event.target === event.currentTarget) { setDeleteSectionTarget(null); setConfirmError(""); } }}
                >
                    <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="report-section-delete-title">
                        <h2 id="report-section-delete-title" className={styles.modalTitle}>Borrar sección</h2>
                        <p className={styles.modalText}>
                            La sección «{deleteSectionTarget.section.name}» tiene {reportCountLabel(deleteSectionTarget.count)}.
                            {" "}Si la borrás, esos reportes quedan en «Sin sección».
                        </p>
                        {confirmError && <p className={styles.modalError} role="alert">{confirmError}</p>}
                        <footer className={styles.modalActions}>
                            <button
                                type="button"
                                className={styles.dangerButton}
                                onClick={() => runDeleteSection(deleteSectionTarget.section)}
                                disabled={saving}
                            >
                                {saving ? "Borrando…" : "Borrar sección"}
                            </button>
                            <button
                                type="button"
                                className={styles.smallButton}
                                onClick={() => { setDeleteSectionTarget(null); setConfirmError(""); }}
                            >
                                Cancelar
                            </button>
                        </footer>
                    </div>
                </div>
            )}

            {fileTarget && (
                <CustomFileDialog
                    title={fileTarget === "cover"
                        ? "Seleccioná la portada del reporte"
                        : "Seleccioná una imagen para el cuerpo"}
                    filters={IMAGE_FILTERS}
                    onSelect={handleFileSelected}
                    onCancel={() => setFileTarget(null)}
                />
            )}
        </div>
    );
}

export default TestingReports;
