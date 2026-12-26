import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';

// Custom application error class
export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
    Error.captureStackTrace(this, this.constructor);
  }
}

// Error response interface
interface ErrorResponse {
  error: {
    code: string;
    message: string;
    request_id?: string;
    details?: unknown;
  };
}

// Global error handler middleware (must be last)
export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // If response already sent, delegate to default Express error handler
  if (res.headersSent) {
    return next(err);
  }

  const requestId = req.id;

  // Handle known AppError instances
  if (err instanceof AppError) {
    const response: ErrorResponse = {
      error: {
        code: err.code,
        message: err.message,
        request_id: requestId,
      }
    };

    if (err.details !== undefined) {
      response.error.details = err.details;
    }

    res.status(err.statusCode).json(response);
    return;
  }

  // Handle Zod v4 validation errors
  if (err instanceof ZodError) {
    const response: ErrorResponse = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        request_id: requestId,
        details: err.issues
      }
    };

    res.status(400).json(response);
    return;
  }

  // Handle malformed JSON bodies from express.json()
  if (err instanceof SyntaxError && 'status' in err && err.status === 400) {
    const response: ErrorResponse = {
      error: {
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body',
        request_id: requestId
      }
    };

    res.status(400).json(response);
    return;
  }

  // Handle unexpected errors
  req.log?.error({ err }, 'Unhandled error');

  const response: ErrorResponse = {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      request_id: requestId
    }
  };

  res.status(500).json(response);
}
