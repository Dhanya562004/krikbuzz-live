import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { Pool } from 'pg';
import { AppConfig } from '../config';

export async function seedAdminUser(pool: Pool, config: AppConfig): Promise<void> {
  const existing = await pool.query('SELECT id FROM users WHERE email = $1', [config.adminEmail]);
  const passwordHash = await bcrypt.hash(config.adminPassword, 10);

  if (existing.rowCount === 0) {
    await pool.query(
      `INSERT INTO users (id, email, name, password_hash, role)
       VALUES ($1, $2, $3, $4, 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [crypto.randomUUID(), config.adminEmail, config.adminName, passwordHash]
    );
    return;
  }

  // Ensure the configured admin account keeps admin role if DB was pre-populated
  await pool.query(
    `UPDATE users SET role = 'admin', password_hash = $2 WHERE email = $1`,
    [config.adminEmail, passwordHash]
  );
}
