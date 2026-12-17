// Roles visibles en el launcher. El combobox pide al Worker un token firmado
// con el rol elegido; el Worker vuelve a verificar ese token en cada endpoint.
//
// CLEANUP: poner FEATURE_ROLE_COMBO_ENABLED en false restaura el gate anterior.
// Para borrar la feature, eliminar el combobox, selectStorageRole y
// /api/auth/select-role; el flag existe sólo para hacerlo en un paso reversible.
// Release: activo pero gateado — la pestaña Dev (y el selector) sólo la ve
// el Fundador, y el Worker exige token de Fundador para emitir el cambio.
export const FEATURE_ROLE_COMBO_ENABLED = true;

export const LAUNCHER_ROLES = [
    { value: "member", label: "Miembro" },
    { value: "activated", label: "Miembro activado" },
    { value: "tester", label: "Tester" },
    { value: "developer", label: "Desarrollador" },
    { value: "administrator", label: "Administrador" },
    { value: "Founder", label: "Founder" }
];

export const DASHBOARD_ROLES = ["Founder", "developer"];

export function normalizedRole(role)
{
    const value = String(role || "").trim().toLowerCase();
    const match = LAUNCHER_ROLES.find((entry) => entry.value.toLowerCase() === value);
    return match ? match.value : "member";
}

export function roleLabel(role)
{
    const value = normalizedRole(role);
    return LAUNCHER_ROLES.find((entry) => entry.value === value)?.label || "Miembro";
}

export function canOpenDashboard(role)
{
    return DASHBOARD_ROLES.includes(normalizedRole(role));
}

// Privilegios reales: se leen del rol autenticado de la sesión, nunca del rol
// visible/editable (settings.activeRole). Un fundador puede mostrarse como
// miembro y aun así conservar el tab Dev.
export function hasFounderPrivileges(session)
{
    return normalizedRole(session?.role) === "Founder";
}

// Identidad global de fundador de Prisma (small_notes §3.5): a diferencia
// de hasFounderPrivileges (rol dentro de un reino), el fundador global lo
// es en todos los servidores. Los sujetos confiados están hardcodeados en
// el núcleo del launcher: ninguna base de datos de reino puede crearlos,
// quitarlos ni reemplazarlos, y el rol que ese reino guarde no manda.
// Ojo: en producción este chequeo local sólo dibuja la UI; la autoridad
// real la prueba el token firmado del IdP oficial contra cada backend
// (la lista hardcodeada dice QUÉ sujeto es el confiado; el token prueba
// que quien se presenta realmente lo es). En el mock la sesión local es
// la única identidad disponible, así que manda la lista del núcleo.
export const GLOBAL_FOUNDER_SUBJECTS = Object.freeze(["dev"]);
export const GLOBAL_FOUNDER_SUBJECT = GLOBAL_FOUNDER_SUBJECTS[0];

export function isGlobalFounder(session)
{
    return GLOBAL_FOUNDER_SUBJECTS.includes(String(session?.username || ""));
}

// Administradores: por debajo del Fundador (no ven los paneles propios del
// rol Fundador, como el tab Dev). El Fundador también queda habilitado.
export function hasAdminPrivileges(session)
{
    const role = normalizedRole(session?.role);
    return role === "administrator" || role === "Founder";
}

// Rol visible dinámico para la cuenta: Fundador y Administrador conservan su
// rol; el resto cuenta como Desarrollador sólo con un proyecto publicado,
// como Tester si está testeando algún mod, y si no como miembro (activado o
// no según la sesión). El rol guardado en la cuenta no manda en estos dos
// niveles: manda la actividad real en la PCN.
export function resolveDynamicRole(session, { hasPublishedProject = false, isTesting = false } = {})
{
    const role = normalizedRole(session?.role);
    if (role === "Founder") {
        return "Founder";
    }
    if (role === "administrator") {
        return "administrator";
    }
    if (hasPublishedProject) {
        return "developer";
    }
    if (isTesting || role === "tester") {
        return "tester";
    }
    return session?.activated ? "activated" : "member";
}

export function resolveEffectiveRole(selectedRole, authenticatedRole)
{
    const chosen = FEATURE_ROLE_COMBO_ENABLED
        ? authenticatedRole || selectedRole
        : authenticatedRole;
    return normalizedRole(chosen || "member");
}
