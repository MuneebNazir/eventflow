import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig } from '../config/app-config.service';

/** Paths polled by healthchecks and Prometheus. Not logged per request. */
const QUIET_PATHS = new Set(['/health', '/health/ready', '/metrics']);

/**
 * Structured JSON logs through pino. Every line written while a request is
 * being handled carries that request's `reqId`. Handlers call
 * `PinoLogger.assign({ eventId })` as soon as an event id exists, and
 * `assignResponse` adds it to the final "request completed" line as well.
 *
 * Headers are not logged: X-Signature and Authorization must not reach logs.
 */
@Module({})
export class LoggingModule {
  /** Import once, in the root module of each process. */
  static forRoot(service: 'eventflow-api' | 'eventflow-worker'): DynamicModule {
    return {
      module: LoggingModule,
      imports: [
        LoggerModule.forRootAsync({
          inject: [AppConfig],
          useFactory: (config: AppConfig) => ({
            assignResponse: true,
            pinoHttp: {
              level: config.logLevel,
              base: { service },
              genReqId: (req: IncomingMessage, res: ServerResponse) => {
                const incoming = req.headers['x-request-id'];
                const id =
                  typeof incoming === 'string' &&
                  /^[\w.-]{1,128}$/.test(incoming)
                    ? incoming
                    : randomUUID();
                res.setHeader('X-Request-Id', id);
                return id;
              },
              serializers: {
                req: (req: { id: string; method: string; url: string }) => ({
                  id: req.id,
                  method: req.method,
                  url: req.url,
                }),
                res: (res: { statusCode: number }) => ({
                  statusCode: res.statusCode,
                }),
              },
              autoLogging: {
                ignore: (req: IncomingMessage) =>
                  QUIET_PATHS.has((req.url ?? '').split('?')[0] ?? ''),
              },
            },
          }),
        }),
      ],
    };
  }
}
