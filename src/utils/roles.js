// Roles visibles en el launcher. El combobox pide al Worker un token firmado
// con el rol elegido; el Worker vuelve a verificar ese token en cada endpoint.
//
// CLEANUP: poner FEATURE_ROLE_COMBO_ENABLED en false restaura el gate anterior.
// Para borrar la feature, eliminar el combobox, selectStorageRole y
// /api/auth/select-role; el flag existe sólo para hacerlo en un paso reversible.
export const FEATURE_ROLE_COMBO_ENABLED = true;

export const LAUNCHER_ROLES = [
    { value: "member", label: "Miembro" },
    { value: "activated", label: "Miembro activado" },
    { value: "tester", label: "Tester" },
    { value: "developer", label: "Desarrollador" },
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

export function resolveEffectiveRole(selectedRole, authenticatedRole)
{
    const chosen = FEATURE_ROLE_COMBO_ENABLED
        ? authenticatedRole || selectedRole
        : authenticatedRole;
    return normalizedRole(chosen || "member");
}
