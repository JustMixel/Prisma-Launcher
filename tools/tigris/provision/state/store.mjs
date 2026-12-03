import fs from "node:fs";
import path from "node:path";
import { redactValue } from "../util/redact.mjs";

export function createStateStore({ stateDir }) {
  const itemsDir = path.join(stateDir, "state", "items");
  fs.mkdirSync(itemsDir, { recursive: true });

  function fileFor(itemId) {
    const safe = String(itemId).replace(/[^a-zA-Z0-9_-]/g, "");
    return path.join(itemsDir, `${safe}.json`);
  }

  function load(itemId) {
    const file = fileFor(itemId);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  }

  function save(state) {
    if (!state?.itemId) throw new Error("state.itemId requerido");
    const file = fileFor(state.itemId);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const next = { ...state, timestamps: { ...(state.timestamps || {}), updatedAt: new Date().toISOString() } };
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
    return next;
  }

  function patch(itemId, fn) {
    const current = load(itemId);
    if (!current) throw new Error(`estado no encontrado: ${itemId}`);
    const next = fn(structuredClone(current));
    return save(next);
  }

  function redactForLog(state) {
    return redactValue(state);
  }

  return { load, save, patch, fileFor, redactForLog };
}
