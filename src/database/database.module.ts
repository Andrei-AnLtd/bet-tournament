import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Config } from '../config/config.js';
import { InitSchema1767000000000 } from './migrations/1767000000000-init-schema.js';

/** Отдельные соединения для чтения рейтинга. */
export const LEADERBOARD_DB = 'leaderboard';

const connectionOptions = (config: ConfigService<Config, true>) => ({
  type: 'postgres' as const,
  url: config.get('DATABASE_URL', { infer: true }),
  // Не меньше, чем событий в обработке одновременно (prefetchCount).
  poolSize: 10,
  connectTimeoutMS: 5000,
  // Если база зависла, запрос завершится ошибкой, а не будет ждать вечно.
  extra: { query_timeout: 5000 },
});

/**
 * Два пула соединений: наплыв запросов к рейтингу занимает только свои соединения
 * и не мешает начислять очки.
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
