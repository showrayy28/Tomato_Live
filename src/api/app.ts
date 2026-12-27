import express from 'express';
import { AppError, errorHandler } from '../errors.js';
import { requestIdMiddleware, requestLoggerMiddleware } from './middleware/logging.js';
import { rootServiceInfo, healthCheck, readinessCheck } from './routes/health.js';
import { swaggerUi, openApiSpec, swaggerUiOptions } from './routes/docs.js';
import { authRouter } from './routes/auth.js';
import { evalRouter } from './routes/eval.js';
import { opsRouter } from './routes/ops.js';
import { ordersRouter } from './routes/orders.js';
import { paymentsRouter } from './routes/payments.js';
import { ridersRouter } from './routes/riders.js';
import { supportRouter } from './routes/support.js';
import { trackingRouter } from './routes/tracking.js';

export function createApp() {
  const app = express();

  // Trust exactly 1 reverse proxy hop (Render) so req.ip reflects the real client IP
  app.set('trust proxy', 1);

  // Request ID middleware (must be first)
  app.use(requestIdMiddleware);

  // Request logging middleware
  app.use(requestLoggerMiddleware);

  // Raw-body payment webhook MUST be mounted BEFORE express.json() for exact HMAC verification
  app.use('/api/payments', paymentsRouter);

  // Body parser middleware
  app.use(express.json());

  // Public service & health endpoints (no auth or rate limiting required)
  app.get('/', rootServiceInfo);
  app.get('/health', healthCheck);
  app.get('/ready', readinessCheck);

  // API Documentation
  app.use('/docs', swaggerUi.serve);
  app.get('/docs', swaggerUi.setup(openApiSpec, swaggerUiOptions));

  // API routes
  app.use('/api/auth', authRouter);
  app.use('/api/eval', evalRouter);
  app.use('/api/orders', trackingRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/riders', ridersRouter);
  app.use('/api/support', supportRouter);
  app.use('/api/ops', opsRouter);

  // Uniform JSON 404 handler for unknown routes (must come before errorHandler)
  app.use((req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`));
  });

  // Error handler (must be last)
  app.use(errorHandler);

  return app;
}
