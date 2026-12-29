import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import type { Config } from './config/config.js';
import { limitShutdownTime } from './shutdown-limit.js';

const app = await NestFactory.create(AppModule);
app.enableShutdownHooks();
limitShutdownTime();

const config = app.get<ConfigService<Config, true>>(ConfigService);
await app.listen(config.get('PORT', { infer: true }));
