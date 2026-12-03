import fs from "node:fs";
import path from "node:path";

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export function acquireLock({ stateDir, name = "provision-v2", meta = {} }) {
  const lockDir = path.join(stateDir, "locks");
  fs.mkdirSync(lockDir, { recursive: true });
  const lockFile = path.join(lockDir, `${name}.lock.json`);
  const payload = {
    pid: process.pid,
    name,
    createdAt: new Date().toISOString(),
    ...meta,
  };

  const tryWrite = () => {
    const fd = fs.openSync(lockFile, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8" });
    } finally {
      fs.closeSync(fd);
    }
  };

  try {
    tryWrite();
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    let existing = null;
    try { existing = JSON.parse(fs.readFileSync(lockFile, "utf8")); } catch {}
    const existingPid = Number(existing?.pid);
    if (pidAlive(existingPid)) {
      const err = new Error(`lock ocupado por pid ${existingPid}`);
      err.code = "LOCK_HELD";
      err.lock = existing;
      throw err;
    }
    try { fs.unlinkSync(lockFile); } catch {}
    tryWrite();
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      const current = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      if (Number(current?.pid) === process.pid) fs.unlinkSync(lockFile);
    } catch {}
  };

  process.once("exit", release);
  process.once("SIGINT", () => { release(); process.exit(130); });
  process.once("SIGTERM", () => { release(); process.exit(143); });

  return { lockFile, release, payload };
}
