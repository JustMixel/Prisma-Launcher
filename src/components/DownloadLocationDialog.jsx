import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./DownloadLocationDialog.module.css";

// Elección de destino al descargar un mod cuando ya hay un Workshop Folder
// predeterminado: descargar ahí o en una ruta libre elegida para esta vez
// (la ruta personalizada no se registra como Workshop Folder).
function DownloadLocationDialog({ modName = "", workshopFolder, onChooseWorkshop, onChooseCustom, onCancel }) {
    const { t } = useLanguage();
    return (
        <div className={styles["overlay"]} role="dialog" aria-modal="true" aria-labelledby="download-location-title">
            <section className={styles["panel"]}>
                <h2 id="download-location-title" className={styles["title"]}>
                    {t("download.title", { modsfx: modName ? ` ${modName}` : "" })}
                </h2>
                <p className={styles["hint"]}>
                    {t("download.hint")}
                </p>

                <div className={styles["options"]}>
                    <button
                        type="button"
                        className={styles["option"]}
                        onClick={onChooseWorkshop}
                    >
                        <span className={styles["optionTitle"]}>{t("download.defaultOption")}</span>
                        <span className={styles["optionPath"]} title={workshopFolder?.path || ""}>
                            {workshopFolder?.label ? `${workshopFolder.label} · ` : ""}
                            {workshopFolder?.path || t("download.noPath")}
                        </span>
                    </button>

                    <button
                        type="button"
                        className={styles["option"]}
                        onClick={onChooseCustom}
                    >
                        <span className={styles["optionTitle"]}>{t("download.customOption")}</span>
                        <span className={styles["optionPath"]}>
                            {t("download.customHint")}
                        </span>
                    </button>
                </div>

                <div className={styles["actions"]}>
                    <button type="button" className={styles["cancel"]} onClick={onCancel}>
                        {t("common.cancel")}
                    </button>
                </div>
            </section>
        </div>
    );
}

export default DownloadLocationDialog;
