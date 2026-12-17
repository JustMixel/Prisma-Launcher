// Control del agente local de aprovisionamiento. El Worker coordina los jobs;
// este proceso hace el alta en Tigris y reporta /complete. Sin Tauri no hay
// agente que iniciar: el Worker sigue encolando, pero nadie reclama los items.

import { invoke } from "@tauri-apps/api/core";

function tauriReady() {
    return Boolean(typeof globalThis !== "undefined" && globalThis.__TAURI_INTERNALS__);
}

export function provisionAgentAvailable() {
    return tauriReady();
}

export async function startProvisionAgent({ maxItems = 1, workerUrl = "", mode = "loop" } = {}) {
    if (!tauriReady()) return { started: false, pid: null, reason: "not-tauri" };
    const count = Math.max(1, Math.min(100, Math.trunc(Number(maxItems) || 1)));
    const runMode = mode === "once" ? "once" : "loop";
    const pid = await invoke("start_provision_agent", { maxItems: count, workerUrl, mode: runMode });
    return { started: true, pid: Number(pid) || null, mode: runMode };
}

export async function stopProvisionAgent() {
    if (!tauriReady()) return false;
    return Boolean(await invoke("stop_provision_agent"));
}

export async function provisionAgentStatus() {
    if (!tauriReady()) return false;
    return Boolean(await invoke("provision_agent_status"));
}

export async function provisionProxyCount() {
    if (!tauriReady()) return 0;
    return Number(await invoke("provision_proxy_count")) || 0;
}

export async function saveProvisionProxies(contents) {
    if (!tauriReady()) return 0;
    return Number(await invoke("save_provision_proxies", { contents: String(contents || "") })) || 0;
}

export async function readProvisionProxies() {
    if (!tauriReady()) return "";
    return String(await invoke("read_provision_proxies") || "");
}

// El buscador corre en Rust con un hilo aparte porque tarda decenas de
// segundos: descarga listas, valida con CONNECT real y reescribe el archivo.
export async function harvestProvisionProxies({ limit = 12, probe = 400, timeoutSecs = 6 } = {}) {
    if (!tauriReady()) return { ok: false, alive: 0, written: 0, reason: "not-tauri" };
    const count = Math.max(1, Math.min(40, Math.trunc(Number(limit) || 12)));
    const probes = Math.max(10, Math.min(800, Math.trunc(Number(probe) || 400)));
    const timeout = Math.max(3, Math.min(20, Math.trunc(Number(timeoutSecs) || 6)));
    return invoke("harvest_provision_proxies", { limit: count, probe: probes, timeoutSecs: timeout });
}
