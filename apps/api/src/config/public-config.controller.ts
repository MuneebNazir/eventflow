import { Controller, Get } from '@nestjs/common';
import type { ConfigResponse } from '@eventflow/shared';
import { AppConfig } from './app-config.service';

/** Settings the web app needs. Nothing secret goes here. */
@Controller('api/config')
export class PublicConfigController {
  constructor(private readonly config: AppConfig) {}

  /** GET /api/config: `{demoMode}`. Public. */
  @Get()
  get(): ConfigResponse {
    return { demoMode: this.config.demoMode };
  }
}
