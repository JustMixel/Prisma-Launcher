// Selector de color avanzado y compartido: área libre de saturación/valor,
// franja de tono, hex y presets. Lo usan el alta de proyecto, la preview del
// escritorio y Actualizar Mod para la sombra del escritorio.
import { useEffect, useRef, useState } from "react";
import styles from "./ColorPickerField.module.css";

const HEX_RE = /^#[0-9a-f]{6}$/i;
const PRESETS = ["#d9cd00", "#ff5a5a", "#a8d08a", "#4db8ff", "#ff8fd8", "#ffffff", "#000000"];

function toRgb(hex) {
    const value = HEX_RE.test(hex) ? hex : "#d9cd00";
    return {
        r: parseInt(value.slice(1, 3), 16),
        g: parseInt(value.slice(3, 5), 16),
        b: parseInt(value.slice(5, 7), 16)
    };
}

function toHex(r, g, b) {
    const part = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    return `#${part(r)}${part(g)}${part(b)}`;
}

function rgbToHsv({ r, g, b }) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const delta = max - min;
    let h = 0;
    if (delta !== 0) {
        if (max === rn) h = ((gn - bn) / delta) % 6;
        else if (max === gn) h = (bn - rn) / delta + 2;
        else h = (rn - gn) / delta + 4;
    }
    h = Math.round(h * 60);
    if (h < 0) h += 360;
    return { h, s: max === 0 ? 0 : delta / max, v: max };
}

function hsvToRgb({ h, s, v }) {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let rp = 0;
    let gp = 0;
    let bp = 0;
    if (h < 60) [rp, gp, bp] = [c, x, 0];
    else if (h < 120) [rp, gp, bp] = [x, c, 0];
    else if (h < 180) [rp, gp, bp] = [0, c, x];
    else if (h < 240) [rp, gp, bp] = [0, x, c];
    else if (h < 300) [rp, gp, bp] = [x, 0, c];
    else [rp, gp, bp] = [c, 0, x];
    return { r: Math.round((rp + m) * 255), g: Math.round((gp + m) * 255), b: Math.round((bp + m) * 255) };
}

function hsvToHex(hsv) {
    const { r, g, b } = hsvToRgb(hsv);
    return toHex(r, g, b);
}

export default function ColorPickerField({ value = "#d9cd00", onChange = () => {}, title = "" }) {
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState(value);
    const [hsv, setHsv] = useState(() => rgbToHsv(toRgb(value)));
    const draggingRef = useRef(false);
    const rootRef = useRef(null);
    const areaRef = useRef(null);
    const hueRef = useRef(null);

    const current = HEX_RE.test(value) ? value : "#d9cd00";

    useEffect(() => {
        setDraft(value);
    }, [value]);

    // El hex externo manda, salvo mientras se arrastra (ahí mandan s/v/h locales
    // para que el tono no salte al pasar por grises).
    useEffect(() => {
        if (!draggingRef.current) {
            setHsv(rgbToHsv(toRgb(value)));
        }
    }, [value]);

    useEffect(() => {
        if (!open) return undefined;
        const onPointer = (event) => {
            if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
        };
        const onKey = (event) => {
            if (event.key === "Escape") setOpen(false);
        };
        document.addEventListener("mousedown", onPointer);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onPointer);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);

    function handleHex(event) {
        const raw = event.target.value;
        setDraft(raw);
        const normalized = raw.startsWith("#") ? raw : `#${raw}`;
        if (HEX_RE.test(normalized)) onChange(normalized.toLowerCase());
    }

    function pickArea(event) {
        const rect = areaRef.current.getBoundingClientRect();
        const s = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        const v = 1 - Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
        const next = { ...hsv, s, v };
        setHsv(next);
        onChange(hsvToHex(next));
    }

    function pickHue(event) {
        const rect = hueRef.current.getBoundingClientRect();
        const h = Math.round(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * 359);
        const next = { ...hsv, h };
        setHsv(next);
        onChange(hsvToHex(next));
    }

    // Arrastre con captura de puntero; corta la propagación para que la barra
    // flotante que contiene al selector no se mueva con el gesto.
    function dragProps(handler) {
        return {
            onPointerDown: (event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
                draggingRef.current = true;
                handler(event);
            },
            onPointerMove: (event) => {
                if (!draggingRef.current) return;
                event.preventDefault();
                handler(event);
            },
            onPointerUp: (event) => {
                draggingRef.current = false;
                event.currentTarget.releasePointerCapture?.(event.pointerId);
            },
            onPointerCancel: () => {
                draggingRef.current = false;
            }
        };
    }

    return (
        <span className={styles.root} ref={rootRef} data-no-drag="true">
            <button
                type="button"
                className={styles.swatch}
                style={{ backgroundColor: current }}
                onClick={() => setOpen((previous) => !previous)}
                aria-expanded={open}
                aria-label={title || "Elegir color"}
                title={title || current}
            />
            {open && (
                <div className={styles.panel} role="dialog" aria-label={title || "Selector de color"}>
                    <div
                        ref={areaRef}
                        className={styles.area}
                        style={{ "--hue": hsv.h }}
                        {...dragProps(pickArea)}
                        role="slider"
                        aria-label="Saturación y brillo"
                        aria-valuenow={Math.round(hsv.s * 100)}
                        tabIndex={0}
                    >
                        <span
                            className={styles.areaDot}
                            style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, backgroundColor: current }}
                        />
                    </div>
                    <div
                        ref={hueRef}
                        className={styles.hue}
                        {...dragProps(pickHue)}
                        role="slider"
                        aria-label="Tono"
                        aria-valuemin={0}
                        aria-valuemax={359}
                        aria-valuenow={hsv.h}
                        tabIndex={0}
                    >
                        <span className={styles.hueThumb} style={{ left: `${(hsv.h / 359) * 100}%` }} />
                    </div>
                    <div className={styles.hexRow}>
                        <span className={styles.hexLabel}>Hex</span>
                        <input
                            className={styles.hexInput}
                            type="text"
                            value={draft}
                            onChange={handleHex}
                            onBlur={() => setDraft(current)}
                            maxLength={7}
                            spellCheck={false}
                            aria-label="Valor hexadecimal"
                        />
                    </div>
                    <div className={styles.presets}>
                        {PRESETS.map((preset) => (
                            <button
                                key={preset}
                                type="button"
                                className={preset.toLowerCase() === current.toLowerCase() ? `${styles.preset} ${styles.presetActive}` : styles.preset}
                                style={{ backgroundColor: preset }}
                                onClick={() => onChange(preset)}
                                aria-label={`Usar ${preset}`}
                                title={preset}
                            />
                        ))}
                    </div>
                </div>
            )}
        </span>
    );
}
