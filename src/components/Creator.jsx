import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { marked } from "marked";
import DOMPurify from "dompurify";
import testCrop from "../assets/modRender.png";
import CustomFileDialog, { IMAGE_FILTERS } from "./CustomFileDialog.jsx";
import { CATEGORIES } from "./AddLocalMod.jsx";
import { clearSession, getSession, saveSession } from "../utils/session.js";
import { canOpenDashboard, resolveEffectiveRole } from "../utils/roles.js";
import {
    checkStorageUsage,
    clearStorageToken,
    createStorageAccount,
    deleteStorageAccount,
    getStorageToken,
    isStorageConfigured,
    loginStorage,
    permanentDownloadUrl,
    refreshStorageInventory,
    revokeStorageCredentials,
    rotateStorageCredentials,
    selectStorageRole,
    storageAccounts,
    storageAudit,
    storageSession,
    updateStorageAccount,
    uploadPackage,
    verifyDownloadUrl
} from "../utils/fileserver/storageManager.js";
import styles from "./Creator.module.css";

const API = "http://localhost:3000/api";

const AUDIO_FILTERS = [
    { label: "Audio (*.mp3, *.ogg, *.wav)", extensions: ["mp3", "ogg", "wav"] },
    { label: "Todos los archivos (*.*)", extensions: [] }
];

const PACKAGE_FILTERS = [
    { label: "Paquetes de mod (*.zip, *.rar, *.7z)", extensions: ["zip", "rar", "7z"] },
    { label: "Todos los archivos (*.*)", extensions: [] }
];

const VISIBILITY_OPTIONS = [
    { value: "draft", label: "Borrador" },
    { value: "hidden", label: "Oculto" },
    { value: "published", label: "Publicado" }
];

const ROLE_LABELS = {
    member: "Miembro",
    activated: "Miembro activado",
    tester: "Tester",
    developer: "Desarrollador"
};

// Mock local de invitaciones (flujo real pendiente — ver CONTEXT.md)

const API_ERRORS = {
    missing_fields: "Faltan campos obligatorios.",
    unknown_creator: "Creador desconocido.",
    not_found: "Proyecto no encontrado.",
    invalid_visibility: "Visibilidad inválida.",
    invalid_max_uses: "Cantidad de usos inválida.",
    user_not_found: "Usuario no encontrado.",
    not_activated: "Ese usuario no está activado.",
    invalid_action: "Acción inválida.",
    group_not_found: "Grupo no encontrado.",
    invalid_group_code: "Código de grupo inválido.",
    already_member: "Ese usuario ya pertenece al grupo.",
    already_invited: "Ya hay una invitación pendiente para ese usuario.",
    owner_cannot_leave: "El dueño no puede salir del grupo.",
    not_a_member: "No pertenecés a ese grupo.",
    forbidden: "No tenés permiso para esta acción.",
    request_not_found: "La invitación ya no está disponible.",
    invalid_publish_as: "No podés publicar con ese grupo."
};

const EMPTY_FORM = {
    name: "",
    description: "",
    category: "Total Conversion",
    cover: "",
    executablePath: "",
    tags: "",
    version: "0.1.0",
    statsIni: "",
    releaseMode: "today",
    releaseDate: "",
    countdownBadge: true,
    credits: "",
    links: "",
    requirements: "",
    changelog: "",
    languages: [],
    downloadMain: "",
    downloadUpdate: "",
    publishAs: "self"
};

const EMPTY_ASSETS = {
    banner: "",
    icon: "",
    logo: "",
    libraryImage: "",
    hoverImage: "",
    hoverMusic: "",
    trailer: ""
};

const ASSET_FIELDS = [
    { key: "banner", label: "Banner de Store", hint: "Recomendado: 1920 × 480 px (banner ancho 4:1)" },
    { key: "icon", label: "Icono / ejecutable del launcher", hint: "Recomendado: 512 × 512 px, PNG con alfa" },
    { key: "logo", label: "Logo (ModPlayView)", hint: "Recomendado: PNG con alfa, ancho mínimo 1920 px (escala hasta 3528 × 1197)" },
    { key: "libraryImage", label: "Imagen de Library", hint: "Recomendado: 440 × 640 px (card 220 × 320 @2x, ratio 11:16)" },
    { key: "hoverImage", label: "Hover image", hint: "Recomendado: 440 × 640 px (misma proporción que la card)" },
    { key: "hoverMusic", label: "Hover music (audio)", hint: "Recomendado: MP3/OGG, 30–60 s, máx. ~3 MB" }
];

function makeSessionId() {
    try {
        return crypto.randomUUID();
    } catch {
        return `test-${Date.now()}-${Math.round(Math.random() * 1000000)}`;
    }
}

function renderMarkdown(text) {
    try {
        return DOMPurify.sanitize(marked.parse(text || ""));
    } catch {
        return "";
    }
}

function isoToLocalInput(iso) {
    if (!iso) {
        return "";
    }
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
        return "";
    }
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function mapError(error) {
    const message = String(error?.message || error);
    if (message.includes("fetch") || message.includes("Failed")) {
        return "No se pudo conectar con el servidor.";
    }
    return API_ERRORS[message] || message;
}

async function fetchJson(url, options) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(data.error || `Error HTTP ${response.status}`);
    }
    return data;
}

function jsonOptions(method, body) {
    return {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    };
}

function Creator({ onNavigate, role = "", onOpenDashboard = () => {} })
{
    const [session, setSession] = useState(getSession);
    const isDeveloper = session?.role === "developer";

    const [view, setView] = useState("list");
    const [status, setStatus] = useState("loading");
    const [reloadKey, setReloadKey] = useState(0);
    const [projects, setProjects] = useState([]);
    const [users, setUsers] = useState([]);
    const [error, setError] = useState("");
    const [selectedId, setSelectedId] = useState(null);
    const [editingId, setEditingId] = useState(null);
    const [form, setForm] = useState(EMPTY_FORM);
    const [coverDataUrl, setCoverDataUrl] = useState("");
    const [coverPath, setCoverPath] = useState("");
    const [assets, setAssets] = useState({ ...EMPTY_ASSETS });
    const [screenshots, setScreenshots] = useState([]);
    const [assetDialog, setAssetDialog] = useState(null);
    const [shotsDialog, setShotsDialog] = useState(false);
    const [showDescPreview, setShowDescPreview] = useState(false);
    const [languageOptions, setLanguageOptions] = useState([]);
    const [shotEditIndex, setShotEditIndex] = useState(null);
    const [shotDragIndex, setShotDragIndex] = useState(null);
    const [executableDialog, setExecutableDialog] = useState(false);
    const [coverDialog, setCoverDialog] = useState(false);
    const [saving, setSaving] = useState(false);
    const [actionBusy, setActionBusy] = useState(false);
    const [codeMaxUses, setCodeMaxUses] = useState("100");
    const [testerUserId, setTesterUserId] = useState("");
    const [accountUser, setAccountUser] = useState("");
    const [accountPass, setAccountPass] = useState("");
    const [accountBusy, setAccountBusy] = useState(false);
    const [packageDialog, setPackageDialog] = useState(false);
    const [fsBusy, setFsBusy] = useState(false);
    const [fsStep, setFsStep] = useState("");
    const [fsPercent, setFsPercent] = useState(0);
    const [fsUser, setFsUser] = useState(null);
    const [fsLoginUser, setFsLoginUser] = useState("");
    const [fsLoginPass, setFsLoginPass] = useState("");
    const [fsUsage, setFsUsage] = useState(null);
    const [fsLastMod, setFsLastMod] = useState(null);
    const [fsVerify, setFsVerify] = useState("");
    const [adminAccounts, setAdminAccounts] = useState([]);
    const [adminAudit, setAdminAudit] = useState([]);
    const [adminOpen, setAdminOpen] = useState(false);
    const [adminBusy, setAdminBusy] = useState(false);
    const [adminForm, setAdminForm] = useState({
        name: "",
        provider: "tigris",
        email: "",
        bucket: "prisma-mods",
        capacityBytes: "5000000000",
        notes: "",
        accessKeyId: "",
        secretAccessKey: ""
    });
    const [adminConfirm, setAdminConfirm] = useState("");
    const [adminDrafts, setAdminDrafts] = useState({});
    const [credentialDrafts, setCredentialDrafts] = useState({});
    const [groups, setGroups] = useState([]);
    const [requests, setRequests] = useState([]);
    const [groupName, setGroupName] = useState("");
    const [groupCode, setGroupCode] = useState("");
    const [inviteDrafts, setInviteDrafts] = useState({});
    const [testState, setTestState] = useState({
        status: "idle",
        checks: [],
        running: false,
        pid: null,
        exitCode: null,
        error: ""
    });
    const [testLogs, setTestLogs] = useState([]);
    const testSessionRef = useRef("");
    const testLogRef = useRef(null);
    const fsAbortRef = useRef(null);
    const fsConnected = Boolean(fsUser);
    const effectiveRole = resolveEffectiveRole(role, fsUser?.role);
    const canManageStorage = canOpenDashboard(effectiveRole);

    useEffect(() => {
        if (!isDeveloper) {
            setStatus("ready");
            return;
        }

        let cancelled = false;

        (async () => {
            try {
                const [projectData, userData, languageData, groupData, requestData] = await Promise.all([
                    fetchJson(`${API}/creator/projects?creator=${encodeURIComponent(session.username)}`),
                    fetchJson(`${API}/users`),
                    fetchJson(`${API}/languages`).catch(() => []),
                    fetchJson(`${API}/creator/groups?creator=${encodeURIComponent(session.username)}`).catch(() => []),
                    fetchJson(`${API}/creator/requests?creator=${encodeURIComponent(session.username)}`).catch(() => [])
                ]);
                if (cancelled) {
                    return;
                }
                setProjects(Array.isArray(projectData) ? projectData : []);
                setUsers(Array.isArray(userData) ? userData : []);
                setLanguageOptions(Array.isArray(languageData) ? languageData : []);
                setGroups(Array.isArray(groupData) ? groupData : []);
                setRequests(Array.isArray(requestData) ? requestData : []);
                setStatus("ready");
            } catch (loadError) {
                if (!cancelled) {
                    setError(mapError(loadError));
                    setStatus("error");
                }
            }
        })();

        return () => { cancelled = true; };
    }, [isDeveloper, session?.username, reloadKey]);

    function reload() {
        setReloadKey((key) => key + 1);
    }

    function appendTestLog(stream, line, timestamp) {
        const time = typeof timestamp === "number" ? new Date(timestamp) : new Date();
        setTestLogs((previous) => [
            ...previous,
            {
                id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
                stream: stream || "stdout",
                line: String(line ?? ""),
                time
            }
        ]);
    }

    // Eventos en vivo del proceso de prueba (solo dentro de Tauri).
    useEffect(() => {
        if (view !== "test" || !isDeveloper) {
            return undefined;
        }

        let disposed = false;
        const unsubscribers = [];

        (async () => {
            try {
                const unlistenLog = await listen("prisma-test-log", (event) => {
                    const payload = event?.payload || {};
                    if (payload.sessionId !== testSessionRef.current) {
                        return;
                    }
                    appendTestLog(payload.stream, payload.line, payload.timestamp);
                });

                const unlistenExit = await listen("prisma-test-exit", (event) => {
                    const payload = event?.payload || {};
                    if (payload.sessionId !== testSessionRef.current) {
                        return;
                    }
                    setTestState((previous) => ({
                        ...previous,
                        running: false,
                        pid: null,
                        exitCode: typeof payload.code === "number" ? payload.code : null
                    }));
                    appendTestLog(
                        "info",
                        typeof payload.code === "number"
                            ? `Proceso finalizado con código ${payload.code}.`
                            : "Proceso finalizado."
                    );
                });

                if (disposed) {
                    unlistenLog();
                    unlistenExit();
                    return;
                }

                unsubscribers.push(unlistenLog, unlistenExit);
            } catch {
                // Fuera de Tauri (vista previa en navegador): sin eventos en vivo.
            }
        })();

        return () => {
            disposed = true;
            unsubscribers.forEach((unsubscribe) => unsubscribe());
        };
    }, [view, isDeveloper]);

    useEffect(() => {
        if (view !== "test") {
            return;
        }
        const node = testLogRef.current;
        if (node) {
            node.scrollTop = node.scrollHeight;
        }
    }, [testLogs, view]);

    function openTest(project) {
        if (!project) {
            return;
        }
        testSessionRef.current = makeSessionId();
        setSelectedId(project.id);
        setError("");
        setTestLogs([]);
        setTestState({
            status: "validating",
            checks: [],
            running: false,
            pid: null,
            exitCode: null,
            error: ""
        });
        setView("test");
        validateTestProject(project);
    }

    async function validateTestProject(project) {
        setTestState((previous) => ({ ...previous, status: "validating", error: "" }));
        try {
            const result = await invoke("validate_test_project", {
                executablePath: project?.executablePath || "",
                iniPath: project?.statsIni || ""
            });
            const checks = Array.isArray(result?.checks) ? result.checks : [];
            const ok = Boolean(result?.ok);
            setTestState((previous) => ({
                ...previous,
                status: ok ? "ready" : "invalid",
                checks
            }));
            appendTestLog("info", ok ? "Validación correcta. Listo para lanzar." : "Validación con errores.");
        } catch (validationError) {
            const message = String(validationError);
            setTestState((previous) => ({
                ...previous,
                status: "invalid",
                checks: [],
                error: message
            }));
            appendTestLog("error", message);
        }
    }

    async function handleStartTest(project) {
        if (!project || testState.running || testState.status !== "ready") {
            return;
        }

        const sessionId = makeSessionId();
        testSessionRef.current = sessionId;
        setTestState((previous) => ({ ...previous, running: true, pid: null, exitCode: null, error: "" }));
        appendTestLog("info", `— Sesión de prueba ${sessionId.slice(0, 8)} —`);

        try {
            const pid = await invoke("run_test_session", {
                executablePath: project.executablePath || "",
                iniPath: project.statsIni || "",
                sessionId
            });
            setTestState((previous) => ({ ...previous, pid: typeof pid === "number" ? pid : null }));
        } catch (runError) {
            const message = String(runError);
            setTestState((previous) => ({ ...previous, running: false, pid: null, error: message }));
            appendTestLog("error", message);
        }
    }

    async function handleStopTest() {
        if (!testState.pid) {
            return;
        }
        try {
            await invoke("stop_test_process", { pid: testState.pid });
            appendTestLog("warn", "Solicitud de detención enviada.");
        } catch (stopError) {
            appendTestLog("error", String(stopError));
        }
    }

    // File Server: la sesión vive en el Worker, nunca en el bundle.
    // Se carga también en la vista de lista para que el gate del dashboard
    // use el rol firmado por el Worker apenas entra a Creator.
    useEffect(() => {
        let cancelled = false;
        (async () => {
            if (!isStorageConfigured()) {
                setFsStep("Falta configurar VITE_STORAGE_WORKER_URL.");
                return;
            }
            if (!getStorageToken()) {
                setFsUser(null);
                setFsUsage(null);
                return;
            }
            try {
                const [user, usage] = await Promise.all([storageSession(), checkStorageUsage()]);
                if (!cancelled) {
                    setFsUser(user);
                    setFsUsage(usage);
                }
            } catch {
                clearStorageToken();
                if (!cancelled) {
                    setFsUser(null);
                    setFsUsage(null);
                    setFsStep("La sesión de almacenamiento venció. Ingresá de nuevo.");
                }
            }
        })();
        return () => { cancelled = true; };
    }, [view]);

    useEffect(() => {
        if (view !== "form" || !fsUser || fsUser.role !== "Founder" || !adminOpen) {
            return;
        }
        let cancelled = false;
        (async () => {
            try {
                const [accounts, audit] = await Promise.all([storageAccounts(), storageAudit()]);
                if (!cancelled) {
                    setAdminAccounts(accounts.accounts || []);
                    setAdminAudit(audit.events || []);
                }
            } catch (adminError) {
                if (!cancelled) fsFail(adminError.message, "administración");
            }
        })();
        return () => { cancelled = true; };
    }, [view, fsUser, adminOpen]);

    function fsFail(message, step) {
        setFsStep("");
        setFsPercent(0);
        setError(message ? `File Server${step ? ` (${step})` : ""}: ${message}` : "");
    }

    async function handleStorageLogin(event) {
        event.preventDefault();
        if (fsBusy || !fsLoginUser.trim() || !fsLoginPass) {
            return;
        }
        setFsBusy(true);
        setError("");
        try {
            const user = await loginStorage({
                username: fsLoginUser.trim(),
                password: fsLoginPass
            });
            const roleUser = effectiveRole !== user.role
                ? await selectStorageRole(effectiveRole)
                : user;
            setFsUser(roleUser);
            setFsLoginPass("");
            setFsUsage(await checkStorageUsage());
            setFsStep(`Sesión iniciada como ${roleUser.username}.`);
        } catch (fsError) {
            fsFail(fsError.message, "sesión");
        } finally {
            setFsBusy(false);
        }
    }

    function handleStorageLogout() {
        clearStorageToken();
        setFsUser(null);
        setFsUsage(null);
        setFsLastMod(null);
        setFsVerify("");
        setAdminAccounts([]);
        setAdminAudit([]);
        setAdminOpen(false);
        setFsStep("Sesión de almacenamiento cerrada.");
    }

    async function handleRefreshUsage() {
        if (fsBusy) {
            return;
        }
        setFsBusy(true);
        setError("");
        try {
            setFsUsage(await checkStorageUsage());
        } catch (fsError) {
            fsFail(fsError.message, fsError.step);
        } finally {
            setFsBusy(false);
        }
    }

    async function handleSelectPackage(path) {
        setPackageDialog(false);
        if (fsBusy || !fsConnected) {
            return;
        }
        const controller = new AbortController();
        fsAbortRef.current = controller;
        setFsBusy(true);
        setError("");
        setFsPercent(0);
        setFsVerify("");
        setFsStep("Preparando la subida...");
        try {
            const result = await uploadPackage(path, {
                onStep: setFsStep,
                onProgress: (percent) => setFsPercent(percent),
                signal: controller.signal
            });
            setForm((previous) => ({ ...previous, downloadMain: result.downloadUrl }));
            setFsLastMod(result);
            setFsStep(result.duplicate
                ? "Archivo duplicado. Se reutilizó el enlace permanente."
                : `Listo. SHA-256 ${String(result.sha256).slice(0, 12)}… · enlace copiado en «Descarga principal».`);
        } catch (fsError) {
            fsFail(fsError.message, fsError.step);
        } finally {
            fsAbortRef.current = null;
            setFsBusy(false);
        }
    }

    function handleCancelUpload() {
        fsAbortRef.current?.abort();
        setFsStep("Cancelando la subida y liberando la reserva...");
    }

    async function handleVerifyDownload() {
        if (!fsLastMod || fsBusy) {
            return;
        }
        setFsBusy(true);
        setError("");
        setFsStep("Verificando el enlace permanente...");
        try {
            const ok = await verifyDownloadUrl(fsLastMod.publicId);
            setFsVerify(ok
                ? "Enlace verify: el Worker redirigió y Tigris respondió un rango válido."
                : "El enlace no devolvió un rango válido.");
            setFsStep("");
        } catch (fsError) {
            fsFail(fsError.message, "verificación");
        } finally {
            setFsBusy(false);
        }
    }

    async function reloadStorageAdmin() {
        const [accounts, audit] = await Promise.all([storageAccounts(), storageAudit()]);
        setAdminAccounts(accounts.accounts || []);
        setAdminAudit(audit.events || []);
    }

    async function handleCreateAccount(event) {
        event.preventDefault();
        if (adminBusy) {
            return;
        }
        setAdminBusy(true);
        setError("");
        try {
            await createStorageAccount({
                name: adminForm.name,
                provider: adminForm.provider,
                email: adminForm.email,
                bucket: adminForm.bucket,
                capacityBytes: Number(adminForm.capacityBytes),
                notes: adminForm.notes,
                accessKeyId: adminForm.accessKeyId,
                secretAccessKey: adminForm.secretAccessKey
            });
            setAdminForm((previous) => ({
                ...previous,
                name: "",
                email: "",
                notes: "",
                accessKeyId: "",
                secretAccessKey: ""
            }));
            await reloadStorageAdmin();
            setFsStep("Cuenta de almacenamiento creada; secreto cifrado en el Worker.");
        } catch (adminError) {
            fsFail(adminError.message, "cuenta");
        } finally {
            setAdminBusy(false);
        }
    }

    async function handlePatchAccount(account) {
        if (adminBusy) {
            return;
        }
        const draft = adminDrafts[account.id] || {};
        const patch = {};
        for (const field of ["name", "email", "bucket", "capacityBytes", "status", "notes"]) {
            if (draft[field] !== undefined) patch[field] = field === "capacityBytes" ? Number(draft[field]) : draft[field];
        }
        if (Object.keys(patch).length === 0) {
            return;
        }
        setAdminBusy(true);
        setError("");
        try {
            await updateStorageAccount(account.id, patch);
            setAdminDrafts((previous) => ({ ...previous, [account.id]: {} }));
            await reloadStorageAdmin();
        } catch (adminError) {
            fsFail(adminError.message, "cuenta");
        } finally {
            setAdminBusy(false);
        }
    }

    async function handleDeleteAccount(account) {
        if (adminBusy || !window.confirm(`¿Eliminar la cuenta «${account.name}»?`)) {
            return;
        }
        setAdminBusy(true);
        setError("");
        try {
            await deleteStorageAccount(account.id);
            await reloadStorageAdmin();
        } catch (adminError) {
            fsFail(adminError.message, "cuenta");
        } finally {
            setAdminBusy(false);
        }
    }

    async function handleRotateCredentials(account) {
        const draft = credentialDrafts[account.id] || {};
        if (adminBusy || !draft.accessKeyId || !draft.secretAccessKey) {
            return;
        }
        setAdminBusy(true);
        setError("");
        try {
            await rotateStorageCredentials(account.id, {
                accessKeyId: draft.accessKeyId,
                secretAccessKey: draft.secretAccessKey
            });
            setCredentialDrafts((previous) => ({ ...previous, [account.id]: {} }));
            await reloadStorageAdmin();
            setFsStep("Credenciales rotadas. El secreto anterior quedó revocado.");
        } catch (adminError) {
            fsFail(adminError.message, "credenciales");
        } finally {
            setAdminBusy(false);
        }
    }

    async function handleRevokeCredentials(account) {
        if (adminBusy || !adminConfirm) {
            return;
        }
        setAdminBusy(true);
        setError("");
        try {
            await revokeStorageCredentials(account.id, adminConfirm);
            setAdminConfirm("");
            await reloadStorageAdmin();
            setFsStep("Credenciales revocadas.");
        } catch (adminError) {
            fsFail(adminError.message, "credenciales");
        } finally {
            setAdminBusy(false);
        }
    }

    async function handleRefreshInventory(account) {
        if (adminBusy) {
            return;
        }
        setAdminBusy(true);
        setError("");
        try {
            await refreshStorageInventory(account.id);
            await reloadStorageAdmin();
            await handleRefreshUsage();
        } catch (adminError) {
            fsFail(adminError.message, "inventario");
        } finally {
            setAdminBusy(false);
        }
    }

    async function handleLogin(event) {
        event.preventDefault();
        if (accountBusy || !accountUser.trim() || !accountPass) {
            return;
        }

        setAccountBusy(true);
        setError("");
        try {
            const data = await fetchJson(`${API}/auth/login`, jsonOptions("POST", {
                username: accountUser.trim(),
                password: accountPass
            }));
            saveSession(data.user);
            setSession(data.user);
            setAccountPass("");
            setView("list");
        } catch (loginError) {
            const message = String(loginError?.message || loginError);
            setError(message === "invalid"
                ? "Usuario o contraseña incorrectos."
                : mapError(loginError));
        } finally {
            setAccountBusy(false);
        }
    }

    function handleLogout() {
        clearSession();
        setSession(null);
        setAccountUser("");
        setAccountPass("");
        setError("");
        setView("list");
        setSelectedId(null);
        setStatus("loading");
    }

    function handleFormChange(event) {
        const { name, value } = event.target;
        setForm((previous) => ({ ...previous, [name]: value }));
    }

    function openCreate() {
        setEditingId(null);
        setForm({ ...EMPTY_FORM });
        setCoverDataUrl("");
        setCoverPath("");
        setAssets({ ...EMPTY_ASSETS });
        setScreenshots([]);
        setShowDescPreview(false);
        setShotEditIndex(null);
        setError("");
        setView("form");
    }

    function addLanguage(value) {
        const language = (value || "").trim();
        if (!language) {
            return;
        }
        setForm((previous) => (
            previous.languages.some((lang) => lang.toLowerCase() === language.toLowerCase())
                ? previous
                : { ...previous, languages: [...previous.languages, language] }
        ));
    }

    function removeLanguage(lang) {
        setForm((previous) => ({ ...previous, languages: previous.languages.filter((entry) => entry !== lang) }));
    }

    function updateShotField(index, field, value) {
        setScreenshots((previous) => previous.map((shot, shotIndex) => (
            shotIndex === index ? { ...shot, [field]: value } : shot
        )));
    }

    function removeShot(index) {
        setScreenshots((previous) => previous.filter((_, shotIndex) => shotIndex !== index));
        setShotEditIndex((previous) => {
            if (previous === null || previous < index) {
                return previous;
            }
            if (previous === index) {
                return null;
            }
            return previous - 1;
        });
    }

    function handleShotDragStart(index) {
        setShotDragIndex(index);
    }

    function handleShotDragOver(event, index) {
        event.preventDefault();
        if (shotDragIndex === null || shotDragIndex === index) {
            return;
        }
        setScreenshots((previous) => {
            const next = [...previous];
            const [moved] = next.splice(shotDragIndex, 1);
            next.splice(index, 0, moved);
            return next;
        });
        setShotEditIndex((previous) => {
            if (previous === null) {
                return previous;
            }
            if (previous === shotDragIndex) {
                return index;
            }
            if (shotDragIndex < previous && previous <= index) {
                return previous - 1;
            }
            if (index <= previous && previous < shotDragIndex) {
                return previous + 1;
            }
            return previous;
        });
        setShotDragIndex(index);
    }

    function handleShotDragEnd() {
        setShotDragIndex(null);
    }

    function openEdit(project) {
        setEditingId(project.id);
        setForm({
            name: project.name,
            description: project.description || "",
            category: project.category || "Otro",
            cover: typeof project.cover === "string" && project.cover.startsWith("http") ? project.cover : "",
            executablePath: project.executablePath || "",
            tags: (project.tags || []).join(", "),
            version: project.version || "0.1.0",
            statsIni: project.statsIni || "",
            releaseMode: project.releasedate ? "scheduled" : "today",
            releaseDate: isoToLocalInput(project.releasedate),
            countdownBadge: Boolean(project.countdownBadge),
            credits: project.credits || "",
            links: (project.links || []).join("\n"),
            requirements: project.requirements || "",
            changelog: project.changelog || "",
            languages: Array.isArray(project.languages)
                ? project.languages
                : (typeof project.languages === "string" && project.languages
                    ? project.languages.split(",").map((lang) => lang.trim()).filter(Boolean)
                    : []),
            downloadMain: project.downloadMain || "",
            downloadUpdate: project.downloadUpdate || "",
            publishAs: project.publishAs || "self"
        });
        setCoverDataUrl(typeof project.cover === "string" && project.cover.startsWith("data:") ? project.cover : "");
        setCoverPath("");
        setAssets({ ...EMPTY_ASSETS, ...(project.assets || {}) });
        setScreenshots(
            Array.isArray(project.screenshots)
                ? project.screenshots.map((shot) => (typeof shot === "string"
                    ? { src: shot, name: "", description: "" }
                    : { src: shot.src || "", name: shot.name || "", description: shot.description || "" }))
                : []
        );
        setShowDescPreview(false);
        setShotEditIndex(null);
        setError("");
        setView("form");
    }

    function openDetail(id) {
        setSelectedId(id);
        setError("");
        setView("detail");
    }

    function goBackFromForm() {
        setError("");
        if (editingId) {
            setView("detail");
        } else {
            setView("list");
        }
    }

    async function handleSelectCover(path) {
        try {
            const dataUrl = await invoke("read_file_as_data_url", { path });
            setCoverDataUrl(dataUrl);
            setCoverPath(path);
        } catch (coverError) {
            setError(String(coverError));
        } finally {
            setCoverDialog(false);
        }
    }

    async function handleSelectAsset(path) {
        try {
            const dataUrl = await invoke("read_file_as_data_url", { path });
            setAssets((previous) => ({ ...previous, [assetDialog]: dataUrl }));
        } catch (assetError) {
            setError(String(assetError));
        } finally {
            setAssetDialog(null);
        }
    }

    async function handleAddScreenshot(path) {
        try {
            const dataUrl = await invoke("read_file_as_data_url", { path });
            setScreenshots((previous) => [...previous, { src: dataUrl, name: "", description: "" }]);
            setShotEditIndex((previous) => previous); // mantiene el editor abierto si ya lo estaba
        } catch (shotError) {
            setError(String(shotError));
        } finally {
            setShotsDialog(false);
        }
    }

    async function handleSubmit(event) {
        event.preventDefault();
        if (saving || !form.name.trim()) {
            return;
        }

        setSaving(true);
        setError("");
        const scheduled = form.releaseMode === "scheduled";
        const payload = {
            name: form.name,
            description: form.description,
            category: form.category,
            cover: coverDataUrl || form.cover.trim() || null,
            tags: form.tags.split(",").map((tag) => tag.trim()).filter(Boolean),
            version: form.version,
            executablePath: form.executablePath || null,
            statsIni: form.statsIni.trim() || null,
            releasedate: scheduled
                ? (form.releaseDate ? new Date(form.releaseDate).toISOString() : null)
                : new Date().toISOString(),
            countdownBadge: scheduled && form.countdownBadge,
            credits: form.credits,
            links: form.links.split("\n").map((link) => link.trim()).filter(Boolean),
            requirements: form.requirements,
            changelog: form.changelog,
            languages: form.languages,
            downloadMain: form.downloadMain.trim() || null,
            downloadUpdate: form.downloadUpdate.trim() || null,
            publishAs: form.publishAs || "self",
            assets: {
                banner: assets.banner || null,
                icon: assets.icon || null,
                logo: assets.logo || null,
                libraryImage: assets.libraryImage || null,
                hoverImage: assets.hoverImage || null,
                hoverMusic: assets.hoverMusic || null,
                trailer: assets.trailer || null
            },
            screenshots
        };

        try {
            if (editingId) {
                await fetchJson(`${API}/creator/projects/${editingId}`, jsonOptions("PATCH", payload));
                setSelectedId(editingId);
            } else {
                const data = await fetchJson(`${API}/creator/projects`, jsonOptions("POST", {
                    ...payload,
                    creator: session.username,
                    generateCodeMaxUses: 100
                }));
                setSelectedId(data.project.id);
            }
            reload();
            setView("detail");
        } catch (submitError) {
            setError(mapError(submitError));
        } finally {
            setSaving(false);
        }
    }

    async function changeVisibility(visibility) {
        if (actionBusy || !selectedId) {
            return;
        }
        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/projects/${selectedId}/visibility`, jsonOptions("POST", { visibility }));
            reload();
        } catch (visibilityError) {
            setError(mapError(visibilityError));
        } finally {
            setActionBusy(false);
        }
    }

    async function handleGenerateCode() {
        if (actionBusy || !selectedId) {
            return;
        }
        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/projects/${selectedId}/codes`, jsonOptions("POST", { maxUses: Number(codeMaxUses) }));
            reload();
        } catch (codeError) {
            setError(mapError(codeError));
        } finally {
            setActionBusy(false);
        }
    }

    async function handleAddTester() {
        if (actionBusy || !selectedId || !testerUserId) {
            return;
        }
        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/projects/${selectedId}/testers`, jsonOptions("POST", {
                userId: Number(testerUserId),
                action: "add"
            }));
            setTesterUserId("");
            reload();
        } catch (testerError) {
            setError(mapError(testerError));
        } finally {
            setActionBusy(false);
        }
    }

    async function handleRemoveTester(userId) {
        if (actionBusy || !selectedId) {
            return;
        }
        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/projects/${selectedId}/testers`, jsonOptions("POST", {
                userId,
                action: "remove"
            }));
            reload();
        } catch (testerError) {
            setError(mapError(testerError));
        } finally {
            setActionBusy(false);
        }
    }

    async function handleCopyCode(code) {
        try {
            await navigator.clipboard.writeText(code);
        } catch {
            // portapapeles no disponible
        }
    }

    async function handleCreateGroup(event) {
        event.preventDefault();
        if (actionBusy || !groupName.trim()) {
            return;
        }

        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/groups`, jsonOptions("POST", {
                creator: session.username,
                name: groupName.trim()
            }));
            setGroupName("");
            reload();
        } catch (groupError) {
            setError(mapError(groupError));
        } finally {
            setActionBusy(false);
        }
    }

    async function handleJoinGroup(event) {
        event.preventDefault();
        if (actionBusy || !groupCode.trim()) {
            return;
        }

        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/groups/join`, jsonOptions("POST", {
                creator: session.username,
                code: groupCode.trim()
            }));
            setGroupCode("");
            reload();
        } catch (joinError) {
            setError(mapError(joinError));
        } finally {
            setActionBusy(false);
        }
    }

    async function handleInviteMember(groupId) {
        const userId = inviteDrafts[groupId];
        if (actionBusy || !userId) {
            return;
        }

        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/groups/${groupId}/invite`, jsonOptions("POST", {
                creator: session.username,
                userId: Number(userId)
            }));
            setInviteDrafts((previous) => ({ ...previous, [groupId]: "" }));
            reload();
        } catch (inviteError) {
            setError(mapError(inviteError));
        } finally {
            setActionBusy(false);
        }
    }

    async function handleLeaveGroup(groupId) {
        if (actionBusy) {
            return;
        }

        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/groups/${groupId}/leave`, jsonOptions("POST", {
                creator: session.username
            }));
            reload();
        } catch (leaveError) {
            setError(mapError(leaveError));
        } finally {
            setActionBusy(false);
        }
    }

    async function handleRespondRequest(requestId, action) {
        if (actionBusy) {
            return;
        }

        setActionBusy(true);
        setError("");
        try {
            await fetchJson(`${API}/creator/requests/${requestId}/respond`, jsonOptions("POST", {
                creator: session.username,
                action
            }));
            reload();
        } catch (requestError) {
            setError(mapError(requestError));
        } finally {
            setActionBusy(false);
        }
    }

    function renderWelcomeBar() {
        return (
            <header className={styles["welcome-bar"]}>
                <h1 className={styles["welcome"]}>¡Bienvenido, {session.displayName}!</h1>
                <div className={styles["header-buttons"]}>
                    {canManageStorage && (
                        <button
                            type="button"
                            className={styles["icon-btn"]}
                            title="Prisma Dashboard Manager"
                            aria-label="Prisma Dashboard Manager"
                            onClick={() => { setError(""); onOpenDashboard(); }}
                        >
                            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <rect x="3" y="3" width="7" height="9" />
                                <rect x="14" y="3" width="7" height="5" />
                                <rect x="14" y="12" width="7" height="9" />
                                <rect x="3" y="16" width="7" height="5" />
                            </svg>
                        </button>
                    )}
                    <button
                        type="button"
                        className={styles["icon-btn"]}
                        title="Grupos de desarrollo"
                        aria-label="Grupos de desarrollo"
                        onClick={() => { setError(""); setView("groups"); }}
                    >
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                            <circle cx="9" cy="7" r="4" />
                            <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                        </svg>
                    </button>
                    <button
                        type="button"
                        className={styles["icon-btn"]}
                        title="Perfil"
                        aria-label="Perfil"
                        onClick={() => onNavigate && onNavigate("configuration")}
                    >
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                            <circle cx="12" cy="7" r="4" />
                        </svg>
                    </button>
                    <button
                        type="button"
                        className={styles["icon-btn"]}
                        title="Configuración"
                        aria-label="Configuración"
                        onClick={() => onNavigate && onNavigate("configuration")}
                    >
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="3" />
                            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                        </svg>
                    </button>
                    <button
                        type="button"
                        className={`${styles["icon-btn"]} ${styles["icon-btn-danger"]}`}
                        title="Salir"
                        aria-label="Salir"
                        onClick={handleLogout}
                    >
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
                            <line x1="12" y1="2" x2="12" y2="12" />
                        </svg>
                    </button>
                </div>
            </header>
        );
    }

    if (!session) {
        return (
            <div className={styles["creator"]}>
                <div className={styles["login-panel"]}>
                    <h1 className={styles["title"]}>PRISMA CREATOR NETWORK</h1>
                    <p className={styles["subtitle"]}>
                        Iniciá sesión con tu cuenta Prisma para gestionar tus proyectos.
                    </p>

                    <form onSubmit={handleLogin} className={styles["login-form"]}>
                        <label className={styles["label"]}>
                            Usuario
                            <input
                                className={styles["input"]}
                                type="text"
                                value={accountUser}
                                onChange={(event) => setAccountUser(event.target.value)}
                                autoComplete="username"
                                placeholder="Usuario"
                            />
                        </label>

                        <label className={styles["label"]}>
                            Contraseña
                            <input
                                className={styles["input"]}
                                type="password"
                                value={accountPass}
                                onChange={(event) => setAccountPass(event.target.value)}
                                autoComplete="current-password"
                                placeholder="Contraseña"
                            />
                        </label>

                        {error && <p className={styles["error"]}>{error}</p>}

                        <button
                            type="submit"
                            className={styles["login-btn"]}
                            disabled={accountBusy || !accountUser.trim() || !accountPass}
                        >
                            {accountBusy ? "Conectando…" : "Iniciar sesión"}
                        </button>
                    </form>

                    <p className={styles["hint"]}>
                        Cuentas de prueba: dev/dev123 · tester/tester123 · user/user123
                    </p>
                </div>
            </div>
        );
    }

    if (!isDeveloper) {
        return (
            <div className={styles["creator"]}>
                <div className={styles["state-block"]}>
                    <p className={styles["state-text"]}>
                        Esta sección es solo para desarrolladores.
                    </p>
                    <p className={styles["state-text"]}>
                        Sesión actual: {session.displayName} ({ROLE_LABELS[session.role] || session.role}).
                    </p>
                    <button type="button" className={styles["retry-btn"]} onClick={handleLogout}>
                        Cerrar sesión
                    </button>
                </div>
            </div>
        );
    }

    if (status === "loading") {
        return (
            <div className={styles["creator"]}>
                <div className={styles["state-block"]}>
                    <p className={styles["state-text"]}>Cargando proyectos…</p>
                </div>
            </div>
        );
    }

    if (status === "error") {
        return (
            <div className={styles["creator"]}>
                <div className={styles["state-block"]}>
                    <p className={styles["state-text"]}>{error || "No se pudo conectar con el servidor."}</p>
                    <button
                        type="button"
                        className={styles["retry-btn"]}
                        onClick={() => {
                            setError("");
                            setStatus("loading");
                            reload();
                        }}
                    >
                        Reintentar
                    </button>
                </div>
            </div>
        );
    }

    if (view === "form") {
        return (
            <div className={styles["creator"]}>
                {renderWelcomeBar()}

                <section className={styles["pcn-section"]}>
                    <div className={styles["form-head"]}>
                        <h1 className={styles["form-title"]}>{editingId ? "Editar Mod" : "Nuevo Mod"}</h1>
                        <p className={styles["form-subtitle"]}>
                            {editingId
                                ? "Actualizá los metadatos del proyecto."
                                : "Crea un proyecto dentro de la Prisma Creator Network. Se generará un código de activación inicial."}
                        </p>
                    </div>

                    <div className={styles["preview-card"]}>
                        <div className={styles["preview-frame"]}>
                            <img
                                src={coverDataUrl || form.cover.trim() || testCrop}
                                alt="Vista previa"
                                onError={(event) => { event.currentTarget.src = testCrop; }}
                            />
                        </div>
                        <div className={styles["preview-info"]}>
                            <p className={styles["preview-name"]}>{form.name || "Nombre del proyecto"}</p>
                            <p className={styles["preview-creator"]}>{session.displayName}</p>
                        </div>
                    </div>

                    <form onSubmit={handleSubmit} className={styles["meta-panel"]}>
                        <span className={styles["group-title"]}>Información</span>

                        <label className={styles["label"]}>
                            Nombre del proyecto
                            <input className={styles["input"]} type="text" name="name" value={form.name} onChange={handleFormChange} required />
                        </label>

                        <div className={styles["label"]}>
                            <div className={styles["label-head"]}>
                                Descripción (Markdown + HTML)
                                <button
                                    type="button"
                                    className={styles["preview-toggle"]}
                                    onClick={() => setShowDescPreview((previous) => !previous)}
                                >
                                    {showDescPreview ? "Editar" : "Vista previa"}
                                </button>
                            </div>
                            {showDescPreview ? (
                                <div
                                    className={styles["md-preview"]}
                                    dangerouslySetInnerHTML={{ __html: renderMarkdown(form.description) }}
                                />
                            ) : (
                                <textarea className={styles["textarea"]} name="description" value={form.description} onChange={handleFormChange} required />
                            )}
                        </div>

                        <label className={styles["label"]}>
                            Categoría
                            <select className={styles["input"]} name="category" value={form.category} onChange={handleFormChange}>
                                {CATEGORIES.map((category) => (
                                    <option key={category} value={category}>{category}</option>
                                ))}
                            </select>
                        </label>

                        <div className={styles["label"]}>
                            Portada (URL o archivo local)
                            <div className={styles["row-inline"]}>
                                <input
                                    className={styles["input"]}
                                    type="url"
                                    name="cover"
                                    value={form.cover}
                                    onChange={handleFormChange}
                                    placeholder="https://..."
                                />
                                <button type="button" className={styles["browse-btn"]} onClick={() => setCoverDialog(true)}>
                                    Examinar
                                </button>
                                {coverPath && (
                                    <button
                                        type="button"
                                        className={styles["clear-btn"]}
                                        title="Quitar portada local"
                                        onClick={() => { setCoverDataUrl(""); setCoverPath(""); }}
                                    >
                                        ✕
                                    </button>
                                )}
                            </div>
                            {coverPath && <p className={styles["field-hint"]}>{coverPath}</p>}
                            <p className={styles["field-hint"]}>Recomendado: 440 × 640 px (card 220 × 320 @2x, ratio 11:16)</p>
                        </div>

                        <div className={styles["label"]}>
                            Ruta del ejecutable
                            <div className={styles["row-inline"]}>
                                <input
                                    className={styles["input"]}
                                    type="text"
                                    value={form.executablePath}
                                    onChange={(event) => setForm((previous) => ({ ...previous, executablePath: event.target.value }))}
                                    placeholder="Selecciona el archivo..."
                                    readOnly
                                />
                                <button type="button" className={styles["browse-btn"]} onClick={() => setExecutableDialog(true)}>
                                    Explorar
                                </button>
                            </div>
                        </div>

                        <div className={styles["form-grid"]}>
                            <label className={styles["label"]}>
                                Versión
                                <input className={styles["input"]} type="text" name="version" value={form.version} onChange={handleFormChange} placeholder="0.1.0" />
                            </label>

                            <label className={styles["label"]}>
                                Archivo .ini de estadísticas
                                <input className={styles["input"]} type="text" name="statsIni" value={form.statsIni} onChange={handleFormChange} placeholder="stats.ini" />
                            </label>
                        </div>

                        <label className={styles["label"]}>
                            Tags (separados por coma)
                            <input className={styles["input"]} type="text" name="tags" value={form.tags} onChange={handleFormChange} placeholder="GTA SA, Total Conversion" />
                        </label>

                        <span className={styles["group-title"]}>Lanzamiento</span>

                        <div className={styles["radio-row"]}>
                            <label className={styles["radio-label"]}>
                                <input
                                    type="radio"
                                    name="releaseMode"
                                    checked={form.releaseMode === "today"}
                                    onChange={() => setForm((previous) => ({ ...previous, releaseMode: "today" }))}
                                />
                                Lanzar hoy
                            </label>
                            <label className={styles["radio-label"]}>
                                <input
                                    type="radio"
                                    name="releaseMode"
                                    checked={form.releaseMode === "scheduled"}
                                    onChange={() => setForm((previous) => ({ ...previous, releaseMode: "scheduled" }))}
                                />
                                Fecha programada
                            </label>
                        </div>

                        {form.releaseMode === "scheduled" && (
                            <>
                                <label className={styles["label"]}>
                                    Fecha y hora de lanzamiento
                                    <input
                                        className={styles["input"]}
                                        type="datetime-local"
                                        name="releaseDate"
                                        value={form.releaseDate}
                                        onChange={handleFormChange}
                                    />
                                </label>
                                <div className={styles["radio-row"]}>
                                    <label className={styles["radio-label"]}>
                                        <input
                                            type="radio"
                                            name="countdownBadge"
                                            checked={form.countdownBadge}
                                            onChange={() => setForm((previous) => ({ ...previous, countdownBadge: true }))}
                                        />
                                        Mostrar badge de cuenta regresiva
                                    </label>
                                    <label className={styles["radio-label"]}>
                                        <input
                                            type="radio"
                                            name="countdownBadge"
                                            checked={!form.countdownBadge}
                                            onChange={() => setForm((previous) => ({ ...previous, countdownBadge: false }))}
                                        />
                                        Conteo silencioso
                                    </label>
                                </div>
                            </>
                        )}

                        <span className={styles["group-title"]}>Detalles</span>

                        <label className={styles["label"]}>
                            Publicar como
                            <select className={styles["input"]} name="publishAs" value={form.publishAs} onChange={handleFormChange}>
                                <option value="self">{session.displayName} (mi nombre)</option>
                                {groups.map((group) => (
                                    <option key={group.id} value={group.id}>{group.name} (grupo)</option>
                                ))}
                            </select>
                            <p className={styles["field-hint"]}>
                                Si pertenecés a un grupo de desarrollo, podés publicar el proyecto con su nombre.
                            </p>
                        </label>

                        <label className={styles["label"]}>
                            Créditos (equipo / colaboradores)
                            <textarea
                                className={styles["textarea"]}
                                name="credits"
                                value={form.credits}
                                onChange={handleFormChange}
                                placeholder={"Equipo: ...\nColaboradores: ..."}
                            />
                        </label>

                        <label className={styles["label"]}>
                            Enlaces (uno por línea)
                            <textarea
                                className={styles["textarea"]}
                                name="links"
                                value={form.links}
                                onChange={handleFormChange}
                                placeholder={"https://...\nhttps://discord.gg/..."}
                            />
                        </label>

                        <div className={styles["form-grid"]}>
                            <label className={styles["label"]}>
                                Requisitos / dependencias
                                <textarea
                                    className={styles["textarea"]}
                                    name="requirements"
                                    value={form.requirements}
                                    onChange={handleFormChange}
                                    placeholder={"Windows 10 64-bit\nGTA SA 1.0 US"}
                                />
                            </label>

                            <label className={styles["label"]}>
                                Changelog / notas de versión
                                <textarea
                                    className={styles["textarea"]}
                                    name="changelog"
                                    value={form.changelog}
                                    onChange={handleFormChange}
                                    placeholder={"v0.1.0\n- Primer release"}
                                />
                            </label>
                        </div>

                        <div className={styles["label"]}>
                            Idioma(s)
                            {form.languages.length > 0 && (
                                <div className={styles["lang-chips"]}>
                                    {form.languages.map((lang) => (
                                        <span className={styles["lang-chip"]} key={lang}>
                                            {lang}
                                            <button
                                                type="button"
                                                className={styles["lang-chip-remove"]}
                                                title={`Quitar ${lang}`}
                                                onClick={() => removeLanguage(lang)}
                                            >
                                                ✕
                                            </button>
                                        </span>
                                    ))}
                                </div>
                            )}
                            <select
                                className={styles["input"]}
                                value=""
                                onChange={(event) => { if (event.target.value) addLanguage(event.target.value); }}
                                disabled={
                                    languageOptions.length > 0
                                    && languageOptions.every((lang) => form.languages.includes(lang))
                                }
                            >
                                <option value="" disabled>
                                    {languageOptions.length === 0
                                        ? "Cargando idiomas..."
                                        : (languageOptions.every((lang) => form.languages.includes(lang))
                                            ? "Ya agregaste todos los idiomas"
                                            : "Elegí un idioma para agregarlo...")}
                                </option>
                                {languageOptions
                                    .filter((lang) => !form.languages.includes(lang))
                                    .map((lang) => (
                                        <option key={lang} value={lang}>{lang}</option>
                                    ))}
                            </select>
                            <p className={styles["field-hint"]}>Elegí el idioma de la lista; ✕ en el chip para quitarlo.</p>
                        </div>

                        <span className={styles["group-title"]}>Descargas</span>

                        <div className={styles["label"]}>
                            Descarga principal (paquete completo)
                            <input
                                className={styles["input"]}
                                type="url"
                                name="downloadMain"
                                value={form.downloadMain}
                                onChange={handleFormChange}
                                placeholder="https://.../v1.0.0-full.zip"
                            />
                            <p className={styles["field-hint"]}>
                                Proyecto entero siempre actualizado a su última versión (retail).
                            </p>
                        </div>

                        <div className={styles["label"]}>
                            Descarga update (solo archivos de la update)
                            <input
                                className={styles["input"]}
                                type="url"
                                name="downloadUpdate"
                                value={form.downloadUpdate}
                                onChange={handleFormChange}
                                placeholder="https://.../v1.1.0-patch.zip"
                            />
                            <p className={styles["field-hint"]}>
                                Solo los archivos necesarios para actualizar a esta versión.
                            </p>
                        </div>

                        <span className={styles["group-title"]}>File Server</span>

                        <div className={styles["fileserver-box"]}>
                            <div className={styles["fileserver-head"]}>
                                <span className={styles["fileserver-status"]}>
                                    {fsConnected
                                        ? `● Worker privado · ${fsUser.username} (${fsUser.role})`
                                        : "● Sin sesión de almacenamiento"}
                                </span>
                                {fsConnected && (
                                    <button
                                        type="button"
                                        className={styles["clear-btn"]}
                                        title="Cerrar sesión de almacenamiento"
                                        onClick={handleStorageLogout}
                                        disabled={fsBusy}
                                    >
                                        ↪
                                    </button>
                                )}
                            </div>

                            <p className={styles["field-hint"]}>
                                El bucket es privado. El Worker firma cada parte por una hora, Tigris valida SHA-256 y
                                el enlace permanente redirige con una firma nueva. Capacidad vigente:{" "}
                                <b>5 GB totales por bucket/cuenta, sin margen artificial</b>. El archivo solo entra
                                si cabe entero en la capacidad disponible de la cuenta asignada.
                            </p>

                            {!isStorageConfigured() && (
                                <p className={styles["field-hint"]}>
                                    Falta <code>VITE_STORAGE_WORKER_URL</code> en la configuración del launcher.
                                </p>
                            )}

                            {!fsConnected && isStorageConfigured() && (
                                <form className={styles["fileserver-manual"]} onSubmit={handleStorageLogin}>
                                    <label className={styles["label"]}>
                                        Usuario del storage
                                        <input
                                            className={styles["input"]}
                                            value={fsLoginUser}
                                            onChange={(event) => setFsLoginUser(event.target.value)}
                                            placeholder="Founder o usuario autorizado"
                                            autoComplete="username"
                                        />
                                    </label>
                                    <label className={styles["label"]}>
                                        Contraseña del storage
                                        <input
                                            className={styles["input"]}
                                            type="password"
                                            value={fsLoginPass}
                                            onChange={(event) => setFsLoginPass(event.target.value)}
                                            autoComplete="current-password"
                                        />
                                    </label>
                                    <button
                                        type="submit"
                                        className={styles["browse-btn"]}
                                        disabled={fsBusy || !fsLoginUser.trim() || !fsLoginPass}
                                    >
                                        Ingresar al storage
                                    </button>
                                </form>
                            )}

                            {fsUsage && (
                                <p className={styles["field-hint"]}>
                                    Capacidad: {(fsUsage.bytes / 1_000_000_000).toFixed(2)} GB usados
                                    {" · "}{(fsUsage.reservedBytes / 1_000_000_000).toFixed(2)} GB reservados
                                    {" · "}{fsUsage.objects} objetos · tope 5 GB
                                </p>
                            )}

                            <div className={styles["fileserver-actions"]}>
                                <button
                                    type="button"
                                    className={styles["browse-btn"]}
                                    disabled={fsBusy || !fsConnected}
                                    onClick={() => setPackageDialog(true)}
                                >
                                    {fsBusy ? "Trabajando…" : "Subir paquete"}
                                </button>
                                {fsBusy && (
                                    <button type="button" className={styles["clear-btn"]} onClick={handleCancelUpload}>
                                        ✕
                                    </button>
                                )}
                                <button
                                    type="button"
                                    className={styles["browse-btn"]}
                                    disabled={fsBusy || !fsConnected}
                                    onClick={handleRefreshUsage}
                                >
                                    Actualizar uso
                                </button>
                            </div>

                            {fsStep && <p className={styles["field-hint"]}>{fsStep}</p>}
                            {fsBusy && fsPercent > 0 && (
                                <div className={styles["fileserver-progress"]}>
                                    <div
                                        className={styles["fileserver-progress-bar"]}
                                        style={{ width: `${fsPercent}%` }}
                                    />
                                    <span>{fsPercent}%</span>
                                </div>
                            )}

                            {fsLastMod && (
                                <div className={styles["fileserver-manual"]}>
                                    <label className={styles["label"]}>
                                        Link permanente
                                        <input
                                            className={styles["input"]}
                                            readOnly
                                            value={fsLastMod.downloadUrl || permanentDownloadUrl(fsLastMod.publicId)}
                                        />
                                    </label>
                                    <p className={styles["field-hint"]}>
                                        publicId: <code>{fsLastMod.publicId}</code> · SHA-256:{" "}
                                        <code>{fsLastMod.sha256}</code>
                                    </p>
                                    <button
                                        type="button"
                                        className={styles["browse-btn"]}
                                        disabled={fsBusy}
                                        onClick={handleVerifyDownload}
                                    >
                                        Verificar descarga
                                    </button>
                                </div>
                            )}
                            {fsVerify && <p className={styles["field-hint"]}>{fsVerify}</p>}

                            {fsUser?.role === "Founder" && (
                                <div className={styles["admin-box"]}>
                                    <button
                                        type="button"
                                        className={styles["browse-btn"]}
                                        onClick={() => setAdminOpen((open) => !open)}
                                    >
                                        {adminOpen ? "Ocultar panel Founder" : "Gestionar cuentas de almacenamiento"}
                                    </button>

                                    {adminOpen && (
                                        <>
                                            <form className={styles["fileserver-manual"]} onSubmit={handleCreateAccount}>
                                                <label className={styles["label"]}>
                                                    Nombre
                                                    <input
                                                        className={styles["input"]}
                                                        value={adminForm.name}
                                                        onChange={(event) => setAdminForm((previous) => ({ ...previous, name: event.target.value }))}
                                                    />
                                                </label>
                                                <label className={styles["label"]}>
                                                    Email
                                                    <input
                                                        className={styles["input"]}
                                                        value={adminForm.email}
                                                        onChange={(event) => setAdminForm((previous) => ({ ...previous, email: event.target.value }))}
                                                    />
                                                </label>
                                                <label className={styles["label"]}>
                                                    Bucket
                                                    <input
                                                        className={styles["input"]}
                                                        value={adminForm.bucket}
                                                        onChange={(event) => setAdminForm((previous) => ({ ...previous, bucket: event.target.value }))}
                                                    />
                                                </label>
                                                <label className={styles["label"]}>
                                                    Capacidad (bytes)
                                                    <input
                                                        className={styles["input"]}
                                                        inputMode="numeric"
                                                        value={adminForm.capacityBytes}
                                                        onChange={(event) => setAdminForm((previous) => ({ ...previous, capacityBytes: event.target.value }))}
                                                    />
                                                </label>
                                                <label className={styles["label"]}>
                                                    Access Key ID
                                                    <input
                                                        className={styles["input"]}
                                                        value={adminForm.accessKeyId}
                                                        onChange={(event) => setAdminForm((previous) => ({ ...previous, accessKeyId: event.target.value }))}
                                                    />
                                                </label>
                                                <label className={styles["label"]}>
                                                    Secret Access Key
                                                    <input
                                                        className={styles["input"]}
                                                        type="password"
                                                        value={adminForm.secretAccessKey}
                                                        onChange={(event) => setAdminForm((previous) => ({ ...previous, secretAccessKey: event.target.value }))}
                                                        autoComplete="new-password"
                                                    />
                                                </label>
                                                <label className={styles["label"]}>
                                                    Notas
                                                    <input
                                                        className={styles["input"]}
                                                        value={adminForm.notes}
                                                        onChange={(event) => setAdminForm((previous) => ({ ...previous, notes: event.target.value }))}
                                                    />
                                                </label>
                                                <button
                                                    type="submit"
                                                    className={styles["browse-btn"]}
                                                    disabled={adminBusy || !adminForm.name.trim() || !adminForm.email.trim() || !adminForm.accessKeyId.trim() || !adminForm.secretAccessKey.trim()}
                                                >
                                                    Crear cuenta
                                                </button>
                                            </form>

                                            <label className={styles["label"]}>
                                                Confirmar contraseña para revocar
                                                <input
                                                    className={styles["input"]}
                                                    type="password"
                                                    value={adminConfirm}
                                                    onChange={(event) => setAdminConfirm(event.target.value)}
                                                    autoComplete="current-password"
                                                />
                                            </label>

                                            {adminAccounts.map((account) => {
                                                const draft = adminDrafts[account.id] || {};
                                                const credentialDraft = credentialDrafts[account.id] || {};
                                                return (
                                                    <div className={styles["admin-account"]} key={account.id}>
                                                        <div className={styles["fileserver-head"]}>
                                                            <strong>{account.name}</strong>
                                                            <span className={styles["fileserver-status"]}>
                                                                {account.status} · {account.bucket}
                                                            </span>
                                                        </div>
                                                        <p className={styles["field-hint"]}>
                                                            {(account.usedBytes / 1_000_000_000).toFixed(2)} GB usados
                                                            {" · "}{(account.reservedBytes / 1_000_000_000).toFixed(2)} GB reservados
                                                            {" · "}{account.inventory?.objects || 0} objetos
                                                            {" · "}{account.credentials?.status || "sin credenciales"}
                                                        </p>
                                                        <div className={styles["admin-grid"]}>
                                                            <label className={styles["label"]}>
                                                                Nombre
                                                                <input
                                                                    className={styles["input"]}
                                                                    value={draft.name ?? account.name}
                                                                    onChange={(event) => setAdminDrafts((previous) => ({ ...previous, [account.id]: { ...draft, name: event.target.value } }))}
                                                                />
                                                            </label>
                                                            <label className={styles["label"]}>
                                                                Estado
                                                                <select
                                                                    className={styles["input"]}
                                                                    value={draft.status ?? account.status}
                                                                    onChange={(event) => setAdminDrafts((previous) => ({ ...previous, [account.id]: { ...draft, status: event.target.value } }))}
                                                                >
                                                                    <option value="active">active</option>
                                                                    <option value="disabled">disabled</option>
                                                                </select>
                                                            </label>
                                                            <label className={styles["label"]}>
                                                                Capacidad (bytes)
                                                                <input
                                                                    className={styles["input"]}
                                                                    inputMode="numeric"
                                                                    value={draft.capacityBytes ?? account.capacityBytes}
                                                                    onChange={(event) => setAdminDrafts((previous) => ({ ...previous, [account.id]: { ...draft, capacityBytes: event.target.value } }))}
                                                                />
                                                            </label>
                                                            <label className={styles["label"]}>
                                                                Notas
                                                                <input
                                                                    className={styles["input"]}
                                                                    value={draft.notes ?? account.notes}
                                                                    onChange={(event) => setAdminDrafts((previous) => ({ ...previous, [account.id]: { ...draft, notes: event.target.value } }))}
                                                                />
                                                            </label>
                                                        </div>
                                                        <div className={styles["fileserver-actions"]}>
                                                            <button type="button" className={styles["browse-btn"]} disabled={adminBusy} onClick={() => handlePatchAccount(account)}>
                                                                Guardar cambios
                                                            </button>
                                                            <button type="button" className={styles["browse-btn"]} disabled={adminBusy} onClick={() => handleRefreshInventory(account)}>
                                                                Refrescar inventario
                                                            </button>
                                                            <button type="button" className={styles["clear-btn"]} disabled={adminBusy} onClick={() => handleDeleteAccount(account)}>
                                                                Eliminar
                                                            </button>
                                                        </div>
                                                        <div className={styles["admin-grid"]}>
                                                            <label className={styles["label"]}>
                                                                Rotar Access Key ID
                                                                <input
                                                                    className={styles["input"]}
                                                                    value={credentialDraft.accessKeyId || ""}
                                                                    onChange={(event) => setCredentialDrafts((previous) => ({ ...previous, [account.id]: { ...credentialDraft, accessKeyId: event.target.value } }))}
                                                                />
                                                            </label>
                                                            <label className={styles["label"]}>
                                                                Rotar Secret Access Key
                                                                <input
                                                                    className={styles["input"]}
                                                                    type="password"
                                                                    value={credentialDraft.secretAccessKey || ""}
                                                                    onChange={(event) => setCredentialDrafts((previous) => ({ ...previous, [account.id]: { ...credentialDraft, secretAccessKey: event.target.value } }))}
                                                                    autoComplete="new-password"
                                                                />
                                                            </label>
                                                        </div>
                                                        <div className={styles["fileserver-actions"]}>
                                                            <button
                                                                type="button"
                                                                className={styles["browse-btn"]}
                                                                disabled={adminBusy || !credentialDraft.accessKeyId || !credentialDraft.secretAccessKey}
                                                                onClick={() => handleRotateCredentials(account)}
                                                            >
                                                                Rotar credenciales
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className={styles["clear-btn"]}
                                                                disabled={adminBusy || !adminConfirm}
                                                                onClick={() => handleRevokeCredentials(account)}
                                                            >
                                                                Revocar
                                                            </button>
                                                        </div>
                                                    </div>
                                                );
                                            })}

                                            <div className={styles["admin-audit"]}>
                                                <span className={styles["group-title"]}>Auditoría</span>
                                                {adminAudit.slice(0, 20).map((event) => (
                                                    <p className={styles["field-hint"]} key={event.id}>
                                                        {new Date(event.createdAt).toLocaleString()} · {event.action}
                                                        {event.targetId ? ` · ${event.targetId}` : ""}
                                                    </p>
                                                ))}
                                            </div>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>

                        <span className={styles["group-title"]}>Assets</span>

                        {ASSET_FIELDS.map((asset) => (
                            <div className={styles["asset-block"]} key={asset.key}>
                                <div className={styles["asset-row"]}>
                                    <span className={styles["asset-label"]}>{asset.label}</span>
                                    <div className={styles["asset-controls"]}>
                                        {asset.key !== "hoverMusic" && assets[asset.key] && (
                                            <div className={styles["asset-thumb"]}>
                                                <img src={assets[asset.key]} alt="" />
                                            </div>
                                        )}
                                        <input
                                            className={styles["input"]}
                                            type="text"
                                            value={assets[asset.key] || ""}
                                            onChange={(event) => setAssets((previous) => ({ ...previous, [asset.key]: event.target.value }))}
                                            placeholder={asset.key === "hoverMusic" ? "Archivo de audio..." : "https://..."}
                                        />
                                        <button type="button" className={styles["browse-btn"]} onClick={() => setAssetDialog(asset.key)}>
                                            Examinar
                                        </button>
                                        {assets[asset.key] && (
                                            <button
                                                type="button"
                                                className={styles["clear-btn"]}
                                                title="Quitar asset"
                                                onClick={() => setAssets((previous) => ({ ...previous, [asset.key]: "" }))}
                                            >
                                                ✕
                                            </button>
                                        )}
                                    </div>
                                </div>
                                <p className={styles["asset-hint"]}>{asset.hint}</p>
                            </div>
                        ))}

                        <label className={styles["label"]}>
                            Trailer (URL)
                            <input
                                className={styles["input"]}
                                type="url"
                                value={assets.trailer || ""}
                                onChange={(event) => setAssets((previous) => ({ ...previous, trailer: event.target.value }))}
                                placeholder="https://youtube.com/..."
                            />
                        </label>

                        <div className={styles["label"]}>
                            <div className={styles["label-head"]}>
                                Galería de screenshots
                                <button type="button" className={styles["preview-toggle"]} onClick={() => setShotsDialog(true)}>
                                    + Agregar imagen
                                </button>
                            </div>
                            <p className={styles["field-hint"]}>
                                Arrastrá las imágenes para reordenarlas. Recomendado: 1920 × 1080 px (16:9). Clic en una imagen para ponerle nombre y descripción.
                            </p>
                            {screenshots.length > 0 && (
                                <div className={styles["shots-grid"]}>
                                    {screenshots.map((shot, index) => (
                                        <div
                                            className={`${styles["shot-item"]} ${shotEditIndex === index ? styles["shot-active"] : ""} ${shotDragIndex === index ? styles["shot-dragging"] : ""}`}
                                            key={`${shot.src.slice(-24)}-${index}`}
                                            draggable
                                            onDragStart={() => handleShotDragStart(index)}
                                            onDragOver={(event) => handleShotDragOver(event, index)}
                                            onDragEnd={handleShotDragEnd}
                                            onClick={() => setShotEditIndex((previous) => (previous === index ? null : index))}
                                            title="Clic para editar · arrastrar para reordenar"
                                        >
                                            <img src={shot.src} alt={shot.name || `Screenshot ${index + 1}`} />
                                            <span className={styles["shot-index"]}>{index + 1}</span>
                                            <button
                                                type="button"
                                                className={styles["shot-remove"]}
                                                title="Quitar screenshot"
                                                onClick={(event) => { event.stopPropagation(); removeShot(index); }}
                                            >
                                                ✕
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {shotEditIndex !== null && screenshots[shotEditIndex] && (
                                <div className={styles["shot-editor"]}>
                                    <p className={styles["shot-editor-title"]}>Screenshot {shotEditIndex + 1}</p>
                                    <label className={styles["label"]}>
                                        Nombre (opcional)
                                        <input
                                            className={styles["input"]}
                                            type="text"
                                            value={screenshots[shotEditIndex].name}
                                            onChange={(event) => updateShotField(shotEditIndex, "name", event.target.value)}
                                            placeholder="Ej: Gameplay en el centro"
                                        />
                                    </label>
                                    <label className={styles["label"]}>
                                        Descripción (opcional)
                                        <textarea
                                            className={styles["textarea"]}
                                            value={screenshots[shotEditIndex].description}
                                            onChange={(event) => updateShotField(shotEditIndex, "description", event.target.value)}
                                            placeholder="Ej: Vista del mapa durante la misión 3"
                                        />
                                    </label>
                                </div>
                            )}
                        </div>

                        {error && <p className={styles["error"]}>{error}</p>}

                        <div className={styles["actions"]}>
                            <button type="button" className={styles["cancel-btn"]} onClick={goBackFromForm}>Cancelar</button>
                            <button type="submit" className={styles["submit-btn"]} disabled={saving || !form.name.trim()}>
                                {saving ? "Guardando…" : editingId ? "Guardar cambios" : "Enviar"}
                            </button>
                        </div>
                    </form>
                </section>

                {executableDialog && (
                    <CustomFileDialog
                        title="Selecciona el ejecutable del proyecto"
                        onSelect={(path) => {
                            setForm((previous) => ({ ...previous, executablePath: path }));
                            setExecutableDialog(false);
                        }}
                        onCancel={() => setExecutableDialog(false)}
                    />
                )}

                {coverDialog && (
                    <CustomFileDialog
                        title="Selecciona la portada del proyecto"
                        filters={IMAGE_FILTERS}
                        onSelect={handleSelectCover}
                        onCancel={() => setCoverDialog(false)}
                    />
                )}

                {assetDialog && (
                    <CustomFileDialog
                        title="Selecciona el asset"
                        filters={assetDialog === "hoverMusic" ? AUDIO_FILTERS : IMAGE_FILTERS}
                        onSelect={handleSelectAsset}
                        onCancel={() => setAssetDialog(null)}
                    />
                )}

                {packageDialog && (
                    <CustomFileDialog
                        title="Selecciona el paquete del mod (.zip / .rar)"
                        filters={PACKAGE_FILTERS}
                        onSelect={handleSelectPackage}
                        onCancel={() => setPackageDialog(false)}
                    />
                )}

                {shotsDialog && (
                    <CustomFileDialog
                        title="Agregar screenshot"
                        filters={IMAGE_FILTERS}
                        onSelect={handleAddScreenshot}
                        onCancel={() => setShotsDialog(false)}
                    />
                )}

            </div>
        );
    }

    if (view === "detail") {
        const project = projects.find((entry) => entry.id === selectedId);

        if (!project) {
            return (
                <div className={styles["creator"]}>
                    <div className={styles["state-block"]}>
                        <button className={styles["back-btn"]} onClick={() => setView("list")} aria-label="Volver">
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            Volver
                        </button>
                        <p className={styles["state-text"]}>Proyecto no encontrado.</p>
                    </div>
                </div>
            );
        }

        const testerCandidates = users.filter(
            (user) => user.activated && !project.testers.some((tester) => tester.id === user.id)
        );

        return (
            <div className={styles["creator"]}>
                <div className={styles["detail-panel"]}>
                    <div className={styles["panel-head"]}>
                        <button className={styles["back-btn"]} onClick={() => { setView("list"); setError(""); }} aria-label="Volver">
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            Volver
                        </button>
                    </div>

                    <div className={styles["detail-header"]}>
                        <div className={styles["detail-cover"]}>
                            <img src={project.cover || testCrop} alt={project.name} onError={(event) => { event.currentTarget.src = testCrop; }} />
                        </div>
                        <div className={styles["detail-info"]}>
                            <div className={styles["detail-title-row"]}>
                                <h1 className={styles["detail-name"]}>{project.name}</h1>
                                <span className={`${styles["badge"]} ${styles[`badge-${project.visibility}`]}`}>
                                    {VISIBILITY_OPTIONS.find((option) => option.value === project.visibility)?.label || project.visibility}
                                </span>
                            </div>
                            <p className={styles["detail-creator"]}>{project.publisherName || project.creatorName || session.displayName}</p>
                            <p className={styles["detail-meta"]}>
                                {project.category} · v{project.version || "—"} · actualizado {new Date(project.updatedAt).toLocaleDateString()}
                            </p>
                        </div>
                        <div className={styles["detail-actions"]}>
                            <button type="button" className={styles["edit-btn"]} onClick={() => openEdit(project)}>Editar</button>
                            <button
                                type="button"
                                className={styles["test-btn"]}
                                onClick={() => openTest(project)}
                            >
                                Testear
                            </button>
                        </div>
                    </div>

                    {project.description && (
                        <div
                            className={`${styles["detail-desc"]} ${styles["md-preview"]}`}
                            dangerouslySetInnerHTML={{ __html: renderMarkdown(project.description) }}
                        />
                    )}

                    {error && <p className={styles["error"]}>{error}</p>}

                    <section className={styles["section"]}>
                        <h2 className={styles["section-title"]}>Visibilidad</h2>
                        <div className={styles["visibility-row"]}>
                            {VISIBILITY_OPTIONS.map((option) => (
                                <button
                                    key={option.value}
                                    type="button"
                                    className={`${styles["visibility-btn"]} ${project.visibility === option.value ? styles["visibility-active"] : ""}`}
                                    disabled={actionBusy}
                                    onClick={() => changeVisibility(option.value)}
                                >
                                    {option.label}
                                </button>
                            ))}
                        </div>
                        <p className={styles["hint"]}>
                            Oculto: solo accesible por código. Publicado: aparecerá en la Store (integración pendiente F5).
                        </p>
                    </section>

                    <section className={styles["section"]}>
                        <h2 className={styles["section-title"]}>Códigos de activación</h2>
                        {project.codes.length > 0 ? (
                            <div className={styles["code-list"]}>
                                {project.codes.map((entryCode) => (
                                    <div key={entryCode.code} className={styles["code-row"]}>
                                        <span className={styles["code-value"]}>{entryCode.code}</span>
                                        <span className={styles["code-meta"]}>
                                            {entryCode.used}/{entryCode.maxUses} usos
                                            {entryCode.expiresAt ? ` · expira ${new Date(entryCode.expiresAt).toLocaleDateString()}` : " · sin expiración"}
                                        </span>
                                        <button type="button" className={styles["copy-btn"]} onClick={() => handleCopyCode(entryCode.code)}>
                                            Copiar
                                        </button>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <p className={styles["hint"]}>Este proyecto aún no tiene códigos.</p>
                        )}
                        <div className={styles["generate-row"]}>
                            <input
                                className={styles["input"]}
                                type="number"
                                min="1"
                                max="100000"
                                value={codeMaxUses}
                                onChange={(event) => setCodeMaxUses(event.target.value)}
                                aria-label="Usos máximos del nuevo código"
                            />
                            <button type="button" className={styles["browse-btn"]} disabled={actionBusy} onClick={handleGenerateCode}>
                                Generar código
                            </button>
                        </div>
                    </section>

                    <section className={styles["section"]}>
                        <h2 className={styles["section-title"]}>Testers</h2>
                        {project.testers.length > 0 ? (
                            <div className={styles["tester-chips"]}>
                                {project.testers.map((tester) => (
                                    <span key={tester.id} className={styles["tester-chip"]}>
                                        {tester.displayName} ({tester.username})
                                        <button
                                            type="button"
                                            className={styles["chip-remove"]}
                                            disabled={actionBusy}
                                            onClick={() => handleRemoveTester(tester.id)}
                                            aria-label={`Quitar a ${tester.displayName}`}
                                        >
                                            ✕
                                        </button>
                                    </span>
                                ))}
                            </div>
                        ) : (
                            <p className={styles["hint"]}>Sin testers asignados.</p>
                        )}
                        <div className={styles["generate-row"]}>
                            <select
                                className={styles["input"]}
                                value={testerUserId}
                                onChange={(event) => setTesterUserId(event.target.value)}
                                aria-label="Elegir miembro activado"
                            >
                                <option value="">Elegir miembro activado…</option>
                                {testerCandidates.map((user) => (
                                    <option key={user.id} value={user.id}>
                                        {user.displayName} ({user.username}) · {user.role}
                                    </option>
                                ))}
                            </select>
                            <button
                                type="button"
                                className={styles["browse-btn"]}
                                disabled={actionBusy || !testerUserId}
                                onClick={handleAddTester}
                            >
                                Asignar
                            </button>
                        </div>
                        <p className={styles["hint"]}>Solo miembros activados pueden ser testers.</p>
                    </section>
                </div>
            </div>
        );
    }

    if (view === "test") {
        const project = projects.find((entry) => entry.id === selectedId);

        if (!project) {
            return (
                <div className={styles["creator"]}>
                    <div className={styles["state-block"]}>
                        <button className={styles["back-btn"]} onClick={() => setView("list")} aria-label="Volver">
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            Volver
                        </button>
                        <p className={styles["state-text"]}>Proyecto no encontrado.</p>
                    </div>
                </div>
            );
        }

        const ready = testState.status === "ready";
        const validating = testState.status === "validating";

        return (
            <div className={styles["creator"]}>
                <div className={styles["form-panel"]}>
                    <div className={styles["panel-head"]}>
                        <button
                            className={styles["back-btn"]}
                            onClick={() => { setView("detail"); setError(""); }}
                            aria-label="Volver al detalle"
                        >
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            Volver
                        </button>
                        <h1 className={styles["title"]}>MÓDULO DE TESTEO</h1>
                    </div>
                    <p className={styles["subtitle"]}>
                        {project.name} · v{project.version || "—"} · {project.category}
                    </p>

                    {testState.error && <p className={styles["error"]}>{testState.error}</p>}

                    <section className={styles["section"]}>
                        <h2 className={styles["section-title"]}>Validación</h2>
                        {validating ? (
                            <p className={styles["hint"]}>Comprobando ejecutable y archivo .ini…</p>
                        ) : (
                            <ul className={styles["check-list"]}>
                                {testState.checks.map((check) => (
                                    <li
                                        key={check.id}
                                        className={`${styles["check-item"]} ${check.ok ? styles["check-ok"] : styles["check-fail"]}`}
                                    >
                                        <span className={styles["check-icon"]} aria-hidden="true">{check.ok ? "✓" : "✕"}</span>
                                        <span className={styles["check-body"]}>
                                            <span className={styles["check-label"]}>{check.label}</span>
                                            <span className={styles["check-detail"]}>{check.detail}</span>
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}

                        <div className={styles["test-actions"]}>
                            <button
                                type="button"
                                className={styles["browse-btn"]}
                                onClick={() => validateTestProject(project)}
                                disabled={testState.running || validating}
                            >
                                Re-validar
                            </button>
                            <button
                                type="button"
                                className={styles["test-run-btn"]}
                                onClick={() => handleStartTest(project)}
                                disabled={!ready || testState.running}
                            >
                                {testState.running ? "En ejecución…" : "Lanzar prueba"}
                            </button>
                            {testState.running && (
                                <button
                                    type="button"
                                    className={styles["test-stop-btn"]}
                                    onClick={handleStopTest}
                                    disabled={!testState.pid}
                                >
                                    Detener
                                </button>
                            )}
                        </div>

                        {testState.status === "invalid" && (
                            <p className={styles["hint"]}>Corregí los puntos marcados en ✕ para habilitar el lanzamiento.</p>
                        )}
                    </section>

                    <section className={styles["section"]}>
                        <div className={styles["log-head"]}>
                            <h2 className={styles["section-title"]}>Registro de prueba</h2>
                            <button
                                type="button"
                                className={styles["log-clear-btn"]}
                                onClick={() => setTestLogs([])}
                                disabled={testState.running || testLogs.length === 0}
                            >
                                Limpiar
                            </button>
                        </div>
                        <div className={styles["log-console"]} ref={testLogRef} role="log" aria-live="polite">
                            {testLogs.length === 0 ? (
                                <span className={styles["log-empty"]}>
                                    Sin actividad. Validá y lanzá la prueba para ver el registro.
                                </span>
                            ) : (
                                testLogs.map((entry) => (
                                    <div key={entry.id} className={`${styles["log-line"]} ${styles[`log-${entry.stream}`] || ""}`}>
                                        <span className={styles["log-time"]}>{entry.time.toLocaleTimeString()}</span>
                                        <span className={styles["log-text"]}>{entry.line}</span>
                                    </div>
                                ))
                            )}
                        </div>
                        {testState.exitCode !== null && (
                            <p className={styles["hint"]}>
                                Último cierre: {testState.exitCode === 0 ? "correcto (código 0)" : `código ${testState.exitCode}`}.
                            </p>
                        )}
                    </section>
                </div>
            </div>
        );
    }

    if (view === "groups") {
        return (
            <div className={styles["creator"]}>
                <div className={styles["form-panel"]}>
                    <div className={styles["panel-head"]}>
                        <button className={styles["back-btn"]} onClick={() => { setView("list"); setError(""); }} aria-label="Volver">
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 12H5" />
                                <path d="M12 19l-7-7 7-7" />
                            </svg>
                            Volver
                        </button>
                        <h1 className={styles["title"]}>GRUPOS DE DESARROLLO</h1>
                    </div>
                    <p className={styles["subtitle"]}>
                        Organizá tus estudios y productores. Invitá miembros y publicá proyectos con el nombre del grupo.
                    </p>

                    {error && <p className={styles["error"]}>{error}</p>}

                    <div className={styles["form-grid"]}>
                        <form onSubmit={handleCreateGroup}>
                            <label className={styles["label"]}>
                                Crear grupo
                                <input
                                    className={styles["input"]}
                                    type="text"
                                    value={groupName}
                                    onChange={(event) => setGroupName(event.target.value)}
                                    placeholder="Nombre del estudio"
                                    maxLength={80}
                                />
                            </label>
                            <button type="submit" className={styles["submit-btn"]} disabled={actionBusy || !groupName.trim()}>
                                Crear grupo
                            </button>
                        </form>

                        <form onSubmit={handleJoinGroup}>
                            <label className={styles["label"]}>
                                Unirse con código de invitación
                                <input
                                    className={styles["input"]}
                                    type="text"
                                    value={groupCode}
                                    onChange={(event) => setGroupCode(event.target.value)}
                                    placeholder="GRP-XXXXXXXX"
                                />
                            </label>
                            <button type="submit" className={styles["browse-btn"]} disabled={actionBusy || !groupCode.trim()}>
                                Unirme
                            </button>
                        </form>
                    </div>

                    <section className={styles["section"]}>
                        <h2 className={styles["section-title"]}>Mis grupos</h2>
                        {groups.length > 0 ? (
                            <div className={styles["devgroup-list"]}>
                                {groups.map((group) => {
                                    const isOwner = group.ownerId === session.id;
                                    const candidates = users.filter(
                                        (user) => !group.members.some((member) => member.id === user.id)
                                    );
                                    return (
                                        <article key={group.id} className={styles["devgroup-card"]}>
                                            <div className={styles["devgroup-head"]}>
                                                <div>
                                                    <h3 className={styles["devgroup-name"]}>{group.name}</h3>
                                                    <p className={styles["devgroup-meta"]}>
                                                        @{group.handle} · {group.memberCount} miembro(s) · dueño: {group.owner?.displayName || "—"}
                                                    </p>
                                                </div>
                                                <span className={styles["devgroup-role"]}>{isOwner ? "Dueño" : "Miembro"}</span>
                                            </div>

                                            <div className={styles["tester-chips"]}>
                                                {group.members.map((member) => (
                                                    <span key={member.id} className={styles["tester-chip"]}>
                                                        {member.displayName} ({member.username})
                                                    </span>
                                                ))}
                                            </div>

                                            <div className={styles["generate-row"]}>
                                                <input
                                                    className={styles["input"]}
                                                    type="text"
                                                    value={group.inviteCode}
                                                    readOnly
                                                    aria-label={`Código de invitación de ${group.name}`}
                                                />
                                                <button type="button" className={styles["copy-btn"]} onClick={() => handleCopyCode(group.inviteCode)}>
                                                    Copiar código
                                                </button>
                                            </div>

                                            {isOwner ? (
                                                <div className={styles["generate-row"]}>
                                                    <select
                                                        className={styles["input"]}
                                                        value={inviteDrafts[group.id] || ""}
                                                        onChange={(event) => setInviteDrafts((previous) => ({
                                                            ...previous,
                                                            [group.id]: event.target.value
                                                        }))}
                                                        aria-label={`Invitar miembro a ${group.name}`}
                                                    >
                                                        <option value="">Invitar miembro…</option>
                                                        {candidates.map((user) => (
                                                            <option key={user.id} value={user.id}>
                                                                {user.displayName} ({user.username})
                                                            </option>
                                                        ))}
                                                    </select>
                                                    <button
                                                        type="button"
                                                        className={styles["browse-btn"]}
                                                        disabled={actionBusy || !inviteDrafts[group.id]}
                                                        onClick={() => handleInviteMember(group.id)}
                                                    >
                                                        Invitar
                                                    </button>
                                                </div>
                                            ) : (
                                                <div className={styles["generate-row"]}>
                                                    <button
                                                        type="button"
                                                        className={styles["cancel-btn"]}
                                                        disabled={actionBusy}
                                                        onClick={() => handleLeaveGroup(group.id)}
                                                    >
                                                        Salir del grupo
                                                    </button>
                                                </div>
                                            )}
                                        </article>
                                    );
                                })}
                            </div>
                        ) : (
                            <p className={styles["hint"]}>Todavía no pertenecés a ningún grupo. Creá uno o unite con un código.</p>
                        )}
                    </section>
                </div>
            </div>
        );
    }

    return (
        <div className={styles["creator"]}>
            {renderWelcomeBar()}

            <section className={styles["pcn-section"]}>
                <h2 className={styles["section-heading"]}>Tus requests</h2>
                {requests.length > 0 ? (
                    requests.map((request) => (
                        <div key={request.id} className={styles["request-card"]}>
                            <div className={styles["request-icon"]}>
                                <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">
                                    <path d="M12 2 22 12 12 22 2 12Z" />
                                </svg>
                            </div>
                            <div className={styles["request-info"]}>
                                <p className={styles["request-title"]}>Invitación a grupo de desarrollo</p>
                                <p className={styles["request-sub"]}>{request.groupName}</p>
                                <p className={styles["request-meta"]}>
                                    Te invitó {request.invitedBy?.displayName || "—"} · {request.memberCount} miembro(s)
                                </p>
                            </div>
                            <div className={styles["request-actions"]}>
                                <button
                                    type="button"
                                    className={styles["browse-btn"]}
                                    disabled={actionBusy}
                                    onClick={() => handleRespondRequest(request.id, "accept")}
                                >
                                    Aceptar
                                </button>
                                <button
                                    type="button"
                                    className={styles["cancel-btn"]}
                                    disabled={actionBusy}
                                    onClick={() => handleRespondRequest(request.id, "decline")}
                                >
                                    Rechazar
                                </button>
                            </div>
                        </div>
                    ))
                ) : (
                    <p className={styles["hint"]}>No tenés invitaciones pendientes.</p>
                )}
            </section>

            <section className={styles["pcn-section"]}>
                <div className={styles["section-bar"]}>
                    <h2 className={styles["section-heading"]}>Tus mods</h2>
                    <button type="button" className={styles["new-btn"]} onClick={openCreate}>
                        + Nuevo proyecto
                    </button>
                </div>

                {error && <p className={styles["error"]}>{error}</p>}

                {projects.length > 0 ? (
                    <div className={styles["project-list"]}>
                        {projects.map((project) => (
                            <button key={project.id} type="button" className={styles["project-row"]} onClick={() => openDetail(project.id)}>
                                <div className={styles["row-cover"]}>
                                    <img src={project.cover || testCrop} alt="" onError={(event) => { event.currentTarget.src = testCrop; }} />
                                </div>
                                <div className={styles["row-info"]}>
                                    <p className={styles["row-name"]}>{project.name}</p>
                                    <p className={styles["row-meta"]}>
                                        {project.category} · v{project.version || "—"} · {project.codes.length} código(s) · {project.testers.length} tester(s)
                                    </p>
                                </div>
                                <span className={`${styles["badge"]} ${styles[`badge-${project.visibility}`]}`}>
                                    {VISIBILITY_OPTIONS.find((option) => option.value === project.visibility)?.label || project.visibility}
                                </span>
                            </button>
                        ))}
                    </div>
                ) : (
                    <p className={styles["empty-text"]}>Todavía no tenés proyectos. Creá uno con “+ Nuevo proyecto”.</p>
                )}
            </section>
        </div>
    );
}

export default Creator;
