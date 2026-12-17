# Rediseño modular del aprovisionamiento

Estado: propuesta de implementación. No reemplaza el agente actual hasta que el runner nuevo pase pruebas y corrida controlada 1-a-1.

## Objetivo

Cumplir el flujo:

`buzón temporal -> nueva cuenta Tigris -> bucket privado -> access key -> registro en Worker`

con una arquitectura modular, auditable y resistente a colisiones entre launcher/UI/Tauri/agente local y Worker Cloudflare.

## Hallazgos de investigación

### Flujo actual

- Control plane: `worker/src/provision.js` + `worker/src/repository.js` + D1 `worker/schema.sql`.
- Agente local: `tools/tigris/provision-agent.cjs` (Playwright + Node). Ejecuta signup/verificación/console/bucket/key y reporta `/complete` o `/fail`.
- UI/Tauri: `src/components/PrismaStorageManager.jsx`, `src/utils/fileserver/provisionAgent.js`, `src-tauri/src/lib.rs`.
- El agente actual es monolítico: estado, mailbox, browser, Tigris console, reporte al Worker y recuperación viven en un solo archivo con acoplamiento implícito.

### Dos planos que no deben colisionar

1. **Worker Cloudflare (control plane)**: decide cola, claims, reintentos, reconciliación, persistencia D1, auditoría.
2. **Agente local (data plane)**: ejecuta el trabajo del navegador/API externa y reporta resultado. No debe decidir scheduling global ni mutar estado fuera de su contrato.

La UI/Tauri solo puede iniciar/detener/observar; nunca debe competir con el scheduler del Worker ni auto-revivir en loop.

### Errores documentados que el rediseño debe absorber

De `docs/PROVISIONING_ERRORS.md` y `docs/SESION_15_CUENTAS.md` (E-01..E-36c):

- **Signup/Auth0/UI**: sin `#email`, state perdido, navegación interrumpida, sesión previa, Turnstile sin token, feedback oculto, rate limit IP, password no aceptada por React/Auth0.
- **Verificación**: buzón expirado, 404/429/503, correo no llega, enlace no reconocido, ventana agotada.
- **Console/org**: consola rota `something went wrong / invalid request`, bucle sin `/to_`, onboarding de org, handler de org tocando auth/password.
- **Bucket/keys**: bucket no confirmado por falso positivo de modal, namespace global ocupado, selector de rol equivocado, `Update` deshabilitado.
- **Control plane**: agente muerto con claim vivo, reporte `/fail` o `/next` transitorio tumba agente, rogues `--loop`, watchdog/UI auto-spawn, `/status` mutante, falta lease/heartbeat.
- **Infra**: proxy muerto contaminaba mailbox/worker; browser throttling por minimizado.

### Hallazgo externo

Tigris expone Partner Integrations API para provisionar org/bucket/key en un solo flujo, pero es una ruta partner-gated. No se asume disponible para esta cuenta. El rediseño debe soportar un proveedor de aprovisionamiento intercambiable, de modo que el proveedor browser actual pueda reemplazarse por API cuando exista acceso.

## Arquitectura propuesta

### 1) Runner delgado + pipeline de etapas

El agente nuevo no implementa lógica de negocio en `main`. `main` solo: carga config, adquiere identidad de agente, pide trabajo, ejecuta pipeline, reporta, espera.

```
tools/tigris/provision/
  runner.mjs                # loop 1-a-1, señales, watchdog local, heartbeat
  cli.mjs                   # parse args, modo once/loop
  config.mjs                # env/defaults/paths/validación
  contracts.mjs             # tipos/shape de estado, errores, eventos
  state/
    store.mjs               # load/save/redact/migrate atómico
    schema.mjs              # versión y validación de estado
  control/
    worker-client.mjs       # /next,/complete,/fail,/heartbeat con retry aislado
    lease.mjs               # agentId, leaseToken, heartbeat, renew
  providers/
    mailbox/
      index.mjs             # interfaz común
      mailtm.mjs
      tempmail-org.mjs
      guerrilla.mjs
      dropmail.mjs
      tempmail-lol.mjs
    tigris/
      index.mjs             # interfaz común
      browser-console.mjs   # implementación actual Playwright
      partner-api.mjs       # stub futuro, no activo
  stages/
    00-preflight.mjs
    10-mailbox.mjs
    20-signup.mjs
    30-verify-email.mjs
    40-console-org.mjs
    50-bucket.mjs
    60-access-key.mjs
    70-complete.mjs
  diagnostics/
    logger.mjs              # log redactado estructurado
    snapshots.mjs           # diagnósticos seguros (sin secretos)
  util/
    retry.mjs
    timeout.mjs
    proxy.mjs
    redact.mjs
```

### 2) Contrato de etapa

Cada etapa es un módulo puro respecto al runner:

```js
export const stage = {
  name: "verify-email",
  canRun(state) { return state.stage === "verify-email"; },
  async run(ctx) { /* devuelve patch de estado o transición */ },
  classifyError(error) { /* retryable | fatal | blocked | stale-claim */ },
};
```

`ctx` contiene solo dependencias explícitas:

- `state`: estado tipado del item.
- `item`: claim del Worker.
- `browser`: sesión Playwright, si la etapa lo requiere.
- `mailbox`: proveedor seleccionado por interfaz.
- `tigris`: proveedor Tigris seleccionado por interfaz.
- `worker`: cliente control-plane.
- `log`, `diag`, `signal`, `now`.
- `config`: inmutable.

Ninguna etapa lee globals mutables salvo a través de `ctx`. Ninguna etapa toca D1 directamente.

### 3) Estado versionado y atómico

Archivo por item: `state/items/<itemId>.json`. Escritura atómica: temp + rename. Versión `schemaVersion`.

Campos mínimos:

```json
{
  "schemaVersion": 1,
  "itemId": "...",
  "jobId": "...",
  "poolIndex": 57,
  "bucket": "prisma-mods-57",
  "stage": "mailbox|signup|verify-email|console-org|bucket|access-key|complete|failed|blocked",
  "attempt": 1,
  "agentId": "...",
  "leaseToken": "...",
  "mailbox": { "provider": "mail-tm", "address": "...", "tokenRef": "local", "createdAt": "..." },
  "signup": { "status": "sent|verified|pending", "lastErrorClass": null },
  "console": { "orgSlug": null, "lastRoute": "host/path" },
  "bucket": { "created": false, "private": false },
  "accessKey": { "created": false, "roleGranted": false, "keyName": null },
  "diagnostics": { "lastSafe": {} },
  "timestamps": { "createdAt": "...", "updatedAt": "...", "stageStartedAt": "..." }
}
```

Secretos sensibles (`password`, `mailboxToken`, `secretAccessKey`) se guardan en vault local separado o cifrados por archivo, con referencia en el estado. El estado siempre es redactable para logs.

### 4) Control plane con lease

Extensión Worker/D1 (fase 2, compatible):

- `provision_items`: `agent_id`, `lease_token`, `heartbeat_at`, `lease_expires_at`.
- `/next` entrega lease.
- `/heartbeat` renueva lease; rechaza lease inválido/expirado.
- `/complete` y `/fail` requieren `leaseToken` vigente para el item.
- `/revive` solo libera leases expirados; no toca leases vivas.
- `/status` deja de mutar; reconciliación corre en endpoint/job interno explícito.

Mientras la fase 2 no exista, el runner nuevo usa el contrato actual pero con guardas locales: lock de runner, lock por item/profile, no auto-spawn, no loop implícito.

### 5) Errores como clases, no strings sueltas

```js
class StageError extends Error {
  constructor({ stage, code, message, retryable, blocked, diagnostics }) {}
}
```

Códigos estables:

- `MAILBOX_IP_BLOCK`, `MAILBOX_EXPIRED`, `MAILBOX_RATE_LIMIT`, `MAILBOX_TIMEOUT`
- `SIGNUP_FORM_MISSING`, `SIGNUP_PASSWORD_REJECTED`, `SIGNUP_RATE_LIMIT`, `SIGNUP_TURNSTILE_TIMEOUT`
- `VERIFY_LINK_MISSING`, `VERIFY_TIMEOUT`
- `CONSOLE_BROKEN`, `CONSOLE_ORG_MISSING`, `CONSOLE_AUTH_LOOP`
- `BUCKET_NAME_TAKEN`, `BUCKET_UNCONFIRMED`, `KEY_ROLE_NOT_APPLIED`
- `WORKER_TRANSIENT`, `LEASE_EXPIRED`, `ITEM_TIMEOUT`

El runner decide por `code/retryable/blocked`, no por regex dispersas en el flujo principal.

### 6) Diagnóstico seguro por diseño

Cada etapa puede emitir `diag.safe`:

- longitudes, booleans, códigos HTTP, rutas `host/path`, selectores presentes, estados DOM resumidos.
- prohibido: valores de password, tokens, emails completos, keys, firmas, URLs con query.

`logger.mjs` aplica redacción central antes de escribir.

### 7) Separación de proveedores

Mailbox y Tigris son interfaces. El flujo de negocio no conoce tempmail/mail.tm/Auth0 DOM salvo dentro del proveedor.

Interfaz mailbox:

```js
createInbox(ctx) -> { provider, address, tokenRef, meta }
waitForMessage(tokenRef, predicate, timeoutMs, ctx) -> { messageRef, meta }
fetchMessage(tokenRef, messageRef, ctx) -> { subject, text, html }
closeInbox(tokenRef, ctx)
classifyError(err) -> code
```

Interfaz Tigris:

```js
signup(ctx, identity) -> { status }
verifyEmail(ctx, verification) -> { status }
ensureOrg(ctx, identity) -> { orgSlug }
ensureBucket(ctx, orgSlug, bucket) -> { bucket }
ensureAccessKey(ctx, orgSlug, bucket, keyName) -> { accessKeyId, secretRef }
```

El proveedor `browser-console` implementa la interfaz con Playwright. `partner-api` queda como stub con `capabilities()`.

## Plan de implementación

### Fase 0 - Contención (ya iniciada)

- Sin auto-spawn UI. Runner único 1-a-1. `revive` manual/controlado. Diagnóstico seguro de signup.

### Fase 1 - Esqueleto modular sin cambiar contrato Worker

1. Crear `tools/tigris/provision/` con runner, contratos, logger, store atómico, cliente Worker.
2. Extraer mailbox providers a módulos con interfaz común.
3. Extraer etapa signup/verify/console/bucket/key del agente actual, preservando comportamiento.
4. Añadir tests unitarios por etapa con fixtures/mocks (sin navegador real).
5. Mantener `tools/tigris/provision-agent.cjs` como wrapper de compatibilidad que delega al runner nuevo detrás de flag `PROVISION_AGENT_V2=1`.

### Fase 2 - Lease/heartbeat en Worker

1. Migración D1: columnas lease/heartbeat.
2. Endpoints: `/heartbeat`, validación de lease en `/complete,/fail`.
3. `/status` read-only; reconciliación explícita.
4. UI muestra lease/heartbeat/agentId.

### Fase 3 - Robustez de signup

1. Instrumentación segura ya agregada.
2. Estrategia de input por capacidades: `fill` -> `type` -> eventos DOM -> verificación.
3. Detección de campo real de password por rol/label/atributos, no solo selector fijo.
4. Captura de `aria-invalid`, `aria-describedby`, hints visibles, y estado post-submit.
5. Si Auth0 rechaza por validación fantasma, reabrir form limpio con state nuevo antes de rotar buzón.

### Fase 4 - Sustitución controlada

1. Correr v2 en 1-a-1 para 57/52.
2. Comparar métricas con v1: tiempo por etapa, tasa de fallo por código, reintentos.
3. Retirar v1 solo cuando v2 complete corrida corta sin regresión.

## Reglas de no colisión

- Un solo runner dueño del proceso local. Lockfile con PID + cmdline + agentId.
- Un item = un profile = un lock. Nunca borrar locks de otro profile activo.
- UI no auto-spawn, no auto-revive, no stop/start en guardar config.
- Tauri solo expone start/stop/status; no decide cola.
- Worker es la única fuente de verdad de cola/estado.
- Agent nunca avanza dos items en paralelo salvo diseño explícito futuro con leases independientes.
- Logs y estado: redacción central obligatoria; secretos fuera del JSON visible.

## Criterio de aceptación

- 57 y 52 completan en 1-a-1 sin intervención manual, o fallan con código/clase diagnóstica suficiente y sin corromper cola.
- Ningún proceso rogue puede reclamar/avanzar trabajo si el runner/lease no es dueño.
- Reintentar/guardar salidas/cambiar tab no lanza agentes extra.
- Un fallo de mailbox no tumba el control plane; un fallo de Worker no corrompe el estado local.
- Tests cubren contratos de etapa, redacción, lease, y transiciones de estado.