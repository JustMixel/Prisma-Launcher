# POLÍTICAS DE CONTENIDO — borrador (§227)

> **Estado: borrador pendiente de aprobación de dj y revisión legal.**
> Este documento describe las reglas y el proceso de moderación que el
> producto ya soporta hoy. No sustituye asesoría legal: antes de abrir
> el catálogo a terceros, el texto de Términos y esta política deben ser
> revisados por un profesional y el contacto de soporte debe ser real
> (hoy es un marcador `@prismastudios.example`).

## Alcance

Aplica a todo contenido publicado por usuarios en cualquier reino
conectado al launcher: mods y paquetes, versiones y actualizaciones,
publicaciones multimedia, DLCs, reseñas, publicaciones del feed,
comentarios (en publicaciones y en perfiles), perfiles y grupos del PCN.

## Prohibido (resumen)

1. Contenido ilícito, malware (stealers, ransomware, RATs, keyloggers)
   y cualquier archivo pensado para dañar equipos o robar datos.
2. **Material que sexualice a menores de edad: tolerancia cero.**
   Retiro inmediato y registro del caso; sin segundas oportunidades.
3. Infracción de derechos de autor o marcas de terceros (incluidos
   assets extraídos de juegos sin licencia para redistribuirlos).
4. Acoso, amenazas, discurso de odio y contenido que exponga datos
   personales de terceros (doxxing).
5. Spam, estafas y contenido engañoso (descargas falsas, premios
   inexistentes, suplantación de autores o del propio servicio).
6. Automatización abusiva contra el servicio: rate-limit evadido,
   alta masiva de cuentas, canje masivo de códigos.
7. Contenido que incumpla la ley del lugar de publicación o del reino.

Quien publica conserva la titularidad de su obra y declara tener los
derechos para distribuirla (ver Términos §3 y §7).

## Proceso y herramientas ya implementadas

1. **Reporte**: cualquier usuario puede reportar publicaciones y
   comentarios; el reporte duplicado del mismo usuario se rechaza.
2. **Revisión**: el actor es siempre la cuenta de administrador o del
   Fundador con sesión válida (la identidad ya no viaja en el cuerpo).
3. **Acciones disponibles** (con registro inmutable en
   `moderation_log`: actor, acción, objetivo y fecha):
   - Ocultar/restaurar un post; borrar comentarios propios o ajenos
     con permiso.
   - Ocultar (retirable sólo por administración) o eliminar un mod de
     la Store.
   - Suspender/reactivar una cuenta (con duración o permanente).
   - Sanciones granulares **por acción**, independientes entre sí y con
     vencimiento propio: crear publicaciones, comentar, responder,
     enviar invitaciones, crear grupos, publicar como grupo y crear
     proyectos. Levantar una no toca las demás.
   - Suspender un grupo del PCN o del catálogo con duración;
     mientras dura, no puede publicar como grupo (sí como persona).
   - Roles: sólo el Fundador promueve/degrada cuentas; nadie se
     sanciona ni se cambia el rol a sí mismo.
4. **Graduación**: la sanción se elige según gravedad y reincidencia
   (aviso/restricción temporal → restricción permanente o suspensión).
   El bloqueado por el propio usuario deja de ver su contenido en
   ambos sentidos por decisión de usuario, no de la plataforma.
5. **Evidencia y backups legales**: cada acción queda en el registro
   de moderación de la base de datos del reino. Ante un retiro, se
   conserva la copia del contenido retirado y el registro del caso
   durante el plazo que fije la revisión legal (hoy: hasta que exista
   una política de retención aprobada; no se borra el historial al
   sancionar). Los respaldos técnicos del servidor son del ítem de
   backups de §1 de la checklist de release.

## Apelaciones

La persona afectada puede apelar por el contacto de soporte aportando
el caso (fecha, contenido, acción aplicada). Resuelve quien no aplicó
la sanción cuando sea posible; si la aplicó el Fundador único, la
apelación la resuelve el propio Fundador dejando constancia en el
registro. Las sanciones por la categoría 2 (menores) no admiten
restauración del contenido.

## Pendiente antes de abrir el catálogo a terceros

- Aprobación de este texto por dj y revisión legal (jurisdicción,
  plazos de retención de evidencia, obligación de retiro/notificación
  en cada territorio donde opere un reino).
- Contacto de soporte real y procedimiento de solicitudes de retiro
  por titular de derechos (DMCA-equivalente según jurisdicción).
- Definir si los reinos operados por terceros aplican esta política
  como piso obligatorio o la suya propia compatible (los Términos ya
  advierten que el reino elegido puede tener condiciones adicionales
  del operador).
