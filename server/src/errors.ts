import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(status: number, code: string, message: string, retryAfterSec?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    error: 'NOT_FOUND',
    message: 'The requested endpoint does not exist.'
  });
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof HttpError) {
    if (err.retryAfterSec) {
      res.setHeader('Retry-After', String(err.retryAfterSec));
    }
    res.status(err.status).json({
      error: err.code,
      message: err.message
    });
    return;
  }

  if (err instanceof ZodError) {
    const first = err.errors[0];
    const field = first?.path?.join('.') || 'body';
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: `${field}: ${first?.message || 'Invalid input'}`
    });
    return;
  }

  const bodyErr = err as { type?: string; status?: number };
  if (bodyErr?.type === 'entity.parse.failed') {
    res.status(400).json({
      error: 'INVALID_JSON',
      message: 'Request body is not valid JSON.'
    });
    return;
  }
  if (bodyErr?.type === 'entity.too.large') {
    res.status(413).json({
      error: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds the allowed size limit.'
    });
    return;
  }

  console.error('[error]', err instanceof Error ? err.message : err);
  res.status(500).json({
    error: 'INTERNAL_ERROR',
    message: 'Something went wrong on the server.'
  });
}
