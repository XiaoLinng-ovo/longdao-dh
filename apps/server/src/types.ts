import type { FastifyReply, FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    requestId: string;
  }
}

export type ApiError = {
  code: string;
  message: string;
  details?: Record<string, unknown>;
};

export type ApiResponse<T> = {
  data: T;
  error: null;
  requestId: string;
};

export type ApiErrorResponse = {
  data: null;
  error: ApiError;
  requestId: string;
};

export function ok<T>(request: FastifyRequest, data: T): ApiResponse<T> {
  return { data, error: null, requestId: request.requestId };
}

export function fail(
  request: FastifyRequest,
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message?: string,
) {
  reply.code(statusCode);
  const response: ApiErrorResponse = {
    data: null,
    error: { code, message: message ?? code },
    requestId: request.requestId,
  };
  return response;
}
