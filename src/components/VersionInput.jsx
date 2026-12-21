// Selector de esquema de versión para los formularios de PCN.
// Cuatro modos: semántica (1.2.3), calendario (2026.12.1), incremental
// (1.0.0.0) y libre (cualquier texto). El valor emitido es siempre un string.
import { useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./VersionInput.module.css";

const MODES = ["semantic", "calendar", "build", "free"];

const digits = (value, max = 5) => String(value || "").replace(/\D/g, "").slice(0, max);

function parseVersion(value) {
    const text = String(value || "").trim();
    const four = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
    if (four) {
        return { mode: "build", a: four[1], b: four[2], c: four[3], d: four[4] };
    }
    const calendar = /^(\d{4})\.(\d{1,2})\.(\d+)$/.exec(text);
    if (calendar && Number(calendar[2]) >= 1 && Number(calendar[2]) <= 12) {
        return { mode: "calendar", year: calendar[1], month: calendar[2], seq: calendar[3] };
    }
    const semantic = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text);
    if (semantic) {
        return { mode: "semantic", major: semantic[1], minor: semantic[2], patch: semantic[3], pre: semantic[4] || "" };
    }
    return { mode: "free", text };
}

function emptyFor(mode) {
    const now = new Date();
    if (mode === "semantic") return { major: "1", minor: "0", patch: "0", pre: "" };
    if (mode === "calendar") {
        return { year: String(now.getFullYear()), month: String(now.getMonth() + 1), seq: "1" };
    }
    if (mode === "build") return { a: "1", b: "0", c: "0", d: "0" };
    return { text: "" };
}

function compose(mode, fields) {
    if (mode === "semantic") {
        const base = `${Number(fields.major) || 0}.${Number(fields.minor) || 0}.${Number(fields.patch) || 0}`;
        return fields.pre ? `${base}-${fields.pre}` : base;
    }
    if (mode === "calendar") {
        return `${fields.year || new Date().getFullYear()}.${Number(fields.month) || 1}.${Number(fields.seq) || 1}`;
    }
    if (mode === "build") {
        return `${Number(fields.a) || 0}.${Number(fields.b) || 0}.${Number(fields.c) || 0}.${Number(fields.d) || 0}`;
    }
    return String(fields.text || "");
}

function fieldsOf(parsed) {
    const { mode, ...rest } = parsed;
    return rest;
}

export default function VersionInput({ value = "", onChange = () => {}, id = null }) {
    const { t } = useLanguage();
    const parsed = parseVersion(value);
    const [mode, setMode] = useState(parsed.mode);
    const [fields, setFields] = useState(() => fieldsOf(parsed));

    function switchMode(next) {
        if (next === mode) return;
        const current = parseVersion(value);
        const nextFields = current.mode === next
            ? fieldsOf(current)
            : next === "free"
                ? { text: String(value || "") }
                : emptyFor(next);
        setMode(next);
        setFields(nextFields);
        onChange(compose(next, nextFields));
    }

    function set(key, raw) {
        const next = { ...fields, [key]: raw };
        setFields(next);
        onChange(compose(mode, next));
    }

    const box = (key, placeholder, { numeric = false, wide = false, max = 5 } = {}) => (
        <input
            key={key}
            className={`${styles["box"]}${wide ? ` ${styles["wide"]}` : ""}`}
            inputMode={numeric ? "numeric" : "text"}
            value={fields[key] ?? ""}
            onChange={(event) => set(key, numeric
                ? digits(event.target.value, max)
                : event.target.value.replace(/[^0-9A-Za-z.-]/g, "").slice(0, 24))}
            placeholder={placeholder}
            aria-label={placeholder}
        />
    );

    return (
        <div className={styles["wrap"]} id={id || undefined}>
            <div className={styles["modes"]} role="tablist">
                {MODES.map((entry) => (
                    <button
                        key={entry}
                        type="button"
                        role="tab"
                        aria-selected={mode === entry}
                        className={mode === entry ? `${styles["mode"]} ${styles["modeActive"]}` : styles["mode"]}
                        onClick={() => switchMode(entry)}
                    >
                        {t(`versionInput.${entry}`)}
                    </button>
                ))}
            </div>

            <div className={styles["fields"]}>
                {mode === "semantic" && (
                    <>
                        {box("major", t("versionInput.major"), { numeric: true, max: 4 })}
                        <span className={styles["dot"]}>.</span>
                        {box("minor", t("versionInput.minor"), { numeric: true, max: 4 })}
                        <span className={styles["dot"]}>.</span>
                        {box("patch", t("versionInput.patch"), { numeric: true, max: 4 })}
                        {box("pre", t("versionInput.prerelease"), { wide: true })}
                    </>
                )}
                {mode === "calendar" && (
                    <>
                        {box("year", t("versionInput.year"), { numeric: true, max: 4 })}
                        <span className={styles["dot"]}>.</span>
                        {box("month", t("versionInput.month"), { numeric: true, max: 2 })}
                        <span className={styles["dot"]}>.</span>
                        {box("seq", t("versionInput.sequence"), { numeric: true, max: 4 })}
                    </>
                )}
                {mode === "build" && (
                    <>
                        {box("a", t("versionInput.major"), { numeric: true, max: 4 })}
                        <span className={styles["dot"]}>.</span>
                        {box("b", t("versionInput.minor"), { numeric: true, max: 4 })}
                        <span className={styles["dot"]}>.</span>
                        {box("c", t("versionInput.patch"), { numeric: true, max: 4 })}
                        <span className={styles["dot"]}>.</span>
                        {box("d", t("versionInput.revision"), { numeric: true, max: 4 })}
                    </>
                )}
                {mode === "free" && (
                    <input
                        className={`${styles["box"]} ${styles["wide"]}`}
                        value={fields.text ?? ""}
                        onChange={(event) => set("text", event.target.value.slice(0, 60))}
                        placeholder={t("versionInput.freePlaceholder")}
                        aria-label={t("versionInput.freePlaceholder")}
                    />
                )}
            </div>

            <code className={styles["preview"]}>{value || "—"}</code>
        </div>
    );
}
