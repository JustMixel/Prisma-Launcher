export const NO_DATA = "Sin datos";

function testerCount(project) {
    return Array.isArray(project?.testers) ? project.testers.length : 0;
}

export function buildProjectStats(project) {
    return [
        {
            id: "normal",
            title: "Stats normales",
            metrics: [
                { id: "views", label: "Visitas en la página del mod (ModView)", value: NO_DATA },
                { id: "downloads", label: "Veces descargado", value: NO_DATA },
                { id: "stars", label: "Estrellas por puntuación", value: NO_DATA },
                { id: "rating", label: "Rating total", value: NO_DATA },
                { id: "reviews", label: "Reviews", value: NO_DATA }
            ]
        },
        {
            id: "dev",
            title: "Stats dev",
            metrics: [
                { id: "testingStart", label: "Inicio del testeo", value: NO_DATA },
                { id: "testers", label: "Testers", value: String(testerCount(project)) },
                { id: "reportsToday", label: "Reportes de hoy", value: NO_DATA },
                { id: "reportsTotal", label: "Reportes totales", value: NO_DATA }
            ]
        }
    ];
}
