import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mysql from 'mysql2/promise';
import { mysqlConfig } from './pool.js';

// Runner de migraciones versionadas (Etapa 5): aplica los .sql de
// migrations/ en orden que falten, registrándolos en schema_migrations.
// Idempotente: las corridas siguientes no reaplican nada.
const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(here, 'migrations');

export function listMigrationFiles() {
    return readdirSync(MIGRATIONS_DIR)
        .filter((name) => name.endsWith('.sql'))
        .sort();
}

export async function runMigrations() {
    const conn = await mysql.createConnection({
        ...mysqlConfig(),
        multipleStatements: true
    });
    try {
        const files = listMigrationFiles();
        const bootstrap = files.find((name) => name.startsWith('001_'));
        if (!bootstrap) {
            throw new Error('migración 001_bootstrap.sql no encontrada');
        }
        // La tabla de control nace con la propia 001.
        await conn.query(readFileSync(path.join(MIGRATIONS_DIR, bootstrap), 'utf8'));

        const [appliedRows] = await conn.query('SELECT version FROM schema_migrations');
        const applied = new Set(appliedRows.map((row) => row.version));

        for (const file of files) {
            const version = file.replace(/\.sql$/, '');
            if (applied.has(version)) {
                continue;
            }
            if (version !== file.replace(/\.sql$/, '') || file === bootstrap) {
                // 001 ya corrió arriba; registrarla y seguir.
                if (file === bootstrap) {
                    await conn.query('INSERT IGNORE INTO schema_migrations (version) VALUES (?)', [version]);
                    continue;
                }
            }
            await conn.query(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
            await conn.query('INSERT INTO schema_migrations (version) VALUES (?)', [version]);
            console.log(`[mysql] migración aplicada ${file}`);
        }
    } finally {
        await conn.end();
    }
}

// Uso directo: node server/db/mysql/runMigrations.js
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    runMigrations()
        .then(() => {
            console.log('[mysql] migraciones al día');
            process.exit(0);
        })
        .catch((error) => {
            console.error('[mysql] error de migración:', error.message);
            process.exit(1);
        });
}
