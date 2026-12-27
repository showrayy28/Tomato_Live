import type { Worker } from 'bullmq';
import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { redis } from '../redis/client.js';
import type { OutboxPublisherHandle } from '../worker/outbox.js';
import type { DispatchJobData, TimeoutJobData } from '../worker/queues.js';
import type { ReconcilerHandle } from '../worker/reconciler.js';
import { createApp } from './app.js';
import { logger } from './middleware/logging.js';

interface EmbeddedWorkerHandles {
  outboxPublisher: OutboxPublisherHandle;
  reconciler: ReconcilerHandle;
  dispatchWorker: Worker<DispatchJobData>;
  timeoutWorker: Worker<TimeoutJobData>;
  closeQueues: () => Promise<void>;
}

async function startEmbeddedWorker(): Promise<EmbeddedWorkerHandles> {
  const [
    { startOutboxPublisher },
    { startDispatchWorker },
    { startTimeoutWorker },
    { startReconciler },
    queues,
  ] = await Promise.all([
    import('../worker/outbox.js'),
    import('../worker/dispatch.js'),
    import('../worker/timeout.js'),
    import('../worker/reconciler.js'),
    import('../worker/queues.js'),
  ]);

  const outboxPublisher = startOutboxPublisher();
  const dispatchWorker = startDispatchWorker();
  const timeoutWorker = startTimeoutWorker();
  const reconciler = startReconciler();

  return {
    outboxPublisher,
    reconciler,
    dispatchWorker,
    timeoutWorker,
    closeQueues: async () => {
      await Promise.allSettled([
        queues.dispatchQueue.close(),
        queues.timeoutQueue.close(),
      ]);
    },
  };
}

async function main(): Promise<void> {
  const PORT = config.PORT;
  const app = createApp();
  let embeddedWorker: EmbeddedWorkerHandles | null = null;

  const server = app.listen(PORT, () => {
    logger.info(`🚀 Tomato Live API server listening on port ${PORT}`);
    logger.info(`📡 Health check: http://localhost:${PORT}/health`);
    logger.info(`📋 Ready check: http://localhost:${PORT}/ready`);
    logger.info(`📚 API Documentation: http://localhost:${PORT}/docs`);
    logger.info(`🌍 Environment: ${config.NODE_ENV}`);
  });

  // Render reverse-proxy keep-alive alignment (prevents 502s vs Node's 5s default)
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  if (config.RUN_EMBEDDED_WORKER) {
    logger.info('RUN_EMBEDDED_WORKER=true — starting background workers inside API process');
    embeddedWorker = await startEmbeddedWorker();
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    logger.info({ signal }, 'Shutting down API server gracefully');

    // Safety timer prevents hung sockets from blocking container shutdown indefinitely
    const forceExitTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000);
    forceExitTimer.unref();

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    if (embeddedWorker) {
      embeddedWorker.outboxPublisher.stop();
      embeddedWorker.reconciler.stop();
      await Promise.allSettled([
        embeddedWorker.dispatchWorker.close(),
        embeddedWorker.timeoutWorker.close(),
      ]);
      await embeddedWorker.closeQueues();
    }

    await Promise.allSettled([
      pool.end(),
      redis.status === 'ready' || redis.status === 'connect'
        ? redis.quit()
        : Promise.resolve(redis.disconnect()),
    ]);

    clearTimeout(forceExitTimer);
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

void main().catch((err: unknown) => {
  logger.error({ err }, 'Fatal API startup error');
  process.exit(1);
});
