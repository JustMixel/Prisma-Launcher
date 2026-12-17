# Servidores / reinos de Prisma Launcher — arquitectura

> Derivado de `prompt_requests/small_notes.md` §3–§4. Estado: contratos y
> cliente implementados sobre el backend mock; ninguna base de datos real.
> Este documento es la arquitectura prevista, no una conexión real a
> instancias de terceros (eso llega con el backend de datos, checklist §1).

## Tres categorías que nunca se mezclan

1. **Servidor Principal**: instancia oficial de Prisma Studios.
   Nombre «Servidor Principal», subtítulo «Created by Prisma». Viene
   preregistrado en el launcher (`OFFICIAL_SERVER` en
   `src/utils/serverConnection.js`); el usuario no necesita escribir su
   cadena de conexión y no se puede eliminar de la lista (es el fallback).
2. **Servidores externos (reinos)**: instancias independientes alojadas por
   terceros, cada una con sus usuarios, mods, grupos y administración
   propios. El dueño de un reino es fundador **de ese reino**; eso no le da
   privilegios en Prisma ni en otros reinos.
3. **Base de datos de referencia**: plantilla de esquema para crear
   instancias nuevas (abajo). No contiene datos vivos de nadie; sólo la
   estructura inicial.

## Contrato de conexión (lo que ya está implementado)

- **Connection string**: `prisma://host[:puerto][/ruta]` o una URL
  `http(s)://...`. El cliente la normaliza a una base URL (sin barra
  final, sin credenciales embebidas — se rechazan—; ver
  `parseConnectionString`).
- **Sonda de disponibilidad y metadatos**: `GET {base}/api/server/info`
  responde `{ id, name, subtitle, protocolVersion, launcherVersion }`.
  El punto verde/rojo de la pestaña Conexión sale de esa sonda real
  (timeout de 4 s), y el nombre/subtítulo visibles provienen del propio
  servidor, nunca se inventan. Los metadatos viven en el **propio almacén
  de la instancia**: en producción real es la fila `server_info` de su
  base de datos, actualizada por la administración del reino vía
  `POST /api/server/info`; en el mock es `server/data/instance-info.json`
  (servicio `server/services/instanceInfo.js`, ruta sobrescribible con
  `PRISMA_INSTANCE_INFO_FILE`). Las variables `PRISMA_SERVER_*` sólo
  siembran el valor inicial cuando el almacén aún no existe.
- **Compatibilidad de protocolo**: `SUPPORTED_PROTOCOL_VERSIONS = [1]`.
  Un servidor con otra versión se muestra incompatible y el launcher no
  debe tratarlo como reino válido.
- **Persistencia local**: lista de reinos en `prisma-servers` y reino
  activo en `prisma-active-server` (localStorage). Al cambiar de reino,
  el launcher recarga y la base de la API (`CREATOR_API`) se resuelve
  contra el reino activo; los datos de un reino no se mezclan con otro
  porque todo el tráfico va a esa única base.
- **Eliminar un reino guardado** sólo borra el registro local: no toca
  los datos del servidor externo ni a otros usuarios. Si el eliminado era
  el activo, se vuelve al Servidor Principal.

## Seguridad

- El enlace de conexión **identifica** al servidor; no es una credencial.
  Nada de claves administrativas en el cliente ni acceso directo del
  escritorio a una base de datos externa con privilegios elevados: el
  launcher habla siempre con la API HTTP de la instancia, y las
  operaciones privilegiadas se autorizan del lado del servidor, por reino.
- Una cadena con usuario/contraseña embebidos (`https://user:pass@host`)
  se rechaza en el cliente.
- Los roles de un reino no existen en otro: un administrador del Servidor
  Principal no es administrador de un reino externo por ese hecho.

## Identidad global del fundador de Prisma (§3.5)

- **Local** (por reino): el rol `Founder` guardado en la cuenta de cada
  instancia (`hasFounderPrivileges`). Lo asigna la administración de ese
  reino y sólo vale ahí.
- **Global**: la condición de fundador de Prisma Launcher es independiente
  de cualquier base de datos de reino y debe sobrevivir a cualquier
  servidor, y la **prueba** es una aserción firmada (§1 release): el
  emisor oficial (reino principal operado por Prisma) firma con su clave
  Ed25519 privada (`server/utils/globalFounder.js`); ningún reino externo
  tiene esa clave, así que no puede acuñarla, quitársela a nadie ni
  reemplazarla, y el rol guardado por un reino no manda. El núcleo del
  launcher lleva **embebida la clave pública** y verifica la firma
  (WebCrypto) al iniciar sesión; la lista `GLOBAL_FOUNDER_SUBJECTS` sólo
  dice **qué** sujeto (`sub`) es el confiado. Por defecto, el fundador de
  Prisma es fundador en todos los servidores.
- Estado actual: el login del emisor adjunta `globalFounderAssertion`
  sólo para el sujeto confiado configurado
  (`PRISMA_GLOBAL_FOUNDER_SUBJECT`); el cliente la verifica y guarda
  `globalFounderVerified` en la sesión. Verificado en vivo (§235): un
  reino externo de prueba con fundador local `dev` (rol Founder) **no**
  obtuvo aserción ni marca global, mientras el oficial sí, verificada en
  cliente y servidor contra la pública embebida. Advertencia: el chequeo
  local sólo dibuja la UI — cualquier privilegio entre reinos debe
  verificar la aserción server-side con `verifyGlobalFounderAssertion()`,
  porque un cliente siempre puede mintar un username en local. Si la
  clave del emisor rota, hay que re-embeber la nueva pública y recompilar.
- **Fila protegida por reino (§236):** la cuenta sembrada como fundadora
  de cada reino nace `is_protected_founder = 1`; triggers (migración 018)
  y guardas de API impiden borrarla o cambiarle rol/estado/username/
  password sin sesión propia o aserción firmada verificada por ese reino
  (cabecera `x-prisma-founder-assertion` + pública configurada). Pueden
  existir otros fundadores locales sin marca. Contra quien tenga root de
  la BD no hay inmunidad de fila posible (verificado: `TRUNCATE` plano
  falla por FKs, pero con `FOREIGN_KEY_CHECKS=0` vacía): la defensa es
  usuario de app sin `DROP`, backups fuera del host y resiembra.

## Base de datos de referencia para crear servidores (§4)

Plantilla de esquema versionada para que cada propietario levante su
instancia desde cero, sin compartir datos con otros reinos:

- Usuarios y perfiles (cuentas, alias, avatar, estado, verificación).
- Roles y permisos por reino (fundador del reino, administradores,
  sanciones y su registro por autor —el sistema de §1 de small_notes—).
- Catálogo de la Store (mods, versiones, assets, media, DLCs) con la
  misma semántica de visibilidad del mock.
- Grupos y PCN (proyectos, códigos de testing, testers, reportes,
  kanban, invitaciones).
- Metadatos de la instancia (`server_info`: id, nombre, subtítulo,
  `protocolVersion`, versión del esquema) — la fuente de `/api/server/info`.
- Versionado de esquema y compatibilidad: migraciones numeradas y
  `protocolVersion` creciente; el launcher sólo acepta las versiones de
  su lista soportada.

La plantilla se implementa junto con el backend de datos real
(checklist §1, último bloque); hasta entonces las instancias de prueba
son procesos del mock con metadatos por entorno.

## Pendiente inmediato (Library)

La sección final de `small_notes.md` (procedencia de mods entre reinos)
va sobre esta arquitectura: cada mod descargado guardará su servidor de
origen + id original + versión instalada, el badge de actualización debe
funcionar aunque el usuario esté en otro reino, y si el origen está
offline/eliminado el badge se retira **sin** marcar el mod como
actualizado, conservando la procedencia. Se implementa después de §3.
