import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Config } from '../config/config.js';
import { InitSchema1767000000000 } from './migrations/1767000000000-init-schema.js';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Config, true>) => ({
        type: 'postgres',
        url: config.get('DATABASE_URL', { infer: true }),
        migrations: [InitSchema1767000000000],
        migrationsRun: true,
        // Больше, чем сообщений в обработке, чтобы лидерборд не ждал свободного соединения.
        poolSize: 20,
        connectTimeoutMS: 5000,
      }),
    }),
  ],
})
export class DatabaseModule {}
