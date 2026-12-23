import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useDownloads } from "./context/DownloadsContext.jsx";
import { DownloadsProvider } from "./context/DownloadsContext.jsx";
import { NotificationsProvider } from "./context/NotificationsContext.jsx";
import { UploadsProvider, useUploads } from "./context/UploadsContext.jsx";
import Toasts from "./components/Toasts.jsx";
import appBase from "./assets/app-base.png";
import defaultAvatar from "./assets/default-avatar.svg";
import Home from "./components/Home.jsx";
const Store = lazy(() => import("./components/Store.jsx"));
const Downloads = lazy(() => import("./components/Downloads.jsx"));
const Library = lazy(() => import("./components/Library.jsx"));
const Configuration = lazy(() => import("./components/Configuration.jsx"));
const Creator = lazy(() => import("./components/Creator.jsx"));
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import Messages from "./components/Messages.jsx";
import { useLanguage } from "./hooks/useLanguage.js";
import { consumeReturnToConnection } from "./utils/serverConnection.js";
import CustomFileDialog, { IMAGE_FILTERS } from "./components/CustomFileDialog.jsx";
const PrismaDashboardManager = lazy(() => import("./components/PrismaDashboardManager.jsx"));
import StorageSessionGate from "./components/StorageSessionGate.jsx";
import RecoverView from "./components/RecoverView.jsx";
import { parseRecoverLink, recoverLinkFromLocation } from "./utils/recoverLink.js";
import FirstRunSetup from "./components/FirstRunSetup.jsx";
import TermsOfService from "./components/TermsOfService.jsx";
import { SETTINGS_KEYS, TABS, readSetting, writeSetting } from "./utils/settings.js";
import { getSession, onSessionChange, saveSession } from "./utils/session.js";
import { canOpenDashboard, FEATURE_ROLE_COMBO_ENABLED, normalizedRole, resolveEffectiveRole, roleLabel } from "./utils/roles.js";
import { readStoredPicture, writeStoredPicture } from "./utils/profilePicture.js";
import { validateProfileImage } from "./utils/profileAssets.js";
import { CREATOR_API, mapApiError, updateProfile } from "./utils/creatorApi.js";
import { fetchMessages } from "./utils/messagesApi.js";
import { getStorageToken, selectStorageRole, storageSession } from "./utils/fileserver/storageManager.js";
import { parseColorOverrides, parseGradient, lightenHex } from "./utils/colors.js";
import { parseSavedThemes } from "./utils/themeLibrary.js";
import { TERMS_VERSION, hasAcceptedCurrentTerms, resolveTermsLanguage } from "./utils/terms.js";
import { buildFontStack, parseStoredFont } from "./utils/fonts.js";
import { buildFilterStylesheet, parseFilterList } from "./utils/visualFilters.js";
import "./App.css";

const SETTINGS_STATE_KEYS = {
  [SETTINGS_KEYS.backgroundType]: "backgroundType",
  [SETTINGS_KEYS.accentColor]: "accentColor",
  [SETTINGS_KEYS.themeColor]: "themeColor",
  [SETTINGS_KEYS.customBackgroundColor]: "customBackgroundColor",
  [SETTINGS_KEYS.customBackgroundImage]: "customBackgroundImage",
  [SETTINGS_KEYS.customGradient]: "customGradient",
  [SETTINGS_KEYS.colorOverrides]: "colorOverrides",
  [SETTINGS_KEYS.savedThemes]: "savedThemes",
  [SETTINGS_KEYS.modsPath]: "modsPath",
  [SETTINGS_KEYS.rememberTab]: "rememberTab",
  [SETTINGS_KEYS.startupTab]: "startupTab",
  [SETTINGS_KEYS.activeRole]: "activeRole",
  [SETTINGS_KEYS.uiFont]: "uiFont",
  [SETTINGS_KEYS.customFilters]: "customFilters",
  [SETTINGS_KEYS.activeFilterId]: "activeFilterId",
  [SETTINGS_KEYS.desktopModIconSize]: "desktopModIconSize",
  [SETTINGS_KEYS.desktopFolderIconSize]: "desktopFolderIconSize",
  [SETTINGS_KEYS.hoverImageEnabled]: "hoverImageEnabled",
  [SETTINGS_KEYS.hoverMusicEnabled]: "hoverMusicEnabled",
  [SETTINGS_KEYS.backgroundParallax]: "backgroundParallax",
  [SETTINGS_KEYS.pcnBadgeNotifications]: "pcnBadgeNotifications"
};

// Memoria de scroll por vista: la posición dentro de cada tab (y de cada
// sub-tab de Configuración) sobrevive al cambiar de tab y a las recargas
// (p. ej. al conectar a otro servidor). Se persiste como mapa clave→px.
const SCROLL_POSITIONS_KEY = "prisma-scroll-positions";
const CONFIG_TAB_CHANGED_EVENT = "prisma-config-tab-changed";
const TESTING_SEEN_KEY = "prisma-pcn-seen-testing";

function readTestingSeen()
{
  try {
    const parsed = JSON.parse(localStorage.getItem(TESTING_SEEN_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeTestingSeen(map)
{
  try {
    localStorage.setItem(TESTING_SEEN_KEY, JSON.stringify(map));
  } catch {
    // sin almacenamiento: el aviso de novedades dura sólo esta sesión
  }
}

function readScrollPositions()
{
  try {
    const parsed = JSON.parse(localStorage.getItem(SCROLL_POSITIONS_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeScrollPositions(positions)
{
  try {
    localStorage.setItem(SCROLL_POSITIONS_KEY, JSON.stringify(positions));
  } catch {
    // sin almacenamiento: la posición sólo dura en memoria de la sesión
  }
}

function AppContent({ userName, onNameChange })
{
  const [settings, setSettings] = useState(() => ({
    backgroundType: readSetting(SETTINGS_KEYS.backgroundType),
    accentColor: readSetting(SETTINGS_KEYS.accentColor),
    themeColor: readSetting(SETTINGS_KEYS.themeColor),
    customBackgroundColor: readSetting(SETTINGS_KEYS.customBackgroundColor),
    customBackgroundImage: readSetting(SETTINGS_KEYS.customBackgroundImage),
    customGradient: parseGradient(readSetting(SETTINGS_KEYS.customGradient)),
    colorOverrides: parseColorOverrides(readSetting(SETTINGS_KEYS.colorOverrides)),
    savedThemes: parseSavedThemes(readSetting(SETTINGS_KEYS.savedThemes)),
    modsPath: readSetting(SETTINGS_KEYS.modsPath),
    rememberTab: readSetting(SETTINGS_KEYS.rememberTab) === "true",
    startupTab: readSetting(SETTINGS_KEYS.startupTab),
    activeRole: readSetting(SETTINGS_KEYS.activeRole),
    uiFont: readSetting(SETTINGS_KEYS.uiFont),
    customFilters: readSetting(SETTINGS_KEYS.customFilters),
    activeFilterId: readSetting(SETTINGS_KEYS.activeFilterId),
    desktopModIconSize: Number(readSetting(SETTINGS_KEYS.desktopModIconSize)) || 64,
    desktopFolderIconSize: Number(readSetting(SETTINGS_KEYS.desktopFolderIconSize)) || 64,
    hoverImageEnabled: readSetting(SETTINGS_KEYS.hoverImageEnabled) === "true",
    hoverMusicEnabled: readSetting(SETTINGS_KEYS.hoverMusicEnabled) === "true",
    backgroundParallax: readSetting(SETTINGS_KEYS.backgroundParallax) === "true",
    pcnBadgeNotifications: readSetting(SETTINGS_KEYS.pcnBadgeNotifications) !== "false"
  }));
  const { t } = useLanguage();
  const activeRole = resolveEffectiveRole(settings.activeRole, getSession()?.role);
  const visualFilters = parseFilterList(settings.customFilters);
  const filterStylesheet = buildFilterStylesheet(visualFilters, settings.activeFilterId);
  const savedTab = readSetting(SETTINGS_KEYS.lastTab);
  const rememberedTab = settings.rememberTab && TABS.includes(savedTab) ? savedTab : settings.startupTab;
  const baseInitialTab = rememberedTab === "dashboard" && !canOpenDashboard(activeRole) ? "home" : rememberedTab;
  // Tras conectar a otro reino la app recarga: volver a Configuración (la
  // pestaña Conexión la restaura su propia persistencia en Configuration).
  const [initialTab] = useState(() => (consumeReturnToConnection() ? "configuration" : baseInitialTab));
  const [activeTab, setActiveTab] = useState(initialTab);
  // Enlace de recuperación (correo → launcher): abre la vista especial.
  const [recoverLink, setRecoverLink] = useState(() => recoverLinkFromLocation());
  // No leídos de la mensajería del reino (badge del botón junto al perfil).
  const [unreadMessages, setUnreadMessages] = useState(0);
  useEffect(() => {
    let unlisten = null;
    let cancelled = false;
    // Arranque por el enlace del correo: el argumento prisma:// llega al proceso.
    invoke("take_recover_link")
      .then((raw) => {
        const parsed = parseRecoverLink(raw);
        if (parsed) setRecoverLink(parsed);
      })
      .catch(() => {
        // Fuera de Tauri no hay comando.
      });
    // El deep link de Tauri llega como evento con la URL completa.
    listen("recover-link", (event) => {
      const parsed = parseRecoverLink(event.payload);
      if (parsed) setRecoverLink(parsed);
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    }).catch(() => {
      // Fuera de Tauri no hay evento; queda el parámetro de URL.
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
  const mainScrollRef = useRef(null);
  const scrollSaveFrameRef = useRef(0);
  const configTabRef = useRef(null);
  if (configTabRef.current === null) {
    try {
      configTabRef.current = localStorage.getItem("prisma-config-tab") || "apariencia";
    } catch {
      configTabRef.current = "apariencia";
    }
  }

  function currentScrollKey()
  {
    return activeTab === "configuration" ? `configuration:${configTabRef.current}` : activeTab;
  }

  function restoreScrollPosition()
  {
    const el = mainScrollRef.current;
    if (!el) return;
    const target = Number(readScrollPositions()[currentScrollKey()]) || 0;
    if (!target) return;
    let attempts = 0;
    const step = () => {
      if (mainScrollRef.current !== el) return;
      el.scrollTop = target;
      if (el.scrollTop >= target - 1 || attempts++ > 40) return;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function handleMainScroll()
  {
    if (scrollSaveFrameRef.current) return;
    scrollSaveFrameRef.current = requestAnimationFrame(() => {
      scrollSaveFrameRef.current = 0;
      applyBackgroundParallax();
      const el = mainScrollRef.current;
      if (!el) return;
      const positions = readScrollPositions();
      positions[currentScrollKey()] = Math.round(el.scrollTop);
      writeScrollPositions(positions);
    });
  }

  // Parallax del fondo (§8 small_notes): mueve sólo el background del main,
  // nunca la interfaz. Un frame por scroll y sin recalcular por píxel.
  function applyBackgroundParallax()
  {
    const el = mainScrollRef.current;
    if (!el) return;
    if (!settings.backgroundParallax
        || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      el.style.removeProperty("--prisma-bg-parallax");
      return;
    }
    el.style.setProperty("--prisma-bg-parallax", `${Math.round(el.scrollTop * -0.12)}px`);
  }

  useEffect(() => {
    applyBackgroundParallax();
  }, [activeTab, settings.backgroundParallax]);

  useEffect(() => {
    restoreScrollPosition();
  }, [activeTab]);

  useEffect(() => {
    const onConfigTabChanged = (event) => {
      configTabRef.current = event.detail || configTabRef.current;
      if (activeTab === "configuration") {
        restoreScrollPosition();
      }
    };
    window.addEventListener(CONFIG_TAB_CHANGED_EVENT, onConfigTabChanged);
    return () => window.removeEventListener(CONFIG_TAB_CHANGED_EVENT, onConfigTabChanged);
  }, [activeTab]);
  const [dashboardUser, setDashboardUser] = useState(null);
  const [dashboardError, setDashboardError] = useState("");

  // El aviso de sesión falta sólo tiene sentido dentro del Panel: al salir
  // de esa pestaña se limpia y no acompaña al resto de la navegación.
  useEffect(() => {
    if (activeTab !== "dashboard" && dashboardError) {
      setDashboardError("");
    }
  }, [activeTab, dashboardError]);
  const [profileRequest, setProfileRequest] = useState(null);
  // Cada clic en PCN del sidebar pide volver a la vista principal del PCN.
  const [creatorHomeRequest, setCreatorHomeRequest] = useState(0);
  const [profilePicture, setProfilePicture] = useState(readStoredPicture);
  const [session, setSession] = useState(getSession);
  const [pictureDialogOpen, setPictureDialogOpen] = useState(false);
  const [pictureError, setPictureError] = useState("");
  const { unseenCount } = useDownloads();
  const { uploads } = useUploads();
  const [pendingRequests, setPendingRequests] = useState(0);
  const [testingNews, setTestingNews] = useState(0);

  useEffect(() => onSessionChange(() => setSession(getSession())), []);

  // Badge del botón PCN: solicitudes pendientes del reino (las subidas salen
  // del contexto de subidas). Se refresca solo, sin bloquear la vista.
  useEffect(() => {
    if (!session?.token || !session?.username) {
      setPendingRequests(0);
      return undefined;
    }
    let cancelled = false;
    const load = () => {
      fetch(`${CREATOR_API}/creator/requests?creator=${encodeURIComponent(session.username)}`, {
        headers: { Authorization: `Bearer ${session.token}` }
      })
        .then((response) => (response.ok ? response.json() : []))
        .then((rows) => {
          if (!cancelled && Array.isArray(rows)) {
            setPendingRequests(rows.filter((row) => row.status === "pending").length);
          }
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [session?.token, session?.username]);

  // El interruptor de avisos del PCN vive en Configuración de la cuenta.
  useEffect(() => {
    const onBadgeSetting = (event) => setSettings((current) => ({ ...current, pcnBadgeNotifications: event.detail === true }));
    window.addEventListener("prisma-pcn-badge-setting", onBadgeSetting);
    return () => window.removeEventListener("prisma-pcn-badge-setting", onBadgeSetting);
  }, []);

  // Novedades de los mods que estás testeando: compara versión/updatedAt con lo
  // visto. La primera carga sólo registra (no avisa) y el contador se limpia al
  // abrir el PCN.
  useEffect(() => {
    if (!session?.token || !session?.username) {
      setTestingNews(0);
      return undefined;
    }
    let cancelled = false;
    const load = () => {
      fetch(`${CREATOR_API}/creator/projects?tester=${encodeURIComponent(session.username)}&viewer=${encodeURIComponent(session.username)}`, {
        headers: { Authorization: `Bearer ${session.token}` }
      })
        .then((response) => (response.ok ? response.json() : []))
        .then((rows) => {
          if (cancelled || !Array.isArray(rows)) {
            return;
          }
          const seen = readTestingSeen();
          const firstRun = Object.keys(seen).length === 0;
          const next = { ...seen };
          let news = 0;
          for (const project of rows) {
            const stamp = `${project.version || ""}|${project.updatedAt || project.createdAt || ""}`;
            if (!firstRun && seen[project.id] && seen[project.id] !== stamp) {
              news += 1;
            }
            next[project.id] = stamp;
          }
          writeTestingSeen(next);
          if (news > 0) {
            setTestingNews((previous) => previous + news);
          }
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [session?.token, session?.username]);

  useEffect(() => {
    if (activeTab === "creator") {
      setTestingNews(0);
    }
  }, [activeTab]);

  // Carga la fuente elegida desde su ruta real y la registra; si falla, la
  // interfaz cae al stack por defecto sin romper nada.
  useEffect(() => {
    const root = document.documentElement;
    const font = parseStoredFont(settings.uiFont);
    if (!font?.path) {
      root.style.removeProperty("--font-ui");
      return undefined;
    }

    let cancelled = false;
    (async () => {
      try {
        const dataUrl = await invoke("read_file_as_data_url", { path: font.path });
        const face = new FontFace(font.family, `url(${dataUrl})`);
        await face.load();
        document.fonts.add(face);
        if (!cancelled) {
          root.style.setProperty("--font-ui", buildFontStack(font.family));
        }
      } catch {
        if (!cancelled) {
          root.style.removeProperty("--font-ui");
        }
      }
    })();

    return () => { cancelled = true; };
  }, [settings.uiFont]);

  // Auto-updater portable: al iniciar, si está activado, consulta el
  // manifiesto y (si corresponde) descarga la nueva versión en segundo
  // plano. La aplicación al binario descargado es siempre manual.
  useEffect(() => {
    if (settings.updaterEnabled !== "true" || settings.updaterAutoCheck !== "true") {
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const info = await invoke("check_for_update", { manifestUrl: settings.updaterManifestUrl });
        if (cancelled || !info?.hasUpdate) {
          return;
        }
        if (settings.updaterAutoDownload === "true") {
          await invoke("download_update", { url: info.url, sha256: info.sha256, version: info.latestVersion });
        }
      } catch {
        // Sin conexión o manifiesto caído: el chequeo silencioso no molesta.
      }
    })();
    return () => { cancelled = true; };
    // Solo al montar, con las preferencias iniciales.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const displayName = session?.displayName || userName || "User Name";
  // Con cuenta PCN manda la foto de la cuenta (se refresca por onSessionChange);
  // la foto local sólo aplica mientras no hay registro en PCN.
  const profileImage = session
    ? (session.avatar || defaultAvatar)
    : (profilePicture || defaultAvatar);
  const roleText = roleLabel(activeRole);
  // Badge del botón PCN: subidas activas + solicitudes + novedades de testing.
  const activeUploadCount = uploads.filter((entry) => entry.status === "uploading" || entry.status === "saving").length;
  const pcnBadgeCount = activeUploadCount + pendingRequests + testingNews;

  const authorizeDashboard = useCallback(async () => {
    if (!canOpenDashboard(activeRole)) {
      return false;
    }
    setDashboardError("");
    if (!getStorageToken()) {
      // Sin sesión de storage no hay nada que autorizar: se abre el panel igual
      // para llegar al login de Fundador que vive en la pestaña Worker.
      setDashboardUser({ role: activeRole, username: session?.username || "" });
      setDashboardError("Inicia sesión de Fundador en la pestaña Worker para usar el panel.");
      return true;
    }
    try {
      // Sin combo de rol: el token ya trae el rol autenticado de la sesión.
      const user = FEATURE_ROLE_COMBO_ENABLED
        ? await selectStorageRole(activeRole)
        : await storageSession();
      if (!canOpenDashboard(user?.role)) {
        setDashboardUser(null);
        setDashboardError("Tu rol no tiene acceso al dashboard.");
        return false;
      }
      setDashboardUser(user);
      return true;
    } catch (error) {
      setDashboardUser(null);
      setDashboardError(error.message || "No se pudo autorizar el dashboard.");
      return false;
    }
  }, [activeRole]);

  async function openDashboard()
  {
    if (await authorizeDashboard()) {
      setActiveTab("dashboard");
    }
  }

  useEffect(() => {
    if (settings.rememberTab) {
      writeSetting(SETTINGS_KEYS.lastTab, activeTab);
    }
  }, [activeTab, settings.rememberTab]);

  // Badge de mensajes no leídos: se refresca al cambiar de vista y cada minuto.
  useEffect(() => {
    if (!session) {
      setUnreadMessages(0);
      return undefined;
    }
    let active = true;
    const load = () => {
      fetchMessages()
        .then((data) => { if (active) setUnreadMessages(Number(data?.unread || 0)); })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => { active = false; clearInterval(timer); };
  }, [session, activeTab]);

  useEffect(() => {
    if (activeTab !== "dashboard") {
      return undefined;
    }
    if (!canOpenDashboard(activeRole)) {
      setActiveTab("home");
      return undefined;
    }
    if (normalizedRole(dashboardUser?.role) === activeRole) {
      return undefined;
    }
    let cancelled = false;
    authorizeDashboard().then((authorized) => {
      if (!cancelled && !authorized) {
        setActiveTab("home");
      }
    });
    return () => { cancelled = true; };
  }, [activeTab, activeRole, dashboardUser, authorizeDashboard]);

  function handleSettingChange(key, value)
  {
    writeSetting(key, typeof value === "boolean" ? String(value) : value);
    const stateKey = SETTINGS_STATE_KEYS[key] ?? key;
    let stateValue = value;
    if (key === SETTINGS_KEYS.colorOverrides) {
      stateValue = parseColorOverrides(value);
    } else if (key === SETTINGS_KEYS.customGradient) {
      stateValue = parseGradient(value);
    } else if (key === SETTINGS_KEYS.savedThemes) {
      stateValue = parseSavedThemes(value);
    }
    setSettings((current) => ({ ...current, [stateKey]: stateValue }));

    if (key === SETTINGS_KEYS.rememberTab) {
      const tab = value ? readSetting(SETTINGS_KEYS.lastTab) : settings.startupTab;
      setActiveTab(TABS.includes(tab) ? tab : "store");
    }

    if (key === SETTINGS_KEYS.startupTab && !settings.rememberTab) {
      setActiveTab(value);
    }
  }

  function openOwnProfile()
  {
    const current = getSession();
    if (current?.id != null) {
      setProfileRequest({ userId: current.id, token: Date.now() });
    } else {
      setProfileRequest(null);
    }
    setActiveTab("creator");
  }

  function openPictureDialog()
  {
    setPictureError("");
    setPictureDialogOpen(true);
  }

  async function handleSelectProfilePicture(path)
  {
    setPictureDialogOpen(false);
    setPictureError("");
    const current = getSession();
    try {
      const dataUrl = await invoke("read_file_as_data_url", { path });
      const validationError = await validateProfileImage(path, dataUrl, "avatar");
      if (validationError) {
        setPictureError(validationError);
        return;
      }

      if (current?.id != null && current.username) {
        // Con cuenta PCN la foto va a la cuenta; el png local queda intacto
        // para cuando se cierre sesión.
        try {
          await updateProfile(current.id, current.username, { avatar: dataUrl });
          // Refleja la foto nueva en el sidebar al instante.
          saveSession({ ...current, avatar: dataUrl });
        } catch (profileError) {
          setPictureError(mapApiError(profileError));
        }
      } else {
        setProfilePicture(dataUrl);
        writeStoredPicture(dataUrl);
      }
    } catch (readError) {
      setPictureError(String(readError?.message || readError) || "No se pudo leer la imagen.");
    }
  }

  const storedBackground = settings.customBackgroundImage || "";
  const gradient = settings.customGradient;
  const backgroundStyle =
    settings.backgroundType === "solid"
      ? {
          backgroundColor: settings.customBackgroundColor || "#121212",
          backgroundImage: "none"
        }
      : settings.backgroundType === "gradient"
        ? {
            backgroundImage: `linear-gradient(${gradient.angle}deg, ${gradient.from}, ${gradient.to})`,
            backgroundColor: gradient.from,
            // Con parallax el gradiente se agranda para poder desplazarse
            // sin costuras al hacer scroll.
            ...(settings.backgroundParallax ? { backgroundSize: "160% 160%" } : {})
          }
        : storedBackground
          ? {
              backgroundImage: `url("${storedBackground.startsWith("data:") ? storedBackground : convertFileSrc(storedBackground)}")`,
              backgroundColor: "var(--c-gris-4, #1e1e1e)",
              backgroundSize: "cover"
            }
          : {
              backgroundImage: `linear-gradient(rgba(0, 0, 0, 0.62), rgba(0, 0, 0, 0.62)), url(${appBase})`,
              backgroundColor: "var(--c-gris-4, #1e1e1e)"
            };

  return(
    <div className="container" style={{ "--accent": settings.accentColor, ...settings.colorOverrides, "--c-accent-claro": lightenHex(settings.accentColor), "--desktop-mod-icon": `${settings.desktopModIconSize}px`, "--desktop-folder-icon": `${settings.desktopFolderIconSize}px` }}>
      {filterStylesheet && <style>{filterStylesheet}</style>}
      <aside className="sidebar" data-prisma-scope="sidebar">
        <div className="user-box" onClick={openOwnProfile}>
          <button
            type="button"
            className="profile-pic-button"
            onClick={(event) => { event.stopPropagation(); openPictureDialog(); }}
            aria-label="Cambiar foto de perfil"
            title="Cambiar foto de perfil"
          >
            <img src={profileImage} alt="" className="profile-pic"/>
          </button>
          <div
            className="user-info"
            role="button"
            tabIndex={0}
            onClick={(event) => { event.stopPropagation(); openOwnProfile(); }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                openOwnProfile();
              }
            }}
            aria-label={`Abrir el perfil de ${displayName}`}
          >
            <h3>{displayName}</h3>
            <p>{roleText}</p>
          </div>
          <button
            type="button"
            className="newswire-btn"
            onClick={(event) => { event.stopPropagation(); setActiveTab("messages"); }}
            aria-label="Prisma Newswire"
            title="Prisma Newswire"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2" />
              <path d="M18 14h-8" />
              <path d="M15 18h-5" />
              <path d="M10 6h8v4h-8V6Z" />
            </svg>
            {unreadMessages > 0 && <span className="newswire-dot" aria-hidden="true" />}
          </button>
        </div>
        {pictureError && <p className="user-box-error" role="alert">{pictureError}</p>}

    <nav className="nav">
      <button className={activeTab === "home" ? "nav-btn active home-btn" : "nav-btn home-btn"} onClick={() => setActiveTab("home")}>
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 11 12 4l8 7v9a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" />
        </svg>
        {t("nav.home")}
      </button>

      <button className={activeTab === "store" ? "nav-btn active" : "nav-btn"} onClick={() => setActiveTab("store")}>
        {t("nav.store")}
      </button>

      <button className={activeTab === "library" ? "nav-btn active" : "nav-btn"} onClick={() => setActiveTab("library")}>
        {t("nav.library")}
      </button>

      <button className={activeTab === "downloads" ? "nav-btn active" : "nav-btn"} onClick={() => setActiveTab("downloads")}>
        {t("nav.downloads")}{unseenCount > 0 && <span className="download-badge">{unseenCount}</span>}
      </button>

      {canOpenDashboard(activeRole) && (
        <button className={activeTab === "dashboard" ? "nav-btn active" : "nav-btn"} onClick={openDashboard}>
          {t("nav.dashboard")}
        </button>
      )}

      <button className={activeTab === "configuration" ? "nav-btn active" : "nav-btn"} onClick={() => setActiveTab("configuration")}>
        {t("nav.configuration")}
      </button>

    </nav>

    <div className="sidebar-footer">
      <button
        className={activeTab === "creator" ? "creator-btn active" : "creator-btn"}
        onClick={() => { setActiveTab("creator"); setCreatorHomeRequest((count) => count + 1); }}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10z" />
        </svg>
        {t("nav.creator")}
        {settings.pcnBadgeNotifications && pcnBadgeCount > 0 && (
          <span className="download-badge">{pcnBadgeCount}</span>
        )}
      </button>
    </div>
    </aside>

    <main
      ref={mainScrollRef}
      onScroll={handleMainScroll}
      className="main-content"
      style={backgroundStyle}
      data-prisma-scope="mainscreen"
      data-prisma-view={activeTab}
    >
      {dashboardError && activeTab !== "dashboard" && (
        <p className="dashboard-error">{dashboardError}</p>
      )}
      <ErrorBoundary key={activeTab} onReset={() => setActiveTab("home")}>
      <Suspense fallback={<div style={{ padding: 40, color: "var(--c-gris-16, #f0f0f0)" }}>{t("common.loading")}</div>}>
      {activeTab === "home" && (
        <Home
          hoverImageEnabled={settings.hoverImageEnabled}
          hoverMusicEnabled={settings.hoverMusicEnabled}
        />
      )}
      {activeTab === "store" && <Store />}
      {activeTab === "library" && <Library />}
      {activeTab === "downloads" && <Downloads />}
      {activeTab === "messages" && <Messages session={session} />}
      {activeTab === "creator" && (
        <Creator
          onNavigate={setActiveTab}
          role={activeRole}
          onOpenDashboard={openDashboard}
          profileRequest={profileRequest}
          onProfileRequestHandled={() => setProfileRequest(null)}
          homeRequest={creatorHomeRequest}
        />
      )}
      {activeTab === "configuration" && (
        <Configuration
          settings={settings}
          onSettingChange={handleSettingChange}
          onOpenDashboard={openDashboard}
        />
      )}
      {activeTab === "dashboard" && dashboardUser && (
        <StorageSessionGate accountName={session?.displayName || session?.username || ""}>
          <PrismaDashboardManager
            role={activeRole}
            fsUser={dashboardUser}
            session={session}
            onClose={() => setActiveTab("home")}
          />
        </StorageSessionGate>
      )}
      </Suspense>
      </ErrorBoundary>
    </main>

    {recoverLink && (
      <RecoverView link={recoverLink} onClose={() => setRecoverLink(null)} />
    )}

    {pictureDialogOpen && (
      <CustomFileDialog
        title="Selecciona tu foto de perfil"
        filters={IMAGE_FILTERS}
        onSelect={handleSelectProfilePicture}
        onCancel={() => setPictureDialogOpen(false)}
      />
    )}
    </div>
  );
}

function App()
{
    const { t } = useLanguage();
    const [launchState, setLaunchState] = useState(null);
    const [windowLabel, setWindowLabel] = useState(null);
    const [bootError, setBootError] = useState("");
    const [termsBusy, setTermsBusy] = useState(false);
    const [termsError, setTermsError] = useState("");

    useEffect(() => {
        let cancelled = false;

        async function boot() {
            try {
                const [state, label] = await Promise.all([
                    invoke("initialize_launcher"),
                    invoke("get_window_label")
                ]);
                if (!cancelled) {
                    setLaunchState(state);
                    setWindowLabel(label);
                }
            } catch (error) {
                if (!cancelled) {
                    setBootError(String(error));
                }
            }
        }

        boot();
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        let unlisten = null;

        listen("prisma-setup-complete", async () => {
            try {
                const state = await invoke("initialize_launcher");
                setLaunchState(state);
            } catch (error) {
                console.error(error);
            }
        }).then((callback) => { unlisten = callback; });

        return () => {
            if (unlisten) {
                unlisten();
            }
        };
    }, []);

    if (bootError) {
        return (
            <div className="boot-screen">
                <p>{t("boot.errorTitle")}</p>
                <p className="boot-error">{bootError}</p>
                <button onClick={() => window.location.reload()}>{t("boot.retry")}</button>
            </div>
        );
    }

    if (!launchState || !windowLabel) {
        return <div className="boot-screen">{t("boot.loading")}</div>;
    }

    if (windowLabel === "setup") {
        return <FirstRunSetup />;
    }

    // Una versión nueva del documento vuelve a pedir aceptación aunque el
    // usuario ya tenga nombre; el gate nunca depende del rol ni del perfil.
    if (!hasAcceptedCurrentTerms(launchState.terms_version)) {
        async function handleAcceptTerms()
        {
            if (termsBusy) {
                return;
            }
            setTermsBusy(true);
            setTermsError("");
            try {
                const state = await invoke("accept_terms", { version: TERMS_VERSION });
                setLaunchState(state);
                setTermsBusy(false);
            } catch (error) {
                setTermsError(String(error));
                setTermsBusy(false);
            }
        }

        async function handleRejectTerms()
        {
            try {
                await invoke("exit_app");
            } catch {
                window.close();
            }
        }

        return (
            <TermsOfService
                language={resolveTermsLanguage(readSetting(SETTINGS_KEYS.termsLanguage))}
                onAccept={handleAcceptTerms}
                onReject={handleRejectTerms}
                busy={termsBusy}
                error={termsError}
            />
        );
    }

    return (
        <NotificationsProvider>
            <DownloadsProvider>
                <UploadsProvider>
                    <AppContent
                        userName={launchState.user_name}
                        onNameChange={(name) => setLaunchState((current) => current ? { ...current, user_name: name } : current)}
                    />
                </UploadsProvider>
                <Toasts />
            </DownloadsProvider>
        </NotificationsProvider>
    );
}

export default App;
