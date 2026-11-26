import { useCallback, useEffect, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useDownloads } from "./context/DownloadsContext.jsx";
import { DownloadsProvider } from "./context/DownloadsContext.jsx";
import appBase from "./assets/app-base.png";
import pfpTest from "./assets/pfp-test.png";
import Store from "./components/Store.jsx";
import Home from "./components/Home.jsx";
import Downloads from "./components/Downloads.jsx";
import Library from "./components/Library.jsx";
import Configuration, { readStoredPicture } from "./components/Configuration.jsx";
import Creator from "./components/Creator.jsx";
import PrismaDashboardManager from "./components/PrismaDashboardManager.jsx";
import FirstRunSetup from "./components/FirstRunSetup.jsx";
import { SETTINGS_KEYS, TABS, readSetting, writeSetting } from "./utils/settings.js";
import { getSession } from "./utils/session.js";
import { canOpenDashboard, normalizedRole } from "./utils/roles.js";
import { selectStorageRole } from "./utils/fileserver/storageManager.js";
import { parseColorOverrides, parseGradient, lightenHex } from "./utils/colors.js";
import "./App.css";

const SETTINGS_STATE_KEYS = {
  [SETTINGS_KEYS.backgroundType]: "backgroundType",
  [SETTINGS_KEYS.accentColor]: "accentColor",
  [SETTINGS_KEYS.customBackgroundColor]: "customBackgroundColor",
  [SETTINGS_KEYS.customBackgroundImage]: "customBackgroundImage",
  [SETTINGS_KEYS.customGradient]: "customGradient",
  [SETTINGS_KEYS.colorOverrides]: "colorOverrides",
  [SETTINGS_KEYS.modsPath]: "modsPath",
  [SETTINGS_KEYS.rememberTab]: "rememberTab",
  [SETTINGS_KEYS.startupTab]: "startupTab",
  [SETTINGS_KEYS.activeRole]: "activeRole"
};

function AppContent({ userName, onNameChange })
{
  const [settings, setSettings] = useState(() => ({
    backgroundType: readSetting(SETTINGS_KEYS.backgroundType),
    accentColor: readSetting(SETTINGS_KEYS.accentColor),
    customBackgroundColor: readSetting(SETTINGS_KEYS.customBackgroundColor),
    customBackgroundImage: readSetting(SETTINGS_KEYS.customBackgroundImage),
    customGradient: parseGradient(readSetting(SETTINGS_KEYS.customGradient)),
    colorOverrides: parseColorOverrides(readSetting(SETTINGS_KEYS.colorOverrides)),
    modsPath: readSetting(SETTINGS_KEYS.modsPath),
    rememberTab: readSetting(SETTINGS_KEYS.rememberTab) === "true",
    startupTab: readSetting(SETTINGS_KEYS.startupTab),
    activeRole: readSetting(SETTINGS_KEYS.activeRole)
  }));
  const activeRole = normalizedRole(settings.activeRole || getSession()?.role || "member");
  const savedTab = readSetting(SETTINGS_KEYS.lastTab);
  const rememberedTab = settings.rememberTab && TABS.includes(savedTab) ? savedTab : settings.startupTab;
  const initialTab = rememberedTab === "dashboard" && !canOpenDashboard(activeRole) ? "home" : rememberedTab;
  const [activeTab, setActiveTab] = useState(initialTab);
  const [dashboardUser, setDashboardUser] = useState(null);
  const [dashboardError, setDashboardError] = useState("");
  const [profilePicture, setProfilePicture] = useState(readStoredPicture);
  const { unseenCount } = useDownloads();

  const authorizeDashboard = useCallback(async () => {
    if (!canOpenDashboard(activeRole)) {
      return false;
    }
    setDashboardError("");
    try {
      const user = await selectStorageRole(activeRole);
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
            backgroundColor: gradient.from
          }
        : storedBackground
          ? {
              backgroundImage: `url("${storedBackground.startsWith("data:") ? storedBackground : convertFileSrc(storedBackground)}")`,
              backgroundColor: "var(--c-gris-4, #1e1e1e)",
              backgroundSize: "cover",
              backgroundPosition: "center"
            }
          : {
              backgroundImage: `linear-gradient(rgba(0, 0, 0, 0.62), rgba(0, 0, 0, 0.62)), url(${appBase})`,
              backgroundColor: "var(--c-gris-4, #1e1e1e)"
            };

  return(
    <div className="container" style={{ "--accent": settings.accentColor, ...settings.colorOverrides, "--c-accent-claro": lightenHex(settings.accentColor) }}>
      <aside className="sidebar">
        <div className="user-box">
          <img src={profilePicture || pfpTest} alt="You." className="profile-pic"/>
          <div className="user-info">
            <h3>{userName || "User Name"}</h3>
            <p>User Role</p>
          </div>
        </div>

    <nav className="nav">
      <button className={activeTab === "home" ? "nav-btn active home-btn" : "nav-btn home-btn"} onClick={() => setActiveTab("home")}>
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 11 12 4l8 7v9a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" />
        </svg>
        Escritorio
      </button>

      <button className={activeTab === "store" ? "nav-btn active" : "nav-btn"} onClick={() => setActiveTab("store")}>
        Store
      </button>

      <button className={activeTab === "library" ? "nav-btn active" : "nav-btn"} onClick={() => setActiveTab("library")}>
        Library
      </button>

      <button className={activeTab === "downloads" ? "nav-btn active" : "nav-btn"} onClick={() => setActiveTab("downloads")}>
        Downloads{unseenCount > 0 && <span className="download-badge">{unseenCount}</span>}
      </button>

      {canOpenDashboard(activeRole) && (
        <button className={activeTab === "dashboard" ? "nav-btn active" : "nav-btn"} onClick={openDashboard}>
          Dashboard
        </button>
      )}

      <button className={activeTab === "configuration" ? "nav-btn active" : "nav-btn"} onClick={() => setActiveTab("configuration")}>
        Configuration
      </button>

    </nav>

    <div className="sidebar-footer">
      <button
        className={activeTab === "creator" ? "creator-btn active" : "creator-btn"}
        onClick={() => setActiveTab("creator")}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
        Prisma Creator Network
      </button>
    </div>
    </aside>

    <main
      className="main-content"
      style={backgroundStyle}
    >
      {dashboardError && activeTab !== "dashboard" && (
        <p className="dashboard-error">{dashboardError}</p>
      )}
      {activeTab === "home" && <Home />}
      {activeTab === "store" && <Store />}
      {activeTab === "library" && <Library />}
      {activeTab === "downloads" && <Downloads />}
      {activeTab === "creator" && (
        <Creator
          onNavigate={setActiveTab}
          role={activeRole}
          onOpenDashboard={openDashboard}
        />
      )}
      {activeTab === "configuration" && (
        <Configuration
          userName={userName}
          onNameChange={onNameChange}
          profilePicture={profilePicture}
          onPictureChange={setProfilePicture}
          settings={settings}
          onSettingChange={handleSettingChange}
          onOpenDashboard={openDashboard}
        />
      )}
      {activeTab === "dashboard" && dashboardUser && (
        <PrismaDashboardManager
          role={activeRole}
          fsUser={dashboardUser}
          session={getSession()}
          onClose={() => setActiveTab("home")}
        />
      )}
    </main>
    </div>
  );
}

function App()
{
    const [launchState, setLaunchState] = useState(null);
    const [windowLabel, setWindowLabel] = useState(null);
    const [bootError, setBootError] = useState("");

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
                <p>No se pudo iniciar Prisma Launcher.</p>
                <p className="boot-error">{bootError}</p>
                <button onClick={() => window.location.reload()}>Reintentar</button>
            </div>
        );
    }

    if (!launchState || !windowLabel) {
        return <div className="boot-screen">Iniciando Prisma Launcher...</div>;
    }

    if (windowLabel === "setup") {
        return <FirstRunSetup />;
    }

    return (
        <DownloadsProvider>
            <AppContent
                userName={launchState.user_name}
                onNameChange={(name) => setLaunchState((current) => current ? { ...current, user_name: name } : current)}
            />
        </DownloadsProvider>
    );
}

export default App;
