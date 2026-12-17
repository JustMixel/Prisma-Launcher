// Rate-limit por IP en memoria del proceso (§3): ventana deslizante
// simple para login/registro/verificación/canje. Protege contra abuso
// básico en un solo proceso; con varias instancias deberá moverse a la
// BD o a un almacén compartido (las tablas rate_events ya existen para
// las acciones sociales).
const buckets = new Map();

export function rateLimit({ limit, windowMs, keyPrefix }) {
    return (req, res, next) => {
        const key = `${keyPrefix}:${req.ip || 'unknown'}`;
        const now = Date.now();
        const hits = (buckets.get(key) || []).filter((at) => now - at < windowMs);
        if (hits.length >= limit) {
            return res.status(429).json({ error: 'rate_limited' });
        }
        hits.push(now);
        buckets.set(key, hits);
        // Limpieza oportunista para que el mapa no crezca sin techo.
        if (buckets.size > 5000) {
            for (const [candidate, list] of buckets) {
                if (!list.length || now - list[list.length - 1] >= windowMs) {
                    buckets.delete(candidate);
                }
            }
        }
        return next();
    };
}
