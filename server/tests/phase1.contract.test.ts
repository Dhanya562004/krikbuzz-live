import dotenv from 'dotenv';
import path from 'path';
import request from 'supertest';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createAuthMiddleware } from '../src/auth/middleware';
import { seedAdminUser } from '../src/auth/seed';
import { loadConfig } from '../src/config';
import { applySchema, createPool, seedDemoMatch } from '../src/db';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const dbUrl =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: dbUrl,
  JWT_SECRET: 'test-secret-key-for-vitest-123456',
  ADMIN_EMAIL: 'admin-test@krikbuzz.live',
  ADMIN_PASSWORD: 'AdminTestPassword1!'
});

describe('Phase 1 contract tests', () => {
  let pool: Pool;
  let app: ReturnType<typeof createApp>;
  const fanEmail = `fan-${Date.now()}@example.com`;

  beforeAll(async () => {
    pool = createPool(config.databaseUrl);
    await applySchema(pool);
    await seedDemoMatch(pool);
    await seedAdminUser(pool, config);
    await pool.query('DELETE FROM users WHERE email = $1', [fanEmail]);
    app = createApp({ pool, config });
  });

  afterAll(async () => {
    if (pool) {
      await pool.query('DELETE FROM users WHERE email = ANY($1)', [[fanEmail, config.adminEmail]]);
      await pool.end();
    }
  });

  it('GET /api/health returns 200 ok without auth', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('POST /api/auth/signup creates a fan and ignores role escalation', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      email: fanEmail,
      password: 'Password123!',
      name: 'Test Fan',
      role: 'admin'
    });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.email).toBe(fanEmail);
    expect(res.body.user.role).toBe('fan');
    expect(res.body.user.password_hash).toBeUndefined();
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it('POST /api/auth/signup returns 409 on duplicate email', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      email: fanEmail,
      password: 'Password123!',
      name: 'Duplicate Fan'
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('EMAIL_TAKEN');
    expect(typeof res.body.message).toBe('string');
  });

  it('POST /api/auth/signup returns 400 on weak password or missing name', async () => {
    const weak = await request(app).post('/api/auth/signup').send({
      email: `short-${Date.now()}@example.com`,
      password: 'short',
      name: 'Short'
    });
    expect(weak.status).toBe(400);
    expect(weak.body.error).toBe('VALIDATION_ERROR');

    const noName = await request(app).post('/api/auth/signup').send({
      email: `noname-${Date.now()}@example.com`,
      password: 'Password123!',
      name: '   '
    });
    expect(noName.status).toBe(400);
  });

  it('POST /api/auth/login returns 200 with valid credentials', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: fanEmail,
      password: 'Password123!'
    });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.role).toBe('fan');
  });

  it('POST /api/auth/login returns 401 with identical message for unknown email and wrong password', async () => {
    const unknown = await request(app).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: 'Password123!'
    });
    const wrongPw = await request(app).post('/api/auth/login').send({
      email: fanEmail,
      password: 'WrongPassword123!'
    });
    expect(unknown.status).toBe(401);
    expect(wrongPw.status).toBe(401);
    expect(unknown.body.message).toBe(wrongPw.body.message);
  });

  it('seeded admin can log in with role admin', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: config.adminEmail,
      password: config.adminPassword
    });
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('admin');
  });

  it('GET /api/matches returns an array including the demo match', async () => {
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const demo = res.body.find((m: { id: string }) => m.id === 'demo');
    expect(demo).toBeDefined();
    expect(demo.name).toBeTruthy();
    expect(demo.teams).toHaveLength(2);
    expect(demo.status).toBe('live');
  });

  it('unknown API endpoint returns JSON 404', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('NOT_FOUND');
  });

  it('seedAdminUser is idempotent and preserves a single admin account', async () => {
    await seedAdminUser(pool, config);
    const res = await pool.query('SELECT id, role FROM users WHERE email = $1', [
      config.adminEmail.toLowerCase()
    ]);
    expect(res.rowCount).toBe(1);
    expect(res.rows[0].role).toBe('admin');
  });

  it('role middleware enforces 401 without token, 403 for fan, and 200 for admin', async () => {
    const { requireAuth, requireAdmin } = createAuthMiddleware(pool, config.jwtSecret);
    const express = (await import('express')).default;
    const { errorHandler } = await import('../src/errors');
    const guardApp = express();
    guardApp.get('/auth', requireAuth, (req, res) => res.json({ role: req.user?.role }));
    guardApp.get('/admin', requireAuth, requireAdmin, (_req, res) => res.json({ ok: true }));
    guardApp.use(errorHandler);

    const fanLogin = await request(app).post('/api/auth/login').send({
      email: fanEmail,
      password: 'Password123!'
    });
    const adminLogin = await request(app).post('/api/auth/login').send({
      email: config.adminEmail,
      password: config.adminPassword
    });

    const noToken = await request(guardApp).get('/admin');
    expect(noToken.status).toBe(401);

    const fanOnAuth = await request(guardApp)
      .get('/auth')
      .set('Authorization', `Bearer ${fanLogin.body.token}`);
    expect(fanOnAuth.status).toBe(200);
    expect(fanOnAuth.body.role).toBe('fan');

    const fanOnAdmin = await request(guardApp)
      .get('/admin')
      .set('Authorization', `Bearer ${fanLogin.body.token}`);
    expect(fanOnAdmin.status).toBe(403);
    expect(fanOnAdmin.body.error).toBe('FORBIDDEN');

    const adminOnAdmin = await request(guardApp)
      .get('/admin')
      .set('Authorization', `Bearer ${adminLogin.body.token}`);
    expect(adminOnAdmin.status).toBe(200);
    expect(adminOnAdmin.body.ok).toBe(true);
  });
});
