import { RabbitMQModule } from '@golevelup/nestjs-rabbitmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Config } from '../config/config.js';
import { BetsConsumer } from './bets.consumer.js';
import { BetsService } from './bets.service.js';
import { DeadLetterModule } from './dead-letter.module.js';
import { BETS_EXCHANGE } from './topology.js';

@Module({
  imports: [
    RabbitMQModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Config, true>) => ({
        uri: config.get('RABBITMQ_URL', { infer: true }),
        exchanges: [{ name: BETS_EXCHANGE, type: 'topic', options: { durable: true } }],
        prefetchCount: 10,
        enableDirectReplyTo: false,
        // If the queue is deleted, create it again and keep consuming.
        recoverFromBrokerCancellation: true,
      }),
    }),
    DeadLetterModule,
  ],
  providers: [BetsService, BetsConsumer],
  exports: [RabbitMQModule],
})
export class BetsModule {}
