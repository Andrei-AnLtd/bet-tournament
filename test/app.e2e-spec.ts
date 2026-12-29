import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { connect as connectRabbit } from 'amqplib';
import request from 'supertest';
import type { DataSource, EntityManager } from 'typeorm';
import { inject, vi } from 'vitest';
import { BET_ROLLBACK, BET_SETTLED } from '../src/bets/bet-event.js';
import { BetsService } from '../src/bets/bets.service.js';
import { BETS_EXCHANGE, BETS_QUEUE, DEAD_LETTER_QUEUE } from '../src/bets/topology.js';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service.js';
import {
  clean,
  connect,
  createDatabaseUrl,
  expectScoresMatchBets,
  setReadOnly,
} from './support/database.js';
import { TcpProxy } from './support/tcp-proxy.js';

let app: INestApplication;
let rabbit: AmqpConnection;
let db: DataSource; // прямое подключение, минуя прокси
let proxy: TcpProxy;
let rabbitProxy: TcpProxy;

beforeAll(async () => {
  const url = new URL(await createDatabaseUrl());
  db = await connect(url.href);
  proxy = new TcpProxy({ host: url.hostname, port: Number(url.port) });
  url.hostname = '127.0.0.1';
  url.port = String(await proxy.start());

  process.env.DATABASE_URL = url.href;
  const rabbitUrl = new URL(inject('rabbitmqUrl'));
  rabbitProxy = new TcpProxy({ host: rabbitUrl.hostname, port: Number(rabbitUrl.port) });
  rabbitUrl.hostname = '127.0.0.1';
  rabbitUrl.port = String(await rabbitProxy.start());
  process.env.RABBITMQ_URL = rabbitUrl.href;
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
  await rabbitProxy.stop();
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

/** Очки прямо из базы, без HTTP. */
async function score(playerId = 'alice'): Promise<number> {
  const [row] = await db.query('SELECT points FROM player_scores WHERE player_id = $1', [playerId]);
  return Number(row?.points ?? 0);
}

const deadLetterCount = async () =>
  (await rabbit.channel.checkQueue(DEAD_LETTER_QUEUE)).messageCount;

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

  await publish(BET_ROLLBACK, settled('b1', '25'));
  await eventually(async () => expect((await player()).points).toBe(5));
});

it.each([
  ['битый JSON', Buffer.from('{oops'), 'JSON'],
  ['неизвестная валюта', { ...settled('b1', '25'), currency: 'XXX' }, 'XXX'],
])('%s уходит в очередь ошибок с причиной и не мешает остальным', async (_name, event, reason) => {
  await publish(BET_SETTLED, event);
  await publish(BET_SETTLED, settled('b2', '5'));

  const message = await takeDeadLetter();
  expect(message.fields.routingKey).toBe(BET_SETTLED);
  expect(message.properties.headers?.['x-error']).toContain(reason);
  expect(message.properties.deliveryMode).toBe(2); // переживёт перезапуск RabbitMQ
  await eventually(async () => expect((await player()).points).toBe(5));
});

it('временная ошибка: событие обрабатывается со следующей попытки', async () => {
  vi.spyOn(BetsService.prototype, 'handle').mockRejectedValueOnce(new Error('сбой'));
  await publish(BET_SETTLED, settled('b1', '25'));
  await eventually(async () => expect((await player()).points).toBe(25));
});

it('данные, которые не принимает база, уходят в очередь ошибок без повторов', async () => {
  const handle = vi.spyOn(BetsService.prototype, 'handle');
  await publish(BET_SETTLED, { ...settled('b1', '25'), settledAt: '0000-01-01T00:00:00Z' });
  await takeDeadLetter();
  expect(handle).toHaveBeenCalledTimes(1);
});

it('постоянная неожиданная ошибка: три попытки с паузой, затем очередь ошибок', async () => {
  const attempts: number[] = [];
  vi.spyOn(BetsService.prototype, 'handle').mockImplementation(() => {
    attempts.push(Date.now());
    return Promise.reject(new Error('баг'));
  });
  await publish(BET_SETTLED, settled('b1', '25'));

  const message = await takeDeadLetter();
  expect(message.properties.headers?.['x-error']).toBe('баг');
  expect(attempts).toHaveLength(3);
  expect(attempts[1] - attempts[0]).toBeGreaterThan(900);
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
  expect(await deadLetterCount()).toBe(0);
  expect((await rabbit.channel.checkQueue(BETS_QUEUE)).messageCount).toBe(0);
});

it('база доступна только для чтения: события ждут, а не уходят в очередь ошибок', async () => {
  await setReadOnly(process.env.DATABASE_URL!, true);
  for (let i = 0; i < 20; i++) {
    await publish(BET_SETTLED, settled(`b${i}`, '2'));
  }
  await new Promise((resolve) => setTimeout(resolve, 4000)); // дольше трёх попыток
  const deadLetters = await deadLetterCount();
  await setReadOnly(process.env.DATABASE_URL!, false);

  expect(deadLetters).toBe(0);
  await eventually(async () => expect(await score()).toBe(40));
});

it('зависшая база: рейтинг отвечает ошибкой, а событие обрабатывается потом', async () => {
  await player(); // открывает соединение заранее, чтобы зависло оно, а не новое подключение
  proxy.freeze();
  const response = request(app.getHttpServer()).get('/leaderboard').timeout(15_000);
  await publish(BET_SETTLED, settled('b1', '25'));
  const { status } = await response;
  proxy.unfreeze();

  expect(status).toBe(500);
  await eventually(async () => expect(await score()).toBe(25));
  expect(await deadLetterCount()).toBe(0);
});

it('наплыв запросов к рейтингу не мешает начислять очки', async () => {
  const leaderboard = LeaderboardService.prototype as unknown as {
    getTop: (tx: EntityManager) => Promise<unknown>;
  };
  vi.spyOn(leaderboard, 'getTop').mockImplementation(async (tx) => {
    await tx.query('SELECT pg_sleep(1)'); // как медленный рейтинг при сотнях тысяч игроков
    return [];
  });
  let busy = true;
  const load = Promise.all(
    Array.from({ length: 30 }, () => app.get(LeaderboardService).getLeaderboard()),
  ).finally(() => {
    busy = false;
  });

  await publish(BET_SETTLED, settled('b1', '25'));
  await eventually(async () => expect(await score()).toBe(25));
  expect(busy).toBe(true);
  await load;
});

it('обрыв связи с RabbitMQ после записи в базу: очки не задваиваются, приём продолжается', async () => {
  const bets = app.get(BetsService);
  const handle = bets.handle.bind(bets);
  vi.spyOn(BetsService.prototype, 'handle').mockImplementationOnce(async (event) => {
    await handle(event);
    await rabbitProxy.stop(); // ставка сохранена, но подтверждение до RabbitMQ уже не дойдёт
  });
  await publish(BET_SETTLED, settled('b1', '25')).catch(() => undefined);
  await eventually(async () => expect(await score()).toBe(25));
  await rabbitProxy.start();

  // Пока сервис без связи, другой источник отправляет ещё одну ставку.
  const connection = await connectRabbit(inject('rabbitmqUrl'));
  const channel = await connection.createConfirmChannel();
  channel.publish(BETS_EXCHANGE, BET_SETTLED, Buffer.from(JSON.stringify(settled('b2', '5'))));
  await channel.waitForConfirms();
  await connection.close();

  await eventually(async () => expect(await score()).toBe(30));
  await eventually(async () => {
    expect((await rabbit.channel.checkQueue(BETS_QUEUE)).messageCount).toBe(0);
  });
  expect(await score()).toBe(30);
});

it('удалённая очередь создаётся заново, приём продолжается', async () => {
  await rabbit.channel.deleteQueue(BETS_QUEUE);
  await eventually(async () => {
    await publish(BET_SETTLED, settled('b1', '25')); // повтор безопасен: betId тот же
    expect(await score()).toBe(25);
  });
});

// Последний в файле: останавливает приложение.
it('остановка сервиса возвращает незаконченное событие в очередь', async () => {
  const handle = vi.spyOn(BetsService.prototype, 'handle').mockRejectedValue(new Error('сбой'));
  await publish(BET_SETTLED, settled('b1', '25'));
  await eventually(async () => expect(handle).toHaveBeenCalled());
  await app.close();

  const connection = await connectRabbit(inject('rabbitmqUrl'));
  const channel = await connection.createChannel();
  expect((await channel.checkQueue(BETS_QUEUE)).messageCount).toBe(1);
  expect((await channel.checkQueue(DEAD_LETTER_QUEUE)).messageCount).toBe(0);
  await channel.purgeQueue(BETS_QUEUE);
  await connection.close();
});
