import { setTimeout as sleep } from 'node:timers/promises';
import { AmqpConnection, Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { ConsumeMessage } from 'amqplib';
import type { DataSource } from 'typeorm';
import { isDatabaseFault, isInvalidData } from '../database/errors.js';
import { BET_ROLLBACK, BET_SETTLED, InvalidEventError, parseBetEvent } from './bet-event.js';
import { BetsService } from './bets.service.js';
import { BETS_EXCHANGE, BETS_QUEUE, DEAD_LETTER_EXCHANGE, DEAD_LETTER_QUEUE } from './topology.js';

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;

/**
 * Reads events from the queue and decides what happens to each message:
 *   processed              - acknowledge (only after the database commit);
 *   invalid event          - straight to the dead-letter queue;
 *   database is failing    - return to the queue until the database recovers;
 *   unexpected error       - several attempts, then the dead-letter queue.
 */
@Injectable()
export class BetsConsumer implements OnModuleDestroy {
  private readonly logger = new Logger(BetsConsumer.name);
  private readonly shutdown = new AbortController();

  constructor(
    private readonly bets: BetsService,
    private readonly rabbit: AmqpConnection,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleDestroy(): void {
    this.shutdown.abort();
  }

  @RabbitSubscribe({
    exchange: BETS_EXCHANGE,
    routingKey: [BET_SETTLED, BET_ROLLBACK],
    queue: BETS_QUEUE,
    queueOptions: { durable: true },
    // We parse the body ourselves so that broken JSON goes to the dead-letter queue instead of looping.
    deserializer: (content) => content,
  })
  async onMessage(content: Buffer, message: ConsumeMessage): Promise<Nack | void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.bets.handle(parseBetEvent(message.fields.routingKey, content));
        return;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);

        if (error instanceof InvalidEventError || isInvalidData(error)) {
          return this.moveToDeadLetter(message, reason);
        }
        if (isDatabaseFault(error) || !(await this.isDatabaseAvailable())) {
          this.logger.warn(`Database is failing, the event will return to the queue: ${reason}`);
          await this.pause();
          return new Nack(true);
        }
        if (attempt === MAX_ATTEMPTS) {
          return this.moveToDeadLetter(message, reason);
        }
        this.logger.warn(`Attempt ${attempt} of ${MAX_ATTEMPTS} failed: ${reason}`);
        await this.pause();
        if (this.shutdown.signal.aborted) {
          return new Nack(true);
        }
      }
    }
  }

  private async moveToDeadLetter(message: ConsumeMessage, reason: string): Promise<void> {
    // RabbitMQ confirms a message even if no queue receives it, so make sure the queue still exists.
    await this.rabbit.channel.assertQueue(DEAD_LETTER_QUEUE, { durable: true });
    await this.rabbit.channel.bindQueue(DEAD_LETTER_QUEUE, DEAD_LETTER_EXCHANGE, '');

    // publish waits for the broker to confirm, and only then is the original message removed from the queue.
    await this.rabbit.publish(DEAD_LETTER_EXCHANGE, message.fields.routingKey, message.content, {
      persistent: true,
      headers: { 'x-error': reason.slice(0, 1000) },
    });
    this.logger.error(
      `Event ${message.fields.routingKey} moved to the dead-letter queue: ${reason}`,
    );
  }

  private async isDatabaseAvailable(): Promise<boolean> {
    try {
      await this.dataSource.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  /** The pause is interrupted on shutdown so that it does not delay it. */
  private async pause(): Promise<void> {
    await sleep(RETRY_DELAY_MS, undefined, {
      signal: this.shutdown.signal,
    }).catch(() => undefined);
  }
}
