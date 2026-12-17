import { useEffect, useRef, useState } from "react";
import testCrop from "../assets/placeholders/generic-landscape.svg"
import Highlight from "./Highlight.jsx";
import { getUpdateLabel } from "../utils/update.js";
import { useCountdown } from "../utils/countdown.js";
import styles from "./Card.module.css";

function Card({title, cover, publisher, producer, downloads, rating, releasedate, countdownBadge, update, accentcolor, onClick, onContextMenu, tokens = []})
{
    const [badgeGlow, setBadgeGlow] = useState(false);
    const countdown = useCountdown(releasedate, countdownBadge);
    const previousCountdown = useRef(countdown);
    const coverSource = cover || testCrop;
    const updateLabel = getUpdateLabel(update);

    useEffect(() => {
        if (previousCountdown.current === countdown) {
            return;
        }

        previousCountdown.current = countdown;
        setBadgeGlow(false);

        const frame = requestAnimationFrame(() => {
            setBadgeGlow(true);
        });

        const timeout = setTimeout(() => {
            setBadgeGlow(false);
        }, 760);

        return () => {
            cancelAnimationFrame(frame);
            clearTimeout(timeout);
        };
    }, [countdown]);

    return(
    <>
        <div className={styles["our-card"]} style={accentcolor ? { "--accent": accentcolor } : undefined} onClick={onClick} onContextMenu={onContextMenu}>
            <div className={styles["f-layer"]}>
                <img src={coverSource} alt={`${title} cover`} />
            </div>
            <div className={styles["s-layer"]}>

            </div>
            {updateLabel && (
                <div className={styles["update-badge"]}>{updateLabel}</div>
            )}
            {countdown && (
                <div className={`${styles["release-badge"]} ${badgeGlow ? styles["release-badge-glow"] : ""}`}>
                    <span className={styles["release-badge-time"]}>{countdown}</span>
                </div>
            )}
            <div className={styles["t-layer"]}>
                <h2 className={styles["mname"]}><Highlight text={title} tokens={tokens} /></h2>
                {publisher && <p className={styles["studio"]}><Highlight text={publisher} tokens={tokens} /></p>}
                <p><Highlight text={producer} tokens={tokens} /></p>
                <div className={styles["stats"]}>
                    <span className={styles["stat"]}>↓ {downloads ?? 0}</span>
                    <span className={styles["stat"]}>★ {rating ?? 0}</span>
                </div>
            </div>
        </div>
    </>
  );
}

export default Card
