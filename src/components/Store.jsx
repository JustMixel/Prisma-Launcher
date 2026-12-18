import { useEffect, useRef, useState } from "react";
import Card from "./Card.jsx";
import StudioCard from "./StudioCard.jsx";
import ModView from "./ModView.jsx";
import { useDownloads } from "../context/DownloadsContext.jsx";
import ContextMenu from "./ContextMenu.jsx";
import { CREATOR_API, fetchModeratedMods, fetchPcUsers, mapApiError, removeStoreMod, setStoreModHidden, updateUserStatus } from "../utils/creatorApi.js";
import ModerationListModal from "./ModerationListModal.jsx";
import { getSession } from "../utils/session.js";
import { deleteStoredMod, getStorageToken } from "../utils/fileserver/tigrisClient.js";
import { hasAdminPrivileges } from "../utils/roles.js";
import { matchesTokens, normalizeText, tokenize } from "../utils/search.js";
import { getAvailableUpdate } from "../utils/update.js";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./Store.module.css";
import funnel from "../assets/funnel.png";

// Autoría única en la card (§3 de small_notes): el nombre con el que el autor
// eligió publicar. En representación de un grupo manda el grupo; personal, el
// productor. La decisión es por identificador (m_devgroupid), no por nombre.
function authorLabel(mod) {
    const hasGroup = mod.m_devgroupid !== null && mod.m_devgroupid !== undefined;
    return (hasGroup ? mod.m_devgroupname : null) || mod.m_producername || "";
}

const SORT_OPTIONS = [
    { value: "alpha", label: "Alfabético" },
    { value: "downloads", label: "Descargas" },
    { value: "recent", label: "Recientes" }
];

const SEARCH_OPTIONS = [
    { value: "name", label: "Nombre" },
    { value: "developer", label: "Desarrollador" }
];

const RECENT_KEY = "prisma-recent-searches";
const STORE_PREFS_KEY = "prisma-store-prefs";
const EMPTY_FILTERS = { minDownloads: "", minRating: "", dateFrom: "", tags: [], onlyInstalled: false };

function loadRecentSearches() {
    try {
        const parsed = JSON.parse(localStorage.getItem(RECENT_KEY));
        return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string").slice(0, 8) : [];
    } catch {
        return [];
    }
}

function loadStorePrefs() {
    try {
        const parsed = JSON.parse(localStorage.getItem(STORE_PREFS_KEY));
        if (!parsed || typeof parsed !== "object") {
            return null;
        }
        const rawFilters = parsed.filters && typeof parsed.filters === "object" ? parsed.filters : {};
        return {
            filters: {
                ...EMPTY_FILTERS,
                minDownloads: typeof rawFilters.minDownloads === "string" ? rawFilters.minDownloads : "",
                minRating: typeof rawFilters.minRating === "string" ? rawFilters.minRating : "",
                dateFrom: typeof rawFilters.dateFrom === "string" ? rawFilters.dateFrom : "",
                tags: Array.isArray(rawFilters.tags) ? rawFilters.tags.filter((tag) => typeof tag === "string") : [],
                onlyInstalled: rawFilters.onlyInstalled === true
            },
            groupSort: SORT_OPTIONS.some((option) => option.value === parsed.groupSort) ? parsed.groupSort : "alpha",
            searchMode: SEARCH_OPTIONS.some((option) => option.value === parsed.searchMode) ? parsed.searchMode : "name"
        };
    } catch {
        return null;
    }
}

function Store()
{
    const { t } = useLanguage();
    const { library } = useDownloads();
    const [mods, setMods] = useState([]);
    const [status, setStatus] = useState("loading");
    const [searchTerm, setSearchTerm] = useState("");
    const [storePrefs] = useState(loadStorePrefs);
    const [searchMode, setSearchMode] = useState(() => storePrefs?.searchMode ?? "name");
    const [groupSort, setGroupSort] = useState(() => storePrefs?.groupSort ?? "alpha");
    const [isSearchMenuOpen, setSearchMenuOpen] = useState(false);
    const [selectedMod, setSelectedMod] = useState(null);
    const [viewingEntity, setViewingEntity] = useState(null);
    const [modMenu, setModMenu] = useState(null);
    const [confirmDeleteModId, setConfirmDeleteModId] = useState(null);
    const [adminError, setAdminError] = useState("");
    const session = getSession();
    const canAdminister = hasAdminPrivileges(session);
    const [showModeratedMods, setShowModeratedMods] = useState(false);
    const [moderatedModsCount, setModeratedModsCount] = useState(0);

    useEffect(() => {
        if (!canAdminister) {
            return;
        }
        let cancelled = false;
        fetchModeratedMods(session.username)
            .then((result) => {
                if (!cancelled && Array.isArray(result?.entries)) {
                    setModeratedModsCount(result.entries.length);
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [canAdminister, session?.username]);

    async function refreshStoreMods() {
        try {
            const res = await fetch(`${CREATOR_API}/mods`);
            if (res.ok) {
                const data = await res.json();
                setMods(Array.isArray(data) ? data : []);
            }
        } catch {
            // el listado conserva el estado anterior
        }
        try {
            const result = await fetchModeratedMods(session.username);
            if (Array.isArray(result?.entries)) {
                setModeratedModsCount(result.entries.length);
            }
        } catch {
            // el conteo conserva el valor anterior
        }
    }

    async function handleBanCreator(mod) {
        try {
            const users = await fetchPcUsers();
            const creator = (Array.isArray(users) ? users : []).find((entry) => entry.username === mod.m_creatorusername);
            if (!creator) {
                setAdminError("El creador de este mod no tiene cuenta en la PCN.");
                return;
            }
            await updateUserStatus(creator.id, session.username, "suspended");
        } catch (error) {
            setAdminError(mapApiError(error));
        }
    }

    async function handleDeleteMod(mod) {
        try {
            const result = await removeStoreMod(mod.ID, session.username);
            // Limpieza del bucket: sólo si nadie más comparte el paquete y hay
            // sesión de almacenamiento (el Worker exige rol Fundador).
            if (result?.storage?.publicId && !result.storage.shared && getStorageToken()) {
                try {
                    await deleteStoredMod(result.storage.publicId);
                } catch (storageError) {
                    console.error("No se pudo borrar el paquete del almacenamiento:", storageError);
                }
            }
            setMods((previous) => previous.filter((entry) => String(entry.ID) !== String(mod.ID)));
            setConfirmDeleteModId(null);
        } catch (error) {
            setAdminError(mapApiError(error));
        }
    }

    async function handleHideMod(mod) {
        try {
            await setStoreModHidden(mod.ID, session.username, true);
            setMods((previous) => previous.filter((entry) => String(entry.ID) !== String(mod.ID)));
        } catch (error) {
            setAdminError(mapApiError(error));
        }
    }

    function openModMenu(event, mod) {
        if (!canAdminister) {
            return;
        }
        event.preventDefault();
        setAdminError("");
        setConfirmDeleteModId(null);
        setModMenu({ x: event.clientX, y: event.clientY, mod });
    }
    const [filters, setFilters] = useState(() => storePrefs?.filters ?? EMPTY_FILTERS);
    const [recentSearches, setRecentSearches] = useState(loadRecentSearches);
    const [suggestionsOpen, setSuggestionsOpen] = useState(false);
    const [suggestionIndex, setSuggestionIndex] = useState(-1);
    const inputRef = useRef(null);

    useEffect(() => {
        try {
            localStorage.setItem(STORE_PREFS_KEY, JSON.stringify({ filters, groupSort, searchMode }));
        } catch {
            // almacenamiento no disponible
        }
    }, [filters, groupSort, searchMode]);

    function getVisibleUpdate(mod)
    {
        const installed = library.find((item) => String(item.id) === String(mod.ID));
        return getAvailableUpdate(mod.m_update, installed?.version);
    }

    useEffect(() =>
        {
            let cancelled = false;

            async function fetchMods()
                {
                    try {
                        const res = await fetch(`${CREATOR_API}/mods`);
                        if (!res.ok) {
                            throw new Error(`HTTP ${res.status}`);
                        }
                        const data = await res.json();
                        if (!cancelled) {
                            setMods(Array.isArray(data) ? data : []);
                            setStatus("ready");
                        }
                    } catch (error) {
                        console.error(error);
                        if (!cancelled) {
                            setStatus("error");
                        }
                    }
                }
            fetchMods();

            return () => {
                cancelled = true;
            };
        }, []);

    const tokens = tokenize(searchTerm);
    const trimmedSearch = searchTerm.trim();

    const availableTags = [...new Set(mods.flatMap((mod) => mod.m_tags || []))].sort();

    const filtersActive =
        filters.minDownloads !== "" ||
        filters.minRating !== "" ||
        filters.dateFrom !== "" ||
        filters.tags.length > 0 ||
        filters.onlyInstalled;

    const passesFilters = (mod) => {
        if (filters.onlyInstalled && !library.some((item) => String(item.id) === String(mod.ID))) {
            return false;
        }
        const downloads = mod.m_downloads ?? 0;
        if (filters.minDownloads !== "" && downloads < Number(filters.minDownloads)) {
            return false;
        }
        if (filters.minRating !== "" && (mod.m_ratingAverage ?? 0) < Number(filters.minRating)) {
            return false;
        }
        if (filters.dateFrom) {
            if (!mod.m_releasedate || new Date(mod.m_releasedate) < new Date(filters.dateFrom)) {
                return false;
            }
        }
        if (filters.tags.length > 0) {
            const modTags = mod.m_tags || [];
            if (!filters.tags.some((tag) => modTags.includes(tag))) {
                return false;
            }
        }
        return true;
    };

    const matchesSearch = (mod) => {
        if (tokens.length === 0) {
            return true;
        }

        const fields = searchMode === "name"
            ? [mod.m_name, mod.m_producername]
            : [mod.m_devgroupname, mod.m_producername, mod.m_devgroupid, mod.m_producerid];

        return matchesTokens(fields.filter((field) => field !== null && field !== undefined && field !== "").join(" "), tokens);
    };

    const sortMods = (list) => [...list].sort((a, b) => {
        if (groupSort === "downloads") {
            return (b.m_downloads ?? 0) - (a.m_downloads ?? 0);
        }
        if (groupSort === "recent") {
            const aTime = a.m_releasedate ? new Date(a.m_releasedate).getTime() : 0;
            const bTime = b.m_releasedate ? new Date(b.m_releasedate).getTime() : 0;
            return bTime - aTime;
        }
        return normalizeText(a.m_name).localeCompare(normalizeText(b.m_name));
    });

    const filteredMods = sortMods(mods.filter((mod) => matchesSearch(mod) && passesFilters(mod)));

    const eligibleProfileIds = new Set();
    mods.forEach((mod) => {
        if (!passesFilters(mod)) {
            return;
        }
        if (mod.m_devgroupid !== null && mod.m_devgroupid !== undefined) {
            eligibleProfileIds.add(`studio:${mod.m_devgroupid}`);
        }
        if (mod.m_producerid !== null && mod.m_producerid !== undefined) {
            eligibleProfileIds.add(`producer:${mod.m_producerid}`);
        }
    });

    const studiosById = mods.reduce((accumulator, mod) => {
        if (mod.m_devgroupid === null || mod.m_devgroupid === undefined) {
            return accumulator;
        }

        if (!accumulator[mod.m_devgroupid]) {
            accumulator[mod.m_devgroupid] = {
                id: mod.m_devgroupid,
                name: mod.m_devgroupname || `Studio ${mod.m_devgroupid}`,
                logo: mod.m_devgrouplogo || null,
                cover: mod.m_cover,
                accentcolor: mod.m_accentcolor,
                modCount: 0,
                downloads: 0,
                latest: 0
            };
        }

        accumulator[mod.m_devgroupid].modCount += 1;
        accumulator[mod.m_devgroupid].downloads += mod.m_downloads || 0;
        if (mod.m_releasedate) {
            accumulator[mod.m_devgroupid].latest = Math.max(
                accumulator[mod.m_devgroupid].latest,
                new Date(mod.m_releasedate).getTime()
            );
        }
        return accumulator;
    }, {});

    const visibleStudios = Object.values(studiosById)
        .filter((studio) => eligibleProfileIds.has(`studio:${studio.id}`))
        .filter((studio) => !tokens.length || matchesTokens(studio.name, tokens))
        .sort((a, b) => {
            if (groupSort === "downloads") {
                return b.downloads - a.downloads;
            }
            if (groupSort === "recent") {
                return b.latest - a.latest;
            }
            return normalizeText(a.name).localeCompare(normalizeText(b.name));
        });

    const producersById = mods.reduce((accumulator, mod) => {
        if (mod.m_producerid === null || mod.m_producerid === undefined) {
            return accumulator;
        }

        if (!accumulator[mod.m_producerid]) {
            accumulator[mod.m_producerid] = {
                id: mod.m_producerid,
                name: mod.m_producername || `Producer ${mod.m_producerid}`,
                logo: mod.m_producerlogo || null,
                cover: mod.m_cover,
                accentcolor: mod.m_accentcolor,
                modCount: 0,
                downloads: 0,
                latest: 0
            };
        }

        accumulator[mod.m_producerid].modCount += 1;
        accumulator[mod.m_producerid].downloads += mod.m_downloads || 0;
        if (mod.m_releasedate) {
            accumulator[mod.m_producerid].latest = Math.max(
                accumulator[mod.m_producerid].latest,
                new Date(mod.m_releasedate).getTime()
            );
        }
        return accumulator;
    }, {});

    const visibleProducers = Object.values(producersById)
        .filter((producer) => eligibleProfileIds.has(`producer:${producer.id}`))
        .filter((producer) => !tokens.length || matchesTokens(producer.name, tokens))
        .sort((a, b) => {
            if (groupSort === "downloads") {
                return b.downloads - a.downloads;
            }
            if (groupSort === "recent") {
                return b.latest - a.latest;
            }
            return normalizeText(a.name).localeCompare(normalizeText(b.name));
        });

    const entityMods = viewingEntity
        ? sortMods(mods.filter((mod) => {
            const belongs = viewingEntity.kind === "studio"
                ? mod.m_devgroupid === viewingEntity.id
                : mod.m_producerid === viewingEntity.id;
            return belongs && passesFilters(mod);
        }))
        : [];

    const showProfiles = searchMode === "developer" && !viewingEntity;

    const suggestionSource = searchMode === "developer"
        ? [...new Set(mods.flatMap((mod) => [mod.m_devgroupname, mod.m_producername]).filter(Boolean))]
        : mods.map((mod) => mod.m_name).filter(Boolean);

    const suggestions = suggestionsOpen
        ? (trimmedSearch
            ? suggestionSource.filter((name) => matchesTokens(name, tokens)).slice(0, 6)
            : recentSearches.slice(0, 6))
        : [];

    const commitSearch = (value) => {
        const term = String(value ?? "").trim();
        if (!term) {
            return;
        }
        setRecentSearches((previous) => {
            const next = [term, ...previous.filter((item) => normalizeText(item) !== normalizeText(term))].slice(0, 8);
            try {
                localStorage.setItem(RECENT_KEY, JSON.stringify(next));
            } catch {
                // almacenamiento no disponible
            }
            return next;
        });
    };

    const pickSuggestion = (value) => {
        setSearchTerm(value);
        setViewingEntity(null);
        commitSearch(value);
        setSuggestionsOpen(false);
        setSuggestionIndex(-1);
        inputRef.current?.focus();
    };

    const clearSearch = () => {
        setSearchTerm("");
        setViewingEntity(null);
        setSuggestionIndex(-1);
        inputRef.current?.focus();
    };

    const clearFilters = () => {
        setFilters(EMPTY_FILTERS);
        setGroupSort("alpha");
    };

    const toggleTag = (tag) => {
        setFilters((previous) => ({
            ...previous,
            tags: previous.tags.includes(tag)
                ? previous.tags.filter((item) => item !== tag)
                : [...previous.tags, tag]
        }));
    };

    const handleInputKeyDown = (event) => {
        if (event.key === "Escape") {
            setSuggestionsOpen(false);
            setSuggestionIndex(-1);
            setSearchMenuOpen(false);
            return;
        }

        if (event.key === "ArrowDown" && suggestions.length > 0) {
            event.preventDefault();
            setSuggestionsOpen(true);
            setSuggestionIndex((previous) => (previous + 1) % suggestions.length);
            return;
        }

        if (event.key === "ArrowUp" && suggestions.length > 0) {
            event.preventDefault();
            setSuggestionIndex((previous) => (previous <= 0 ? suggestions.length - 1 : previous - 1));
            return;
        }

        if (event.key === "Enter") {
            if (suggestionIndex >= 0 && suggestionIndex < suggestions.length) {
                pickSuggestion(suggestions[suggestionIndex]);
            } else {
                commitSearch(searchTerm);
                setSuggestionsOpen(false);
                setSuggestionIndex(-1);
            }
        }
    };

    const handleWrapKeyDown = (event) => {
        if (event.key === "Escape") {
            setSearchMenuOpen(false);
            setSuggestionsOpen(false);
        }
    };

    if (selectedMod) {
        return (
            <ModView
                mod={selectedMod}
                onBack={() => setSelectedMod(null)}
                onOpenEntity={(entity) => {
                    setSelectedMod(null);
                    setViewingEntity(entity);
                }}
                onModRemoved={(modId) => {
                    setMods((previous) => previous.filter((entry) => String(entry.ID) !== String(modId)));
                    setSelectedMod(null);
                }}
            />
        );
    }

    const updateFilter = (key, value) => {
        setFilters((previous) => ({ ...previous, [key]: value }));
    };

    return (
        <>
            <div className={styles["header"]} onKeyDown={handleWrapKeyDown}>
                <div className={styles["search-bar"]}>
                    <div className={styles["search-wrap"]}>
                        <input
                            ref={inputRef}
                            type="text"
                            id="mname"
                            name="mname"
                            placeholder={searchMode === "name" ? t("search.placeholderName") : t("search.placeholderDeveloper")}
                            value={searchTerm}
                            onChange={(event) => {
                                setSearchTerm(event.target.value);
                                setViewingEntity(null);
                                setSuggestionIndex(-1);
                                setSuggestionsOpen(true);
                            }}
                            onFocus={() => setSuggestionsOpen(true)}
                            onBlur={() => setTimeout(() => setSuggestionsOpen(false), 120)}
                            onKeyDown={handleInputKeyDown}
                        />
                        {searchTerm && (
                            <button type="button" className={styles["clear-btn"]} onClick={clearSearch} aria-label={t("search.clear")}>
                                ✕
                            </button>
                        )}

                        {suggestions.length > 0 && (
                            <div className={styles["suggestions"]}>
                                {!trimmedSearch && (
                                    <div className={styles["recent-head"]}>
                                        <span>{t("search.recent")}</span>
                                        <button
                                            type="button"
                                            className={styles["recent-clear"]}
                                            onMouseDown={(event) => event.preventDefault()}
                                            onClick={() => {
                                                setRecentSearches([]);
                                                try {
                                                    localStorage.removeItem(RECENT_KEY);
                                                } catch {
                                                    // almacenamiento no disponible
                                                }
                                            }}
                                        >
                                            {t("search.clearRecents")}
                                        </button>
                                    </div>
                                )}
                                {suggestions.map((name, index) => (
                                    <button
                                        key={name}
                                        type="button"
                                        className={`${styles["suggestion-item"]} ${index === suggestionIndex ? styles["suggestion-active"] : ""}`}
                                        onMouseDown={(event) => event.preventDefault()}
                                        onMouseEnter={() => setSuggestionIndex(index)}
                                        onClick={() => pickSuggestion(name)}
                                    >
                                        {name}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className={styles["filterMenu"]}>
                        {canAdminister && (
                            <button
                                type="button"
                                className={styles["filter-button"]}
                                onClick={() => setShowModeratedMods(true)}
                                aria-label={t("store.bannedAria")}
                                title={t("store.bannedTitle")}
                            >
                                ⛔{moderatedModsCount > 0 ? ` ${moderatedModsCount}` : ""}
                            </button>
                        )}
                        <button
                            className={`${styles["filter-button"]} ${isSearchMenuOpen ? styles["filter-button-open"] : ""} ${filtersActive ? styles["filter-button-active"] : ""}`}
                            onClick={() => setSearchMenuOpen(prev => !prev)}
                            aria-label={t("search.filters")}
                            aria-haspopup="dialog"
                            aria-expanded={isSearchMenuOpen}
                        >
                            <img src={funnel} alt="Filter" />
                            {filtersActive && <span className={styles["filter-dot"]}></span>}
                        </button>

                        {isSearchMenuOpen && (
                            <div className={styles["filter-panel"]}>
                                <span className={styles["filter-section-title"]}>{t("search.by")}</span>
                                {SEARCH_OPTIONS.map((option) => (
                                    <label key={option.value} className={styles["filter-option"]}>
                                        <input
                                            type="radio"
                                            name="search-mode"
                                            aria-label={`${t("search.by")} ${option.value === "name" ? t("search.modeName") : t("search.modeDeveloper")}`}
                                            checked={searchMode === option.value}
                                            onChange={() => {
                                                setSearchMode(option.value);
                                                setViewingEntity(null);
                                            }}
                                        />
                                        {option.value === "name" ? t("search.modeName") : t("search.modeDeveloper")}
                                    </label>
                                ))}

                                <span className={styles["filter-section-title"]}>{t("search.sortBy")}</span>
                                {SORT_OPTIONS.map((option) => (
                                    <label key={option.value} className={styles["filter-option"]}>
                                        <input
                                            type="radio"
                                            name="group-sort"
                                            aria-label={`${t("search.sortBy")} ${option.value === "alpha" ? t("search.sortAlpha") : option.value === "downloads" ? t("search.sortDownloads") : t("search.recent")}`}
                                            checked={groupSort === option.value}
                                            onChange={() => setGroupSort(option.value)}
                                        />
                                        {option.value === "alpha" ? t("search.sortAlpha") : option.value === "downloads" ? t("search.sortDownloads") : t("search.recent")}
                                    </label>
                                ))}

                                <span className={styles["filter-section-title"]}>{t("search.filtersTitle")}</span>
                                <div className={styles["filter-row"]}>
                                    <label className={styles["filter-field"]}>
                                        {t("search.minDownloads")}
                                        <input
                                            type="number"
                                            min="0"
                                            aria-label={t("store.minDownloadsAria")}
                                            className={styles["filter-number"]}
                                            value={filters.minDownloads}
                                            onChange={(event) => updateFilter("minDownloads", event.target.value)}
                                        />
                                    </label>
                                    <label className={styles["filter-field"]}>
                                        {t("search.minRating")}
                                        <input
                                            type="number"
                                            min="0"
                                            max="10"
                                            step="0.1"
                                            aria-label={t("store.minRatingAria")}
                                            className={styles["filter-number"]}
                                            value={filters.minRating}
                                            onChange={(event) => updateFilter("minRating", event.target.value)}
                                        />
                                    </label>
                                </div>
                                <label className={styles["filter-field"]}>
                                    {t("search.dateFrom")}
                                    <input
                                        type="date"
                                        aria-label={t("search.dateFrom")}
                                        className={styles["filter-date"]}
                                        value={filters.dateFrom}
                                        onChange={(event) => updateFilter("dateFrom", event.target.value)}
                                    />
                                </label>

                                {availableTags.length > 0 && (
                                    <div className={styles["tag-chips"]}>
                                        {availableTags.map((tag) => (
                                            <button
                                                key={tag}
                                                type="button"
                                                className={`${styles["tag-chip"]} ${filters.tags.includes(tag) ? styles["tag-chip-active"] : ""}`}
                                                aria-pressed={filters.tags.includes(tag)}
                                                onClick={() => toggleTag(tag)}
                                            >
                                                {tag}
                                            </button>
                                        ))}
                                    </div>
                                )}

                                <label className={styles["filter-option"]}>
                                    <input
                                        type="checkbox"
                                        aria-label={t("store.onlyInstalled")}
                                        checked={filters.onlyInstalled}
                                        onChange={(event) => updateFilter("onlyInstalled", event.target.checked)}
                                    />
                                    {t("store.onlyInstalled")}
                                </label>

                                <button type="button" className={styles["filter-clear"]} onClick={clearFilters}>
                                    {t("search.clearAll")}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {status === "loading" && (
                <div className={styles["state-block"]}>
                    <p className={styles["state-text"]}>{t("store.loadingCatalog")}</p>
                </div>
            )}

            {status === "error" && (
                <div className={styles["state-block"]}>
                    <p className={styles["state-text"]}>{t("store.connError")}</p>
                </div>
            )}

            {status === "ready" && showProfiles && (
                visibleStudios.length > 0 || visibleProducers.length > 0 ? (
                    <>
                        {visibleStudios.length > 0 && (
                            <>
                                <h2 className={styles["section-heading"]}>Studios</h2>
                                <div className={styles["cards"]}>
                                    {visibleStudios.map((studio) => (
                                        <StudioCard
                                            key={studio.id}
                                            name={studio.name}
                                            logo={studio.logo}
                                            cover={studio.cover}
                                            accentcolor={studio.accentcolor}
                                            modCount={studio.modCount}
                                            tokens={tokens}
                                            onClick={() => {
                                                setViewingEntity({ kind: "studio", id: studio.id, name: studio.name });
                                                setSearchTerm(studio.name);
                                                commitSearch(studio.name);
                                                setSuggestionsOpen(false);
                                                setSuggestionIndex(-1);
                                            }}
                                        />
                                    ))}
                                </div>
                            </>
                        )}

                        {visibleProducers.length > 0 && (
                            <>
                                <h2 className={styles["section-heading"]}>Productores</h2>
                                <div className={styles["cards"]}>
                                    {visibleProducers.map((producer) => (
                                        <StudioCard
                                            key={producer.id}
                                            name={producer.name}
                                            logo={producer.logo}
                                            cover={producer.cover}
                                            accentcolor={producer.accentcolor}
                                            modCount={producer.modCount}
                                            tokens={tokens}
                                            onClick={() => {
                                                setViewingEntity({ kind: "producer", id: producer.id, name: producer.name });
                                                setSearchTerm(producer.name);
                                                commitSearch(producer.name);
                                                setSuggestionsOpen(false);
                                                setSuggestionIndex(-1);
                                            }}
                                        />
                                    ))}
                                </div>
                            </>
                        )}
                    </>
                ) : (
                    <div className={styles["state-block"]}>
                        <p className={styles["state-text"]}>
                            {trimmedSearch ? `Sin resultados para «${trimmedSearch}»` : "No hay estudios ni productores disponibles."}
                        </p>
                    </div>
                )
            )}

            {status === "ready" && viewingEntity && (
                entityMods.length > 0 ? (
                    <>
                        <h2 className={styles["section-heading"]}>{viewingEntity.name}</h2>
                        <div className={styles["cards"]}>
                            {entityMods.map((mod) => (
                                <Card
                                    key={mod.ID}
                                    cover={mod.m_cover}
                                    title={mod.m_name}
                                    author={authorLabel(mod)}
                                    downloads={mod.m_downloads}
                                    rating={mod.m_ratingAverage}
                                    releasedate={mod.m_releasedate}
                                    countdownBadge={mod.m_countdownbadge}
                                    update={getVisibleUpdate(mod)}
                                    accentcolor={mod.m_accentcolor}
                                    tokens={tokens}
                                    onClick={() => setSelectedMod(mod)}
                                    onContextMenu={canAdminister ? (event) => openModMenu(event, mod) : undefined}
                                />
                            ))}
                        </div>
                    </>
                ) : (
                    <div className={styles["state-block"]}>
                        <p className={styles["state-text"]}>
                            {filtersActive ? "No hay mods que coincidan con los filtros." : "Este perfil aún no tiene mods."}
                        </p>
                    </div>
                )
            )}

            {status === "ready" && searchMode === "name" && (
                filteredMods.length > 0 ? (
                    <div className={styles["cards"]}>
                        {filteredMods.map((mod) => (
                            <Card
                                key={mod.ID}
                                cover={mod.m_cover}
                                title={mod.m_name}
                                author={authorLabel(mod)}
                                downloads={mod.m_downloads}
                                rating={mod.m_ratingAverage}
                                releasedate={mod.m_releasedate}
                                countdownBadge={mod.m_countdownbadge}
                                update={getVisibleUpdate(mod)}
                                accentcolor={mod.m_accentcolor}
                                tokens={tokens}
                                onClick={() => setSelectedMod(mod)}
                                    onContextMenu={canAdminister ? (event) => openModMenu(event, mod) : undefined}
                            />
                        ))}
                    </div>
                ) : (
                    <div className={styles["state-block"]}>
                        <p className={styles["state-text"]}>
                            {trimmedSearch
                                ? `Sin resultados para «${trimmedSearch}»`
                                : "No hay mods que coincidan con los filtros."}
                        </p>
                    </div>
                )
            )}

            {adminError && (
                <p className={styles["state-text"]} role="alert">{adminError}</p>
            )}

            {modMenu && (
                confirmDeleteModId === String(modMenu.mod.ID) ? (
                    <ContextMenu
                        x={modMenu.x}
                        y={modMenu.y}
                        onClose={() => { setModMenu(null); setConfirmDeleteModId(null); }}
                        items={[
                            { key: "label", label: `¿Eliminar «${modMenu.mod.m_name}»?`, disabled: true },
                            {
                                key: "yes",
                                label: "Sí, eliminar mod",
                                danger: true,
                                onClick: () => handleDeleteMod(modMenu.mod)
                            },
                            {
                                key: "no",
                                label: "No",
                                onClick: () => setConfirmDeleteModId(null)
                            }
                        ]}
                    />
                ) : (
                    <ContextMenu
                        x={modMenu.x}
                        y={modMenu.y}
                        onClose={() => setModMenu(null)}
                        items={[
                            {
                                key: "ban-creator",
                                label: "Banear al creador",
                                disabled: !modMenu.mod.m_creatorusername,
                                title: modMenu.mod.m_creatorusername ? "" : "El creador no tiene cuenta en la PCN",
                                onClick: () => handleBanCreator(modMenu.mod)
                            },
                            {
                                key: "hide",
                                label: "Ocultar mod",
                                onClick: () => handleHideMod(modMenu.mod)
                            },
                            { key: "sep", separator: true, label: "" },
                            {
                                key: "delete",
                                label: "Eliminar mod",
                                danger: true,
                                onClick: () => setConfirmDeleteModId(String(modMenu.mod.ID))
                            }
                        ]}
                    />
                )
            )}

            {showModeratedMods && canAdminister && (
                <ModerationListModal
                    session={session}
                    profileUser={null}
                    kind="mod"
                    globalScope
                    onClose={() => setShowModeratedMods(false)}
                    onOpenMod={async (entry) => {
                        setShowModeratedMods(false);
                        try {
                            const res = await fetch(`${CREATOR_API}/mods/${encodeURIComponent(entry.targetId)}`);
                            if (!res.ok) {
                                setAdminError("Ese mod ya no existe en el catálogo.");
                                return;
                            }
                            const data = await res.json();
                            if (data?.item) {
                                setSelectedMod(data.item);
                            }
                        } catch {
                            setAdminError(t("store.adminOpenError"));
                        }
                    }}
                    onChanged={refreshStoreMods}
                />
            )}
        </>
    );
}

export default Store
