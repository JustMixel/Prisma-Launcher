// Fondo de la vista de cuenta de PCN: pool de imágenes de media que los
// creadores suben a sus mods, en crossfade. Si la pool no alcanza para un
// slide sin repetir la misma imagen, cae al logo de Prisma con un gradiente
// que crece y se achica despacio.
import { useEffect, useState } from "react";
import { CATALOG_API, fetchModDetail } from "../../utils/catalogApi.js";
import prismaIcon from "../../assets/prisma-icon.png";
import styles from "./AuthBackdrop.module.css";

const SLIDE_MS = 7000;
const MAX_MODS = 12;
// Menos de dos imágenes sería el mismo slide una y otra vez.
const MIN_POOL = 2;

function imageUrlOf(entry) {
    if (typeof entry === "string") return entry;
    return entry?.url || entry?.src || "";
}

async function loadMediaPool() {
    try {
        const response = await fetch(`${CATALOG_API}/mods`);
        if (!response.ok) return [];
        const payload = await response.json();
        const list = Array.isArray(payload) ? payload : Array.isArray(payload?.items) ? payload.items : [];
        const details = await Promise.allSettled(
            list.slice(0, MAX_MODS).map((mod) => fetchModDetail(mod.ID ?? mod.m_id ?? mod.id))
        );
        const pool = [];
        const seen = new Set();
        for (const result of details) {
            if (result.status !== "fulfilled") continue;
            const entries = result.value?.media?.screenshots || [];
            for (const entry of entries) {
                const url = imageUrlOf(entry);
                if (!url || seen.has(url)) continue;
                seen.add(url);
                pool.push(url);
            }
        }
        return pool;
    } catch {
        return [];
    }
}

export default function AuthBackdrop() {
    const [pool, setPool] = useState([]);
    const [active, setActive] = useState(0);

    useEffect(() => {
        let cancelled = false;
        loadMediaPool().then((images) => {
            if (!cancelled) setPool(images);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    const slideshow = pool.length >= MIN_POOL;

    useEffect(() => {
        if (!slideshow) return undefined;
        const timer = setInterval(() => {
            setActive((index) => (index + 1) % pool.length);
        }, SLIDE_MS);
        return () => clearInterval(timer);
    }, [slideshow, pool.length]);

    return (
        <div className={styles["backdrop"]} aria-hidden="true">
            {slideshow ? (
                pool.map((src, index) => (
                    <img
                        key={src}
                        src={src}
                        alt=""
                        className={`${styles["slide"]} ${index === active % pool.length ? styles["slideActive"] : ""}`}
                    />
                ))
            ) : (
                <div className={styles["fallback"]}>
                    <div className={styles["glow"]} />
                    <img src={prismaIcon} alt="" className={styles["logo"]} />
                </div>
            )}
            <div className={styles["veil"]} />
        </div>
    );
}
