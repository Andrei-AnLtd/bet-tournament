import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { Injectable } from '@nestjs/common';
import { DEAD_LETTER_EXCHANGE, DEAD_LETTER_QUEUE } from './topology.js';

/** Keeps events that could not be processed, together with the reason. */
@Injectable()
export class DeadLetterQueue {
  constructor(private readonly rabbit: AmqpConnection) {}

  /** Returns only after RabbitMQ has saved the event. */
  async add(type: string, content: Buffer, reason: string): Promise<void> {
    // RabbitMQ confirms a message even if no queue receives it, so make sure the queue still exists.
    await this.rabbit.channel.assertQueue(DEAD_LETTER_QUEUE, { durable: true });
    await this.rabbit.channel.bindQueue(DEAD_LETTER_QUEUE, DEAD_LETTER_EXCHANGE, '');

    await this.rabbit.publish(DEAD_LETTER_EXCHANGE, type, content, {
      persistent: true,
      type, // survives moving the event back to the main queue, see getEventType
      headers: { 'x-error': reason.slice(0, 1000) },
    });
  }
}
