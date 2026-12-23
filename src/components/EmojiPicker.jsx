// Selector de emojis con búsqueda para reaccionar en el Newswire.
import { useMemo, useState } from "react";
import { searchEmojis } from "../utils/emojiCatalog.js";
import styles from "./EmojiPicker.module.css";

const MAX_RESULTS = 120;

export default function EmojiPicker({ onPick, onClose }) {
    const [query, setQuery] = useState("");
    const results = useMemo(() => searchEmojis(query).slice(0, MAX_RESULTS), [query]);

    return (
        <div className={styles.picker} role="dialog" aria-label="Elegir un emoji">
            <div className={styles.head}>
                <input
                    className={styles.search}
                    autoFocus
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Buscar emoji…"
                    aria-label="Buscar emoji"
                />
                <button type="button" className={styles.close} onClick={onClose} aria-label="Cerrar">
                    ✕
                </button>
            </div>
            <div className={styles.grid}>
                {results.map((entry) => (
                    <button
                        key={entry.char}
                        type="button"
                        className={styles.emoji}
                        title={entry.keywords}
                        onClick={() => onPick(entry.char)}
                    >
                        {entry.char}
                    </button>
                ))}
                {results.length === 0 && <p className={styles.empty}>Sin resultados.</p>}
            </div>
        </div>
    );
}
