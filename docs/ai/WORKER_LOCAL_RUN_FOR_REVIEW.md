# Worker local — registro para revisión externa

Este resumen es autocontenido: la IA receptora no tiene acceso a los archivos. No incluye credenciales, correos, tokens ni valores de `.env`.

## Contexto mínimo

Proyecto: launcher Tauri + Worker de Cloudflare + D1 + Tigris. El Worker firma lecturas, gestiona subidas y administra el aprovisionamiento de buckets privados. La ruta crítica bajo revisión es `/api/admin/provision/*`, especialmente `/next`, `/complete`, `/fail` y `/status`.

Cambios locales recientes todavía no desplegados:

- Expiración de claims por `lease_expires_at <= now`; la regla antigua de 30 min queda sólo para filas sin lease.
- Heartbeat de 45 s con lease de 300 s; el heartbeat vive fuera de `processItem()`.
- `nextPoolIndex` persistido como piso antes de encolar el siguiente item en `/complete`; `/fail` reutiliza la misma regla.
- Agente con preflight de Turnstile como primera puerta: sin API/iframe o sin `sitekey` descarta la salida; si hay `sitekey` pero no aparece token natural, usa solver local opcional (`cfast`/`generic2captcha`) en localhost y lo inyecta en `input[name="captcha"]` sin forzar clic. También conserva rotación razonada de salida/buzón y sonda privada del bucket por HTTP `403`.

## Comandos ejecutados

1. Inicialización de D1 local:

```powershell
npx wrangler d1 execute prisma-launcher --local --persist-to <directorio-temporal> --file worker/schema.sql --yes
```

Resultado: `27 commands executed successfully`, todas las sentencias con `success: true`.

2. Arranque del Worker:

```powershell
npx wrangler dev --local --port 8799 --persist-to <directorio-temporal>
```

Resultado final: `Ready on http://127.0.0.1:8799`.

3. Pruebas funcionales del Worker:

```powershell
npm run test:worker
```

Resultado: sin errores, sin mensajes `❌`, sin `failed` y sin stack traces.

## Errores encontrados

### 1. Fallo del primer arranque por comillas en la ruta de persistencia

Mensaje relevante, con la ruta personal redactada:

```text
X [ERROR] The entry-point file at "<ruta-temporal-con-espacio>" was not found.

This might mean that your entry-point file needs to be generated (which is the general case when a framework is being used).
If that's the case please run your project's build command and try again.
```

Causa: el proceso se lanzó con `Start-Process` y el argumento `--persist-to <ruta con espacios>` llegó dividido. Wrangler interpretó el resto de la ruta como archivo de entrada. No fue un error del Worker.

Corrección: pasar el argumento completo entre comillas, por ejemplo `--persist-to "<ruta-temporal-con-espacio>"`. Tras corregirlo, el Worker arrancó y contestó todas las sondas.

### 2. Aviso no bloqueante de Wrangler

```text
⛅️ wrangler 4.168.0 (update available 4.169.0)
```

No afectó la ejecución.

### 3. Observación sobre secretos locales

Wrangler informó:

```text
Using secrets defined in .env
```

No se imprimieron valores. Es entorno local; la restricción del proyecto exige que las credenciales no aparezcan en chat, código, frontend ni commits.

## Sondas HTTP ejecutadas

Todas con `Origin: http://localhost:5173`.

| Solicitud | Resultado |Lectura |
|---|---:|---|
| `GET /health` | `200` | `{"ok":true,"service":"prisma-storage"}` |
| `GET /nope` | `404` | Respuesta esperada de ruta inexistente |
| `GET /api/auth/me` | `401` | Sin token; esperado |
| `GET /api/admin/provision/status` | `401` | Sin token; esperado |
| `OPTIONS /health` | `204` | Preflight CORS esperado |

Logs del Worker durante las sondas:

```text
GET /health 200 OK
GET /health 200 OK
GET /nope 404 Not Found
GET /api/auth/me 401 Unauthorized
GET /api/admin/provision/status 401 Unauthorized
OPTIONS /health 204 No Content
```

No hubo `INTERNAL_ERROR`, stack traces ni fallos de binding D1.

## Estado de bindings mostrado por Wrangler

- `env.DB (prisma-launcher)`: D1 Database, modo local.
- Variables visibles: `PUBLIC_BASE_URL`, `TIGRIS_ENDPOINT`, `TIGRIS_REGION`, `TIGRIS_BUCKET`, `DATABASE_URL`, `ALLOWED_ORIGINS` y `VITE_STORAGE_WORKER_URL` marcada como `(hidden)`.

No se mostraron valores de secretos.

## Conclusión

El Worker local arranca y responde. No apareció ningún error interno de aplicación. El único error fue de invocación del proceso, causado por una ruta con espacios, y ya quedó corregido.

Lo que no se cubrió en esta corrida: rutas autenticadas de aprovisionamiento. Requieren sesión Founder y no se usaron secretos reales para imprimir respuestas. Las pruebas funcionales cubren `/next`, `/complete`, `/fail`, lease vencido, legacy sin lease y tres completados consecutivos, pero el deploy remoto sigue pendiente.

## Punto concreto para revisión externa

Con el código actual, ¿puede `/status` divergir de la cola si un crash ocurre entre `persistPoolIndexFloor()` y `advanceProvisionJob()`? La hipótesis local es que no: el índice queda adelantado, no hay item encolado y el siguiente ciclo continúa desde ese piso sin reciclar índices. También interesa confirmar que expirar un running por lease y reclamarlo con backoff no rompe el invariante de un solo item `pending`/`running` por job.
