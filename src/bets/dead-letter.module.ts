import { RabbitMQModule } from '@golevelup/nestjs-rabbitmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Config } from '../config/config.js';
import { DeadLetterQueue } from './dead-letter-queue.js';
import { DEAD_LETTER_EXCHANGE, DEAD_LETTER_QUEUE } from './topology.js';

/**
 * A separate connection to RabbitMQ. When the broker runs out of memory or disk space, it stops reading
 * from connections that publish. If events were consumed through the same connection, one invalid event
 * would stop all of them.
 */
@Module({
  imports: [
    RabbitMQModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Config, true>) => ({
        name: 'dead-letter',
        uri: config.get('RABBITMQ_URL', { infer: true }),
        exchanges: [{ name: DEAD_LETTER_EXCHANGE, type: 'fanout', options: { durable: true } }],
        queues: [
          {
            name: DEAD_LETTER_QUEUE,
            exchange: DEAD_LETTER_EXCHANGE,
            routingKey: '',
            options: { durable: true },
          },
        ],
        registerHandlers: false,
        enableDirectReplyTo: false,
      }),
    }),
  ],
  providers: [DeadLetterQueue],
  exports: [DeadLetterQueue],
})
export class DeadLetterModule {}
