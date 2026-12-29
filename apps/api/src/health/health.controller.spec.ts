import { Test, TestingModule } from '@nestjs/testing';
import type { Response } from 'express';
import type { ReadinessResponse } from '@eventflow/shared';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

describe('HealthController', () => {
  let controller: HealthController;
  const readiness = jest.fn<Promise<ReadinessResponse>, []>();

  beforeEach(async () => {
    readiness.mockReset();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: HealthService, useValue: { readiness } }],
    }).compile();

    controller = moduleRef.get(HealthController);
  });

  it('returns status ok', () => {
    expect(controller.check()).toEqual({ status: 'ok' });
  });

  it('answers 503 when a dependency is down', async () => {
    readiness.mockResolvedValue({
      status: 'unavailable',
      checks: { postgres: 'up', redis: 'down' },
    });
    const status = jest.fn();
    const res = { status } as unknown as Response;
    await expect(controller.ready(res)).resolves.toEqual({
      status: 'unavailable',
      checks: { postgres: 'up', redis: 'down' },
    });
    expect(status).toHaveBeenCalledWith(503);
  });
});
