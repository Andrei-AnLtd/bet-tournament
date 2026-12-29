import { setTimeout as sleep } from 'node:timers/promises';
import {
  AmqpConnection,
  Nack,
  RabbitSubscribe,
} from '@golevelup/nestjs-rabbitmq';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { ConsumeMessage } from 'amqplib';
import type { DataSource } from 'typeorm';
import {
  BET_ROLLBACK,
  BET_SETTLED,
  InvalidEventError,
  parseBetEvent,
} from './bet-event.js';
import { BetsService } from './bets.service.js';
import { BETS_EXCHANGE, BETS_QUEUE, DEAD_LETTER_EXCHANGE } from './topology.js';

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;

/**
 * Читает события из очереди и решает судьбу каждого сообщения:
 *   обработано                      - подтверждаем (уже после коммита в базе);
 *   событие неверное                - сразу в очередь ошибок;
 *   база недоступна                 - возвращаем в очередь, пока база не вернётся;
 *   неожиданная ошибка              - несколько попыток, затем в очередь ошибок.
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
    // Тело разбираем сами, чтобы битый JSON попал в очередь ошибок, а не зациклился.
    deserializer: (content) => content,
  })
  async onMessage(
    content: Buffer,
    message: ConsumeMessage,
  ): Promise<Nack | void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.bets.handle(
          parseBetEvent(message.fields.routingKey, content),
        );
        return;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);

        if (error instanceof InvalidEventError) {
          return this.moveToDeadLetter(message, reason);
        }
        if (!(await this.isDatabaseAvailable())) {
          this.logger.warn(
            `База недоступна, событие вернётся в очередь: ${reason}`,
          );
          await this.pause();
          return new Nack(true);
        }
        if (attempt === MAX_ATTEMPTS) {
          return this.moveToDeadLetter(message, reason);
        }
        this.logger.warn(
          `Попытка ${attempt} из ${MAX_ATTEMPTS} не удалась: ${reason}`,
        );
        await this.pause();
        if (this.shutdown.signal.aborted) {
          return new Nack(true);
        }
      }
    }
  }

  private async moveToDeadLetter(
    message: ConsumeMessage,
    reason: string,
  ): Promise<void> {
    this.logger.error(
      `Событие ${message.fields.routingKey} отправлено в очередь ошибок: ${reason}`,
    );
    // publish ждёт подтверждения брокера, и только потом исходное сообщение удаляется из очереди.
    await this.rabbit.publish(
      DEAD_LETTER_EXCHANGE,
      message.fields.routingKey,
      message.content,
      {
        persistent: true,
        headers: { 'x-error': reason.slice(0, 1000) },
      },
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

  /** Пауза прерывается при остановке сервиса, чтобы не задерживать её. */
  private async pause(): Promise<void> {
    await sleep(RETRY_DELAY_MS, undefined, {
      signal: this.shutdown.signal,
    }).catch(() => undefined);
  }
}
