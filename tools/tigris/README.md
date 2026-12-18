# tools/tigris — agente de aprovisionamiento de cuentas Tigris

Automatización del alta de cuentas Tigris (5 GB por cuenta, un bucket cada una)
para alimentar el pool del Worker. Vive acá el mapeo y el agente; las
credenciales NO se guardan en el repo.

## Mapeo del alta (verificado con las sondas del 18/12)

| Paso | Dónde | Evidencia |
|---|---|---|
| Entrada | `https://console.storage.dev` | redirige a la consola Next.js |
| Login/registro | `https://auth.storage.tigrisdata.io/u/login?state=…` | Auth0 Universal Login (client_id `9sFL7urUZ84s0517YVAWQhkb0mAK2KuW`) |
| Alta | `/u/signup` → «Sign up with email» | formulario con `email`, `password`, `state` oculto |
| Captcha | Cloudflare Turnstile | iframe `challenges.cloudflare.com/...turnstile...`, sitekey `0x4AAAAAACwSuI5jPtwnNwc5` |
| Alternativas | Google, GitHub, Fly.io | botones del login/registro |
| Verificación | correo de Auth0 | buzón temporal con enlace de confirmación |
| Consola | `console.storage.dev` | organización → bucket → access keys |
| Bucket | `/to_<org>/buckets` → «Create bucket» | creado `prisma-mods-1797583543` |
| Access key | `/to_<org>/accesskeys` → «Create new access key» | key `tid_qYtx…` guardada en el almacén |
| Permisos | `/to_<org>/iampolicy` → «Create new IAM policy» → vincular a la key | policy `s3:*` sobre el bucket; verificación S3 OK |

### Verificación real (18/12)

Con las credenciales guardadas: `PutObject` + `HeadObject` + `DeleteObject` contra
`https://t3.storage.dev` → **OK** (`bucket=prisma-mods-1797583543 bytes=19`).
Sin la policy vinculada la misma key daba `AccessDenied`, por eso el flujo del
agente incluye crear y vincular la policy antes de verificar.

### Bloqueo conocido

Turnstile es el único paso que no es automatizable "gratis": o el widget se
resuelve solo en un navegador real (a veces pasa en modo managed), o se usa un
servicio de resolución con API key. El agente debe aceptar las dos vías por
configuración (`captcha.provider`, `captcha.apiKeyEnv`).

## Sondas

```powershell
cd tools/tigris
npm install            # playwright-core
node probe-console.mjs        # login: URLs, red, texto
node probe-signup.mjs         # formulario de alta
node probe-email-signup.mjs   # captcha del alta por correo
```

Salidas en `out/` (`*-probe.json`, capturas). `node_modules` y `out` no se commitean.

## Configuración

`config.example.json` es la plantilla: cópiala como `config.json` (gitignoreado) y
ajústala una vez. El agente corre desde ahí sin intervención:

```powershell
cd tools/tigris
npm install
node agent.mjs --accounts=2        # --no-worker para no registrar en el pool
```

Flujo por cuenta (todo automático): buzón temp.tf → alta Auth0 → verificación por
correo → access key → bucket creado por la key → IAM policy creada y vinculada a
una key de trabajo → verificación S3 real → guardado legible → alta en el pool
del Worker. Cada paso se anota en el almacén; si algo falla queda `failed` con
`lastError` y se puede reintentar la cuenta.

Corrida de referencia (18/12): `[agent] resumen: 1/1 cuentas aprovisionadas`
con `verificación S3 OK` y `registrada en el pool del Worker`.

## Credenciales

Cada cuenta creada se guarda legible (JSON con sangría) en
`%APPDATA%\.prisma\tigris-accounts.json` mediante `credentialsStore.mjs`, para
revisiones futuras. Nunca en el repo ni en el chat.
