import { Request, Response, NextFunction } from 'express';
import pino from 'pino';
import { randomUUID } from 'crypto';

// Create Pino logger instance (pretty-print only outside production; pure JSON in prod)
export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  ...(process.env.NODE_ENV !== 'production'
    ? {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            ignore: 'pid,hostname',
            translateTime: 'SYS:standard'
          }
        }
      }
    : {}),
  redact: {
    paths: [
      'req.headers.authorization',
      '*.password',
      '*.password_hash',
      '*.signature',
      'req.headers["x-signature"]'
    ],
    remove: true
  }
});

// Extend Express Request type to include id and log
declare global {
  namespace Express {
    interface Request {
      id: string;
      log: pino.Logger;
      startTime: number;
    }
  }
}

// Request ID middleware
export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  req.id = randomUUID();
  req.startTime = Date.now();
  next();
}

// Request logging middleware
export function requestLoggerMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Attach child logger with request ID
  req.log = logger.child({ request_id: req.id });

  const queryKeys = Object.keys(req.query);
  req.log.info(
    {
      method: req.method,
      path: req.path,
      ...(queryKeys.length > 0 ? { query_keys: queryKeys } : {}),
      ip: req.ip
    },
    'Request started'
  );

  // Log response when finished
  res.on('finish', () => {
    const duration = Date.now() - req.startTime;
    
    const logData = {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms: duration
    };

    if (res.statusCode >= 500) {
      req.log.error(logData, 'Request failed');
    } else if (res.statusCode >= 400) {
      req.log.warn(logData, 'Request error');
    } else {
      req.log.info(logData, 'Request completed');
    }
  });

  next();
}
