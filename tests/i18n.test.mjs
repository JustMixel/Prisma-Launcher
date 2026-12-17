import { readFileSync } from "node:fs";
import { DICTIONARIES, LANGUAGES, normalizeLanguage, translate } from "../src/utils/i18n.js";
import { FEATURE_ROLE_COMBO_ENABLED } from "../src/utils/roles.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const app = source("../src/App.jsx");
const configuration = source("../src/components/Configuration.jsx");
const creator = source("../src/components/Creator.jsx");
const languageSettings = source("../src/components/LanguageSettings.jsx");
const workerAuth = source("../worker/src/auth.js");
const workerConfig = source("../worker/config.js");
const baseKeys = Object.keys(DICTIONARIES["es"]).sort();

record("los idiomas registrados tienen diccionario completo y con paridad de claves",
    LANGUAGES.map((entry) => entry.value).join(",") === "es,en,pt,fr,de,it,ru,ja,ko,zh-Hans,zh-Hant,pl,tr,nl,ar"
    && LANGUAGES.every((entry) => {
        const keys = Object.keys(DICTIONARIES[entry.value] || {}).sort();
        return keys.join("\n") === baseKeys.join("\n");
    }));

record("hay un único español, neutral, rotulado simplemente «Español»",
    LANGUAGES.filter((entry) => entry.value.startsWith("es")).length === 1
    && LANGUAGES[0].value === "es"
    && LANGUAGES[0].label === "Español"
    && translate("es", "lang.sample").includes("Puedes")
    && translate("es", "config.workshop") === "Carpetas Workshop"
    && translate("es", "pcn.testing") === "Mods que estás probando"
    && translate("en", "nav.home") === "Desktop"
    && translate("en", "nav.configuration") === "Settings");

record("todos los tabs del sidebar se traducen al idioma activo, sin mezcla",
    translate("es", "nav.store") === "Tienda"
    && translate("es", "nav.library") === "Biblioteca"
    && translate("es", "nav.creator") === "Prisma Creator Network"
    && translate("de", "nav.creator") === "Prisma Creator Network"
    && translate("es", "nav.downloads") === "Descargas"
    && translate("en", "nav.store") === "Store"
    && translate("en", "nav.library") === "Library"
    && translate("pt", "nav.store") === "Loja"
    && translate("pt", "nav.dashboard") === "Painel"
    && translate("fr", "nav.store") === "Boutique"
    && translate("fr", "nav.library") === "Bibliothèque"
    && translate("de", "nav.store") === "Shop"
    && translate("de", "nav.library") === "Bibliothek"
    && translate("it", "nav.store") === "Negozio"
    && translate("ru", "nav.store") === "Магазин"
    && translate("ja", "nav.store") === "ストア"
    && translate("zh-Hans", "nav.store") === "商店"
    && translate("pl", "nav.store") === "Sklep"
    && translate("tr", "nav.store") === "Mağaza"
    && translate("nl", "nav.store") === "Winkel"
    && translate("ar", "nav.store") === "المتجر"
    && LANGUAGES.every((entry) => ["nav.home", "nav.store", "nav.library", "nav.downloads", "nav.dashboard", "nav.configuration", "nav.creator"]
        .every((key) => typeof translate(entry.value, key) === "string" && translate(entry.value, key) !== key)));

record("los idiomas ampliados usan nombre nativo y traducen sin caer al español",
    LANGUAGES.find((entry) => entry.value === "pt")?.label === "Português"
    && LANGUAGES.find((entry) => entry.value === "ja")?.label === "日本語"
    && LANGUAGES.find((entry) => entry.value === "zh-Hans")?.label === "简体中文"
    && LANGUAGES.find((entry) => entry.value === "zh-Hant")?.label === "繁體中文"
    && LANGUAGES.find((entry) => entry.value === "ar")?.label === "العربية"
    && translate("pt", "nav.configuration") === "Configuração"
    && translate("fr", "nav.downloads") === "Téléchargements"
    && translate("de", "config.idiomas") === "Sprachen"
    && translate("it", "pcn.welcome", { name: "dev" }) === "Benvenuto, dev!"
    && translate("ru", "config.title") === "Настройки"
    && translate("ja", "nav.configuration") === "設定"
    && translate("ko", "config.idiomas") === "언어"
    && translate("zh-Hans", "nav.downloads") === "下载"
    && translate("zh-Hant", "nav.downloads") === "下載"
    && translate("pl", "nav.home") === "Pulpit"
    && translate("tr", "nav.home") === "Masaüstü"
    && translate("nl", "config.apariencia") === "Uiterlijk"
    && translate("ar", "nav.home") === "سطح المكتب"
    && translate("ar", "config.idiomas") === "اللغات");

record("translate interpola parámetros y las preferencias viejas migran al español único",
    translate("en", "pcn.welcome", { name: "dev" }) === "Welcome, dev!"
    && translate("es", "pcn.welcome", { name: "dev" }) === "Bienvenido, dev"
    && normalizeLanguage("xx") === "es"
    && normalizeLanguage("") === "es"
    && normalizeLanguage("es-es") === "es"
    && normalizeLanguage("es-latam") === "es"
    && normalizeLanguage("es-neutral") === "es"
    && translate("es-latam", "nav.store") === "Tienda");

record("arranque, primer uso, duración y descarga también salen del diccionario",
    translate("es", "boot.loading") === "Iniciando Prisma Launcher…"
    && translate("en", "boot.retry") === "Retry"
    && translate("de", "duration.7d") === "7 Tage"
    && translate("fr", "download.defaultOption") === "Dossier Workshop par défaut"
    && translate("es", "download.title", { modsfx: " Syndicate" }) === "¿Dónde descargar Syndicate?"
    && translate("ar", "common.cancel") === "إلغاء"
    && app.includes('t("boot.loading")')
    && app.includes('t("boot.errorTitle")')
    && source("../src/components/FirstRunSetup.jsx").includes('t("firstrun.placeholder")')
    && source("../src/components/DurationPicker.jsx").includes("duration.${preset.key}")
    && source("../src/components/DownloadLocationDialog.jsx").includes('t("download.hint")')
    && source("../src/utils/terms.js").includes("EXTRA_TERMS_UI"));

record("la navegación, la configuración y el PCN consumen el diccionario",
    app.includes('t("nav.home")')
    && app.includes('t("nav.creator")')
    && app.includes('t("common.loading")')
    && configuration.includes('{ key: "idiomas", label: t("config.idiomas") }')
    && configuration.includes("{t(\"config.subtitle\")}")
    && configuration.includes("{t(`nav.${tab}`)}")
    && creator.includes('t("pcn.welcome", { name: session.displayName })')
    && creator.includes('t("common.searchSection")')
    && creator.includes('sectionToggle("ownMods", t("pcn.ownMods"))'));

record("la tab Idiomas persiste la preferencia y avisa en vivo",
    languageSettings.includes("writeSetting(SETTINGS_KEYS.language, value)")
    && languageSettings.includes("LANGUAGE_CHANGED_EVENT")
    && languageSettings.includes('translate(entry.value, "lang.sample")')
    && source("../src/utils/settings.js").includes('language: "prisma-language"')
    && source("../src/utils/settings.js").includes('[SETTINGS_KEYS.language]: "es"'));

record("el selector de rol está activo pero gateado a Fundador en UI y Worker",
    FEATURE_ROLE_COMBO_ENABLED === true
    && workerConfig.includes("FEATURE_ROLE_COMBO_ENABLED = true")
    && configuration.includes("FEATURE_ROLE_COMBO_ENABLED ? (")
    && configuration.includes('configTab === "dev" && founder')
    && workerAuth.includes('normalizeRole(founderPayload.role) !== "Founder"')
    && (() => {
        const client = source("../src/utils/fileserver/tigrisClient.js");
        const slice = client.slice(client.indexOf("export async function selectStorageRole"), client.indexOf("export async function storageSession"));
        return slice.includes('"/api/auth/select-role"') && !slice.includes("auth: false");
    })());

record("la foto de perfil por defecto es la silueta clásica, no la de prueba",
    app.includes('import defaultAvatar from "./assets/default-avatar.svg"')
    && app.includes("profilePicture || defaultAvatar")
    && !app.includes("pfp-test"));

record("el panel del Worker de aprovisionamiento consume el diccionario (§242)",
    translate("es", "storage.runNow") === "Ejecutar ahora"
    && translate("en", "storage.runNow") === "Run now"
    && translate("de", "storage.reviveAgent") === "Agent wiederbeleben"
    && translate("ja", "storage.historyCreated") === "アカウントを作成しました"
    && translate("ar", "storage.clearHistory") === "مسح السجل"
    && translate("pt", "storage.pageOf", { current: 2, total: 5 }) === "Página 2 de 5"
    && source("../src/components/PrismaStorageManager.jsx").includes('t("storage.runNow")')
    && source("../src/components/PrismaStorageManager.jsx").includes("t(entry.labelKey)")
    && source("../src/utils/fileserver/storageEntries.js").includes('"storage.historyCreated"'));

record("el formulario y la lista de DLCs consumen el diccionario (§243)",
    translate("es", "dlcPublish.newDlc") === "+ Nuevo DLC"
    && translate("en", "dlcPublish.createDlc") === "Create DLC"
    && translate("fr", "dlcPublish.scheduledIn", { time: "2 j" }) === "sort dans 2 j"
    && translate("ja", "dlcPublish.placementBoth") === "両方のビューに表示"
    && translate("ar", "dlcPublish.archiveHint", { exts: ".zip" }) === "يقبل المشغّل فقط الملفات المضغوطة (.zip). هذه هي الحزمة التي ينزّلها المستخدمون الآخرون."
    && source("../src/components/UpdateMod/DlcPublishing.jsx").includes('t("dlcPublish.lead")')
    && source("../src/components/UpdateMod/DlcPublishing.jsx").includes("useLanguage"));

record("el formulario de Actualizar Mod consume el diccionario (§244)",
    translate("es", "updateMod.title") === "Actualizar Mod"
    && translate("en", "updateMod.createVersion") === "Create version"
    && translate("de", "updateMod.mediaPublished") === "Medien veröffentlicht. Die Mod-Version hat sich nicht geändert."
    && translate("ja", "updateMod.releaseToday") === "今日リリース"
    && translate("ko", "updateMod.duplicateVersion") === "같은 이름 또는 번호의 버전이 이미 있습니다."
    && translate("ru", "updateMod.hoverFormatError") === "Hover music должен быть файлом .ogg."
    && translate("es", "updateMod.subtitle", { name: "Syndicate" }) === "Prepara una nueva versión de Syndicate."
    && source("../src/components/UpdateMod/UpdateMod.jsx").includes('t("updateMod.title")')
    && source("../src/components/UpdateMod/UpdateMod.jsx").includes("hoverMusicMessage"));

record("la vista de Testing consume el diccionario (§245)",
    translate("es", "testing.tabCodes") === "Códigos"
    && translate("en", "testing.addTask") === "+ Add task"
    && translate("fr", "testing.deleteSectionText", { name: "X", count: 2 }).includes("2 tâche")
    && translate("ja", "testing.statusExhausted") === "使い切り"
    && translate("zh-Hans", "testing.renameSectionTitle") === "重命名分区"
    && translate("ar", "testing.deleting") === "جارٍ الحذف…"
    && source("../src/components/UpdateMod/Testing.jsx").includes("const { t } = useLanguage();")
    && source("../src/components/UpdateMod/Testing.jsx").includes("t(CODE_STATUS_KEYS[status])"));

record("la vista de Reportes de Testing consume el diccionario (§246)",
    translate("es", "reports.createReport") === "Crear reporte"
    && translate("en", "reports.irreversible") === "This action cannot be undone."
    && translate("de", "reports.countMany", { count: 3 }) === "{count} Berichte".replace("{count}", "3")
    && translate("pt", "reports.moveTo") === "Mover para…"
    && translate("ja", "reports.todoKanbanSection") === "Kanban セクション"
    && translate("ar", "reports.uploadImage") === "ارفع صورة"
    && source("../src/components/UpdateMod/TestingReports.jsx").includes('t("reports.createReport")')
    && source("../src/components/UpdateMod/TestingReports.jsx").includes("reportCountKey("));

record("los paneles de Fuentes y Escritorio consumen el diccionario (§249)",
    translate("es", "fonts.interfaceFont") === "Fuente de la interfaz"
    && translate("en", "fonts.inUse") === "In use"
    && translate("ja", "desktopSettings.iconSize") === "アイコンのサイズ"
    && translate("ar", "desktopSettings.hoverMusic") === "موسيقى hover"
    && source("../src/components/FontSettings.jsx").includes("const { t } = useLanguage();")
    && source("../src/components/DesktopSettings.jsx").includes('t("desktopSettings.hoverImage")'));

record("el panel de Carpetas Workshop consume el diccionario (§250)",
    translate("es", "workshop.heading") === "Carpetas Workshop de Prisma"
    && translate("en", "workshop.defaultBadge") === "Default"
    && translate("de", "workshop.lost") === "Ordner verloren"
    && translate("ja", "workshop.add") === "Workshop フォルダを追加"
    && translate("ar", "workshop.deleteAll") === "احذف الكل"
    && source("../src/components/WorkshopFolders.jsx").includes("const { t } = useLanguage();")
    && source("../src/components/WorkshopFolders.jsx").includes('t("workshop.lostHint")'));

record("el panel de Filtros visuales consume el diccionario (§251)",
    translate("es", "filters.blur") === "Desenfoque"
    && translate("en", "filters.hueRotate") === "Hue rotation"
    && translate("de", "filters.grayscale") === "Graustufen"
    && translate("ja", "filters.applyFilter") === "フィルターを適用"
    && translate("ko", "filters.affects") === "적용 대상"
    && translate("ar", "filters.presets") === "إعدادات مسبقة"
    && source("../src/components/VisualFilters.jsx").includes("const { t } = useLanguage();")
    && source("../src/components/VisualFilters.jsx").includes("t(target.labelKey)")
    && source("../src/utils/visualFilters.js").includes('labelKey: "filters.targetSidebar"'));

record("el panel de Notificaciones consume el diccionario (§251)",
    translate("es", "notifications.enable") === "Activar notificaciones"
    && translate("en", "notifications.positionTopLeft") === "Top left"
    && translate("fr", "notifications.categoryWorkshop") === "Dossiers Workshop"
    && translate("ja", "notifications.eventDownloadCompleted") === "ダウンロード完了時"
    && translate("pl", "notifications.stickyCompletedHint") === "Zakończone pobierania nie zamykają się same."
    && translate("ar", "notifications.previewHint") === "هكذا تظهر الإشعارات بإعداداتك الحالية."
    && source("../src/components/NotificationSettings.jsx").includes("const { t } = useLanguage();")
    && source("../src/components/NotificationSettings.jsx").includes("t(NOTIFICATION_POSITION_KEYS[position])")
    && source("../src/utils/notifications.js").includes('labelKey: "notifications.categoryDownloads"')
    && source("../src/utils/notifications.js").includes('labelKey: "notifications.eventDownloadStarted"'));

record("el panel de Actualizaciones consume el diccionario (§251)",
    translate("es", "updater.checkNow") === "Buscar actualizaciones ahora"
    && translate("en", "updater.downloadVersion", { version: "1.2.3" }) === "Download 1.2.3"
    && translate("de", "updater.channel") === "Kanal"
    && translate("ja", "updater.channel") === "チャンネル"
    && translate("ru", "updater.applyConfirm", { version: "1.2.3" }) === "Применить 1.2.3 и перезапустить сейчас?"
    && translate("ar", "updater.discard") === "تجاهل التنزيل"
    && source("../src/components/UpdaterSettings.jsx").includes("const { t } = useLanguage();")
    && source("../src/components/UpdaterSettings.jsx").includes('t("updater.checkNow")'));

record("el panel de Creator consume el diccionario (§252)",
    translate("es", "creator.newProject") === "+ Nuevo proyecto"
    && translate("en", "creator.saveChanges") === "Save changes"
    && translate("de", "creator.visibilityConfirm", { name: "X", action: "veröffentlichen" }) === "Möchtest du „X“ wirklich veröffentlichen?"
    && translate("ja", "creator.noResults", { query: "abc" }) === "このセクションに「abc」の結果はありません。"
    && translate("pt", "creator.packageFilterMods", { exts: "*.zip, *.rar" }) === "Pacotes de mod (*.zip, *.rar)"
    && translate("ar", "creator.accept") === "قبول"
    && source("../src/components/Creator.jsx").includes('t("creator.newProject")')
    && source("../src/components/Creator.jsx").includes("labelKey")
    && source("../src/components/Creator.jsx").includes("const { t } = useLanguage();"));

if (failed) {
    process.exit(1);
}

console.log("i18n ok");
