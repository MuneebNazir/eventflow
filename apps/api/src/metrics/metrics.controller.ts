import { Controller, Get, Header } from '@nestjs/common';
import { contentType } from 'prom-client';
import { MetricsService } from './metrics.service';

@Controller('metrics')
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  /** Prometheus text exposition format. */
  @Get()
  @Header('Content-Type', contentType)
  metrics(): Promise<string> {
    return this.metricsService.metrics();
  }
}
