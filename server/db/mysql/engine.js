// Motor real detrás del protocolo MySQL. TiDB habla el protocolo y soporta
// casi todo lo que usamos, pero no triggers ni procedimientos: las migraciones
// que dependen de triggers se omiten ahí y la protección de la cuenta
// fundadora queda en las verificaciones de la aplicación.
//
// Detección: PRISMA_DB_ENGINE=tidb|mysql fuerza el valor; sin ella se lee
// SELECT VERSION() (TiDB se identifica como "TiDB-vX.Y.Z-TiDB-...").

export function engineFromVersion(version) {
    return /tidb/i.test(String(version || "")) ? "tidb" : "mysql";
}

export function configuredEngine() {
    const value = String(process.env.PRISMA_DB_ENGINE || "").trim().toLowerCase();
    return value === "tidb" || value === "mysql" ? value : "";
}
