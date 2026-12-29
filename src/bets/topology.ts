import type {
  RabbitMQExchangeConfig,
  RabbitMQQueueConfig,
} from '@golevelup/nestjs-rabbitmq';

export const BETS_EXCHANGE = 'bets';
export const BETS_QUEUE = 'tournament.bet-events';

/** Сюда попадают события, которые не удалось обработать. */
export const DEAD_LETTER_EXCHANGE = 'tournament.dead-letter';
export const DEAD_LETTER_QUEUE = 'tournament.bet-events.dead-letter';

export const exchanges: RabbitMQExchangeConfig[] = [
  { name: BETS_EXCHANGE, type: 'topic', options: { durable: true } },
  { name: DEAD_LETTER_EXCHANGE, type: 'fanout', options: { durable: true } },
];

export const queues: RabbitMQQueueConfig[] = [
  {
    name: DEAD_LETTER_QUEUE,
    exchange: DEAD_LETTER_EXCHANGE,
    routingKey: '',
    options: { durable: true },
  },
];
