import { Module } from '@nestjs/common';
import { BetsModule } from '../bets/bets.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [BetsModule],
  controllers: [HealthController],
})
export class HealthModule {}
