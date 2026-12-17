import styles from "./ResizeHandles.module.css";

const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

// Ocho zonas invisibles sobre el borde del panel. Se renderizan dentro del
// contenedor que tiene position: relative, así que no alteran el layout.
function ResizeHandles({ onResizeStart })
{
    return EDGES.map((edge) => (
        <span
            key={edge}
            className={`${styles["handle"]} ${styles[edge]}`}
            onPointerDown={(event) => onResizeStart(event, edge)}
            aria-hidden="true"
        />
    ));
}

export default ResizeHandles;
