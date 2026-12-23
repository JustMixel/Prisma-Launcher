// Buscador de GIFs estilo Discord: busca, previsualiza y permite favoritear
// para reutilizarlos. La clave del proveedor vive en el servidor.
import { useCallback, useEffect, useState } from "react";
import { addFavoriteGif, fetchFavoriteGifs, fetchGifCategories, removeFavoriteGif, searchGifs } from "../utils/gifsApi.js";
import styles from "./GifPicker.module.css";

export default function GifPicker({ onPick, onClose }) {
    const [tab, setTab] = useState("search");
    const [query, setQuery] = useState("");
    const [gifs, setGifs] = useState([]);
    const [favorites, setFavorites] = useState([]);
    const [categories, setCategories] = useState([]);
    const [configured, setConfigured] = useState(true);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");

    const loadFavorites = useCallback(async () => {
        try {
            const data = await fetchFavoriteGifs();
            setFavorites(Array.isArray(data.items) ? data.items : []);
        } catch (favoritesError) {
            setError(String(favoritesError.message || favoritesError));
        }
    }, []);

    useEffect(() => {
        loadFavorites();
    }, [loadFavorites]);

    // Categorías del proveedor para explorar por tema o mood.
    useEffect(() => {
        fetchGifCategories()
            .then((data) => setCategories(Array.isArray(data.items) ? data.items : []))
            .catch(() => setCategories([]));
    }, []);

    // Búsqueda con pausa corta para no golpear el proveedor en cada tecla.
    useEffect(() => {
        if (tab !== "search") return undefined;
        let active = true;
        setLoading(true);
        const timer = setTimeout(() => {
            searchGifs(query)
                .then((data) => {
                    if (!active) return;
                    setConfigured(data.configured !== false);
                    setGifs(Array.isArray(data.items) ? data.items : []);
                })
                .catch((searchError) => {
                    if (active) setError(String(searchError.message || searchError));
                })
                .finally(() => {
                    if (active) setLoading(false);
                });
        }, 300);
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [tab, query]);

    const favoriteUrls = new Set(favorites.map((entry) => entry.url));

    async function toggleFavorite(gif) {
        setError("");
        try {
            if (favoriteUrls.has(gif.url)) {
                await removeFavoriteGif(gif.url);
            } else {
                await addFavoriteGif(gif);
            }
            await loadFavorites();
        } catch (favoriteError) {
            setError(String(favoriteError.message || favoriteError));
        }
    }

    function renderTile(gif) {
        const isFavorite = favoriteUrls.has(gif.url);
        return (
            <div key={gif.url} className={styles.tile}>
                <button type="button" className={styles.pick} onClick={() => onPick(gif)} title={gif.title}>
                    <img src={gif.preview || gif.url} alt={gif.title || "GIF"} loading="lazy" />
                </button>
                <button
                    type="button"
                    className={isFavorite ? `${styles.star} ${styles.starOn}` : styles.star}
                    onClick={() => toggleFavorite(gif)}
                    aria-label={isFavorite ? "Quitar de favoritos" : "Guardar en favoritos"}
                    title={isFavorite ? "Quitar de favoritos" : "Guardar en favoritos"}
                >
                    {isFavorite ? "★" : "☆"}
                </button>
            </div>
        );
    }

    const visible = tab === "search" ? gifs : favorites;

    return (
        <div className={styles.picker} role="dialog" aria-label="Buscador de GIFs">
            <div className={styles.head}>
                <button
                    type="button"
                    className={tab === "search" ? `${styles.tab} ${styles.tabActive}` : styles.tab}
                    onClick={() => setTab("search")}
                >
                    Buscar
                </button>
                <button
                    type="button"
                    className={tab === "favorites" ? `${styles.tab} ${styles.tabActive}` : styles.tab}
                    onClick={() => setTab("favorites")}
                >
                    Favoritos ({favorites.length})
                </button>
                <button type="button" className={styles.close} onClick={onClose} aria-label="Cerrar">
                    ✕
                </button>
            </div>

            {tab === "search" && (
                <input
                    className={styles.search}
                    autoFocus
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Buscar GIFs…"
                    aria-label="Buscar GIFs"
                />
            )}

            {tab === "search" && categories.length > 0 && (
                <div className={styles.categories} role="list" aria-label="Categorías de GIFs">
                    {categories.map((category) => (
                        <button
                            key={category.name}
                            type="button"
                            role="listitem"
                            className={query === category.name ? `${styles.category} ${styles.categoryActive}` : styles.category}
                            onClick={() => setQuery(query === category.name ? "" : category.name)}
                            title={category.name}
                        >
                            {category.name}
                        </button>
                    ))}
                </div>
            )}

            {error && <p className={styles.error}>{error}</p>}

            {tab === "search" && !configured ? (
                <p className={styles.empty}>
                    El buscador de GIFs todavía no tiene proveedor configurado. Los favoritos guardados siguen disponibles.
                </p>
            ) : (
                <div className={styles.grid}>
                    {loading && tab === "search" && visible.length === 0 && <p className={styles.empty}>Buscando…</p>}
                    {visible.map(renderTile)}
                    {!loading && visible.length === 0 && (
                        <p className={styles.empty}>
                            {tab === "search" ? "Sin GIFs para esa búsqueda." : "Todavía no guardaste GIFs favoritos."}
                        </p>
                    )}
                </div>
            )}
        </div>
    );
}
