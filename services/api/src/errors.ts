export type ErrorCode =
  | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'VALIDATION_FAILED'
  | 'RATE_LIMITED' | 'PROJECTION_REJECTED' | 'BASELINE_GATE_FAILED'
  | 'IDEMPOTENCY_CONFLICT' | 'REDLINE_FAILED' | 'FEATURE_DISABLED'
  | 'DEPENDENCY_UNAVAILABLE' | 'INTERNAL_ERROR';

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function fail(statusCode: number, code: ErrorCode, message: string, details?: unknown): never {
  throw new AppError(statusCode, code, message, details);
}
