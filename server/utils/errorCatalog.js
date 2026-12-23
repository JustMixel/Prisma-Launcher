// Catálogo único de errores de la API del reino.
//
// Cada respuesta JSON con `error` sale enriquecida con:
//   code   identificador estable por familia y número (ej. AUTH-002)
//   name   el nombre técnico original (la clave de este catálogo)
//   reason razón legible para el usuario
//
// Familias: SYS sistema, AUTH cuentas y sesión, PROF perfiles, PRJ proyectos y
// grupos, MED multimedia y DLCs, TST testing, SOC social, MSG mensajería y
// Newswire, MOD moderación, CAT catálogo/Store.
//
// Regla: todo `error:` nuevo que devuelva un router debe entrar acá (lo verifica
// tests/errorCatalog.test.mjs). El nombre nunca se renombra a la ligera: es el
// contrato que ya consumen el launcher y sus tests.

export const ERROR_CATALOG = Object.freeze({
    // ---- SYS: sistema ----
    internal_error: { code: "SYS-001", reason: "Error interno del servidor; el detalle quedó en el log del operador." },
    not_found: { code: "SYS-002", reason: "El recurso no existe o no está disponible." },
    tenant_unavailable: { code: "SYS-003", reason: "El reino no está disponible; revisá la conexión con la base de datos." },
    missing_fields: { code: "SYS-004", reason: "Faltan campos obligatorios en la solicitud." },
    forbidden: { code: "SYS-005", reason: "Tu cuenta no tiene permiso para esta acción." },
    unauthorized: { code: "SYS-006", reason: "Necesitás una sesión válida para esta acción." },
    rate_limited: { code: "SYS-007", reason: "Demasiadas solicitudes seguidas; esperá un momento." },
    unknown_creator: { code: "SYS-008", reason: "El creador indicado no existe." },
    invalid_json: { code: "SYS-009", reason: "El cuerpo de la solicitud no es JSON válido." },
    payload_too_large: { code: "SYS-010", reason: "El cuerpo de la solicitud supera el tamaño máximo." },

    // ---- AUTH: cuentas y sesión ----
    invalid: { code: "AUTH-001", reason: "El usuario o la contraseña no coinciden." },
    invalid_password: { code: "AUTH-002", reason: "La contraseña no cumple los requisitos (mínimo 6 caracteres)." },
    invalid_new_password: { code: "AUTH-003", reason: "La contraseña nueva no es válida." },
    invalid_current_password: { code: "AUTH-004", reason: "La contraseña actual no coincide." },
    invalid_email: { code: "AUTH-005", reason: "El correo no tiene un formato válido." },
    invalid_public_id: { code: "AUTH-006", reason: "El Public ID no es válido (3-32 caracteres: letras, números, punto, guion o guion bajo)." },
    public_id_taken: { code: "AUTH-007", reason: "Ese Public ID ya está en uso." },
    public_id_change_too_soon: { code: "AUTH-008", reason: "El Public ID sólo puede cambiarse una vez cada 30 días." },
    expired_token: { code: "AUTH-009", reason: "El código venció; pedí uno nuevo." },
    invalid_token: { code: "AUTH-010", reason: "El código no es válido o ya se usó." },
    missing_token: { code: "AUTH-011", reason: "Falta el código de verificación." },
    founder_activation_required: { code: "AUTH-012", reason: "La cuenta fundadora está inactiva; hay que activarla antes de entrar." },
    founder_assertion_required: { code: "AUTH-013", reason: "La cuenta fundadora exige la aserción firmada del emisor." },
    account_suspended: { code: "AUTH-014", reason: "La cuenta está suspendida." },
    invalid_privacy: { code: "AUTH-015", reason: "La configuración de privacidad no es válida." },

    // ---- PROF: perfiles e identidad pública ----
    user_not_found: { code: "PROF-001", reason: "El usuario no existe." },
    invalid_display_name: { code: "PROF-002", reason: "El nombre visible no es válido." },
    invalid_avatar: { code: "PROF-003", reason: "La foto de perfil no es válida." },
    invalid_banner: { code: "PROF-004", reason: "El banner no es válido." },
    invalid_bio: { code: "PROF-005", reason: "La descripción no es válida o es demasiado larga." },
    invalid_image: { code: "PROF-006", reason: "La imagen no es válida." },
    image_too_large: { code: "PROF-007", reason: "La imagen supera el tamaño máximo." },
    image_host_unavailable: { code: "PROF-008", reason: "El servicio de imágenes no está disponible; reintentá." },
    cannot_follow_self: { code: "PROF-009", reason: "No podés seguirte a vos mismo." },
    already_following: { code: "PROF-010", reason: "Ya seguís a este usuario." },
    not_following: { code: "PROF-011", reason: "No seguías a este usuario." },
    comments_disabled: { code: "PROF-012", reason: "Este usuario no acepta comentarios." },
    invalid_comment: { code: "PROF-013", reason: "El comentario no es válido." },
    comment_not_found: { code: "PROF-014", reason: "El comentario ya no está disponible." },

    // ---- PRJ: proyectos y grupos del PCN ----
    not_activated: { code: "PRJ-001", reason: "La cuenta todavía no está activada." },
    action_restricted: { code: "PRJ-002", reason: "Una sanción de la administración restringe esta acción." },
    invalid_invites: { code: "PRJ-003", reason: "Los usuarios invitados no son válidos." },
    invalid_logo: { code: "PRJ-004", reason: "El logo del grupo no es válido." },
    invalid_publish_as: { code: "PRJ-005", reason: "No podés publicar con ese grupo." },
    invalid_visibility: { code: "PRJ-006", reason: "La visibilidad indicada no es válida." },
    invalid_release_timezone: { code: "PRJ-007", reason: "La zona horaria de lanzamiento no es válida." },
    group_suspended: { code: "PRJ-008", reason: "El grupo está suspendido y no puede publicar." },
    group_not_found: { code: "PRJ-009", reason: "El grupo no existe." },
    invalid_group_code: { code: "PRJ-010", reason: "El código de grupo no es válido." },
    already_member: { code: "PRJ-011", reason: "Ese usuario ya pertenece al grupo." },
    already_invited: { code: "PRJ-012", reason: "Ya hay una invitación pendiente para ese usuario." },
    creator_cannot_be_invited: { code: "PRJ-013", reason: "El creador no puede ser invitado a su propio grupo." },
    not_a_member: { code: "PRJ-014", reason: "No pertenecés a ese grupo." },
    owner_cannot_leave: { code: "PRJ-015", reason: "El dueño no puede salir del grupo." },
    request_not_found: { code: "PRJ-016", reason: "La solicitud o invitación ya no está disponible." },
    invites_blocked: { code: "PRJ-017", reason: "Ese usuario no acepta invitaciones." },
    duplicate_version: { code: "PRJ-018", reason: "Ya existe una versión con ese nombre o número." },
    version_locked: { code: "PRJ-019", reason: "Sólo la versión más reciente o una programada puede editarse." },
    version_not_found: { code: "PRJ-020", reason: "La versión no existe." },

    // ---- MED: multimedia y DLCs ----
    missing_mod: { code: "MED-001", reason: "Falta indicar el mod destino." },
    missing_media: { code: "MED-002", reason: "Falta la multimedia a publicar." },
    media_not_found: { code: "MED-003", reason: "La publicación multimedia no existe." },
    dlc_not_found: { code: "MED-004", reason: "El DLC no existe." },
    mod_not_found: { code: "MED-005", reason: "El mod no existe o no está disponible." },

    // ---- TST: testing ----
    code_not_found: { code: "TST-001", reason: "El código de activación no existe." },
    expired: { code: "TST-002", reason: "El código expiró." },
    inactive: { code: "TST-003", reason: "El código está revocado." },
    limit: { code: "TST-004", reason: "El código agotó sus usos." },
    invalid_max_uses: { code: "TST-005", reason: "La cantidad de usos no es válida." },
    invalid_expires_at: { code: "TST-006", reason: "La fecha de expiración no es válida." },
    invalid_action: { code: "TST-007", reason: "La acción no es válida." },
    invalid_attachments: { code: "TST-008", reason: "Los adjuntos no son válidos." },
    invalid_author: { code: "TST-009", reason: "El autor del reporte no es válido." },
    invalid_cover: { code: "TST-010", reason: "La portada no es válida." },
    invalid_format: { code: "TST-011", reason: "El formato del contenido no es válido." },
    invalid_images: { code: "TST-012", reason: "Las imágenes no son válidas." },
    invalid_report: { code: "TST-013", reason: "El reporte no es válido." },
    invalid_reports: { code: "TST-014", reason: "La selección de reportes no es válida." },
    invalid_tags: { code: "TST-015", reason: "Las etiquetas no son válidas." },
    invalid_tasks: { code: "TST-016", reason: "Las tareas del tablero no son válidas." },
    kanban_full: { code: "TST-017", reason: "El tablero alcanzó su máximo de secciones o tareas." },
    missing_code: { code: "TST-018", reason: "Falta el código." },
    missing_kanban_section: { code: "TST-019", reason: "Falta indicar la sección del tablero." },
    report_not_found: { code: "TST-020", reason: "El reporte no existe." },
    report_section_not_found: { code: "TST-021", reason: "La sección de reportes no existe." },
    report_sections_full: { code: "TST-022", reason: "Se alcanzó el máximo de secciones de reportes." },
    reports_full: { code: "TST-023", reason: "Se alcanzó el máximo de reportes del proyecto." },
    section_not_found: { code: "TST-024", reason: "La sección del tablero no existe." },
    unknown_author: { code: "TST-025", reason: "El autor no pertenece al proyecto." },

    // ---- SOC: social ----
    invalid_post: { code: "SOC-001", reason: "La publicación no es válida." },

    // ---- MSG: mensajería y Prisma Newswire ----
    invalid_audience: { code: "MSG-001", reason: "El destinatario o la audiencia no es válida." },
    invalid_body: { code: "MSG-002", reason: "El cuerpo del mensaje no es válido." },
    invalid_emoji: { code: "MSG-003", reason: "El emoji no es válido." },
    invalid_link: { code: "MSG-004", reason: "El enlace no es válido." },
    invalid_option: { code: "MSG-005", reason: "La opción no es válida." },
    invalid_poll: { code: "MSG-006", reason: "La encuesta no es válida." },
    invalid_title: { code: "MSG-007", reason: "El título no es válido." },
    message_not_found: { code: "MSG-008", reason: "El mensaje no existe." },
    gif_provider_error: { code: "MSG-009", reason: "El proveedor de GIFs no respondió; reintentá." },

    // ---- MOD: moderación ----
    cannot_change_own_role: { code: "MOD-001", reason: "No podés cambiar tu propio rol." },
    cannot_sanction_self: { code: "MOD-002", reason: "No podés sancionarte a vos mismo." },
    protected_founder: { code: "MOD-003", reason: "La cuenta fundadora protegida no se puede modificar." },
    invalid_role: { code: "MOD-004", reason: "El rol no es válido." },
    invalid_sanction_duration: { code: "MOD-005", reason: "La duración de la sanción no es válida." },
    invalid_sanctions: { code: "MOD-006", reason: "Las sanciones no son válidas." },
    invalid_status: { code: "MOD-007", reason: "El estado de la cuenta no es válido." },

    // ---- CAT: catálogo y Store ----
    not_released: { code: "CAT-001", reason: "El mod todavía no se lanzó." },
    review_cooldown: { code: "CAT-002", reason: "Esperá 24 horas desde el lanzamiento para reseñar." },
    invalid_rating: { code: "CAT-003", reason: "La calificación no es válida." },
    invalid_review_text: { code: "CAT-004", reason: "La reseña debe tener entre 10 y 2000 caracteres." }
});

// Respuesta para un error que no está en el catálogo: se conserva el nombre
// recibido (para no perder información) y se marca para que el operador lo vea.
const UNCATALOGUED = Object.freeze({
    code: "GEN-000",
    reason: "Error no catalogado; el detalle quedó en el log del servidor."
});

export function describeError(name) {
    const key = String(name || "").trim();
    const entry = ERROR_CATALOG[key];
    if (!entry) {
        return { code: UNCATALOGUED.code, name: key || "unknown_error", reason: UNCATALOGUED.reason };
    }
    return { code: entry.code, name: key, reason: entry.reason };
}
