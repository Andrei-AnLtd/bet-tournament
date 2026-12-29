import { setTimeout as sleep } from 'node:timers/promises';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { ConsumeMessage } from 'amqplib';
import { isDatabaseFault, isInvalidData } from '../database/errors.js';
import {
  BET_ROLLBACK,
  BET_SETTLED,
  getEventType,
  InvalidEventError,
  parseBetEvent,
} from './bet-event.js';
import { BetsService } from './bets.service.js';
import { DeadLetterQueue } from './dead-letter-queue.js';
import { BETS_EXCHANGE, BETS_QUEUE } from './topology.js';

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
    private readonly deadLetters: DeadLetterQueue,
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
    const type = getEventType(message);
    for (let attempt = 1; ; attempt++) {
      try {
        await this.bets.handle(parseBetEvent(type, content));
        return;
      } catch (error) {
        const reason = getReason(error);

        if (error instanceof InvalidEventError || isInvalidData(error)) {
          return this.moveToDeadLetter(type, content, reason);
        }
        if (isDatabaseFault(error)) {
          this.logger.warn(`Database is failing, the event will return to the queue: ${reason}`);
          return this.returnToQueue();
        }
        if (attempt === MAX_ATTEMPTS) {
          return this.moveToDeadLetter(type, content, reason);
        }
        this.logger.warn(`Attempt ${attempt} of ${MAX_ATTEMPTS} failed: ${reason}`);
        await this.pause();
        if (this.shutdown.signal.aborted) {
          return new Nack(true);
        }
      }
    }
  }

  private async moveToDeadLetter(
    type: string,
    content: Buffer,
    reason: string,
  ): Promise<Nack | void> {
    try {
      await this.deadLetters.add(type, content, reason);
      this.logger.error(`Event ${type} moved to the dead-letter queue: ${reason}`);
    } catch (error) {
      this.logger.error(
        `Dead-letter queue is failing, the event will return to the queue: ${getReason(error)}`,
      );
      return this.returnToQueue();
    }
  }

  /** RabbitMQ delivers a returned event again at once, so without the pause it would spin in a loop. */
  private async returnToQueue(): Promise<Nack> {
    await this.pause();
    return new Nack(true);
  }

  /** The pause is interrupted on shutdown so that it does not delay it. */
  private async pause(): Promise<void> {
    await sleep(RETRY_DELAY_MS, undefined, {
      signal: this.shutdown.signal,
    }).catch(() => undefined);
  }
}

function getReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
