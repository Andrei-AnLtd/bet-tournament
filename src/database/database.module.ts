import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Config } from '../config/config.js';
import { InitSchema1767000000000 } from './migrations/1767000000000-init-schema.js';
import { closeOnQueryTimeout, STATEMENT_TIMEOUT_MS } from './query-timeout.js';

/** Separate connections for reading the leaderboard. */
export const LEADERBOARD_DB = 'leaderboard';

const connectionOptions = (config: ConfigService<Config, true>) => ({
  type: 'postgres' as const,
  url: config.get('DATABASE_URL', { infer: true }),
  // At least as many as the events processed at the same time (prefetchCount).
  poolSize: 10,
  connectTimeoutMS: 5000,
  // If the database hangs, queries fail instead of waiting forever.
  extra: { statement_timeout: STATEMENT_TIMEOUT_MS, onConnect: closeOnQueryTimeout },
});

/**
 * Two connection pools: a surge of leaderboard requests uses only its own connections
 * and does not get in the way of scoring.
 */
@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Config, true>) => ({
        ...connectionOptions(config),
        migrations: [InitSchema1767000000000],
        migrationsRun: true,
      }),
    }),
    TypeOrmModule.forRootAsync({
      name: LEADERBOARD_DB,
      inject: [ConfigService],
      useFactory: connectionOptions,
    }),
  ],
})
export class DatabaseModule {}
