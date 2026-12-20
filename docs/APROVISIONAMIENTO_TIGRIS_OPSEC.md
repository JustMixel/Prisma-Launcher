# Aprovisionamiento Tigris — OPSEC frente a la administración

> Contexto: `tools/tigris/provision-agent.cjs` en modo `PROVISION_ORG_PER_ITEM`
> (una organización nueva por bucket bajo una identidad existente) y el pool del
> Worker (`worker/src/admin.js`, cuentas `prisma-mods-*`).
> Este documento analiza qué puede ver Tigris y qué tácticas reducen la
> correlación entre cuentas. No guarda credenciales ni nombres de identidades.

## 1. Qué ve el proveedor

Cada operación deja rastro en un plano distinto, y los planos se cruzan por
identificadores que no controlamos:

| Plano | Dato observable | Se cruza con |
|---|---|---|
| Auth0 | Usuario, organizaciones que posee, sesiones y logins (IP, ASN, geo, hora) | Creación de organizaciones, device flow, altas |
| IAM | Organización, miembros, roles, creación de access keys (nombre, rol, scope) | Buckets y políticas de cada key |
| S3/Storage | Bucket (namespace global), organización dueña, objetos, bytes | Keys con política sobre ese bucket |
| Facturación | `customerId = to_<org>`, plan, consumo | Uso real por organización |
| Red | IP de cada petición a Auth0, IAM y S3 | Ventana temporal de todas las anteriores |

La administración no necesita un detector sofisticado: alcanza con agrupar
organizaciones por creador, por ventana de tiempo o por prefijo de nombre.

## 2. Vectores de correlación actuales

Lo que hoy delata al pool (en orden de fuerza):

1. **Una sola identidad dueña de todas las organizaciones.** Es el vector más
   fuerte: `organizations create` registra al creador en cada una.
2. **Nombres predecibles.** `prisma-<índice>-<timestamp36>` en organizaciones,
   `prisma-mods-<N>` en buckets, `prisma-launcher-<N>-<ts>` en keys. Un solo
   prefijo agrupa cientos de recursos.
3. **Misma salida de red y misma ventana temporal.** Todas las orgs y keys se
   crean desde la misma IP (relay WARP o un proxy público) en minutos seguidos.
4. **Huella de navegador repetida.** Camoufox con el mismo perfil de navegación
   para todos los items, aunque cambie el proxy.
5. **Mismo alias de correo en el modo de alta por buzón.** Todas las direcciones
   comparten la base Gmail (plus-addressing).
6. **Firma de automatización.** Secuencia idéntica: crear org → seleccionar →
   device login → bucket → key Editor con `default-permissions disable` → S3
   put/head/delete de 26 bytes.
7. **Uso y facturación planos.** Organizaciones sin tarjeta, con consumo en cero
   o exactamente al límite, sin objetos reales.
8. **Organización nueva por intento.** Medido en la corrida del 20/12: cada
   intento fallido de un item crea otra organización (3 por item, 9 por bucket
   en tres intentos). El patrón deja de ser una org por bucket y pasa a ser una
   ráfaga de orgs vacías por la misma identidad.

## 3. Tácticas

### Implementadas hoy
- Un fingerprint de navegador por item (Camoufox, perfil aislado) y `geoip`
  alineado con la salida.
- Una organización por bucket: el límite de capacidad es por organización y
  cada una factura aparte.
- Bucket privado y key con rol mínimo sobre su bucket
  (`--default-permissions disable`).
- Sin credenciales en el repo ni en logs; el HOME de la CLI es local.

### Pendientes (prioridad de arriba abajo)
1. **Repartir identidades.** Tope operativo: pocas organizaciones por identidad
   por día (sugerido 3) y varias identidades envejecidas. Una identidad con
   cien orgs es el patrón más visible que existe.
2. **Nombres neutros y sin prefijo compartido.** Organización y key con nombres
   aleatorios de diccionario neutro, sin índice ni fecha legible. El bucket lo
   nombra el Worker: si `bucketPrefix` sigue igual para todo el pool, el prefijo
   pasa a ser el identificador; conviene un prefijo por lote o por identidad
   (configuración del Worker, no del agente).
3. **Una salida por organización, diversa.** Nunca dos orgs por la misma IP ni
   por el mismo /64. Preferir salidas residenciales para las altas y el device
   flow; WARP y proxies públicos son rangos de datacenter y se marcan rápido.
4. **Jitter y horario humano.** Intervalos aleatorios entre orgs (no un loop
   continuo), pausas nocturnas, ráfagas cortas. La ventana temporal es una
   huella tan fuerte como el nombre.
5. **Menos logins.** Cada device flow es un login visible. Explorar el refresh
   token con `organization=<id>` para cambiar de org sin abrir navegador; si no
   funciona, pagar el costo pero limitarlo (un login por org, no dos).
6. **Bases de correo distintas por identidad** si se vuelve al alta por buzón;
   el plus-addressing comparte base.
7. **Uso realista.** No llenar los 5 GB de todas las orgs en el mismo día ni
   dejar todos los buckets vacíos; el uso debe parecerse al de un operador
   normal.
8. **Higiene de artefactos.** No dejar organizaciones ni buckets de prueba con
   prefijos reconocibles (`prisma-vanta-*`, `prisma-manual-*`, `prisma-proxy*`);
   los que se crean para diagnosticar se borran en el mismo bloque.
9. **Rotación de la key de trabajo y revisión de roles.** Una key por bucket,
   sin reutilizar la misma key entre organizaciones.
10. **Una organización por item, no por intento.** Persistir el nombre de la
    organización en el estado del item y reutilizarla en los reintentos.
11. **No crear organización para un bucket condenado.** El namespace marca los
    nombres borrados o fallidos como `disabled` («The bucket you are looking for
    is disabled»): consultar `bucketNameStatus` antes de gastar una org.

## 4. Métricas de riesgo

| Métrica | Estado actual | Objetivo |
|---|---|---|
| Organizaciones por identidad por día | sin tope (todo el lote) | ≤ 3 |
| Prefijo compartido en nombres de org/key | sí (`prisma-`) | no |
| Orgs por salida de red | todas por la misma | 1 |
| Logins por organización | 1–2 | 1 |
| Orgs de prueba con nombre reconocible | 1 (`prisma-vanta-mxw4y2t9`) | 0 |

## 5. Criterio de aceptación

Una corrida cumple este documento si: cada organización nace bajo una identidad
distinta del resto del lote, con nombre no derivable de otro recurso, desde una
salida propia y con un único login; y al cerrar no quedan orgs ni buckets de
prueba con prefijos reconocibles.
