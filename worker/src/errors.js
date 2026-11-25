export class HttpError extends Error {
    constructor(status, code, message, details = null) {
        super(message);
        this.name = "HttpError";
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export function badRequest(message, details = null) {
    return new HttpError(400, "BAD_REQUEST", message, details);
}

export function unauthorized(message = "Autenticación requerida.") {
    return new HttpError(401, "UNAUTHORIZED", message);
}

export function forbidden(message = "Permisos insuficientes.") {
    return new HttpError(403, "FORBIDDEN", message);
}

export function notFound(message = "Recurso no encontrado.") {
    return new HttpError(404, "NOT_FOUND", message);
}

export function conflict(message, details = null) {
    return new HttpError(409, "CONFLICT", message, details);
}

export function tooMany(message = "Demasiadas solicitudes.") {
    return new HttpError(429, "RATE_LIMITED", message);
}

export function providerFailure(message) {
    return new HttpError(502, "PROVIDER_ERROR", message);
}
