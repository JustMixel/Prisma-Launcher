import { readFileSync } from "node:fs";
import {
    addInviteSelection,
    buildCreateGroupPayload,
    eligibleGroupInvitees,
    searchGroupInvitees,
    toggleInviteSelection
} from "../src/utils/groups.js";
import {
    GROUP_BANNER_RATIO_ERROR,
    GROUP_LOGO_EXTENSIONS,
    GROUP_LOGO_FORMAT_ERROR,
    GROUP_LOGO_SQUARE_ERROR,
    isGroupImagePath,
    validateGroupImage
} from "../src/utils/groupAssets.js";
import { jsonOptions, mapApiError } from "../src/utils/creatorApi.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "✅" : "❌"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const users = [
    { id: 1, username: "dev", displayName: "Prisma Dev", activated: true, publicId: "pub-dev" },
    { id: 2, username: "tester", displayName: "Tester Uno", activated: true, publicId: "pub-tester" },
    { id: 3, username: "user", displayName: "Miembro Común", activated: false, publicId: "pub-user" },
    { id: 4, username: "tester2", displayName: "Tester Dos", activated: true, publicId: "pub-tester2" },
    { id: 5, username: "ghost", displayName: "Suspendido", activated: true, status: "suspended" },
    { id: 6, username: "gone", displayName: "Eliminado", activated: true, deleted: true },
    { id: 7, username: "luna", displayName: "Luna Vega", status: "active", publicId: "pub-luna", alias: "lu" },
    { id: 8, username: "ausente", displayName: "Ausente", activated: true, status: "INACTIVE" }
];

const invitees = eligibleGroupInvitees(users, users[0]);

record("eligibles muestran todos los miembros activos y excluyen al creador",
    invitees.map((user) => user.id).join(",") === "2,4,7",
    invitees.map((user) => user.id).join(","));

record("búsqueda por nombre, username, alias e identificador público",
    searchGroupInvitees(invitees, "TESTER DOS").length === 1
    && searchGroupInvitees(invitees, "tester2").length === 1
    && searchGroupInvitees(invitees, "pub-tester2").length === 1
    && searchGroupInvitees(invitees, "4").length === 1);

record("búsqueda por alias con @ sobre miembros activos",
    searchGroupInvitees(invitees, "@TESTER DOS").length === 1
    && searchGroupInvitees(invitees, "@tester2").length === 1
    && searchGroupInvitees(invitees, "@pub-luna").length === 1
    && searchGroupInvitees(invitees, "@lu").length === 1
    && searchGroupInvitees(invitees, "@").length === invitees.length);

record("selección múltiple sin duplicados y deselección",
    toggleInviteSelection([], 2).join(",") === "2"
    && toggleInviteSelection([2], 4).join(",") === "2,4"
    && toggleInviteSelection([2, 4], 2).join(",") === "4"
    && toggleInviteSelection([2], "abc").join(",") === "2");

record("alta en la lista de invitación nunca duplica un miembro",
    addInviteSelection([2], 2).join(",") === "2"
    && addInviteSelection([2], 4).join(",") === "2,4"
    && addInviteSelection([2, 4], "2").join(",") === "2,4"
    && addInviteSelection([2], "abc").join(",") === "2");

const payload = buildCreateGroupPayload({
    creator: "dev",
    name: "  Estudio Nuevo  ",
    description: "  Grupo de prueba  ",
    logo: "data:image/png;base64,AAAA",
    banner: null,
    selectedUserIds: [2, 4, 2, "x", 0]
});

record("payload normaliza ids, deduplica y recorta texto",
    payload.name === "Estudio Nuevo"
    && payload.description === "Grupo de prueba"
    && payload.invitedUserIds.join(",") === "2,4"
    && payload.logo === "data:image/png;base64,AAAA"
    && payload.banner === null,
    JSON.stringify(payload));

record("formatos de imagen reconocidos",
    isGroupImagePath("Logo.PNG")
    && isGroupImagePath("banner.webp")
    && !isGroupImagePath("notes.txt"));

class FakeImage {
    set src(value) {
        this._src = value;
        queueMicrotask(() => {
            this.naturalWidth = FakeImage.width;
            this.naturalHeight = FakeImage.height;
            this.onload?.();
        });
    }

    get src() {
        return this._src;
    }
}

globalThis.Image = FakeImage;

const pngDataUrl = "data:image/png;base64,AAAA";

FakeImage.width = 512;
FakeImage.height = 512;
record("logo PNG cuadrado de 512 px pasa la validación",
    await validateGroupImage("logo.png", pngDataUrl, "logo") === "");

FakeImage.width = 600;
FakeImage.height = 400;
record("logo no cuadrado se rechaza",
    await validateGroupImage("logo.png", pngDataUrl, "logo") === GROUP_LOGO_SQUARE_ERROR);

FakeImage.width = 512;
FakeImage.height = 512;
record("logo JPG se rechaza",
    await validateGroupImage("logo.jpg", "data:image/jpeg;base64,AAAA", "logo") === GROUP_LOGO_FORMAT_ERROR);

const gifDataUrl = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
FakeImage.width = 600;
FakeImage.height = 600;
record("logo de grupo acepta GIF animado",
    GROUP_LOGO_EXTENSIONS.join(",") === "png,gif"
    && await validateGroupImage("logo.gif", gifDataUrl, "logo") === "");

FakeImage.width = 1280;
FakeImage.height = 720;
record("banner de grupo acepta GIF animado",
    await validateGroupImage("banner.gif", gifDataUrl, "banner") === "");

FakeImage.width = 720;
FakeImage.height = 720;
record("banner cuadrado se rechaza",
    await validateGroupImage("banner.png", pngDataUrl, "banner") === GROUP_BANNER_RATIO_ERROR);

FakeImage.width = 1280;
FakeImage.height = 720;
record("banner 16:9 pasa la validación",
    await validateGroupImage("banner.png", pngDataUrl, "banner") === "");

record("errores de API conocidos se traducen",
    mapApiError(new Error("already_invited")) === "Ya hay una invitación pendiente para ese usuario."
    && mapApiError(new Error("fetch failed")) === "No se pudo conectar con el servidor.");

record("jsonOptions serializa el cuerpo",
    jsonOptions("POST", { userId: 2 }).method === "POST"
    && jsonOptions("POST", { userId: 2 }).body === '{"userId":2}');

const createGroup = source("../src/components/CreateGroup.jsx");
const createGroupCss = source("../src/components/CreateGroup.module.css");
const creator = source("../src/components/Creator.jsx");
const backend = source("../server/mock/creatorRoutes.snapshot.js");
const serverIndex = source("../server/index.js");
const packageJson = JSON.parse(source("../package.json"));

const pageHead = createGroup.match(/<header className=\{styles\.pageHead\}>[\s\S]*?<\/header>/)?.[0] ?? "";
record("encabezado sin título duplicado junto a Volver",
    pageHead.includes('t("common.back")')
    && !pageHead.includes("Crear Grupo")
    && createGroup.includes('{busy ? t("group.creating") : t("group.createGroup")}'));

record("cabeceras y textos del spec presentes", [
    '{t("group.newGroup")}',
    't("group.intro")',
    '{t("group.previewTitle")}',
    't("group.logoLabel")',
    't("group.bannerLabel")',
    't("group.logoHint")',
    't("group.bannerHint")',
    't("group.namePlaceholder")',
    't("group.descPlaceholder")',
    '{t("group.inviteMembersTitle")}',
    't("group.inviteSearchPlaceholder")',
    't("group.noMembersSelected")'
].every((text) => createGroup.includes(text)));

record("buscador de miembros activos con nombre y @alias",
    createGroup.includes('placeholder={t("group.inviteSearchPlaceholder")}')
    && createGroup.includes('t("group.inviteSearchHint", { count: invitees.length })')
    && createGroup.includes("@{user.username}"));

record("el buscador no muestra miembros hasta que se escribe un término",
    createGroup.includes("if (!query.trim()) {\n            return [];\n        }")
    && createGroup.includes('t("group.typeToSearch")'));

record("miembro agregado sale del buscador y aparece en la lista",
    createGroup.includes(".filter((user) => !selectedIds.includes(Number(user.id)))")
    && createGroup.includes("addInviteSelection(previous, id)")
    && createGroup.includes("toggleInviteSelection(previous, Number(user.id))")
    && createGroup.includes('aria-label={t("group.inviteListAria")}'));

record("cards de búsqueda y lista muestran solo avatar, nombre y alias",
    !createGroup.includes("styles.userCheckbox")
    && !createGroup.includes('type="checkbox"')
    && !createGroupCss.includes(".userCheckbox")
    && !/\.inviteEntry \.removeButton/.test(createGroupCss)
    && createGroup.includes("onClick={() => setSelectedIds((previous) => addInviteSelection(previous, id))}")
    && createGroup.includes('className={styles.inviteEntry}')
    && createGroup.includes("onClick={() => setSelectedIds((previous) => toggleInviteSelection(previous, Number(user.id)))}")
    && !createGroup.includes(">Quitar<"));

record("lista de invitación oculta sin perder la selección",
    createGroup.includes('className={styles.inviteList}')
    && createGroup.includes("{selectedInvitees.length > 0 && (")
    && cssBlock(".inviteList").includes("display: none;")
    && createGroup.includes("selectedUserIds: selectedIds")
    && createGroup.includes("{selectedInvitees.length} miembro(s) seleccionado(s)"));

record("vista previa reactiva y contadores cableados",
    createGroup.includes("{name.trim() || t(\"group.nameFallback\")}")
    && createGroup.includes("{description.trim() || t(\"group.descFallback\")}")
    && createGroup.includes("{name.length}/{GROUP_NAME_MAX}")
    && createGroup.includes("{description.length}/{GROUP_DESCRIPTION_MAX}"));

record("carga por archivo y drag & drop con reemplazo y borrado",
    createGroup.includes("read_file_as_data_url")
    && createGroup.includes("readImageFile(file)")
    && createGroup.includes("onDrop={(event) => handleDrop(kind, event)}")
    && createGroup.includes('t("group.replace")')
    && createGroup.includes('t("common.delete")'));

record("CSS reproduce las proporciones, colores y responsive", [
    "grid-template-columns: minmax(240px, 28%) minmax(0, 1fr);",
    "background-color: var(--c-gris-1, #080808);",
    "background-color: var(--c-recuadro-2, #101010);",
    "background-color: var(--c-recuadro-3, #151515);",
    "border: 1px solid var(--c-caja-texto-2, #3a3a3a);",
    "@media (max-width: 1100px)",
    "@media (max-width: 720px)"
].every((text) => createGroupCss.includes(text)));

function cssBlock(selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return createGroupCss.match(new RegExp(`^${escaped} \\{([^}]*)\\}`, "m"))?.[1] || "";
}

const creatorCss = source("../src/components/Creator.module.css");
const decorativeBorder = /\bborder(?:-(?:top|bottom|left|right|color|radius))?\s*:/;
const borderlessPanels = [
    ".previewCard",
    ".previewHead",
    ".previewLogo",
    ".dropzone",
    ".dropzoneFilled",
    ".dropzoneActive",
    ".logoThumbnail",
    ".bannerThumbnail",
    ".retryPanel",
    ".error",
    ".notice"
];

record("cards y paneles sin bordes decorativos",
    borderlessPanels.every((selector) => !decorativeBorder.test(cssBlock(selector)))
    && !/\.error,\s*\.notice \{[^}]*\bborder/.test(createGroupCss)
    && !createGroupCss.includes("--c-recuadro-1")
    && createGroupCss.includes(".dropzoneFilled {\n    background-color: rgba(168, 208, 138, 0.04);")
    && createGroupCss.includes(".dropzoneActive {\n    background-color: rgba(168, 208, 138, 0.1);"));

const userCardBlock = cssBlock(".userCard");
const userCardHoverBlock = cssBlock(".userCard:hover");
const inviteEntryBlock = cssBlock(".inviteEntry");
const inviteEntryHoverBlock = cssBlock(".inviteEntry:hover");

record("tarjetas de búsqueda y lista con el borde del diseño",
    userCardBlock.includes("border: 1px solid rgba(255, 255, 255, 0.12);")
    && creatorCss.includes("border: 1px solid rgba(255, 255, 255, 0.12);")
    && !userCardBlock.includes("border-radius")
    && userCardHoverBlock.includes("border-color: rgba(255, 255, 255, 0.32);")
    && inviteEntryBlock.includes("border: 1px solid rgba(255, 255, 255, 0.12);")
    && !inviteEntryBlock.includes("border-radius")
    && inviteEntryHoverBlock.includes("border-color: rgba(255, 255, 255, 0.32);")
    && userCardBlock.includes("transition: border-color 0.15s ease, background-color 0.15s ease;")
    && inviteEntryBlock.includes("transition: border-color 0.15s ease, background-color 0.15s ease;"));
const sharedButtonTokens = [
    "color: var(--c-boton-7, #ff5a5a);",
    "background-color: transparent;",
    "border: 1px solid var(--c-boton-7, #ff5a5a);",
    "color: var(--c-boton-8, #a8d08a);",
    "background-color: var(--c-boton-1, #000000);",
    "border: 1px solid var(--c-boton-2, #777777);",
    "background-color: var(--c-boton-4, #1e1e1e);"
];

record("botones con los mismos tokens que Creator",
    sharedButtonTokens.every((text) => createGroupCss.includes(text) && creatorCss.includes(text))
    && createGroupCss.includes("font-family: Bahnschrift, \"Segoe UI\", sans-serif;")
    && !createGroupCss.includes("--group-accent")
    && !createGroupCss.includes("#7c3aed")
    && !createGroupCss.includes("#8b5cf6"));

record("botones sin borde redondeado, igual que en Creator",
    !/\.cancelButton,\s*\.createButton \{[^}]*border-radius/.test(createGroupCss)
    && !/\.fileButton,\s*\.removeButton \{[^}]*border-radius/.test(createGroupCss)
    && !/\.backButton \{[^}]*border-radius/.test(createGroupCss));

const retryBlocks = [...createGroupCss.matchAll(/^\.retryButton \{([^}]*)\}/gm)].map((match) => match[1]);
const retryBlock = retryBlocks.find((block) => block.includes("background-color: var(--c-boton-5")) || "";
const fileButtonBlock = createGroupCss.match(/\.fileButton,\s*\.removeButton \{([^}]*)\}/)?.[1] || "";

record("reintento y selección de archivo siguen los patrones de Creator",
    retryBlock.includes("color: var(--c-boton-3, #f0f0f0);")
    && retryBlock.includes("background-color: var(--c-boton-5, #2b2b3a);")
    && createGroupCss.includes(".retryButton:hover:not(:disabled) {\n    border-color: var(--c-boton-3, #f0f0f0);")
    && fileButtonBlock.includes("height: 40px;")
    && fileButtonBlock.includes("padding: 0 16px;")
    && fileButtonBlock.includes("font-size: 14px;"));

record("botón Grupos de desarrollo abre la vista nueva",
    creator.includes('title={t("creator.devGroups")}')
    && creator.includes('aria-label={t("creator.devGroups")}')
    && /onClick=\{\(\) => \{ setError\(""\); setView\("groups"\); \}\}/.test(creator)
    && /if \(view === "groups"\)[\s\S]*?<CreateGroup[\s\S]*?users=\{users\}[\s\S]*?session=\{session\}[\s\S]*?onCreated=\{reload\}/.test(creator));

record("vista Crear Grupo sin gestión de grupos ni uniones",
    !createGroup.includes("Mis grupos y uniones")
    && !createGroup.includes("handleJoin")
    && !createGroup.includes("handleInviteExisting")
    && !createGroup.includes("handleLeave")
    && !createGroup.includes("handleCopyCode")
    && !createGroup.includes("groupCode")
    && !createGroup.includes("inviteDrafts")
    && !createGroupCss.includes(".management")
    && !createGroupCss.includes(".joinRow"));

record("reintento de invitaciones sin duplicar las registradas",
    createGroup.includes("async function handleRetryInvitations")
    && createGroup.includes("/creator/groups/${createdGroupId}/invite")
    && createGroup.includes('code === "already_invited"')
    && createGroup.includes('code === "already_member"')
    && createGroup.includes("setFailedInvitations(remaining)"));

record("backend persiste identidad visual y metadatos del grupo", [
    "description: group.description || ''",
    "logo: group.logo || null",
    "banner: group.banner || null",
    "GROUP_NAME_MAX = 50",
    "GROUP_DESCRIPTION_MAX = 500"
].every((text) => backend.includes(text)));

record("backend valida logo PNG/GIF, banner y errores de invitación",
    ["invalid_logo", "invalid_banner", "invalid_invites", "not_activated", "creator_cannot_be_invited", "already_invited", "already_member"]
        .every((code) => backend.includes(`'${code}'`))
    && backend.includes("GROUP_LOGO_PATTERN")
    && backend.includes("(?:png|gif);base64")
    && backend.includes("GROUP_BANNER_PATTERN"));

record("la vista anuncia GIF animado para logo y banner",
    createGroup.includes('t("group.logoHint")')
    && createGroup.includes('t("group.bannerHint")'));

record("backend usa el mismo criterio de miembro activo que la barra",
    backend.includes("function isActiveNetworkUser(user)")
    && backend.includes("if (!isActiveNetworkUser(target))"));

record("creación agrupa resultados e invitaciones pendientes",
    backend.includes("normalizeInvitedIds(body.invitedUserIds)")
    && backend.includes("registerInvitation(group, user, userId)")
    && backend.includes("invitations: {")
    && backend.includes("created: created.map(mapRequest)")
    && backend.includes("failed")
    && backend.includes("members: [user.id]"));

record("valor de invitación individual reutiliza la misma validación",
    backend.includes("const outcome = registerInvitation(group, sender, userId);")
    && !backend.includes("group.members.push(target.id)"));

record("cuerpo JSON admite imágenes en data URL",
    serverIndex.includes('express.json({ limit: "32mb" })')
    && packageJson.scripts.test.includes("node tests/createGroup.test.mjs"));

const router = (await import("../server/mock/creatorRoutes.snapshot.js")).default;

async function callRoute(method, path, { body = {}, query = {}, params = {} } = {}) {
    const layer = router.stack.find((entry) =>
        entry.route?.path === path && entry.route.methods[method] === true
    );
    if (!layer) {
        throw new Error(`Ruta no encontrada: ${method} ${path}`);
    }

    return new Promise((resolve, reject) => {
        const res = {
            statusCode: 200,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                resolve({ status: this.statusCode, payload });
                return this;
            }
        };
        try {
            layer.route.stack[0].handle({ body, query, params }, res, reject);
        } catch (error) {
            reject(error);
        }
    });
}

const logo = "data:image/png;base64,iVBORw0KGgo=";
const createdResponse = await callRoute("post", "/creator/groups", {
    body: {
        creator: "dev",
        name: "Grupo Funcional",
        description: "Grupo creado por el contrato de pruebas.",
        logo,
        banner: logo,
        invitedUserIds: [2, 3, 1, 2, 999]
    }
});

record("POST /creator/groups devuelve el grupo con logo y descripción",
    createdResponse.status === 201
    && createdResponse.payload.group.name === "Grupo Funcional"
    && createdResponse.payload.group.description === "Grupo creado por el contrato de pruebas."
    && createdResponse.payload.group.logo === logo
    && createdResponse.payload.group.banner === logo);

record("sólo el invitado activo queda registrado; los fallos se informan",
    createdResponse.payload.invitations.created.length === 1
    && createdResponse.payload.invitations.created[0].userId === 2
    && createdResponse.payload.invitations.created[0].status === "pending"
    && createdResponse.payload.invitations.failed.map((entry) => entry.error).join(",") === "not_activated,creator_cannot_be_invited,user_not_found",
    JSON.stringify(createdResponse.payload.invitations.failed));

const groupId = createdResponse.payload.group.id;
const invitedGroups = await callRoute("get", "/creator/groups", { query: { creator: "tester" } });
const invitedRequests = await callRoute("get", "/creator/requests", { query: { creator: "tester" } });

record("el invitado no entra al grupo hasta aceptar",
    invitedGroups.status === 200
    && !invitedGroups.payload.some((group) => group.id === groupId)
    && invitedRequests.status === 200
    && invitedRequests.payload.some((request) => request.groupId === groupId && request.status === "pending"));

const duplicateInvite = await callRoute("post", "/creator/groups/:id/invite", {
    body: { creator: "dev", userId: 2 },
    params: { id: groupId }
});
const inactiveInvite = await callRoute("post", "/creator/groups/:id/invite", {
    body: { creator: "dev", userId: 3 },
    params: { id: groupId }
});
const selfInvite = await callRoute("post", "/creator/groups/:id/invite", {
    body: { creator: "dev", userId: 1 },
    params: { id: groupId }
});

record("/invite rechaza duplicados, inactivos y al propio creador",
    duplicateInvite.status === 400 && duplicateInvite.payload.error === "already_invited"
    && inactiveInvite.status === 400 && inactiveInvite.payload.error === "not_activated"
    && selfInvite.status === 400 && selfInvite.payload.error === "creator_cannot_be_invited");

const invalidLogo = await callRoute("post", "/creator/groups", {
    body: {
        creator: "dev",
        name: "Logo Inválido",
        description: "No debe pasar.",
        logo: "data:image/jpeg;base64,AAAA"
    }
});
const missingDescription = await callRoute("post", "/creator/groups", {
    body: { creator: "dev", name: "Sin descripción" }
});

record("validaciones de logo y descripción devuelven error de contrato",
    invalidLogo.status === 400 && invalidLogo.payload.error === "invalid_logo"
    && missingDescription.status === 400 && missingDescription.payload.error === "missing_fields");

const gifGroup = await callRoute("post", "/creator/groups", {
    body: {
        creator: "dev",
        name: "Grupo Animado",
        description: "Logo y banner con movimiento.",
        logo: gifDataUrl,
        banner: gifDataUrl
    }
});
record("POST /creator/groups acepta logo y banner GIF",
    gifGroup.status === 201
    && gifGroup.payload.group.logo === gifDataUrl
    && gifGroup.payload.group.banner === gifDataUrl);

const dedupResponse = await callRoute("post", "/creator/groups", {
    body: {
        creator: "dev",
        name: "Grupo Deduplicado",
        description: "Dos ids iguales cuentan una sola invitación.",
        logo,
        invitedUserIds: [2, 2]
    }
});

record("ids repetidos no generan invitaciones duplicadas",
    dedupResponse.status === 201
    && dedupResponse.payload.invitations.created.length === 1
    && dedupResponse.payload.invitations.failed.length === 0);

if (failed) {
    process.exitCode = 1;
}
