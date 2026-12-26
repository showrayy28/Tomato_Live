import { logger } from '../api/middleware/logging.js';
import { startDispatchWorker } from './dispatch.js';
import { startOutboxPublisher } from './outbox.js';
import { dispatchQueue, timeoutQueue } from './queues.js';

async function bootstrapWorker(): Promise<void> {
  logger.info('Tomato Live Worker starting');

  const outboxPublisher = startOutboxPublisher();
  const dispatchWorker = startDispatchWorker();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    logger.info({ signal }, 'Shutting down worker gracefully');
    outboxPublisher.stop();

    await Promise.allSettled([
      dispatchWorker.close(),
      dispatchQueue.close(),
      timeoutQueue.close(),
    ]);

    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

void bootstrapWorker().catch((err: unknown) => {
  logger.error({ err }, 'Fatal worker startup error');
  process.exit(1);
});
