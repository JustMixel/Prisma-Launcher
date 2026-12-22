import { DEFAULT_THEME_PRESET } from "./colors.js";

export const SETTINGS_KEYS = {
    backgroundType: "prisma-background-type",
    accentColor: "prisma-accent-color",
    themeColor: "prisma-theme-color",
    customBackgroundColor: "prisma-custom-background-color",
    customBackgroundImage: "prisma-custom-background-image",
    customGradient: "prisma-custom-gradient",
    colorOverrides: "prisma-color-overrides",
    savedThemes: "prisma-saved-themes",
    modsPath: "prisma-mods-path",
    rememberTab: "prisma-remember-tab",
    startupTab: "prisma-startup-tab",
    activeRole: "prisma-active-role",
    lastTab: "prisma-last-tab",
    termsLanguage: "prisma-terms-language",
    workshopFolders: "prisma-workshop-folders",
    activeWorkshopFolder: "prisma-active-workshop-folder",
    modAssets: "prisma-mod-assets",
    uiFont: "prisma-ui-font",
    customFilters: "prisma-custom-filters",
    activeFilterId: "prisma-active-filter",
    desktopModIconSize: "prisma-desktop-mod-icon-size",
    desktopFolderIconSize: "prisma-desktop-folder-icon-size",
    hoverImageEnabled: "prisma-hover-image-enabled",
    hoverMusicEnabled: "prisma-hover-music-enabled",
    backgroundParallax: "prisma-background-parallax",
    pcnBadgeNotifications: "prisma-pcn-badge-notifications",
    pcnAutoResumeUploads: "prisma-pcn-auto-resume-uploads",
    notifications: "prisma-notifications",
    dlcSeen: "prisma-dlc-seen",
    updaterEnabled: "prisma-updater-enabled",
    updaterAutoCheck: "prisma-updater-auto-check",
    updaterAutoDownload: "prisma-updater-auto-download",
    updaterChannel: "prisma-updater-channel",
    updaterManifestUrl: "prisma-updater-manifest-url",
    language: "prisma-language"
};

const DEFAULTS = {
    [SETTINGS_KEYS.backgroundType]: "image",
    [SETTINGS_KEYS.accentColor]: DEFAULT_THEME_PRESET.value,
    [SETTINGS_KEYS.customBackgroundColor]: "#121212",
    [SETTINGS_KEYS.customBackgroundImage]: "",
    [SETTINGS_KEYS.customGradient]: JSON.stringify({ from: "#080807", to: "#2b2b3a", angle: 135 }),
    [SETTINGS_KEYS.colorOverrides]: JSON.stringify(DEFAULT_THEME_PRESET.overrides),
    [SETTINGS_KEYS.savedThemes]: "[]",
    [SETTINGS_KEYS.modsPath]: "",
    [SETTINGS_KEYS.rememberTab]: "true",
    [SETTINGS_KEYS.startupTab]: "home",
    [SETTINGS_KEYS.activeRole]: "",
    [SETTINGS_KEYS.lastTab]: "home",
    [SETTINGS_KEYS.termsLanguage]: "es",
    [SETTINGS_KEYS.workshopFolders]: "[]",
    [SETTINGS_KEYS.activeWorkshopFolder]: "",
    [SETTINGS_KEYS.modAssets]: "{}",
    [SETTINGS_KEYS.uiFont]: "",
    [SETTINGS_KEYS.customFilters]: "[]",
    [SETTINGS_KEYS.activeFilterId]: "",
    [SETTINGS_KEYS.desktopModIconSize]: "64",
    [SETTINGS_KEYS.desktopFolderIconSize]: "64",
    [SETTINGS_KEYS.hoverImageEnabled]: "true",
    [SETTINGS_KEYS.hoverMusicEnabled]: "true",
    [SETTINGS_KEYS.backgroundParallax]: "false",
    [SETTINGS_KEYS.pcnBadgeNotifications]: "true",
    [SETTINGS_KEYS.pcnAutoResumeUploads]: "true",
    [SETTINGS_KEYS.notifications]: "{}",
    [SETTINGS_KEYS.dlcSeen]: "{}",
    [SETTINGS_KEYS.updaterEnabled]: "true",
    [SETTINGS_KEYS.updaterAutoCheck]: "true",
    [SETTINGS_KEYS.updaterAutoDownload]: "false",
    [SETTINGS_KEYS.updaterChannel]: "stable",
    [SETTINGS_KEYS.updaterManifestUrl]: "http://localhost:3000/api/updater/latest",
    [SETTINGS_KEYS.language]: "es"
};

export const TABS = ["home", "store", "library", "downloads", "messages", "configuration", "creator", "dashboard"];

export function readSetting(key)
{
    try {
        return localStorage.getItem(key) ?? DEFAULTS[key];
    } catch {
        return DEFAULTS[key];
    }
}

export function writeSetting(key, value)
{
    try {
        localStorage.setItem(key, value);
    } catch {
        return;
    }
}
