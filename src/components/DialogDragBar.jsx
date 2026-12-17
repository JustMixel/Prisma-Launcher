import styles from "./DialogDragBar.module.css";

// Franja superior para arrastrar los diálogos que no tienen una cabecera
// propia. El arrastre real lo resuelve useFloatingWindow.
function DialogDragBar({ onPointerDown, label = "Arrastrar ventana" })
{
    return (
        <div className={styles["bar"]} onPointerDown={onPointerDown} title={label} aria-hidden="true">
            <span className={styles["grip"]} />
        </div>
    );
}

export default DialogDragBar;
