import fs from "node:fs";
import path from "node:path";
import { redactText, redactValue } from "../util/redact.mjs";

export function createLogger({ stateDir, fileName = "agent-v2.log", maxBytes = 200 * 1024 }) {
  const logFile = path.join(stateDir, fileName);

  function rotateIfNeeded() {
    try {
      if (!fs.existsSync(logFile)) return;
      const { size } = fs.statSync(logFile);
      if (size <= maxBytes) return;
      const prev = `${logFile}.1`;
      if (fs.existsSync(prev)) fs.unlinkSync(prev);
      fs.renameSync(logFile, prev);
    } catch {}
  }

  function write(line) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      rotateIfNeeded();
      fs.appendFileSync(logFile, line + "\n", { encoding: "utf8", mode: 0o600 });
    } catch {}
  }

  function log(stage, message, meta = null) {
    const ts = new Date().toISOString();
    const safeMessage = redactText(message);
    const safeMeta = meta == null ? "" : ` ${JSON.stringify(redactValue(meta))}`;
    const line = `${ts} [${redactText(stage)}] ${safeMessage}${safeMeta}`;
    console.log(`[provision:v2] ${line}`);
    write(line);
  }

  return { log, logFile };
}
