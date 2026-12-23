import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1).default('postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz'),
  JWT_SECRET: z.string().optional(),
  JWT_EXPIRES_IN: z.string().min(1).default('24h'),
  ADMIN_EMAIL: z.string().email().default('admin@krikbuzz.live'),
  ADMIN_PASSWORD: z.string().min(8).default('AdminPass123!'),
  ADMIN_NAME: z.string().min(1).default('Match Admin'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  BALL_INTERVAL_MS: z.coerce.number().int().min(100).max(3000).default(3000),
  LLM_BASE_URL: z.string().default(''),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default(''),
  LLM_MODERATION_MODEL: z.string().default(''),
  REDIS_URL: z.string().default('')
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  adminEmail: string;
  adminPassword: string;
  adminName: string;
  corsOrigin: string;
  ballIntervalMs: number;
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  llmModerationModel: string;
  redisUrl: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.parse(env);

  if (parsed.NODE_ENV === 'production' && (!parsed.JWT_SECRET || parsed.JWT_SECRET.length < 16)) {
    throw new Error('JWT_SECRET must be set (min 16 chars) when NODE_ENV=production');
  }

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    jwtSecret: parsed.JWT_SECRET || 'dev-only-insecure-secret-change-me',
    jwtExpiresIn: parsed.JWT_EXPIRES_IN,
    adminEmail: parsed.ADMIN_EMAIL.toLowerCase(),
    adminPassword: parsed.ADMIN_PASSWORD,
    adminName: parsed.ADMIN_NAME,
    corsOrigin: parsed.CORS_ORIGIN,
    ballIntervalMs: parsed.BALL_INTERVAL_MS,
    llmBaseUrl: parsed.LLM_BASE_URL.replace(/\/+$/, ''),
    llmApiKey: parsed.LLM_API_KEY,
    llmModel: parsed.LLM_MODEL,
    llmModerationModel: parsed.LLM_MODERATION_MODEL,
    redisUrl: parsed.REDIS_URL
  };
}
