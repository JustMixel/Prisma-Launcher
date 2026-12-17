import es from "../content/terms/es.txt?raw";
import en from "../content/terms/en.txt?raw";
import { parseTermsDocument } from "./termsDocument.js";

// Al cambiar el documento se sube TERMS_VERSION y el launcher vuelve a pedir
// aceptación. El texto vive en src/content/terms/ para que el documento se
// edite sin tocar el componente.
export const TERMS_VERSION = "2026-12-14";
export const DEFAULT_TERMS_LANGUAGE = "es";

export const TERMS_LANGUAGES = {
    es: {
        code: "es",
        label: "Español",
        document: es,
        ui: {
            title: "Términos de Servicio",
            documentLabel: "Documento de términos de servicio",
            versionLabel: "Versión",
            accept: "Aceptar",
            reject: "Rechazar",
            busy: "Guardando...",
            hint: "Debes aceptar los términos para usar Prisma Launcher."
        }
    },
    en: {
        code: "en",
        label: "English",
        document: en,
        ui: {
            title: "Terms of Service",
            documentLabel: "Terms of service document",
            versionLabel: "Version",
            accept: "Accept",
            reject: "Decline",
            busy: "Saving...",
            hint: "You must accept the terms to use Prisma Launcher."
        }
    }
};

export const TERMS_LANGUAGE_CODES = Object.keys(TERMS_LANGUAGES);

// Textos de chrome de los Términos en los demás idiomas de la interfaz.
// El documento completo sigue existiendo sólo en es/en: para el resto se
// muestra el documento por defecto con la interfaz ya localizada.
const EXTRA_TERMS_UI = {
    pt: {
        title: "Termos de Serviço",
        documentLabel: "Documento de termos de serviço",
        versionLabel: "Versão",
        accept: "Aceitar",
        reject: "Recusar",
        busy: "Salvando...",
        hint: "Você precisa aceitar os termos para usar o Prisma Launcher."
    },
    fr: {
        title: "Conditions d'utilisation",
        documentLabel: "Document des conditions d'utilisation",
        versionLabel: "Version",
        accept: "Accepter",
        reject: "Refuser",
        busy: "Enregistrement...",
        hint: "Vous devez accepter les conditions pour utiliser Prisma Launcher."
    },
    de: {
        title: "Nutzungsbedingungen",
        documentLabel: "Dokument der Nutzungsbedingungen",
        versionLabel: "Version",
        accept: "Akzeptieren",
        reject: "Ablehnen",
        busy: "Wird gespeichert...",
        hint: "Sie müssen die Bedingungen akzeptieren, um Prisma Launcher zu verwenden."
    },
    it: {
        title: "Termini di servizio",
        documentLabel: "Documento dei termini di servizio",
        versionLabel: "Versione",
        accept: "Accetta",
        reject: "Rifiuta",
        busy: "Salvataggio...",
        hint: "Devi accettare i termini per usare Prisma Launcher."
    },
    ru: {
        title: "Условия обслуживания",
        documentLabel: "Документ условий обслуживания",
        versionLabel: "Версия",
        accept: "Принять",
        reject: "Отклонить",
        busy: "Сохранение...",
        hint: "Вы должны принять условия, чтобы пользоваться Prisma Launcher."
    },
    ja: {
        title: "利用規約",
        documentLabel: "利用規約ドキュメント",
        versionLabel: "バージョン",
        accept: "同意する",
        reject: "拒否する",
        busy: "保存中...",
        hint: "Prisma Launcherを使用するには規約に同意する必要があります。"
    },
    ko: {
        title: "서비스 약관",
        documentLabel: "서비스 약관 문서",
        versionLabel: "버전",
        accept: "동의",
        reject: "거부",
        busy: "저장 중...",
        hint: "Prisma Launcher를 사용하려면 약관에 동의해야 합니다."
    },
    "zh-Hans": {
        title: "服务条款",
        documentLabel: "服务条款文档",
        versionLabel: "版本",
        accept: "接受",
        reject: "拒绝",
        busy: "保存中...",
        hint: "您必须接受条款才能使用 Prisma Launcher。"
    },
    "zh-Hant": {
        title: "服務條款",
        documentLabel: "服務條款文件",
        versionLabel: "版本",
        accept: "接受",
        reject: "拒絕",
        busy: "儲存中...",
        hint: "您必須接受條款才能使用 Prisma Launcher。"
    },
    pl: {
        title: "Warunki korzystania z usługi",
        documentLabel: "Dokument warunków korzystania z usługi",
        versionLabel: "Wersja",
        accept: "Akceptuj",
        reject: "Odrzuć",
        busy: "Zapisywanie...",
        hint: "Musisz zaakceptować warunki, aby korzystać z Prisma Launcher."
    },
    tr: {
        title: "Hizmet Şartları",
        documentLabel: "Hizmet şartları belgesi",
        versionLabel: "Sürüm",
        accept: "Kabul et",
        reject: "Reddet",
        busy: "Kaydediliyor...",
        hint: "Prisma Launcher'ı kullanmak için şartları kabul etmelisiniz."
    },
    nl: {
        title: "Servicevoorwaarden",
        documentLabel: "Document met servicevoorwaarden",
        versionLabel: "Versie",
        accept: "Accepteren",
        reject: "Afwijzen",
        busy: "Opslaan...",
        hint: "Je moet de voorwaarden accepteren om Prisma Launcher te gebruiken."
    },
    ar: {
        title: "شروط الخدمة",
        documentLabel: "مستند شروط الخدمة",
        versionLabel: "الإصدار",
        accept: "قبول",
        reject: "رفض",
        busy: "جارٍ الحفظ...",
        hint: "يجب قبول الشروط لاستخدام Prisma Launcher."
    }
};

// Acepta "es", "es-AR", "ES" o vacío; cae al idioma por defecto sin romper.
export function resolveTermsLanguage(value)
{
    const code = String(value || "").trim().toLowerCase().split(/[-_]/)[0];
    return TERMS_LANGUAGES[code] ? code : DEFAULT_TERMS_LANGUAGE;
}

export function getTermsDocument(language)
{
    return TERMS_LANGUAGES[resolveTermsLanguage(language)].document;
}

export function getTermsUi(language)
{
    const code = String(language || "").trim().toLowerCase().split(/[-_]/)[0];
    return EXTRA_TERMS_UI[code] || TERMS_LANGUAGES[resolveTermsLanguage(language)].ui;
}

export function hasAcceptedCurrentTerms(storedVersion)
{
    return String(storedVersion || "").trim() === TERMS_VERSION;
}

export { parseTermsDocument };
