import http from 'http';
import { CommentaryQueue, wireCommentaryQueue } from './ai/commentary';
import { OpenAiCompatClient } from './ai/llmClient';
import { InningsSummaryManager, wireInningsSummary } from './ai/summaryCache';
import { createApp } from './app';
import { seedAdminUser } from './auth/seed';
import { loadConfig } from './config';
import { applySchema, createPool, seedDemoMatch } from './db';
import { startBallRetentionJob } from './matches/retention';
import { MatchSimulator } from './matches/simulator';
import { startMetricsReporter } from './metrics';
import { wirePredictionScoring } from './predictions/routes';
import { MatchWsHub, wireSimulatorToBroadcaster } from './realtime/wsHub';
import { createRealtimeAdapters } from './redis/redisClient';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);

  await applySchema(pool);
  await seedDemoMatch(pool);
  await seedAdminUser(pool, config);

  const adapters = await createRealtimeAdapters(config.redisUrl);
  const { broadcaster, chatRateLimiter, simulatorLock } = adapters;

  const simulator = new MatchSimulator(
    pool,
    'demo',
    config.ballIntervalMs,
    6000,
    simulatorLock
  );
  const llm = new OpenAiCompatClient(config);
  const moderationModelName = config.llmModerationModel || config.llmModel;
  // Separate client instance gives moderation its own daily quota and 429 pause state.
  const moderationLlm = new OpenAiCompatClient({
    llmBaseUrl: config.llmBaseUrl,
    llmApiKey: config.llmApiKey,
    llmModel: moderationModelName
  });
  const summaryManager = new InningsSummaryManager();
  console.log(
    `[ai] llm enabled: ${llm.isConfigured() ? 'yes' : 'no'}, model: ${config.llmModel || 'none'}, moderationModel: ${moderationLlm.isConfigured() ? moderationModelName : 'none'}`
  );
  const app = createApp({
    pool,
    config,
    simulator,
    broadcaster,
    llm,
    moderationLlm,
    summaryManager,
    chatRateLimiter
  });
  const server = http.createServer(app);
  const wsHub = new MatchWsHub(server, pool, broadcaster);
  const commentaryQueue = new CommentaryQueue(pool, broadcaster, llm, {
    concurrency: 2,
    maxQueueSize: 10,
    timeoutMs: 4000
  });

  wireSimulatorToBroadcaster(simulator, broadcaster);
  wirePredictionScoring(simulator, pool, broadcaster);
  wireCommentaryQueue(simulator, commentaryQueue);
  wireInningsSummary(
    simulator,
    pool,
    broadcaster,
    llm,
    summaryManager,
    (matchId) => wsHub.getClientCount(matchId)
  );

  let stopRetention: () => void = () => {};
  let stopMetrics: () => void = () => {};
  server.listen(config.port, () => {
    console.log(
      `[krikbuzz] listening on http://localhost:${config.port} (${config.nodeEnv}, realtime=${adapters.mode})`
    );
    simulator.start();
    stopRetention = startBallRetentionJob(pool, 'demo');
    stopMetrics = startMetricsReporter(() => wsHub.getClientCount());
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[krikbuzz] ${signal} received, shutting down...`);
    stopMetrics();
    stopRetention();
    simulator.stop(false);
    void wsHub
      .close()
      .then(() => adapters.close())
      .catch((err) => console.error('[krikbuzz] realtime close error:', err))
      .finally(() => {
        server.close(async () => {
          try {
            await pool.end();
          } catch (err) {
            console.error('[krikbuzz] pool close error:', err);
          }
          process.exit(0);
        });
      });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[krikbuzz] fatal startup error:', err);
  process.exit(1);
});
