import {
    DEFAULT_ACCOUNT_CAPACITY_BYTES,
    PROVISION_AGENT_LOST_DISCARD_ERROR,
    PROVISION_AGENT_LOST_ERROR,
    PROVISION_DEFAULT_BATCH_SIZE,
    PROVISION_DEFAULT_BUCKET_PREFIX,
    PROVISION_DEFAULT_BUCKET_SUFFIX,
    PROVISION_DEFAULT_ENABLED,
    PROVISION_DEFAULT_NEXT_POOL_INDEX,
    PROVISION_DEFAULT_INTERVAL_HOURS,
    PROVISION_DEFAULT_MAX_PER_DAY,
    PROVISION_LEASE_SECONDS,
    PROVISION_LEGACY_AGENT_LOST_ERROR,
    PROVISION_MAX_ATTEMPTS,
    PROVISION_MAX_LIST_ITEMS,
    PROVISION_MAX_LIST_JOBS,
    PROVISION_REPLACED_ERROR,
    PROVISION_STALE_CLAIM_MINUTES,
    provisionBackoffMs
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

    async getAccountByBucket(bucket) {
        return this.first(
            `SELECT id, name, provider, email, bucket, bucket_id, capacity_bytes,
                    committed_bytes, reserved_bytes, status, notes,
                    inventory_bytes, inventory_objects, inventory_at, created_at, updated_at
             FROM storage_accounts WHERE bucket = ? LIMIT 1`,
            bucket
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

    async getAsset(publicId) {
        return this.first(
            `SELECT * FROM assets WHERE public_id = ? LIMIT 1`,
            publicId
        );
    }

    async insertAsset(asset) {
        await this.run(
            `INSERT INTO assets
                (id, public_id, owner_id, content_type, size_bytes, storage_account_id, object_key, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            asset.id,
            asset.publicId,
            asset.ownerId,
            asset.contentType,
            asset.sizeBytes,
            asset.accountId,
            asset.objectKey,
            asset.createdAt
        );
        return this.getAsset(asset.publicId);
    }

    async deleteAsset(publicId) {
        const result = await this.run(`DELETE FROM assets WHERE public_id = ?`, publicId);
        return changes(result) > 0;
    }

    // Suma (o resta, con bytes negativos) el tamaño comprometido de una cuenta.
    async addCommitted(accountId, bytes) {
        await this.run(
            `UPDATE storage_accounts SET committed_bytes = MAX(0, committed_bytes + ?),
                updated_at = ? WHERE id = ?`,
            Number(bytes) || 0,
            new Date().toISOString(),
            accountId
        );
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
        const mod = await this.first(
            "SELECT * FROM mods WHERE public_id = ? AND status = 'available' LIMIT 1",
            publicId
        );
        if (mod) return mod;
        const object = await this.first(
            "SELECT * FROM distributed_objects WHERE public_id = ? AND status = 'available' LIMIT 1",
            publicId
        );
        if (!object) return null;
        const shards = await this.listDistributedShards(object.id);
        if (shards.length === 0) return null;
        return {
            id: object.id,
            public_id: object.public_id,
            creator_id: object.creator_id,
            title: object.title,
            storage_account_id: shards[0].storage_account_id,
            provider: shards[0].provider,
            bucket: shards[0].bucket,
            object_key: shards[0].object_key,
            file_name: object.file_name,
            content_type: object.content_type,
            size_bytes: object.size_bytes,
            sha256: object.sha256,
            status: object.status,
            distributed: true
        };
    }

    async getModBySha256(sha256) {
        const mod = await this.first(
            "SELECT public_id, file_name, size_bytes, created_at FROM mods WHERE sha256 = ? AND status = 'available' LIMIT 1",
            sha256
        );
        if (mod) return mod;
        const distributed = await this.first(
            "SELECT public_id, file_name, size_bytes, created_at FROM distributed_objects WHERE sha256 = ? AND status = 'available' LIMIT 1",
            sha256
        );
        return distributed || null;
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

    // Borra el registro del mod del almacenamiento y libera sus bytes
    // comprometidos (el objeto ya se eliminó de Tigris).
    async markModDeleted(publicId) {
        const mod = await this.first(
            "SELECT id, storage_account_id, size_bytes FROM mods WHERE public_id = ? LIMIT 1",
            publicId
        );
        if (!mod) return false;
        const now = new Date().toISOString();
        await this.db.batch([
            this.db.prepare(
                "UPDATE mods SET status = 'deleted', updated_at = ? WHERE id = ?"
            ).bind(now, mod.id),
            this.db.prepare(
                `UPDATE storage_accounts
                 SET committed_bytes = MAX(0, committed_bytes - ?), updated_at = ?
                 WHERE id = ?`
            ).bind(Number(mod.size_bytes || 0), now, mod.storage_account_id)
        ]);
        return true;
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
                 status, reserved_bytes, distributed_object_id, shard_index,
                 created_at, updated_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            session.distributedObjectId || null,
            session.shardIndex ?? null,
            session.createdAt,
            session.createdAt,
            session.expiresAt
        );
    }

    async insertDistributedObject(object) {
        await this.run(
            `INSERT INTO distributed_objects
                (id, public_id, creator_id, title, file_name, content_type, size_bytes,
                 sha256, shard_count, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            object.id,
            object.publicId,
            object.creatorId,
            object.title,
            object.fileName,
            object.contentType,
            object.sizeBytes,
            object.sha256,
            object.shardCount,
            object.status,
            object.createdAt,
            object.createdAt
        );
    }

    async getDistributedObject(publicId, status = "available") {
        return this.first(
            `SELECT * FROM distributed_objects
             WHERE public_id = ? ${status ? "AND status = ?" : ""} LIMIT 1`,
            ...(status ? [publicId, status] : [publicId])
        );
    }

    async listDistributedShards(objectId) {
        const sessions = await this.all(
            `SELECT s.id, s.public_id, s.creator_id, s.storage_account_id, s.object_key,
                    s.file_name, s.content_type, s.size_bytes, s.part_size, s.total_parts,
                    s.sha256, s.status, s.shard_index, s.provider_upload_id,
                    a.provider AS account_provider, a.bucket AS account_bucket,
                    a.status AS account_status, c.status AS credential_status
             FROM upload_sessions s
             JOIN storage_accounts a ON a.id = s.storage_account_id
             LEFT JOIN storage_credentials c ON c.account_id = s.storage_account_id
             WHERE s.distributed_object_id = ?
             ORDER BY s.shard_index ASC`,
            objectId
        );
        return sessions.map((session) => ({
            ...session,
            provider: session.account_provider,
            bucket: session.account_bucket,
            distributed: true
        }));
    }

    async setDistributedObjectStatus(publicId, status, extra = {}) {
        await this.run(
            `UPDATE distributed_objects
             SET status = ?, failure_reason = ?, updated_at = ?
             WHERE public_id = ?`,
            status,
            String(extra.failureReason || "").slice(0, 200) || null,
            new Date().toISOString(),
            publicId
        );
    }

    async reserveDistributedCapacity(reservations) {
        if (reservations.length === 0) return;
        const now = new Date().toISOString();
        const statements = [];
        for (const reservation of reservations) {
            statements.push(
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
            );
        }
        const results = await this.db.batch(statements);
        for (let index = 0; index < reservations.length; index += 1) {
            if (affectedRows(results[index * 2]) !== 1) {
                throw conflict("No hay capacidad distribuida suficiente para este archivo.");
            }
        }
    }

    async releaseDistributedReservations(uploadIds) {
        const found = [];
        for (const uploadId of uploadIds) {
            const reservation = await this.first(
                "SELECT id, storage_account_id, bytes FROM quota_reservations WHERE upload_session_id = ? LIMIT 1",
                uploadId
            );
            if (reservation) found.push(reservation);
        }
        if (found.length === 0) return;
        const now = new Date().toISOString();
        const statements = [];
        for (const reservation of found) {
            statements.push(
                this.db.prepare("DELETE FROM quota_reservations WHERE id = ? RETURNING id").bind(reservation.id),
                this.db.prepare(
                    `UPDATE storage_accounts
                     SET reserved_bytes = MAX(0, reserved_bytes - ?), updated_at = ?
                     WHERE id = ?`
                ).bind(reservation.bytes, now, reservation.storage_account_id)
            );
        }
        await this.db.batch(statements);
    }

    async commitDistributedReservations(uploadIds) {
        const found = [];
        for (const uploadId of uploadIds) {
            const reservation = await this.first(
                "SELECT id, storage_account_id, bytes FROM quota_reservations WHERE upload_session_id = ? LIMIT 1",
                uploadId
            );
            if (!reservation) throw notFound("Falta una reserva distribuida.");
            found.push(reservation);
        }
        if (found.length === 0) return;
        const now = new Date().toISOString();
        const statements = [];
        for (const reservation of found) {
            statements.push(
                this.db.prepare("DELETE FROM quota_reservations WHERE id = ? RETURNING id").bind(reservation.id),
                this.db.prepare(
                    `UPDATE storage_accounts
                     SET reserved_bytes = MAX(0, reserved_bytes - ?),
                         committed_bytes = committed_bytes + ?,
                         updated_at = ?
                     WHERE id = ?`
                ).bind(reservation.bytes, reservation.bytes, now, reservation.storage_account_id)
            );
        }
        const results = await this.db.batch(statements);
        for (let index = 0; index < found.length; index += 1) {
            if (affectedRows(results[index * 2]) !== 1) {
                throw conflict("No se pudieron cerrar las reservas distribuidas.");
            }
        }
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
                 bucket_prefix, bucket_suffix, next_pool_index, next_run_at,
                 updated_at, updated_by)
             VALUES ('default', ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
            PROVISION_DEFAULT_ENABLED ? 1 : 0,
            PROVISION_DEFAULT_INTERVAL_HOURS,
            PROVISION_DEFAULT_BATCH_SIZE,
            PROVISION_DEFAULT_MAX_PER_DAY,
            PROVISION_DEFAULT_BUCKET_PREFIX,
            PROVISION_DEFAULT_BUCKET_SUFFIX,
            PROVISION_DEFAULT_NEXT_POOL_INDEX,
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
            nextPoolIndex: Number(row.next_pool_index || 1),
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
                 bucket_prefix = ?, bucket_suffix = ?, next_pool_index = ?,
                  next_run_at = ?,
                 updated_at = ?, updated_by = ?
             WHERE id = 'default'`,
            config.enabled ? 1 : 0,
            config.intervalHours,
            config.batchSize,
            config.maxPerDay,
            config.bucketPrefix,
            config.bucketSuffix,
            Number(config.nextPoolIndex || 1),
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

    /** Reencola un item cerrado sin cuenta en vez de insertar un índice duplicado. */
    async reuseProvisionItem(itemId, { jobId, now }) {
        const item = await this.getProvisionItem(itemId);
        if (!item || item.account_id ||
            !["failed", "cancelled"].includes(item.status)) return null;
        const result = await this.run(
            `UPDATE provision_items
                SET job_id = ?, status = 'pending', attempts = 0, error = NULL,
                    next_run_at = NULL, claimed_at = NULL, completed_at = NULL,
                    updated_at = ?
              WHERE id = ? AND account_id IS NULL
                AND status IN ('failed', 'cancelled')`,
            jobId,
            now,
            itemId
        );
        if (changes(result) !== 1) return null;
        return this.getProvisionItem(itemId);
    }

    // Sólo se reclaman tareas pending. Un running huérfano se devuelve a la
    // cola con backoff; expireStaleProvisionItems no reactiva un claim abierto.
    async claimProvisionItem(now, opts = null) {
        const options = (opts && typeof opts === "object") ? opts : { staleBefore: opts };
        const agentId = options.agentId ? String(options.agentId).slice(0, 120) : null;
        const leaseToken = uuid();
        const leaseExpiresAt = new Date(Date.parse(now) + PROVISION_LEASE_SECONDS * 1000).toISOString();
        const candidate = await this.first(
            `SELECT i.id, i.status FROM provision_items i
             JOIN provision_jobs j ON j.id = i.job_id
             WHERE i.status = 'pending' AND (i.next_run_at IS NULL OR i.next_run_at <= ?)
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
                     error = NULL, agent_id = ?, lease_token = ?, heartbeat_at = ?,
                     lease_expires_at = ?, updated_at = ?
                 WHERE id = ? AND status = 'pending'`
            ).bind(now, agentId, leaseToken, now, leaseExpiresAt, now, candidate.id),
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

    async heartbeatProvisionItem(itemId, leaseToken, now = new Date().toISOString()) {
        const item = await this.getProvisionItem(itemId);
        if (!item) throw notFound("La tarea de aprovisionamiento no existe.");
        if (item.status !== "running") throw conflict("La tarea no está en ejecución.");
        if (item.lease_token && String(leaseToken || "") !== String(item.lease_token)) {
            throw conflict("Lease inválido para la tarea.");
        }
        const leaseExpiresAt = new Date(Date.parse(now) + PROVISION_LEASE_SECONDS * 1000).toISOString();
        const result = await this.run(
            `UPDATE provision_items
                SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
              WHERE id = ? AND status = 'running' AND (lease_token IS NULL OR lease_token = ?)`,
            now,
            leaseExpiresAt,
            now,
            itemId,
            item.lease_token || leaseToken || ""
        );
        if (changes(result) !== 1) throw conflict("No se pudo renovar el lease.");
        return this.getProvisionItem(itemId);
    }


    /** Un running huérfano vuelve a la cola; al tope conserva bucket y cambia de buzón. */
    async expireStaleProvisionItems(now, staleBefore, maxAttempts = PROVISION_MAX_ATTEMPTS) {
        const stale = await this.all(
            `SELECT id, job_id, attempts, email FROM provision_items
             WHERE status = 'running' AND claimed_at IS NOT NULL
               AND ((lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
                    OR (lease_expires_at IS NULL AND claimed_at <= ?))`,
            now,
            staleBefore
        );
        if (stale.length === 0) return [];
        const statements = [];
        const plan = [];
        for (const item of stale) {
            const attempts = Number(item.attempts || 0);
            const final = attempts >= maxAttempts;
            const nextRunAt = final ? now
                : new Date(Date.now() + provisionBackoffMs(attempts)).toISOString();
            plan.push({
                jobId: item.job_id,
                itemId: item.id,
                final,
                discarded: final,
                index: statements.length
            });
            statements.push(this.db.prepare(
                `UPDATE provision_items
                    SET status = 'pending', attempts = ?, email = ?, error = ?,
                        next_run_at = ?, claimed_at = NULL, agent_id = NULL,
                        lease_token = NULL, heartbeat_at = NULL, lease_expires_at = NULL,
                        updated_at = ?
                  WHERE id = ? AND status = 'running'
                    AND ((lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
                         OR (lease_expires_at IS NULL AND claimed_at <= ?))`
            ).bind(
                final ? 0 : attempts,
                final ? null : item.email || null,
                final ? PROVISION_AGENT_LOST_DISCARD_ERROR : PROVISION_AGENT_LOST_ERROR,
                nextRunAt,
                now,
                item.id,
                now,
                staleBefore
            ));
            if (final) {
                statements.push(this.db.prepare(
                    `DELETE FROM provision_secrets WHERE item_id = ?`
                ).bind(item.id));
                statements.push(this.db.prepare(
                    `UPDATE provision_jobs
                        SET status = 'running', finished_at = NULL, updated_at = ?
                      WHERE id = ? AND status != 'cancelled' AND cancel_requested = 0`
                ).bind(now, item.job_id));
            }
        }
        const results = await this.db.batch(statements);
        const expired = [];
        for (const entry of plan) {
            if (changes(results[entry.index]) === 1) {
                expired.push({
                    jobId: entry.jobId,
                    itemId: entry.itemId,
                    final: entry.final,
                    discarded: entry.discarded
                });
            }
        }
        return expired;
    }

    /** El cliente confirma la muerte del agente y libera sus claims abiertos. */
    async releaseProvisionClaims(now, staleBefore, maxAttempts = PROVISION_MAX_ATTEMPTS) {
        const running = await this.all(
            `SELECT i.id, i.job_id, i.attempts, i.email, i.lease_token, i.lease_expires_at FROM provision_items i
              JOIN provision_jobs j ON j.id = i.job_id
             WHERE i.status = 'running' AND i.claimed_at IS NOT NULL
               AND i.account_id IS NULL
               AND ((i.lease_expires_at IS NOT NULL AND i.lease_expires_at <= ?)
                    OR (i.lease_expires_at IS NULL AND i.claimed_at <= ?))
               AND j.status IN ('pending', 'running') AND j.cancel_requested = 0`,
            now,
            staleBefore
        );
        if (running.length === 0) return [];
        const statements = [];
        const plan = [];
        for (const item of running) {
            const attempts = Number(item.attempts || 0);
            const final = attempts >= maxAttempts;
            plan.push({
                jobId: item.job_id,
                itemId: item.id,
                final,
                discarded: final,
                index: statements.length
            });
            statements.push(this.db.prepare(
                `UPDATE provision_items
                    SET status = 'pending', attempts = ?, email = ?, error = ?,
                        next_run_at = ?, claimed_at = NULL, agent_id = NULL,
                        lease_token = NULL, heartbeat_at = NULL, lease_expires_at = NULL,
                        updated_at = ?
                  WHERE id = ? AND status = 'running'
                    AND ((lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
                         OR (lease_expires_at IS NULL AND claimed_at <= ?))`
            ).bind(
                final ? 0 : attempts,
                final ? null : item.email || null,
                final ? PROVISION_AGENT_LOST_DISCARD_ERROR : PROVISION_AGENT_LOST_ERROR,
                now,
                now,
                item.id,
                now,
                staleBefore
            ));
            if (final) {
                statements.push(this.db.prepare(
                    `DELETE FROM provision_secrets WHERE item_id = ?`
                ).bind(item.id));
            }
            statements.push(this.db.prepare(
                `UPDATE provision_jobs
                    SET status = 'running', finished_at = NULL, updated_at = ?
                  WHERE id = ? AND status != 'cancelled' AND cancel_requested = 0`
            ).bind(now, item.job_id));
        }
        const results = await this.db.batch(statements);
        const released = [];
        for (const entry of plan) {
            if (changes(results[entry.index]) === 1) {
                released.push({
                    jobId: entry.jobId,
                    itemId: entry.itemId,
                    final: entry.final,
                    discarded: entry.discarded
                });
            }
        }
        return released;
    }


    /** Buckets con error de agente caído y sin cuenta real asignada. */
    async listUnresolvedProvisionItems(limit = PROVISION_MAX_LIST_ITEMS) {
        const accounts = await this.listAccounts();
        const usedBuckets = new Set(accounts.map((account) => String(account.bucket || "")));
        const bounded = Math.min(Math.max(Number(limit) || PROVISION_MAX_LIST_ITEMS, 1), PROVISION_MAX_LIST_ITEMS);
        const items = await this.all(
            `SELECT * FROM provision_items
             WHERE status IN ('failed', 'cancelled') AND account_id IS NULL
               AND error IN (?, ?, ?)
             ORDER BY pool_index ASC LIMIT ?`,
            PROVISION_AGENT_LOST_ERROR,
            PROVISION_LEGACY_AGENT_LOST_ERROR,
            PROVISION_AGENT_LOST_DISCARD_ERROR,
            bounded
        );
        return items.filter((item) => !usedBuckets.has(String(item.bucket || "")));
    }

    /** Reencola el bucket original y cancela su reemplazo para conservar un claim activo. */
    async requeueUnresolvedProvisionItem(itemId, { now, nextRunAt }) {
        const item = await this.getProvisionItem(itemId);
        if (!item || item.account_id ||
            !["failed", "cancelled"].includes(item.status) ||
            ![PROVISION_AGENT_LOST_ERROR, PROVISION_LEGACY_AGENT_LOST_ERROR,
              PROVISION_AGENT_LOST_DISCARD_ERROR]
                .includes(String(item.error || ""))) {
            return null;
        }
        const job = await this.getProvisionJob(item.job_id);
        if (!job || job.status === "cancelled" || Number(job.cancel_requested || 0) === 1) return null;

        const replacements = await this.all(
            `SELECT id FROM provision_items
             WHERE job_id = ? AND id != ? AND status = 'pending' AND pool_index > ?
             ORDER BY pool_index ASC`,
            item.job_id,
            item.id,
            Number(item.pool_index || 0)
        );
        const statements = replacements.map((replacement) => this.db.prepare(
            `UPDATE provision_items
             SET status = 'cancelled', error = ?, next_run_at = NULL, updated_at = ?
             WHERE id = ? AND status = 'pending'`
        ).bind(PROVISION_REPLACED_ERROR, now, replacement.id));
        const decrement = item.status === "failed" ? 1 : 0;
        statements.push(this.db.prepare(
            `UPDATE provision_items
             SET status = 'pending', attempts = 0, error = ?, next_run_at = ?,
                 claimed_at = NULL, updated_at = ?
             WHERE id = ? AND status IN ('failed', 'cancelled') AND account_id IS NULL`
        ).bind(PROVISION_AGENT_LOST_ERROR, nextRunAt, now, item.id));
        statements.push(this.db.prepare(
            `UPDATE provision_jobs
             SET status = 'running', finished_at = NULL,
                 failed_count = MAX(0, failed_count - ?), updated_at = ?
             WHERE id = ? AND status != 'cancelled' AND cancel_requested = 0`
        ).bind(decrement, now, item.job_id));
        await this.db.batch(statements);
        return this.getProvisionItem(item.id);
    }

    /** Reabre un bucket por acción manual aunque no haya agente que lo reclame. */
    async retryProvisionItem(itemId, { now, staleBefore, leaseBefore }) {
        const item = await this.getProvisionItem(itemId);
        if (!item) throw notFound("La tarea de aprovisionamiento no existe.");
        if (item.account_id) throw conflict("El bucket ya tiene una cuenta creada.");
        if (!["pending", "running", "failed", "cancelled"].includes(item.status)) {
            throw conflict("La tarea no se puede reintentar en su estado actual.");
        }
        if (item.status === "running") {
            const leaseExpiresAt = Date.parse(item.lease_expires_at || 0);
            const claimedAt = Date.parse(item.claimed_at || 0);
            const leaseExpired = Number.isFinite(leaseExpiresAt) && leaseExpiresAt > 0 &&
                (!leaseBefore || leaseExpiresAt <= Date.parse(leaseBefore));
            const legacyClaimStale = !Number.isFinite(leaseExpiresAt) && Number.isFinite(claimedAt) &&
                claimedAt > 0 && (!staleBefore || claimedAt <= Date.parse(staleBefore));
            if (!leaseExpired && !legacyClaimStale) {
                throw conflict("La tarea sigue en ejecución; espera al agente activo.");
            }
        }
        const results = await this.db.batch([
            this.db.prepare(
                `UPDATE provision_items
                    SET status = 'pending', attempts = 0, error = NULL,
                        next_run_at = ?, claimed_at = NULL, updated_at = ?,
                        lease_token = NULL, agent_id = NULL,
                        heartbeat_at = NULL, lease_expires_at = NULL
                  WHERE id = ? AND account_id IS NULL
                    AND status IN ('pending', 'running', 'failed', 'cancelled')`
            ).bind(now, now, itemId),
            this.db.prepare(
                `UPDATE provision_jobs
                    SET status = 'running', finished_at = NULL, cancel_requested = 0,
                        failed_count = MAX(0, failed_count - ?), updated_at = ?
                  WHERE id = ?`
            ).bind(item.status === "failed" ? 1 : 0, now, item.job_id)
        ]);
        if (changes(results[0]) !== 1) throw conflict("La tarea cambió de estado durante el reintento.");
        return this.getProvisionItem(itemId);
    }

    /** Reabre un job cerrado por finalize cuando aún quedan cuentas por crear. */
    async reopenProvisionJob(jobId, now = new Date().toISOString()) {
        await this.run(
            `UPDATE provision_jobs
             SET status = 'running', finished_at = NULL, updated_at = ?
             WHERE id = ? AND status IN ('completed', 'completed_with_failures')
               AND cancel_requested = 0
               AND created_count + failed_count < requested_count`,
            now,
            jobId
        );
        return this.getProvisionJob(jobId);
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
        if (item.lease_token && item.agent_id && data?.leaseToken && String(data.leaseToken) !== String(item.lease_token)) {
            throw conflict("Lease inválido para la tarea.");
        }
        if (item.lease_token && item.agent_id && !data?.leaseToken) {
            throw conflict("Lease requerido para completar la tarea.");
        }
                if (item.account_id) return item;

        const existingAccount = await this.getAccountByBucket(item.bucket);
        if (existingAccount) {
            throw conflict(`El bucket ya tiene una cuenta registrada: ${item.bucket}`);
        }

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
                     next_run_at = NULL, completed_at = ?, agent_id = NULL,
                     lease_token = NULL, heartbeat_at = NULL, lease_expires_at = NULL,
                     updated_at = ?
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

    async failProvisionItem(itemId, { error, nextRunAt, final = false, leaseToken = null }) {
        const item = await this.getProvisionItem(itemId);
        if (!item) throw notFound("La tarea de aprovisionamiento no existe.");
        if (item.status !== "running") {
            throw conflict("La tarea no está en ejecución.");
        }
        if (item.lease_token && item.agent_id && leaseToken && String(leaseToken) !== String(item.lease_token)) {
            throw conflict("Lease inválido para la tarea.");
        }
        if (item.lease_token && item.agent_id && !leaseToken) {
            throw conflict("Lease requerido para reportar fallo.");
        }
        const nowIso = new Date().toISOString();
        await this.run(
            `UPDATE provision_items
             SET status = ?, error = ?, next_run_at = ?, agent_id = NULL,
                 lease_token = NULL, heartbeat_at = NULL, lease_expires_at = NULL,
                 claimed_at = CASE WHEN ? THEN claimed_at ELSE NULL END, updated_at = ?
             WHERE id = ? AND status = 'running'`,
            final ? "failed" : "pending",
            String(error || "unknown").slice(0, 200),
            final ? null : nextRunAt,
            final ? 1 : 0,
            nowIso,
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

    /** Descarta la cuenta sin cerrar el bucket: el mismo índice sigue en la cola. */
    async discardProvisionAccount(itemId, { error, nextRunAt, now }) {
        const item = await this.getProvisionItem(itemId);
        if (!item || item.account_id || item.status !== "running") return null;
        const results = await this.db.batch([
            this.db.prepare(
                `UPDATE provision_items
                    SET status = 'pending', attempts = 0, email = NULL, error = ?,
                        next_run_at = ?, claimed_at = NULL, agent_id = NULL,
                        lease_token = NULL, heartbeat_at = NULL, lease_expires_at = NULL,
                        updated_at = ?
                  WHERE id = ? AND status = 'running' AND account_id IS NULL`
                        ).bind(String(error || "").slice(0, 200), nextRunAt, now, itemId),
            this.db.prepare(
                `DELETE FROM provision_secrets WHERE item_id = ?`
            ).bind(itemId),
            this.db.prepare(
                `UPDATE provision_jobs
                    SET status = 'running', finished_at = NULL, updated_at = ?
                  WHERE id = ? AND status != 'cancelled' AND cancel_requested = 0`
            ).bind(now, item.job_id)
        ]);
        if (changes(results[0]) !== 1) return null;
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

    /** Borra el historial cerrado. Las tareas activas y las cuentas no se tocan. */
    async clearProvisionHistory() {
        const result = await this.run(
            `DELETE FROM provision_items WHERE status NOT IN ('pending', 'running')`
        );
        return { items: changes(result) };
    }
}
