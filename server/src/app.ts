import cors from 'cors';
import express, { Express } from 'express';
import fs from 'fs';
import helmet from 'helmet';
import path from 'path';
import { Pool } from 'pg';
import { LlmClient, OpenAiCompatClient } from './ai/llmClient';
import { createAiRouter } from './ai/routes';
import { InningsSummaryManager } from './ai/summaryCache';
import { createAuthRouter } from './auth/routes';
import { ChatRateLimiter, createChatRouter } from './chat/routes';
import { AppConfig } from './config';
import { errorHandler, notFoundHandler } from './errors';
import { createMatchesRouter } from './matches/routes';
import { MatchSimulator } from './matches/simulator';
import { createPredictionsRouter } from './predictions/routes';
import { Broadcaster, InMemoryBroadcaster } from './realtime/broadcaster';

export interface AppDeps {
  pool: Pool;
  config: AppConfig;
  simulator?: MatchSimulator;
  broadcaster?: Broadcaster;
  llm?: LlmClient;
  moderationLlm?: LlmClient;
  summaryManager?: InningsSummaryManager;
  chatRateLimiter?: ChatRateLimiter;
}

export function createApp({
  pool,
  config,
  simulator,
  broadcaster,
  llm,
  moderationLlm,
  summaryManager,
  chatRateLimiter
}: AppDeps): Express {
  const app = express();
  const activeSimulator =
    simulator ?? new MatchSimulator(pool, 'demo', config.ballIntervalMs);
  const activeBroadcaster = broadcaster ?? new InMemoryBroadcaster();
  const activeLlm = llm ?? new OpenAiCompatClient(config);

  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: false
    })
  );

  const allowedOrigins = config.corsOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        // Same-origin / curl / server-to-server requests have no Origin header
        if (!origin || allowedOrigins.includes(origin) || config.nodeEnv !== 'production') {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: false
    })
  );

  app.use(express.json({ limit: '64kb' }));

  // Health check: no auth, no DB dependency in the response path
  app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use('/api/auth', createAuthRouter(pool, config));
  app.use('/api/matches', createMatchesRouter(pool, config, activeSimulator));
  app.use('/api/matches', createPredictionsRouter(pool, config));
  app.use(
    '/api/matches',
    createChatRouter({
      pool,
      config,
      broadcaster: activeBroadcaster,
      llm: moderationLlm ?? activeLlm,
      rateLimiter: chatRateLimiter
    })
  );
  app.use('/api/matches', createAiRouter(pool, activeLlm, summaryManager));

  // Unknown API routes return JSON 404
  app.use('/api', notFoundHandler);

  // Serve the built React app from the same service (single URL, no CORS)
  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
