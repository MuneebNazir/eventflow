import { Module } from '@nestjs/common';
import { StatsModule } from '../stats/stats.module';
import { StreamController } from './stream.controller';
import { StreamHub } from './stream.hub';

@Module({
  imports: [StatsModule],
  controllers: [StreamController],
  providers: [StreamHub],
  exports: [StreamHub],
})
export class StreamModule {}
