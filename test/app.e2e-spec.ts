import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { inject, vi } from 'vitest';
import { BET_ROLLBACK, BET_SETTLED } from '../src/bets/bet-event.js';
import { BetsService } from '../src/bets/bets.service.js';
import {
  BETS_EXCHANGE,
  BETS_QUEUE,
  DEAD_LETTER_QUEUE,
} from '../src/bets/topology.js';
import {
  clean,
  connect,
  createDatabaseUrl,
  expectScoresMatchBets,
} from './support/database.js';
import { TcpProxy } from './support/tcp-proxy.js';

let app: INestApplication;
let rabbit: AmqpConnection;
let db: DataSource; // прямое подключение, минуя прокси
let proxy: TcpProxy;

beforeAll(async () => {
  const url = new URL(await createDatabaseUrl());
  db = await connect(url.href);
  proxy = new TcpProxy({ host: url.hostname, port: Number(url.port) });
  url.hostname = '127.0.0.1';
  url.port = String(await proxy.start());

  process.env.DATABASE_URL = url.href;
  process.env.RABBITMQ_URL = inject('rabbitmqUrl');
  const { AppModule } = await import('../src/app.module.js');
  const module = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = await module.createNestApplication().init();
  rabbit = app.get(AmqpConnection);
});
beforeEach(async () => {
  await clean(db);
  await rabbit.channel.purgeQueue(DEAD_LETTER_QUEUE);
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await app.close();
  await db.destroy();
  await proxy.stop();
});

const settled = (betId: string, winAmount: string, playerId = 'alice') => ({
  betId,
  playerId,
  currency: 'USD',
  stake: '10',
  winAmount,
  settledAt: '2026-01-15T12:00:00Z',
});

const publish = (type: string, event: object | Buffer) =>
  rabbit.publish(BETS_EXCHANGE, type, event, { persistent: true });

async function player(playerId = 'alice') {
  const response = await request(app.getHttpServer())
    .get('/leaderboard')
    .set('X-Player-Id', playerId);
  return response.body.player;
}

const eventually = (check: () => Promise<void>) =>
  vi.waitFor(check, { timeout: 20_000, interval: 100 });

async function takeDeadLetter() {
  return vi.waitFor(
    async () => {
      const message = await rabbit.channel.get(DEAD_LETTER_QUEUE, {
        noAck: true,
      });
      if (!message) throw new Error('Очередь ошибок пуста');
      return message;
    },
    { timeout: 20_000, interval: 100 },
  );
}

it('событие из очереди доходит до лидерборда, отмена снимает очки', async () => {
  await publish(BET_SETTLED, settled('b1', '25'));
  await publish(BET_SETTLED, settled('b2', '5'));
  await eventually(async () => {
    expect(await player()).toEqual({
      position: 1,
      playerId: 'alice',
      points: 30,
    });
  });

  await publish(BET_ROLLBACK, { betId: 'b1' });
  await eventually(async () => expect((await player()).points).toBe(5));
});

it.each([
  ['битый JSON', Buffer.from('{oops'), 'JSON'],
  ['неизвестная валюта', { ...settled('b1', '25'), currency: 'XXX' }, 'XXX'],
])(
  '%s уходит в очередь ошибок с причиной и не мешает остальным',
  async (_name, event, reason) => {
    await publish(BET_SETTLED, event);
    await publish(BET_SETTLED, settled('b2', '5'));

    const message = await takeDeadLetter();
    expect(message.fields.routingKey).toBe(BET_SETTLED);
    expect(message.properties.headers?.['x-error']).toContain(reason);
    await eventually(async () => expect((await player()).points).toBe(5));
  },
);

it('временная ошибка: событие обрабатывается со следующей попытки', async () => {
  vi.spyOn(BetsService.prototype, 'handle').mockRejectedValueOnce(
    new Error('сбой'),
  );
  await publish(BET_SETTLED, settled('b1', '25'));
  await eventually(async () => expect((await player()).points).toBe(25));
});

it('постоянная неожиданная ошибка: три попытки, затем очередь ошибок', async () => {
  const handle = vi
    .spyOn(BetsService.prototype, 'handle')
    .mockRejectedValue(new Error('баг'));
  await publish(BET_SETTLED, settled('b1', '25'));

  const message = await takeDeadLetter();
  expect(message.properties.headers?.['x-error']).toBe('баг');
  expect(handle).toHaveBeenCalledTimes(3);
});

it('остановка базы дольше всех попыток не теряет события', async () => {
  await proxy.stop();
  for (let i = 0; i < 30; i++) {
    await publish(BET_SETTLED, settled(`b${i}`, '2'));
  }
  await new Promise((resolve) => setTimeout(resolve, 5000));
  await proxy.start();

  await eventually(async () => expect((await player()).points).toBe(60));
  await expectScoresMatchBets(db);
  const { messageCount } = await rabbit.channel.checkQueue(DEAD_LETTER_QUEUE);
  expect(messageCount).toBe(0);
  expect((await rabbit.channel.checkQueue(BETS_QUEUE)).messageCount).toBe(0);
});
