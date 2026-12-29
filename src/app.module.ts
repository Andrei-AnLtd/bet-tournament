import { Module } from '@nestjs/common';
import { BetsModule } from './bets/bets.module.js';
import { ConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { LeaderboardModule } from './leaderboard/leaderboard.module.js';

@Module({
  imports: [ConfigModule, DatabaseModule, BetsModule, LeaderboardModule, HealthModule],
})
export class AppModule {}
