import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Redis } from 'ioredis';
import type { AppConfig } from '../config/app-config.service';
import { ActionAccessGuard } from './action-access.guard';

/** The DEMO_MODE=false branch (admin token); demo mode is covered in test/worker.spec.ts. */
describe('ActionAccessGuard with DEMO_MODE=false', () => {
  const adminToken = 'admin-token-0123456789';
  const reflector = { get: () => 'replay' } as unknown as Reflector;
  const redis = {
    multi: () => {
      throw new Error('Redis must not be used outside demo mode');
    },
  } as unknown as Redis;
  const guard = new ActionAccessGuard(
    reflector,
    { demoMode: false, adminToken } as AppConfig,
    redis,
  );

  function context(authorization?: string): ExecutionContext {
    const req = {
      ip: '10.0.0.1',
      header: (name: string) =>
        name === 'authorization' ? authorization : undefined,
    };
    return {
      getHandler: () => () => undefined,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
    } as unknown as ExecutionContext;
  }

  it('accepts the admin token', async () => {
    await expect(
      guard.canActivate(context(`Bearer ${adminToken}`)),
    ).resolves.toBe(true);
  });

  it.each([
    ['no header', undefined],
    ['a wrong token', 'Bearer not-the-admin-token'],
    ['a token prefix', `Bearer ${adminToken.slice(0, 10)}`],
    ['another scheme', `Basic ${adminToken}`],
  ])('rejects %s with 401', async (_label, header) => {
    await expect(guard.canActivate(context(header))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
