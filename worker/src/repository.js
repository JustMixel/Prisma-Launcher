import { conflict, notFound } from "./errors.js";

function rows(result) {
    return result?.results || [];
}

function changes(result) {
    return Number(result?.changes || 0);
}

function affectedRows(result) {
    const returned = Array.isArray(result?.results) ? result.results.length : 0;
    return returned > 0 ? returned : changes(result);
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
                   AND (capacity_bytes - committed_bytes - reserved_bytes) >= ?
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
        return accounts.map((account) => ({
            accountId: account.id,
            name: account.name,
            provider: account.provider,
            bucket: account.bucket,
            status: account.status,
            capacityBytes: Number(account.capacity_bytes),
            usedBytes: Number(account.committed_bytes),
            reservedBytes: Number(account.reserved_bytes),
            availableBytes: Math.max(
                0,
                Number(account.capacity_bytes) - Number(account.committed_bytes) - Number(account.reserved_bytes)
            ),
            inventoryBytes: Number(account.inventory_bytes || 0),
            inventoryObjects: Number(account.inventory_objects || 0),
            inventoryAt: account.inventory_at || null
        }));
    }
}
