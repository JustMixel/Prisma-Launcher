import {
    DEFAULT_ACCOUNT_CAPACITY_BYTES,
    PROVISION_DEFAULT_BATCH_SIZE,
    PROVISION_DEFAULT_BUCKET_PREFIX,
    PROVISION_DEFAULT_BUCKET_SUFFIX,
    PROVISION_DEFAULT_ENABLED,
    PROVISION_DEFAULT_INTERVAL_HOURS,
    PROVISION_DEFAULT_MAX_PER_DAY,
    PROVISION_MAX_LIST_ITEMS,
    PROVISION_MAX_LIST_JOBS
} from "../config.js";
import { conflict, notFound } from "./errors.js";
import { uuid } from "./ids.js";

function rows(result) {
    return result?.results || [];
}

// D1 expone el número de filas en meta.changes; los adapters de prueba lo
// exponen en changes. Sin ambos, INSERT OR IGNORE parece no insertar nunca.
export function changes(result) {
    const direct = Number(result?.changes);
    if (Number.isFinite(direct) && direct > 0) return direct;
    return Number(result?.meta?.changes || 0);
}

function affectedRows(result) {
    const returned = Array.isArray(result?.results) ? result.results.length : 0;
    return returned > 0 ? returned : changes(result);
}

// External objects and stale committed counters must never understate usage.
function countedBytes(account) {
    return Math.max(
        Number(account.committed_bytes || 0),
        Number(account.inventory_bytes || 0)
    );
}

export class Repository {
    constructor(db) {
        if (!db) throw new Error("Falta el binding D1 del Worker.");
        this.db = db;
    }

    async all(sql, ...params) {
        return rows(await this.db.prepare(sql).bind(...params).all());
    }

    async first(sql, ...params) {
        const found = await this.all(sql, ...params);
        return found[0] || null;
    }

    async run(sql, ...params) {
        return this.db.prepare(sql).bind(...params).run();
    }

    async getUserByUsername(username) {
        return this.first("SELECT * FROM users WHERE username = ? LIMIT 1", username);
    }

    async getUserById(id) {
        return this.first("SELECT * FROM users WHERE id = ? LIMIT 1", id);
    }

    async insertUser(user) {
        await this.run(
            `INSERT INTO users (id, username, password_hash, role, active, created_at)
             VALUES (?, ?, ?, ?, 1, ?)`,
            user.id,
            user.username,
            user.passwordHash,
            user.role,
            user.createdAt
        );
        return user;
    }

    async insertAudit(event) {
        await this.run(
            `INSERT INTO audit_events (id, actor_id, action, target_type, target_id, metadata_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            event.id,
            event.actorId || null,
            event.action,
            event.targetType || null,
            event.targetId || null,
            JSON.stringify(event.metadata || {}),
            event.createdAt
        );
    }

    async listAudit(limit = 100) {
        return this.all(
            `SELECT id, actor_id, action, target_type, target_id, metadata_json, created_at
             FROM audit_events ORDER BY created_at DESC LIMIT ?`,
            Math.min(Math.max(Number(limit) || 100, 1), 500)
        );
    }

    async listAccounts() {
        return this.all(
            `SELECT id, name, provider, email, bucket, bucket_id, capacity_bytes,
                    committed_bytes, reserved_bytes, status, notes,
                    inventory_bytes, inventory_objects, inventory_at, created_at, updated_at
             FROM storage_accounts ORDER BY created_at ASC`
        );
    }

    async getAccount(accountId) {
        return this.first(
            `SELECT id, name, provider, email, bucket, bucket_id, capacity_bytes,
                    committed_bytes, reserved_bytes, status, notes,
                    inventory_bytes, inventory_objects, inventory_at, created_at, updated_at
             FROM storage_accounts WHERE id = ? LIMIT 1`,
            accountId
        );
    }

    async insertAccount(account) {
        await this.run(
            `INSERT INTO storage_accounts
                (id, name, provider, email, bucket, bucket_id, capacity_bytes,
                 committed_bytes, reserved_bytes, status, notes, inventory_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, NULL, ?, ?)`,
            account.id,
            account.name,
            account.provider,
            account.email,
            account.bucket,
            account.bucketId || account.bucket,
            account.capacityBytes,
            account.status,
            account.notes,
            account.createdAt,
            account.createdAt
        );
        return this.getAccount(account.id);
    }

    async updateAccount(accountId, patch) {
        const allowed = ["name", "email", "bucket", "capacity_bytes", "status", "notes"];
        const entries = Object.entries(patch).filter(([key]) => allowed.includes(key));
        if (entries.length === 0) return this.getAccount(accountId);
        const assignments = entries.map(([key]) => `${key} = ?`).join(", ");
        await this.run(
            `UPDATE storage_accounts SET ${assignments}, updated_at = ? WHERE id = ?`,
            ...entries.map(([, value]) => value),
            new Date().toISOString(),
            accountId
        );
        return this.getAccount(accountId);
    }

    async deleteAccount(accountId) {
        const result = await this.run("DELETE FROM storage_accounts WHERE id = ?", accountId);
        return changes(result) > 0;
    }

    async getCredentials(accountId) {
        return this.first(
            `SELECT id, account_id, access_key_id, secret_ciphertext, secret_iv,
                    created_at, rotated_at, status
             FROM storage_credentials WHERE account_id = ? LIMIT 1`,
            accountId
        );
    }

    async upsertCredentials(credentials) {
        const existing = await this.getCredentials(credentials.accountId);
        if (existing) {
            await this.run(
                `UPDATE storage_credentials
                 SET access_key_id = ?, secret_ciphertext = ?, secret_iv = ?,
                     rotated_at = ?, status = ?
                 WHERE account_id = ?`,
                credentials.accessKeyId,
                credentials.ciphertext,
                credentials.iv,
                credentials.rotatedAt || credentials.createdAt,
                credentials.status || "active",
                credentials.accountId
            );
            return this.getCredentials(credentials.accountId);
        }
        await this.run(
            `INSERT INTO storage_credentials
                (id, account_id, access_key_id, secret_ciphertext, secret_iv,
                 created_at, rotated_at, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            credentials.id,
            credentials.accountId,
            credentials.accessKeyId,
            credentials.ciphertext,
            credentials.iv,
            credentials.createdAt,
            credentials.rotatedAt || credentials.createdAt,
            credentials.status || "active"
        );
        return this.getCredentials(credentials.accountId);
    }

    async setCredentialStatus(accountId, status) {
        await this.run(
            "UPDATE storage_credentials SET status = ?, rotated_at = ? WHERE account_id = ?",
            status,
            new Date().toISOString(),
            accountId
        );
    }

    async deleteCredentials(accountId) {
        await this.run("DELETE FROM storage_credentials WHERE account_id = ?", accountId);
    }

    async updateInventory(accountId, bytes, objects) {
        await this.run(
            `UPDATE storage_accounts
             SET inventory_bytes = ?, inventory_objects = ?, inventory_at = ?, updated_at = ?
             WHERE id = ?`,
            bytes,
            objects,
            new Date().toISOString(),
            new Date().toISOString(),
            accountId
        );
    }

    async getInventory(accountId) {
        const account = await this.getAccount(accountId);
        if (!account) return null;
        return {
            bytes: Number(account.inventory_bytes || 0),
            objects: Number(account.inventory_objects || 0),
            updatedAt: account.inventory_at || null
        };
    }

    async insertMod(mod) {
        await this.run(
            `INSERT INTO mods
                (id, public_id, creator_id, title, storage_account_id, provider, bucket,
                 object_key, file_name, content_type, size_bytes, sha256, status,
                 created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            mod.id,
            mod.publicId,
            mod.creatorId,
            mod.title,
            mod.accountId,
            mod.provider,
            mod.bucket,
            mod.objectKey,
            mod.fileName,
            mod.contentType,
            mod.sizeBytes,
            mod.sha256,
            mod.status,
            mod.createdAt,
            mod.createdAt
        );
    }

    async getModByPublicId(publicId) {
        return this.first(
            "SELECT * FROM mods WHERE public_id = ? AND status = 'available' LIMIT 1",
            publicId
        );
    }

    async getModBySha256(sha256) {
        return this.first(
            "SELECT public_id, file_name, size_bytes, created_at FROM mods WHERE sha256 = ? AND status = 'available' LIMIT 1",
            sha256
        );
    }

    async countModsForAccount(accountId) {
        const row = await this.first(
            "SELECT COUNT(*) AS total FROM mods WHERE storage_account_id = ? AND status = 'available'",
            accountId
        );
        return Number(row?.total || 0);
    }

    async setModAvailable(publicId, objectKey) {
        await this.run(
            "UPDATE mods SET status = 'available', object_key = ?, updated_at = ? WHERE public_id = ?",
            objectKey,
            new Date().toISOString(),
            publicId
        );
    }

    async setModFailed(publicId, reason) {
        await this.run(
            "UPDATE mods SET status = 'failed', failure_reason = ?, updated_at = ? WHERE public_id = ?",
            String(reason || "unknown").slice(0, 200),
            new Date().toISOString(),
            publicId
        );
    }

    async getUploadSession(uploadId) {
        return this.first(
            `SELECT s.*, a.provider AS account_provider, a.bucket AS account_bucket,
                    a.status AS account_status, c.access_key_id,
                    c.secret_ciphertext, c.secret_iv, c.status AS credential_status
             FROM upload_sessions s
             JOIN storage_accounts a ON a.id = s.storage_account_id
             LEFT JOIN storage_credentials c ON c.account_id = s.storage_account_id
             WHERE s.id = ? LIMIT 1`,
            uploadId
        );
    }

    async insertUploadSession(session) {
        await this.run(
            `INSERT INTO upload_sessions
                (id, public_id, creator_id, storage_account_id, object_key, provider_upload_id,
                 file_name, content_type, size_bytes, part_size, total_parts, sha256,
                 status, reserved_bytes, created_at, updated_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            session.id,
            session.publicId,
            session.creatorId,
            session.accountId,
            session.objectKey,
            session.providerUploadId,
            session.fileName,
            session.contentType,
            session.sizeBytes,
            session.partSize,
            session.totalParts,
            session.sha256,
            session.status,
            session.sizeBytes,
            session.createdAt,
            session.createdAt,
            session.expiresAt
        );
    }

    async setUploadStatus(uploadId, status, extra = {}) {
        await this.run(
            `UPDATE upload_sessions
             SET status = ?, provider_upload_id = COALESCE(?, provider_upload_id),
                 failure_reason = ?, completed_at = ?, updated_at = ?
             WHERE id = ?`,
            status,
            extra.providerUploadId || null,
            String(extra.failureReason || "").slice(0, 200) || null,
            extra.completedAt || null,
            new Date().toISOString(),
            uploadId
        );
    }

    async listUploadParts(uploadId) {
        return this.all(
            `SELECT part_number, etag, checksum_sha256, size_bytes
             FROM upload_parts WHERE upload_session_id = ? ORDER BY part_number ASC`,
            uploadId
        );
    }

    async upsertUploadPart(uploadId, part) {
        await this.run(
            `INSERT INTO upload_parts (upload_session_id, part_number, etag, checksum_sha256, size_bytes, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(upload_session_id, part_number) DO UPDATE SET
                etag = excluded.etag,
                checksum_sha256 = excluded.checksum_sha256,
                size_bytes = excluded.size_bytes,
                updated_at = excluded.updated_at`,
            uploadId,
            part.partNumber,
            part.etag,
            part.checksumSha256 || null,
            part.sizeBytes || 0,
            new Date().toISOString()
        );
    }

    async reserveCapacity(reservation) {
        const now = new Date().toISOString();
        const results = await this.db.batch([
            this.db.prepare(
                `INSERT INTO quota_reservations
                    (id, storage_account_id, bytes, upload_session_id, created_at, expires_at)
                 SELECT ?, ?, ?, ?, ?, ?
                 FROM storage_accounts
                 WHERE id = ? AND status = 'active'
                   AND (capacity_bytes - MAX(committed_bytes, COALESCE(inventory_bytes, 0)) - reserved_bytes) >= ?
                  RETURNING id`
            ).bind(
                reservation.id,
                reservation.accountId,
                reservation.bytes,
                reservation.uploadId,
                now,
                reservation.expiresAt,
                reservation.accountId,
                reservation.bytes
            ),
            this.db.prepare(
                `UPDATE storage_accounts
                 SET reserved_bytes = reserved_bytes + ?, updated_at = ?
                 WHERE id = ? AND EXISTS (
                    SELECT 1 FROM quota_reservations WHERE id = ?
                 )`
            ).bind(reservation.bytes, now, reservation.accountId, reservation.id)
        ]);
        if (affectedRows(results[0]) !== 1) {
            throw conflict("La cuenta seleccionada no tiene capacidad disponible.");
        }
    }

    async releaseReservation(uploadId) {
        const reservation = await this.first(
            "SELECT id, storage_account_id, bytes FROM quota_reservations WHERE upload_session_id = ? LIMIT 1",
            uploadId
        );
        if (!reservation) return;
        await this.db.batch([
            this.db.prepare("DELETE FROM quota_reservations WHERE id = ? RETURNING id").bind(reservation.id),
            this.db.prepare(
                `UPDATE storage_accounts
                 SET reserved_bytes = MAX(0, reserved_bytes - ?), updated_at = ?
                 WHERE id = ?`
            ).bind(reservation.bytes, new Date().toISOString(), reservation.storage_account_id)
        ]);
    }

    async commitReservation(uploadId) {
        const reservation = await this.first(
            "SELECT id, storage_account_id, bytes FROM quota_reservations WHERE upload_session_id = ? LIMIT 1",
            uploadId
        );
        if (!reservation) throw notFound("La reserva de capacidad ya no existe.");
        const results = await this.db.batch([
            this.db.prepare("DELETE FROM quota_reservations WHERE id = ? RETURNING id").bind(reservation.id),
            this.db.prepare(
                `UPDATE storage_accounts
                 SET reserved_bytes = MAX(0, reserved_bytes - ?),
                     committed_bytes = committed_bytes + ?,
                     updated_at = ?
                 WHERE id = ?`
            ).bind(
                reservation.bytes,
                reservation.bytes,
                new Date().toISOString(),
                reservation.storage_account_id
            )
        ]);
        if (affectedRows(results[0]) !== 1) throw conflict("No se pudo cerrar la reserva de capacidad.");
    }

    async capacitySnapshot() {
        const accounts = await this.all(
            `SELECT id, name, provider, bucket, status, capacity_bytes, committed_bytes, reserved_bytes,
                    inventory_bytes, inventory_objects, inventory_at
             FROM storage_accounts ORDER BY created_at ASC`
        );
        return accounts.map((account) => {
            const usedBytes = countedBytes(account);
            const reservedBytes = Number(account.reserved_bytes || 0);
            return {
                accountId: account.id,
                name: account.name,
                provider: account.provider,
                bucket: account.bucket,
                status: account.status,
                capacityBytes: Number(account.capacity_bytes),
                usedBytes,
                reservedBytes,
                availableBytes: Math.max(
                    0,
                    Number(account.capacity_bytes) - usedBytes - reservedBytes
                ),
                inventoryBytes: Number(account.inventory_bytes || 0),
                inventoryObjects: Number(account.inventory_objects || 0),
                inventoryAt: account.inventory_at || null
            };
        });
    }

    async ensureProvisionConfig() {
        const existing = await this.first("SELECT * FROM provision_config WHERE id = 'default' LIMIT 1");
        if (existing) return existing;
        const now = new Date().toISOString();
        await this.run(
            `INSERT OR IGNORE INTO provision_config
                (id, enabled, interval_hours, batch_size, max_per_day,
                 bucket_prefix, bucket_suffix, next_run_at, updated_at, updated_by)
             VALUES ('default', ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
            PROVISION_DEFAULT_ENABLED ? 1 : 0,
            PROVISION_DEFAULT_INTERVAL_HOURS,
            PROVISION_DEFAULT_BATCH_SIZE,
            PROVISION_DEFAULT_MAX_PER_DAY,
            PROVISION_DEFAULT_BUCKET_PREFIX,
            PROVISION_DEFAULT_BUCKET_SUFFIX,
            now
        );
        return this.first("SELECT * FROM provision_config WHERE id = 'default' LIMIT 1");
    }

    async getProvisionConfig() {
        const row = await this.ensureProvisionConfig();
        return {
            enabled: Number(row.enabled) === 1,
            intervalHours: Number(row.interval_hours),
            batchSize: Number(row.batch_size),
            maxPerDay: Number(row.max_per_day),
            bucketPrefix: String(row.bucket_prefix),
            bucketSuffix: String(row.bucket_suffix || ""),
            nextRunAt: row.next_run_at || null,
            updatedAt: row.updated_at,
            updatedBy: row.updated_by || null
        };
    }

    async upsertProvisionConfig(config) {
        await this.ensureProvisionConfig();
        await this.run(
            `UPDATE provision_config
             SET enabled = ?, interval_hours = ?, batch_size = ?, max_per_day = ?,
                 bucket_prefix = ?, bucket_suffix = ?, next_run_at = ?,
                 updated_at = ?, updated_by = ?
             WHERE id = 'default'`,
            config.enabled ? 1 : 0,
            config.intervalHours,
            config.batchSize,
            config.maxPerDay,
            config.bucketPrefix,
            config.bucketSuffix,
            config.nextRunAt || null,
            config.updatedAt,
            config.updatedBy || null
        );
        return this.getProvisionConfig();
    }

    async markProvisionRunScheduled(nextRunAt) {
        await this.ensureProvisionConfig();
        await this.run(
            "UPDATE provision_config SET next_run_at = ?, updated_at = ? WHERE id = 'default'",
            nextRunAt || null,
            new Date().toISOString()
        );
    }

    async listProvisionJobs(limit = PROVISION_MAX_LIST_JOBS) {
        const bounded = Math.min(Math.max(Number(limit) || PROVISION_MAX_LIST_JOBS, 1), PROVISION_MAX_LIST_JOBS);
        return this.all(
            `SELECT id, idempotency_key, status, requested_count, created_count, failed_count,
                    created_by, created_at, started_at, finished_at, next_run_at,
                    cancel_requested, updated_at
             FROM provision_jobs ORDER BY created_at DESC LIMIT ?`,
            bounded
        );
    }

    async getProvisionJob(jobId) {
        return this.first("SELECT * FROM provision_jobs WHERE id = ? LIMIT 1", jobId);
    }

    async activeProvisionJob() {
        return this.first(
            `SELECT * FROM provision_jobs
             WHERE status IN ('pending', 'running') AND cancel_requested = 0
             ORDER BY created_at DESC LIMIT 1`
        );
    }

    async countProvisionJobsSince(since) {
        const row = await this.first(
            `SELECT COUNT(*) AS total FROM provision_jobs
             WHERE created_at >= ? AND status != 'cancelled' AND cancel_requested = 0`,
            since
        );
        return Number(row?.total || 0);
    }

    async insertProvisionJob(job) {
        const result = await this.run(
            `INSERT OR IGNORE INTO provision_jobs
                (id, idempotency_key, status, requested_count, created_count, failed_count,
                 created_by, created_at, started_at, finished_at, next_run_at,
                 cancel_requested, updated_at)
             VALUES (?, ?, 'pending', ?, 0, 0, ?, ?, NULL, NULL, ?, 0, ?)`,
            job.id,
            job.idempotencyKey,
            job.requestedCount,
            job.createdBy || null,
            job.createdAt,
            job.nextRunAt || job.createdAt,
            job.createdAt
        );
        const created = changes(result) === 1;
        const stored = await this.first(
            "SELECT * FROM provision_jobs WHERE idempotency_key = ? LIMIT 1",
            job.idempotencyKey
        );
        return { job: stored, created };
    }

    async listProvisionItems({ jobId = null, limit = PROVISION_MAX_LIST_ITEMS } = {}) {
        const bounded = Math.min(Math.max(Number(limit) || PROVISION_MAX_LIST_ITEMS, 1), PROVISION_MAX_LIST_ITEMS);
        if (jobId) {
            return this.all(
                `SELECT * FROM provision_items WHERE job_id = ? ORDER BY pool_index ASC LIMIT ?`,
                jobId,
                bounded
            );
        }
        return this.all(
            `SELECT * FROM provision_items ORDER BY created_at DESC, pool_index DESC LIMIT ?`,
            bounded
        );
    }

    async getProvisionItem(itemId) {
        return this.first("SELECT * FROM provision_items WHERE id = ? LIMIT 1", itemId);
    }

    async insertProvisionItems(items) {
        if (items.length === 0) return [];
        const now = new Date().toISOString();
        return this.db.batch(items.map((item) => this.db.prepare(
            `INSERT OR IGNORE INTO provision_items
                (id, job_id, pool_index, bucket, email, status, attempts,
                 account_id, error, next_run_at, claimed_at, completed_at,
                 created_at, updated_at)
             VALUES (?, ?, ?, ?, NULL, 'pending', 0, NULL, NULL, NULL, NULL, NULL, ?, ?)`
        ).bind(item.id, item.jobId, item.poolIndex, item.bucket, now, now)));
    }

    async claimProvisionItem(now) {
        const candidate = await this.first(
            `SELECT i.id FROM provision_items i
             JOIN provision_jobs j ON j.id = i.job_id
             WHERE i.status = 'pending'
               AND (i.next_run_at IS NULL OR i.next_run_at <= ?)
               AND j.status IN ('pending', 'running')
               AND j.cancel_requested = 0
             ORDER BY j.created_at ASC, i.pool_index ASC LIMIT 1`,
            now
        );
        if (!candidate) return null;
        const results = await this.db.batch([
            this.db.prepare(
                `UPDATE provision_items
                 SET status = 'running', attempts = attempts + 1, claimed_at = ?,
                     error = NULL, updated_at = ?
                 WHERE id = ? AND status = 'pending'`
            ).bind(now, now, candidate.id),
            this.db.prepare(
                `UPDATE provision_jobs
                 SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ?
                 WHERE id = (SELECT job_id FROM provision_items WHERE id = ?)
                   AND status IN ('pending', 'running') AND cancel_requested = 0`
            ).bind(now, now, candidate.id)
        ]);
        if (changes(results[0]) !== 1) return null;
        return this.getProvisionItem(candidate.id);
    }

    async getProvisionSecrets(itemId) {
        return this.first(
            `SELECT item_id, password_ciphertext, password_iv, access_key_id,
                    secret_ciphertext, secret_iv, created_at, updated_at
             FROM provision_secrets WHERE item_id = ? LIMIT 1`,
            itemId
        );
    }

    async completeProvisionItem(itemId, data) {
        const item = await this.getProvisionItem(itemId);
        if (!item) throw notFound("La tarea de aprovisionamiento no existe.");
        const job = await this.getProvisionJob(item.job_id);
        if (Number(job?.cancel_requested || 0) === 1 || item.status === "cancelled") {
            throw conflict("La tarea fue cancelada.");
        }
        if (item.status !== "running") {
            throw conflict("La tarea no está en ejecución.");
        }
        if (item.account_id) return item;

        const now = new Date().toISOString();
        const accountId = uuid();
        const credentialId = uuid();
        const results = await this.db.batch([
            this.db.prepare(
                `INSERT INTO storage_accounts
                    (id, name, provider, email, bucket, bucket_id, capacity_bytes,
                     committed_bytes, reserved_bytes, status, notes,
                     inventory_bytes, inventory_objects, inventory_at, created_at, updated_at)
                 VALUES (?, ?, 'tigris', ?, ?, ?, ?, 0, 0, 'active', ?, 0, 0, NULL, ?, ?)`
            ).bind(
                accountId,
                `Prisma Pool Bucket ${Number(item.pool_index)}`,
                data.email,
                item.bucket,
                item.bucket,
                DEFAULT_ACCOUNT_CAPACITY_BYTES,
                "Creada por el pool automático de Tigris.",
                now,
                now
            ),
            this.db.prepare(
                `INSERT INTO storage_credentials
                    (id, account_id, access_key_id, secret_ciphertext, secret_iv,
                     created_at, rotated_at, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`
            ).bind(
                credentialId,
                accountId,
                data.accessKeyId,
                data.secret.ciphertext,
                data.secret.iv,
                now,
                now
            ),
            this.db.prepare(
                `INSERT INTO provision_secrets
                    (item_id, password_ciphertext, password_iv, access_key_id,
                     secret_ciphertext, secret_iv, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(
                itemId,
                data.password.ciphertext,
                data.password.iv,
                data.accessKeyId,
                data.secret.ciphertext,
                data.secret.iv,
                now,
                now
            ),
            this.db.prepare(
                `UPDATE provision_items
                 SET status = 'completed', email = ?, account_id = ?, error = NULL,
                     next_run_at = NULL, completed_at = ?, updated_at = ?
                 WHERE id = ? AND status = 'running' AND account_id IS NULL`
            ).bind(data.email, accountId, now, now, itemId),
            this.db.prepare(
                `UPDATE provision_jobs
                 SET created_count = created_count + 1, updated_at = ?
                 WHERE id = ? AND status != 'cancelled'`
            ).bind(now, item.job_id)
        ]);
        if (changes(results[3]) !== 1) throw conflict("La tarea cambió de estado durante el registro.");
        await this.finalizeProvisionJob(item.job_id, now);
        return this.getProvisionItem(itemId);
    }

    async failProvisionItem(itemId, { error, nextRunAt, final = false }) {
        const item = await this.getProvisionItem(itemId);
        if (!item) throw notFound("La tarea de aprovisionamiento no existe.");
        if (item.status !== "running") {
            throw conflict("La tarea no está en ejecución.");
        }
        await this.run(
            `UPDATE provision_items
             SET status = ?, error = ?, next_run_at = ?, updated_at = ?
             WHERE id = ? AND status = 'running'`,
            final ? "failed" : "pending",
            String(error || "unknown").slice(0, 200),
            final ? null : nextRunAt,
            new Date().toISOString(),
            itemId
        );
        if (final) {
            await this.run(
                `UPDATE provision_jobs
                 SET failed_count = failed_count + 1, updated_at = ?
                 WHERE id = ? AND status != 'cancelled'`,
                new Date().toISOString(),
                item.job_id
            );
        }
        await this.finalizeProvisionJob(item.job_id, new Date().toISOString());
        return this.getProvisionItem(itemId);
    }

    async finalizeProvisionJob(jobId, now = new Date().toISOString()) {
        const job = await this.getProvisionJob(jobId);
        if (!job || job.status === "cancelled" || Number(job.cancel_requested || 0) === 1) return job;
        const items = await this.listProvisionItems({ jobId, limit: PROVISION_MAX_LIST_ITEMS });
        const open = items.some((item) => ["pending", "running"].includes(item.status));
        if (open) return job;
        await this.run(
            `UPDATE provision_jobs SET status = ?, finished_at = ?, updated_at = ?
             WHERE id = ? AND status != 'cancelled'`,
            Number(job.failed_count) > 0 ? "completed_with_failures" : "completed",
            now,
            now,
            jobId
        );
        return this.getProvisionJob(jobId);
    }

    /** Los jobs sin items no pueden ser reclamados: se cierran para no bloquear el pool. */
    async cancelEmptyProvisionJobs(now = new Date().toISOString()) {
        const result = await this.run(
            `UPDATE provision_jobs
             SET status = 'cancelled', cancel_requested = 1, finished_at = ?, updated_at = ?
             WHERE status IN ('pending', 'running')
               AND NOT EXISTS (SELECT 1 FROM provision_items i WHERE i.job_id = provision_jobs.id)`,
            now,
            now
        );
        return changes(result);
    }

    /** Detiene la corrida activa sin tocar enabled ni la programación automática. */
    async stopProvision(now = new Date().toISOString(), nextRunAt = null) {
        const results = await this.db.batch([
            this.db.prepare(
                `UPDATE provision_config SET next_run_at = ?, updated_at = ? WHERE id = 'default'`
            ).bind(nextRunAt, now),
            this.db.prepare(
                `UPDATE provision_jobs
                 SET status = 'cancelled', cancel_requested = 1, finished_at = ?,
                     updated_at = ?
                 WHERE status IN ('pending', 'running')`
            ).bind(now, now),
            this.db.prepare(
                `UPDATE provision_items SET status = 'cancelled', updated_at = ?
                 WHERE status IN ('pending', 'running')`
            ).bind(now)
        ]);
        return {
            jobs: changes(results[1]),
            items: changes(results[2])
        };
    }

    async cancelProvision(now = new Date().toISOString()) {
        const results = await this.db.batch([
            this.db.prepare(
                `UPDATE provision_config
                 SET enabled = 0, next_run_at = NULL, updated_at = ? WHERE id = 'default'`
            ).bind(now),
            this.db.prepare(
                `UPDATE provision_jobs
                 SET status = 'cancelled', cancel_requested = 1, finished_at = ?,
                     updated_at = ?
                 WHERE status IN ('pending', 'running')`
            ).bind(now, now),
            this.db.prepare(
                `UPDATE provision_items SET status = 'cancelled', updated_at = ?
                 WHERE status IN ('pending', 'running')`
            ).bind(now)
        ]);
        return {
            jobs: changes(results[1]),
            items: changes(results[2])
        };
    }
}
