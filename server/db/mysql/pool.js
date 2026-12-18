import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';

// Pool de conexiones MySQL (Etapa 5). La configuración vive sólo en el
// servidor (variables MYSQL_*); el launcher jamás se conecta directo.
export function mysqlConfig() {
    const ssl = sslConfig();
    return {
        host: process.env.MYSQL_HOST || '127.0.0.1',
        port: Number(process.env.MYSQL_PORT || 3306),
        user: process.env.MYSQL_USER || 'root',
        password: process.env.MYSQL_PASSWORD || '',
        database: process.env.MYSQL_DATABASE || 'prisma_launcher',
        timezone: '+00:00',
        dateStrings: true,
        connectTimeout: Number(process.env.MYSQL_CONNECT_TIMEOUT_MS || 10000),
        // Sólo desarrollo local sin TLS: en producción debe ir por TLS
        // (ssl) o con usuarios mysql_native_password, nunca esto activo.
        allowPublicKeyRetrieval: process.env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL === '1',
        ...(ssl ? { ssl } : {})
    };
}

// TLS para servidores administrados (TiDB Cloud, Azure, Railway…):
// MYSQL_SSL=1 lo activa; MYSQL_SSL_CA apunta al certificado del proveedor y
// MYSQL_SSL_VERIFY=0 desactiva la validación (sólo pruebas).
function sslConfig() {
    if (process.env.MYSQL_SSL !== '1') {
        return null;
    }
    const caPath = process.env.MYSQL_SSL_CA;
    const ca = caPath ? readFileSync(caPath, 'utf8') : undefined;
    return {
        rejectUnauthorized: process.env.MYSQL_SSL_VERIFY !== '0',
        ...(ca ? { ca } : {})
    };
}

let pool = null;

export function getPool() {
    if (!pool) {
        pool = mysql.createPool({
            ...mysqlConfig(),
            waitForConnections: true,
            connectionLimit: Number(process.env.MYSQL_POOL_LIMIT || 10),
            queueLimit: 0,
            enableKeepAlive: true
        });
    }
    return pool;
}

export async function query(sql, params = []) {
    const [rows] = await getPool().query(sql, params);
    return rows;
}

export async function withTransaction(fn) {
    const conn = await getPool().getConnection();
    try {
        await conn.beginTransaction();
        const result = await fn(conn);
        await conn.commit();
        return result;
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
}

// Tenant de esta instancia: la fila `servers` por slug (PRISMA_SERVER_SLUG).
export async function resolveTenantServer(slug = process.env.PRISMA_SERVER_SLUG || 'prisma-main') {
    const rows = await query('SELECT * FROM servers WHERE slug = ? LIMIT 1', [slug]);
    if (!rows.length) {
        throw new Error(`Servidor tenant no encontrado: ${slug} (¿migraciones aplicadas?)`);
    }
    return rows[0];
}

// Obtiene o crea la fila del tenant desde los metadatos de la instancia
// (instance-info.json): cada proceso/instancia se auto-registra al
// arrancar en modo MySQL, sin tocar las fuentes mock.
export async function getOrCreateTenantServer(info) {
    const slug = process.env.PRISMA_SERVER_SLUG || info?.id || 'prisma-main';
    const rows = await query('SELECT * FROM servers WHERE slug = ? LIMIT 1', [slug]);
    if (rows.length) return rows[0];
    await query(
        'INSERT INTO servers (slug, name, subtitle, protocol_version) VALUES (?, ?, ?, ?)',
        [slug, info?.name || slug, info?.subtitle || '', Number(info?.protocolVersion) || 1]
    );
    return (await query('SELECT * FROM servers WHERE slug = ? LIMIT 1', [slug]))[0];
}
