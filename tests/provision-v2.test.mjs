import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { agentFile, agentPath } from "./agent-root.mjs";

// v2 delega en v1. Cargar el módulo con un entorno aislado evita leer el pool
// real y permite probar el guard de claim y la salud de salidas sin red.
const { runItem } = await import(agentFile("provision/runner.mjs").href);
const { createStateStore } = await import(agentFile("provision/state/store.mjs").href);
const { makeInitialState, StageError, ERROR_CODES } = await import(agentFile("provision/contracts.mjs").href);
const { redactText, redactValue } = await import(agentFile("provision/util/redact.mjs").href);
const { createWorkerClient } = await import(agentFile("provision/control/worker-client.mjs").href);
const { loadConfig } = await import(agentFile("provision/config.mjs").href);

const require = createRequire(import.meta.url);
const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "prov-v1-"));
fs.writeFileSync(path.join(legacyDir, "proxies.txt"), "\n");
process.env.PROVISION_STATE_DIR = legacyDir;
process.env.PROVISION_PROXY_LIST_PATH = path.join(legacyDir, "proxies.txt");
process.env.PROVISION_PROXIES = [
    "http://exit1.test:8000",
    "http://exit2.test:8000",
    "http://exit3.test:8000"
].join(" ");
process.env.PROVISION_SIGNUP_ATTEMPTS_PER_CLAIM = "2";
const legacy = require(agentPath("provision-agent.cjs"));

let passed = 0;
function test(name, fn) {
  return Promise.resolve(fn()).then(() => { passed += 1; console.log(`ok - ${name}`); });
}

await test("redactText oculta secretos y correos", () => {
  const out = redactText("tsec_ABCDEFGHIJKLMNOPQRSTUVWXYZ abc@example.com Bearer xyz ticket=abc https://x.test?q=1");
  assert(!out.includes("tsec_"));
  assert(!out.includes("abc@example.com"));
  assert(!out.includes("Bearer xyz"));
  assert(out.includes("[redacted]"));
});

await test("redactValue oculta claves sensibles por nombre", () => {
  const out = redactValue({ password: "secret", nested: { token: "x" }, ok: 1 });
  assert.equal(out.password, "[redacted]");
  assert.equal(out.nested.token, "[redacted]");
  assert.equal(out.ok, 1);
});

await test("state store guarda y carga atómicamente", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prov-v2-"));
  const store = createStateStore({ stateDir: dir });
  const state = makeInitialState({ item: { id: "item-1", bucket: "prisma-mods-57", poolIndex: 57, attempts: 1, jobId: "job-1" } });
  store.save(state);
  const loaded = store.load("item-1");
  assert.equal(loaded.bucket, "prisma-mods-57");
  assert.equal(loaded.stage, "preflight");
});

await test("pipeline avanza etapas con mock stages", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prov-v2-"));
  const store = createStateStore({ stateDir: dir });
  const state = store.save(makeInitialState({ item: { id: "item-2", bucket: "b", poolIndex: 1, attempts: 0, jobId: "j" } }));
  const stages = [
    { name: "preflight", async run({ state }) { return { ...state, stage: "mailbox" }; } },
    { name: "mailbox", async run({ state }) { return { ...state, stage: "complete" }; } },
  ];
  const logs = [];
  const result = await runItem({
    stages,
    timeoutMs: 5000,
    ctx: { state, store, log: (...a) => logs.push(a) },
  });
  assert.equal(result.stage, "complete");
  assert(logs.some((l) => String(l[1]).includes("start preflight")));
});

await test("pipeline timeout produce StageError ITEM_TIMEOUT", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prov-v2-"));
  const store = createStateStore({ stateDir: dir });
  const state = store.save(makeInitialState({ item: { id: "item-3", bucket: "b", poolIndex: 1, attempts: 0, jobId: "j" } }));
  const stages = [{ name: "preflight", async run() { await new Promise((r) => setTimeout(r, 200)); return { stage: "preflight" }; } }];
  await assert.rejects(
    () => runItem({ stages, timeoutMs: 50, ctx: { state, store, log: () => {} } }),
    (err) => err instanceof StageError && err.code === ERROR_CODES.ITEM_TIMEOUT
  );
});

await test("worker client reintenta transitorio y no filtra secretos", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls < 3) throw new Error("fetch failed");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const client = createWorkerClient({ baseUrl: "https://example.test", token: "tok", fetchImpl, log: () => {} });
  const res = await client.next();
  assert.equal(res.ok, true);
  assert.equal(calls, 3);
});

await test("config v2 expone agentId y heartbeat", () => {
  const cfg = loadConfig({ PROVISION_AGENT_ID: "agent-test-1", PROVISION_LEASE_HEARTBEAT_MS: "30000" }, []);
  assert.equal(cfg.agentId, "agent-test-1");
  assert.equal(cfg.leaseHeartbeatMs, 30000);
  const cfg2 = loadConfig({}, []);
  assert.ok(typeof cfg2.agentId === "string" && cfg2.agentId.length > 5);
  assert.ok(cfg2.leaseHeartbeatMs >= 15000);
});

await test("makeInitialState conserva leaseToken y agentId", () => {
  const st = makeInitialState({ item: { id: "i1", jobId: "j1", bucket: "b1", poolIndex: 1, attempts: 0 }, agentId: "agent-x", leaseToken: "lease-y" });
  assert.equal(st.agentId, "agent-x");
  assert.equal(st.leaseToken, "lease-y");
});

await test("worker client next envía agentId y heartbeat envía leaseToken", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(JSON.stringify({ ok: true, item: { id: "i1", leaseToken: "ltok" } }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const client = createWorkerClient({ baseUrl: "https://example.test", token: "tok", fetchImpl, log: () => {} });
  await client.next({ agentId: "agent-1" });
  await client.heartbeat({ itemId: "i1", leaseToken: "ltok" });
  assert.ok(calls[0].url.includes("/api/admin/provision/next?agentId=agent-1"));
  assert.equal(calls[1].url, "https://example.test/api/admin/provision/heartbeat");
  assert.deepEqual(calls[1].body, { itemId: "i1", leaseToken: "ltok" });
});

await test("worker client marca 409 lease como no reintentable", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ error: "lease invalid" }), { status: 409, headers: { "Content-Type": "application/json" } });
  const client = createWorkerClient({ baseUrl: "https://example.test", token: "tok", fetchImpl, log: () => {} });
  await assert.rejects(
    () => client.heartbeat({ itemId: "i1", leaseToken: "bad" }),
    (err) => err instanceof StageError && err.code === ERROR_CODES.LEASE_EXPIRED && err.retryable === false
  );
});

await test("redactValue oculta leaseToken en estado", () => {
  const redacted = redactValue({ leaseToken: "secret-lease-token", agentId: "agent-1", bucket: "prisma-mods-57" });
  assert.equal(redacted.leaseToken, "[redacted]");
  assert.equal(redacted.agentId, "agent-1");
});

await test("guard de claim v1 permite un solo desenlace", () => {
  const guard = legacy.createClaimGuard();
  assert.doesNotThrow(() => guard.assertActive());
  guard.beginComplete();
  assert.equal(guard.finishing, true);
  assert.throws(() => guard.assertActive(), /claim finalizado/);
  guard.completeFailed();
  assert.equal(guard.finishing, false);
  guard.beginComplete();
  guard.completeDone();
  assert.equal(guard.terminal, true);
  assert.equal(guard.finishing, false);
});

await test("presupuesto de altas por claim se agota en v1", () => {
  const guard = legacy.createClaimGuard();
  const state = legacy.bindClaimState({}, guard);
  assert.equal(legacy.reserveSignupAttempt(state), 1);
  assert.equal(legacy.reserveSignupAttempt(state), 2);
  assert.throws(
    () => legacy.reserveSignupAttempt(state),
    (error) => error.signupBudgetExhausted === true && /presupuesto de altas agotado/.test(error.message)
  );
  guard.aborted = true;
  assert.throws(() => legacy.reserveSignupAttempt(state), /claim finalizado/);
});

await test("withItemTimeout respeta un reporte en vuelo antes de abortar", async () => {
  const guard = legacy.createClaimGuard();
  guard.reportPromise = Promise.resolve(true);
  const result = await legacy.withItemTimeout(
    new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 20)),
    5,
    "claim",
    guard
  );
  assert.equal(result.ok, true);
  assert.equal(guard.aborted, false);
});

await test("nextProxyRotation devuelve null cuando todas las salidas están muertas", () => {
  const state = {
    poolIndex: 0,
    proxyRotation: 0,
    poolGeneration: legacy.currentPoolGeneration(),
    deadExits: { 0: true, 1: true, 2: true }
  };
  assert.equal(legacy.nextProxyRotation("item-proxy", state), null);
  delete state.deadExits["1"];
  assert.equal(legacy.nextProxyRotation("item-proxy", state), 1);
});

await test("v2 delega en v1 con guard, timeout de config y heartbeat serializado", () => {
  const main = fs.readFileSync(agentFile("provision/main.mjs"), "utf8");
  assert(main.includes("legacy.createClaimGuard()"));
  assert(main.includes("legacy.guardedReportFailure("));
  assert(main.includes("config.itemTimeoutMs,"));
  assert(!main.includes("legacy.ITEM_TIMEOUT_MS"));
  assert(main.includes("let heartbeatChain = Promise.resolve()"));
  assert(main.includes("const stopHeartbeat = async () =>"));
  assert(main.includes("if (claim.aborted) continue;"));
});

console.log(`\n${passed} tests passed`);
