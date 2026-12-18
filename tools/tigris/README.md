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

`config.example.json` es la plantilla que el usuario completa una vez; el
agente corre desde ahí sin intervención (`agent.mjs`).

## Credenciales

Cada cuenta creada se guarda legible (JSON con sangría) en
`%APPDATA%\.prisma\tigris-accounts.json` mediante `credentialsStore.mjs`, para
revisiones futuras. Nunca en el repo ni en el chat.
