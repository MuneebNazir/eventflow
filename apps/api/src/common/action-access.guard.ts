import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { AppConfig } from '../config/app-config.service';
import { REDIS } from './redis.module';

/** Protected write actions (docs/SPEC.md, DASHBOARD API: Access). */
export type ProtectedAction = 'replay' | 'simulate';

/** Requests allowed per IP and action in one window, in demo mode. */
export const RATE_LIMIT_MAX = 10;
export const RATE_LIMIT_WINDOW_SECONDS = 60;

const ACTION_KEY = 'eventflow:protected-action';

/** Marks a route as a protected action; use with ActionAccessGuard. */
export const ProtectedRoute = (action: ProtectedAction) =>
  SetMetadata(ACTION_KEY, action);

export function rateLimitKey(action: ProtectedAction, ip: string): string {
  return `rl:${action}:${ip}`;
}

/** Constant-time comparison of two strings of any length. */
function safeEqual(a: string, b: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Access rule for replay and simulate. DEMO_MODE=true: public, at most 10
 * requests per minute per IP and action (fixed window in Redis under
 * `rl:{action}:{ip}`), 429 with Retry-After above that. DEMO_MODE=false:
 * `Authorization: Bearer <ADMIN_TOKEN>` or 401.
 */
@Injectable()
export class ActionAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: AppConfig,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const action = this.reflector.get<ProtectedAction | undefined>(
      ACTION_KEY,
      context.getHandler(),
    );
    if (!action) {
      throw new Error('ActionAccessGuard needs @ProtectedRoute(action)');
    }
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();

    if (!this.config.demoMode) {
      const header = req.header('authorization') ?? '';
      const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
      if (!match?.[1] || !safeEqual(match[1], this.config.adminToken)) {
        throw new UnauthorizedException('Admin token required');
      }
      return true;
    }

    const key = rateLimitKey(action, req.ip ?? 'unknown');
    const results = await this.redis
      .multi()
      .set(key, 0, 'EX', RATE_LIMIT_WINDOW_SECONDS, 'NX')
      .incr(key)
      .ttl(key)
      .exec();
    const count = Number(results?.[1]?.[1] ?? 0);
    if (count > RATE_LIMIT_MAX) {
      const ttl = Number(results?.[2]?.[1] ?? RATE_LIMIT_WINDOW_SECONDS);
      http
        .getResponse<Response>()
        .setHeader('Retry-After', String(Math.max(1, ttl)));
      throw new HttpException(
        `Rate limit: ${RATE_LIMIT_MAX} ${action} requests per minute`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
