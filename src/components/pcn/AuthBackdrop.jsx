// Fondo de la vista de cuenta de PCN: slide de imágenes semitransparentes que
// rota con crossfade. Reemplazar SLIDES cuando haya arte definitivo.
import { useEffect, useState } from "react";
import appBase from "../../assets/app-base.png";
import stranded from "../../assets/stranded.png";
import stel3 from "../../assets/stel3.png";
import funnel from "../../assets/funnel.png";
import styles from "./AuthBackdrop.module.css";

const SLIDES = [appBase, stranded, stel3, funnel];
const SLIDE_MS = 7000;

export default function AuthBackdrop() {
    const [active, setActive] = useState(0);

    useEffect(() => {
        const timer = setInterval(() => {
            setActive((index) => (index + 1) % SLIDES.length);
        }, SLIDE_MS);
        return () => clearInterval(timer);
    }, []);

    return (
        <div className={styles["backdrop"]} aria-hidden="true">
            {SLIDES.map((src, index) => (
                <img
                    key={src}
                    src={src}
                    alt=""
                    className={`${styles["slide"]} ${index === active ? styles["slideActive"] : ""}`}
                />
            ))}
            <div className={styles["veil"]} />
        </div>
    );
}
