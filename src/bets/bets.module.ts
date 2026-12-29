import { RabbitMQModule } from '@golevelup/nestjs-rabbitmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Config } from '../config/config.js';
import { BetsConsumer } from './bets.consumer.js';
import { BetsService } from './bets.service.js';
import { exchanges, queues } from './topology.js';

@Module({
  imports: [
    RabbitMQModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Config, true>) => ({
        uri: config.get('RABBITMQ_URL', { infer: true }),
        exchanges,
        queues,
        prefetchCount: 10,
        enableDirectReplyTo: false,
        // If the queue is deleted, create it again and keep consuming.
        recoverFromBrokerCancellation: true,
      }),
    }),
  ],
  providers: [BetsService, BetsConsumer],
})
export class BetsModule {}
