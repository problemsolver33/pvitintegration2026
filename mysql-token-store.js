/**
 * mysql-token-store.js — store de tokens PVIT persistant (mysql2/promise).
 * Optionnel : en dev, le store mémoire par défaut suffit.
 *
 * Table attendue :
 *   CREATE TABLE pvit_tokens (
 *     id INT AUTO_INCREMENT PRIMARY KEY,
 *     account_code VARCHAR(255) NOT NULL UNIQUE,
 *     access_token TEXT NOT NULL,
 *     expires_at DATETIME NOT NULL,
 *     name VARCHAR(50) DEFAULT NULL
 *   );
 *
 * Usage :
 *   const pool = require('mysql2/promise').createPool({...});
 *   const tokenStore = createMysqlTokenStore(pool);
 *   const pvit = createPvitClient({ ...config, tokenStore });
 */

function createMysqlTokenStore(pool) {
    if (!pool || typeof pool.query !== 'function') {
        throw new Error('[pvit] createMysqlTokenStore attend un pool mysql2/promise');
    }
    return {
        async get(accountCode) {
            const [rows] = await pool.query(
                'SELECT access_token, expires_at FROM pvit_tokens WHERE account_code = ?',
                [accountCode]
            );
            if (!rows.length) return null;
            return {
                token: rows[0].access_token,
                expiresAt: new Date(rows[0].expires_at).getTime()
            };
        },
        async set(accountCode, { token, expiresAt, name }) {
            await pool.query(
                `INSERT INTO pvit_tokens (account_code, access_token, expires_at, name)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE
                   access_token = VALUES(access_token),
                   expires_at   = VALUES(expires_at),
                   name         = VALUES(name)`,
                [accountCode, token, new Date(expiresAt), name || null]
            );
        }
    };
}

module.exports = { createMysqlTokenStore };
