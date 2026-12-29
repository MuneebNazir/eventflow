import { Module } from '@nestjs/common';
import { ActionAccessGuard } from '../common/action-access.guard';
import { SimulateController } from './simulate.controller';
import { SimulateService } from './simulate.service';

@Module({
  controllers: [SimulateController],
  providers: [SimulateService, ActionAccessGuard],
})
export class SimulateModule {}
