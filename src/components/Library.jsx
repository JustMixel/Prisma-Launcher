import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import LibraryCard from "./LibraryCard.jsx";
import ModSearchBar from "./ModSearchBar.jsx";
import AddLocalMod from "./AddLocalMod.jsx";
import RedeemProject from "./RedeemProject.jsx";
import ModPlayView from "./ModPlayView.jsx";
import ContextMenu from "./ContextMenu.jsx";
import { useDownloads } from "../context/DownloadsContext.jsx";
import { useModSearch } from "../hooks/useModSearch.js";
import { getSession } from "../utils/session.js";
import { CREATOR_API } from "../utils/creatorApi.js";
import { fetchOriginUpdates, originKey, originOf, resolveUpdateState } from "../utils/modOrigin.js";
import { fetchIgnoredUpdates, ignoreUpdate, ignoredUpdateKey, unignoreUpdate, updateIdentity } from "../utils/ignoredUpdates.js";
import { useServerConnection } from "../hooks/useServerConnection.js";
import { useLanguage } from "../hooks/useLanguage.js";
import { setModAssetInStore } from "../utils/modAssetsStore.js";
import styles from "./Library.module.css";

const PLAYTIME_KEY = "prisma-library-playtime";

function readPlaytimeVisible()
{
    try {
        return localStorage.getItem(PLAYTIME_KEY) !== "hidden";
    } catch {
        return true;
    }
}

function Library()
{
    const { t } = useLanguage();
    const { library, addToLibrary } = useDownloads();
    const [showAddForm, setShowAddForm] = useState(false);
    const [showRedeem, setShowRedeem] = useState(false);
    const [serverUpdates, setServerUpdates] = useState({});
    const [installedMods, setInstalledMods] = useState([]);
    const [selectedId, setSelectedId] = useState(null);
    const [showPlaytime, setShowPlaytime] = useState(readPlaytimeVisible);
    const [originData, setOriginData] = useState(() => ({ updates: new Map(), statuses: new Map() }));
    // Versiones ignoradas por el usuario (§4.2) y menú contextual de la card.
    const [ignoredUpdates, setIgnoredUpdates] = useState(() => new Set());
    const [updateMenu, setUpdateMenu] = useState(null);
    const { servers, activeServer, connectTo } = useServerConnection();
    const mergedLibraryRef = useRef([]);
    const session = getSession();

    function togglePlaytime()
    {
        setShowPlaytime((previous) => {
            const next = !previous;
            try {
                localStorage.setItem(PLAYTIME_KEY, next ? "visible" : "hidden");
            } catch {
                // almacenamiento no disponible
            }
            return next;
        });
    }

    useEffect(() => {
        let cancelled = false;

        async function fetchUpdates() {
            try {
                const response = await fetch(`${CREATOR_API}/mods`);
                if (!response.ok) {
                    throw new Error("Servidor no disponible");
                }
                const data = await response.json();
                if (cancelled || !Array.isArray(data)) {
                    return;
                }
                setServerUpdates(Object.fromEntries(
                    data.filter((mod) => mod.m_update).map((mod) => [mod.ID, mod.m_update])
                ));
            } catch {
                if (!cancelled) {
                    setServerUpdates({});
                }
            }
        }

        fetchUpdates();
        const intervalId = setInterval(fetchUpdates, 60000);
        return () => {
            cancelled = true;
            clearInterval(intervalId);
        };
    }, []);

    const loadInstalledMods = useCallback(async () => {
        try {
            const mods = await invoke("get_installed_mods");
            setInstalledMods(Array.isArray(mods) ? mods : []);
        } catch {
            // Sin manifest en disco: se conserva lo que ya estaba en memoria.
        }
    }, []);

    useEffect(() => {
        let cancelled = false;

        invoke("get_installed_mods")
            .then((mods) => {
                if (!cancelled) {
                    setInstalledMods(Array.isArray(mods) ? mods : []);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setInstalledMods([]);
                }
            });

        return () => { cancelled = true; };
    }, [library.length]);

    const mergedLibrary = useMemo(() => {
        const byId = new Map();
        library.forEach((item) => byId.set(String(item.id), item));
        installedMods.forEach((item) => {
            const key = String(item.id);
            byId.set(key, { ...(byId.get(key) || {}), ...item });
        });
        return Array.from(byId.values());
    }, [library, installedMods]);

    useEffect(() => {
        mergedLibraryRef.current = mergedLibrary;
    }, [mergedLibrary]);

    // Procedencia (small_notes Library): se consulta el catálogo de cada
    // reino de origen distinto al conectado para seguir mostrando el
    // badge de actualización aunque el usuario esté en otro reino.
    const originsSignature = useMemo(() => mergedLibrary
        .map((item) => originOf(item))
        .filter(Boolean)
        .map((origin) => `${origin.baseUrl}#${origin.modId}`)
        .sort()
        .join("|"), [mergedLibrary]);

    useEffect(() => {
        if (!originsSignature) {
            return undefined;
        }
        let cancelled = false;

        async function fetchOrigins() {
            const result = await fetchOriginUpdates(mergedLibraryRef.current, {
                currentBaseUrl: activeServer.baseUrl
            });
            if (!cancelled) {
                setOriginData(result);
            }
        }

        fetchOrigins();
        const intervalId = setInterval(fetchOrigins, 60000);
        return () => {
            cancelled = true;
            clearInterval(intervalId);
        };
    }, [originsSignature, activeServer.baseUrl]);

    function modKeyFor(item, origin) {
        return origin ? originKey(origin) : `${activeServer.baseUrl}#${item.id}`;
    }

    function rawResolveFor(item) {
        const origin = originOf(item);
        return resolveUpdateState({
            item,
            currentBaseUrl: activeServer.baseUrl,
            registeredBaseUrls: servers.map((server) => server.baseUrl),
            currentUpdate: serverUpdates[origin?.modId ?? item.id] ?? null,
            originUpdates: originData.updates,
            originStatuses: originData.statuses
        });
    }

    function isIgnored(item, resolved) {
        const identity = updateIdentity(resolved?.update);
        return Boolean(identity)
            && ignoredUpdates.has(ignoredUpdateKey(modKeyFor(item, resolved.origin), identity));
    }

    // La actualización ignorada para esa versión no muestra badge; si se
    // publica otra versión, vuelve sola (§4.2).
    function resolveFor(item) {
        const resolved = rawResolveFor(item);
        return isIgnored(item, resolved) ? { ...resolved, update: null } : resolved;
    }

    async function toggleIgnore(item, update) {
        if (!session?.token) {
            return;
        }
        const version = updateIdentity(update);
        if (!version) {
            return;
        }
        const modKey = modKeyFor(item, originOf(item));
        const key = ignoredUpdateKey(modKey, version);
        const wasIgnored = ignoredUpdates.has(key);
        try {
            if (wasIgnored) {
                await unignoreUpdate(modKey, version);
            } else {
                await ignoreUpdate(modKey, version);
            }
            setIgnoredUpdates((previous) => {
                const next = new Set(previous);
                if (wasIgnored) {
                    next.delete(key);
                } else {
                    next.add(key);
                }
                return next;
            });
        } catch (error) {
            console.error("No se pudo guardar la preferencia de actualización:", error);
        }
    }

    function handleSwitchToOrigin(origin) {
        const target = servers.find((server) => server.baseUrl === origin?.baseUrl);
        if (!target) {
            return;
        }
        connectTo(target);
        setTimeout(() => window.location.reload(), 500);
    }

    useEffect(() => {
        if (!session?.token) {
            return undefined;
        }
        let cancelled = false;
        fetchIgnoredUpdates()
            .then((set) => {
                if (!cancelled) {
                    setIgnoredUpdates(set);
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [session?.token]);

    const search = useModSearch(mergedLibrary, {
        getName: (item) => item.name,
        getSearchFields: (item, mode) => mode === "developer"
            ? [item.publisher, item.producer]
            : [item.name, item.publisher, item.producer],
        getTags: (item) => item.tags,
        getDownloads: (item) => item.downloads,
        getRating: (item) => item.rating,
        getDate: (item) => item.installedAt
    });

    if (showAddForm) {
        return (
            <AddLocalMod
                onBack={() => setShowAddForm(false)}
                onSave={(item) => {
                    addToLibrary({ libraryItem: item });
                    // Assets de la vista de juego/hover: quedan como
                    // personalizaciones del mod (slots de ModConfigPanel).
                    try {
                        if (item.background) {
                            setModAssetInStore(item.id, "background", item.background);
                        }
                        if (item.hoverImage) {
                            setModAssetInStore(item.id, "hoverImage", item.hoverImage);
                        }
                    } catch {
                        // Sin espacio en localStorage: el manifiesto conserva
                        // cover/hoverImage y la vista usa su fondo por defecto.
                    }
                    setShowAddForm(false);
                }}
            />
        );
    }

    if (showRedeem) {
        return (
            <RedeemProject
                onBack={() => setShowRedeem(false)}
                onRedeemed={(item) => {
                    addToLibrary({ libraryItem: item });
                    setShowRedeem(false);
                }}
            />
        );
    }

    const { filteredItems, tokens, trimmedSearch } = search;
    const suggestions = [...new Set(mergedLibrary.flatMap((item) => [item.name, item.publisher, item.producer]).filter(Boolean))];
    const selectedMod = mergedLibrary.find((item) => String(item.id) === String(selectedId)) || null;
    const selectedResolved = selectedMod ? resolveFor(selectedMod) : null;
    const updateMenuResolved = updateMenu ? rawResolveFor(updateMenu.item) : null;
    const updateMenuIgnored = updateMenu ? isIgnored(updateMenu.item, updateMenuResolved) : false;

    if (selectedMod) {
        return (
            <ModPlayView
                mod={selectedMod}
                update={selectedResolved?.update || null}
                updateState={selectedResolved?.state}
                origin={selectedResolved?.origin || null}
                onSwitchServer={selectedResolved?.origin ? () => handleSwitchToOrigin(selectedResolved.origin) : undefined}
                onBack={() => setSelectedId(null)}
                onSaved={loadInstalledMods}
            />
        );
    }

    return (
        <div className={styles["library"]}>
            <div className={styles["search-row"]}>
                <ModSearchBar
                    search={search}
                    suggestionsSource={suggestions}
                    onClearSearch={() => {}}
                />
                <div className={styles["actions-row"]}>
                    {session?.role === "tester" && (
                        <button className={styles["activate-btn"]} onClick={() => setShowRedeem(true)}>
                            {t("library.activateProject")}
                        </button>
                    )}
                    <button
                        className={styles["add-btn"]}
                        type="button"
                        onClick={togglePlaytime}
                        aria-pressed={!showPlaytime}
                        title={t("library.togglePlaytime")}
                    >
                        {showPlaytime ? t("library.hideHours") : t("library.showHours")}
                    </button>
                    <button className={styles["add-btn"]} onClick={() => setShowAddForm(true)}>
                        {t("library.add")}
                    </button>
                </div>
            </div>

            {filteredItems.length > 0 ? (
                <div className={styles["cards"]}>
                    {filteredItems.map((item) => {
                        const resolved = resolveFor(item);
                        return (
                            <LibraryCard
                                key={item.id}
                                item={item}
                                update={resolved.update}
                                updateState={resolved.state}
                                originName={resolved.origin?.serverName}
                                tokens={tokens}
                                showPlaytime={showPlaytime}
                                onClick={() => setSelectedId(item.id)}
                                onContextMenu={(event) => {
                                    event.preventDefault();
                                    setUpdateMenu({ x: event.clientX, y: event.clientY, item });
                                }}
                            />
                        );
                    })}
                </div>
            ) : (
                <div className={styles["state-block"]}>
                    <p className={styles["state-text"]}>
                        {trimmedSearch
                            ? t("library.emptySearch", { query: trimmedSearch })
                            : t("library.empty")}
                    </p>
                </div>
            )}

            {updateMenu && session?.token && updateMenuResolved?.update && (
                <ContextMenu
                    x={updateMenu.x}
                    y={updateMenu.y}
                    onClose={() => setUpdateMenu(null)}
                    items={[{
                        key: "ignore-update",
                        label: updateMenuIgnored
                            ? t("library.unignoreUpdate")
                            : t("library.ignoreUpdate", { version: updateIdentity(updateMenuResolved.update) }),
                        onClick: () => toggleIgnore(updateMenu.item, updateMenuResolved.update)
                    }]}
                />
            )}
        </div>
    );
}

export default Library
