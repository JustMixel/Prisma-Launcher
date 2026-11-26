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

export async function startProvisionAgent({ maxItems = 1, workerUrl = "" } = {}) {
    if (!tauriReady()) return { started: false, pid: null, reason: "not-tauri" };
    const count = Math.max(1, Math.min(100, Math.trunc(Number(maxItems) || 1)));
    const pid = await invoke("start_provision_agent", { maxItems: count, workerUrl });
    return { started: true, pid: Number(pid) || null };
}

export async function stopProvisionAgent() {
    if (!tauriReady()) return false;
    return Boolean(await invoke("stop_provision_agent"));
}

export async function provisionAgentStatus() {
    if (!tauriReady()) return false;
    return Boolean(await invoke("provision_agent_status"));
}
