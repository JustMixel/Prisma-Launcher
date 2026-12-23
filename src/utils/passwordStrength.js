// Criterios del medidor de contraseña: sólo indicativo, mide la calidad
// mientras se escribe (el backend exige un mínimo propio).
export const PASSWORD_RULES = [
    { key: "Length", test: (value) => value.length >= 8 },
    { key: "Lower", test: (value) => /[a-z]/.test(value) },
    { key: "Upper", test: (value) => /[A-Z]/.test(value) },
    { key: "Digit", test: (value) => /\d/.test(value) },
    { key: "Symbol", test: (value) => /[^A-Za-z0-9]/.test(value) }
];

export function passwordStrength(value) {
    const checks = PASSWORD_RULES.map((rule) => ({ key: rule.key, ok: rule.test(value) }));
    const score = checks.filter((check) => check.ok).length;
    const level = score <= 2 ? "weak" : score === 3 ? "medium" : score === 4 ? "strong" : "excellent";
    const suffix = level.charAt(0).toUpperCase() + level.slice(1);
    return { checks, score, level, labelKey: `account.passwordStrength${suffix}` };
}
