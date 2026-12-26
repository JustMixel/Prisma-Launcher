import { useState } from "react";
import { generateModPlaceholderDataUrl } from "../utils/modPlaceholder.js";
import { getUpdateLabel } from "../utils/update.js";
import { formatPlaytime } from "../utils/playtime.js";
import { useModAssets } from "../hooks/useModAssets.js";
import styles from "./LibraryCard.module.css";

function LibraryCard({ item, update, updateState, originName, tokens = [], showPlaytime = true, onClick, onContextMenu })
{
    const [coverFailed, setCoverFailed] = useState(false);
    const overrides = useModAssets(item.id);
    // Portada real del mod instalado; el fallback es local y del diseño.
    const realCover = overrides.cover || item.cover;
    const coverSource = !coverFailed && realCover ? realCover : generateModPlaceholderDataUrl({ name: item.name });
    const creator = item.publisher || item.producer || "Desconocido";
    const baseLabel = getUpdateLabel(update);
    const updateLabel = baseLabel && updateState === "update-other-server" && originName
        ? `${baseLabel} · ${originName}`
        : baseLabel;

    return (
        <div className={styles["our-card"]} onClick={onClick} onContextMenu={onContextMenu}>
            <div className={styles["f-layer"]}>
                <img src={coverSource} alt={`${item.name} cover`} onError={() => setCoverFailed(true)} />
            </div>
            <div
                className={styles["s-layer"]}
                style={overrides.libraryCardBackground
                    ? { backgroundImage: `url(${overrides.libraryCardBackground})`, backgroundSize: "cover", backgroundPosition: "center" }
                    : undefined}
            ></div>
            {updateLabel && <div className={styles["update-badge"]}>{updateLabel}</div>}
            <div className={styles["t-layer"]}>
                <h2 className={styles["mname"]}>{item.name}</h2>
                <p className={styles["creator"]}>{creator}</p>
                <div className={styles["stats"]}>
                    <span className={styles["stat"]}>★ {item.rating ?? 0}</span>
                    <span className={styles["stat"]}>v{item.version || "1.0.0"}</span>
                    {showPlaytime && Number(item.playSeconds) > 0 && (
                        <span className={styles["stat"]}>{formatPlaytime(item.playSeconds)}</span>
                    )}
                </div>
            </div>
        </div>
    );
}

export default LibraryCard
