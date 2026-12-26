import { config } from '../config.js';
import { createApp } from './app.js';
import { logger } from './middleware/logging.js';

const PORT = config.PORT;

const app = createApp();

app.listen(PORT, () => {
  logger.info(`🚀 Tomato Live API server listening on port ${PORT}`);
  logger.info(`📡 Health check: http://localhost:${PORT}/health`);
  logger.info(`📋 Ready check: http://localhost:${PORT}/ready`);
  logger.info(`📚 API Documentation: http://localhost:${PORT}/docs`);
  logger.info(`🌍 Environment: ${config.NODE_ENV}`);
});
