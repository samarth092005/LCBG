import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';

/**
 * FND-10: Uniform structured API error format: { code, rule, reason, message, statusCode }.
 * Ensures every refused action (400/403/409/500) gives the UI a clear, actionable reason
 * and rule ID instead of silent or inconsistent payloads.
 */
@Catch()
export class StructuredExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let rule: string | null = null;
    let reason = 'An unexpected server error occurred.';

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const resp = exception.getResponse();

      if (typeof resp === 'string') {
        reason = resp;
      } else if (resp && typeof resp === 'object') {
        const obj = resp as Record<string, unknown>;
        const msg = obj.message;
        if (Array.isArray(msg)) {
          reason = msg.map(String).join('; ');
        } else if (typeof msg === 'string') {
          reason = msg;
        } else if (typeof obj.reason === 'string') {
          reason = obj.reason;
        } else if (typeof obj.error === 'string') {
          reason = obj.error;
        }
        if (typeof obj.code === 'string') code = obj.code;
        if (typeof obj.rule === 'string') rule = obj.rule;
      }

      if (code === 'INTERNAL_ERROR') {
        code = HttpStatus[statusCode] || `HTTP_${statusCode}`;
      }
      if (!rule) {
        const match = reason.match(/\b(R\d{2}|G\d{1,2}|C\d|D\d|FND-\d{2})\b/);
        if (match) rule = match[1];
      }
    } else if (exception instanceof Error) {
      console.error(`[API 500] ${request?.method} ${request?.url}: ${exception.message}`);
      reason = process.env.NODE_ENV === 'production'
        ? 'Unexpected server error. Check API logs.'
        : exception.message;
    }

    response.status(statusCode).json({
      code,
      rule,
      reason,
      message: reason,
      statusCode,
      path: request?.url || '',
      timestamp: new Date().toISOString(),
    });
  }
}
