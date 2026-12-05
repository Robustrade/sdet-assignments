import type { ErrorRequestHandler } from 'express';
import { ServiceError } from '../services/errors';

export const errorBody = (code: string, message: string) => ({ error: { code, message } });

/** Every error leaves the API in the STRATEGY.md 5 error shape. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ServiceError) {
    res.status(err.status).json(errorBody(err.code, err.message));
  } else if (err?.type === 'entity.parse.failed') {
    res.status(400).json(errorBody('MALFORMED_JSON', 'Request body is not valid JSON'));
  } else {
    res.status(500).json(errorBody('INTERNAL_ERROR', 'Unexpected error'));
  }
};
