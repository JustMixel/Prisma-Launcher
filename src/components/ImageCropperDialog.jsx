import { useEffect, useRef, useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./ImageCropperDialog.module.css";

// Recorte interactivo de imágenes de perfil: en vez de rechazar una foto por
// su proporción, se elige el área (arrastrando) y el zoom; el resultado sale
// ya con la proporción del destino (avatar 1:1, banner 16:9).
const OUTPUT = {
    avatar: { width: 512, height: 512, square: true },
    banner: { width: 1280, height: 720, square: false }
};

export default function ImageCropperDialog({ image, kind = "avatar", title, onCancel, onConfirm }) {
    const { t } = useLanguage();
    const frameRef = useRef(null);
    const dragRef = useRef(null);
    const [natural, setNatural] = useState(null);
    const [box, setBox] = useState({ width: 0, height: 0 });
    const [zoom, setZoom] = useState(1);
    const [offset, setOffset] = useState({ x: 0, y: 0 });
    const [failed, setFailed] = useState(false);
    const output = OUTPUT[kind] || OUTPUT.avatar;

    // El marco lo dimensiona el CSS; se mide para calcular la escala de cobertura.
    useEffect(() => {
        const node = frameRef.current;
        if (!node) {
            return undefined;
        }
        const measure = () => setBox({ width: node.clientWidth, height: node.clientHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, []);

    const baseScale = natural && box.width && box.height
        ? Math.max(box.width / natural.width, box.height / natural.height)
        : 1;
    const scale = baseScale * zoom;

    function clamp(nextOffset, zoomValue = zoom) {
        if (!natural || !box.width || !box.height) {
            return nextOffset;
        }
        const current = baseScale * zoomValue;
        const maxX = Math.max(0, (natural.width * current - box.width) / 2);
        const maxY = Math.max(0, (natural.height * current - box.height) / 2);
        return {
            x: Math.min(maxX, Math.max(-maxX, nextOffset.x)),
            y: Math.min(maxY, Math.max(-maxY, nextOffset.y))
        };
    }

    function handlePointerDown(event) {
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        dragRef.current = { startX: event.clientX, startY: event.clientY, offset };
    }

    function handlePointerMove(event) {
        if (!dragRef.current) {
            return;
        }
        setOffset(clamp({
            x: dragRef.current.offset.x + (event.clientX - dragRef.current.startX),
            y: dragRef.current.offset.y + (event.clientY - dragRef.current.startY)
        }));
    }

    function handlePointerUp() {
        dragRef.current = null;
    }

    function handleZoom(event) {
        const next = Number(event.target.value);
        setZoom(next);
        setOffset((previous) => clamp(previous, next));
    }

    function handleConfirm() {
        if (!natural || !box.width || !box.height || failed) {
            return;
        }
        const sourceWidth = Math.min(natural.width, box.width / scale);
        const sourceHeight = Math.min(natural.height, box.height / scale);
        const centerX = natural.width / 2 - offset.x / scale;
        const centerY = natural.height / 2 - offset.y / scale;
        const sourceX = Math.min(natural.width - sourceWidth, Math.max(0, centerX - sourceWidth / 2));
        const sourceY = Math.min(natural.height - sourceHeight, Math.max(0, centerY - sourceHeight / 2));
        const canvas = document.createElement("canvas");
        canvas.width = output.width;
        canvas.height = output.height;
        const context = canvas.getContext("2d");
        if (!context) {
            return;
        }
        const element = frameRef.current?.querySelector("img");
        context.drawImage(element, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, output.width, output.height);
        onConfirm(canvas.toDataURL("image/jpeg", 0.9));
    }

    return (
        <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label={title || t("profile.cropApply")}>
            <div className={styles.dialog}>
                <h3 className={styles.title}>{title || t("profile.cropApply")}</h3>
                <p className={styles.hint}>{t("profile.cropHint")}</p>
                <div
                    ref={frameRef}
                    className={`${styles.frame} ${output.square ? styles.square : styles.wide}`}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                >
                    {failed ? (
                        <p className={styles.failed}>{t("profile.cropInvalid")}</p>
                    ) : (
                        <img
                            src={image}
                            alt=""
                            draggable={false}
                            onLoad={(event) => setNatural({
                                width: event.currentTarget.naturalWidth,
                                height: event.currentTarget.naturalHeight
                            })}
                            onError={() => setFailed(true)}
                            style={natural ? {
                                width: natural.width * scale,
                                height: natural.height * scale,
                                transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px)`
                            } : undefined}
                        />
                    )}
                </div>
                <label className={styles.zoomRow}>
                    {t("profile.cropZoom")}
                    <input type="range" min="1" max="4" step="0.05" value={zoom} onChange={handleZoom} />
                </label>
                <div className={styles.actions}>
                    <button type="button" className={styles.cancel} onClick={onCancel}>
                        {t("common.cancel")}
                    </button>
                    <button type="button" className={styles.confirm} onClick={handleConfirm} disabled={!natural || failed}>
                        {t("profile.cropApply")}
                    </button>
                </div>
            </div>
        </div>
    );
}
