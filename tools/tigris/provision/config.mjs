import crypto from "node:crypto";
import path from "node:path";

export function loadConfig(env = process.env, argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const stateDir = env.PROVISION_STATE_DIR || "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-agent";
  return {
    mode: args.loop ? "loop" : "once",
    maxItems: Math.max(1, Math.min(100, Number(args.maxItems || 1))),
    pollMs: Math.max(1000, Number(args.pollMs || 1000)),
    baseUrl: env.STORAGE_WORKER_URL || "https://prisma-launcher-storage.erickcj2014.workers.dev",
    secretsPath: env.WORKER_SECRETS_PATH || "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\worker-secrets.json",
    stateDir,
    logFile: path.join(stateDir, "agent-v2.log"),
    itemTimeoutMs: Math.max(120000, Math.min(1800000, Number(env.PROVISION_ITEM_TIMEOUT_MS) || 900000)),
    requireProxy: String(env.PROVISION_REQUIRE_PROXY || "1") !== "0",
    proxyListPath: env.PROVISION_PROXY_LIST_PATH || "F:\\Games\\Zelda Remake\\Triforce\\Temp\\opencode\\provision-proxies.txt",
    agentId: String(env.PROVISION_AGENT_ID || `v2-${crypto.randomUUID()}`).slice(0, 120),
    leaseHeartbeatMs: Math.max(15000, Math.min(300000, Number(env.PROVISION_LEASE_HEARTBEAT_MS) || 45000)),
    v2: String(env.PROVISION_AGENT_V2 || "0") === "1",
  };
}

function parseArgs(argv) {
  const out = { loop: false, maxItems: 1, pollMs: 1000 };
  for (const arg of argv) {
    if (arg === "--loop") out.loop = true;
    if (arg === "--once") out.loop = false;
    if (arg.startsWith("--max-items=")) out.maxItems = Number(arg.split("=")[1]);
    if (arg.startsWith("--poll-ms=")) out.pollMs = Number(arg.split("=")[1]);
  }
  return out;
}
