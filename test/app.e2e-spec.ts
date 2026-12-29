import { AmqpConnectionManager, type AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { connect as connectRabbit } from 'amqplib';
import request from 'supertest';
import { DataSource, EntityManager } from 'typeorm';
import { inject, vi } from 'vitest';
import { BET_ROLLBACK, BET_SETTLED } from '../src/bets/bet-event.js';
import { BetsService } from '../src/bets/bets.service.js';
import { DeadLetterQueue } from '../src/bets/dead-letter-queue.js';
import { BETS_EXCHANGE, BETS_QUEUE, DEAD_LETTER_QUEUE } from '../src/bets/topology.js';
import { CURRENCY_RATES } from '../src/config/currency-rates.js';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service.js';
import {
  clean,
  connect,
  createDatabaseUrl,
  expectScoresMatchBets,
  setReadOnly,
} from './support/database.js';
import { setMemoryAlarm } from './support/memory-alarm.js';
import { TcpProxy } from './support/tcp-proxy.js';

let app: INestApplication;
let rabbit: AmqpConnection;
let db: DataSource; // direct connection, bypassing the proxy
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
  rabbit = app.get(AmqpConnectionManager).getConnection('default')!;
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

/** Points straight from the database, without HTTP. */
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
      if (!message) throw new Error('Dead-letter queue is empty');
      return message;
    },
    { timeout: 20_000, interval: 100 },
  );
}

it('an event from the queue reaches the leaderboard, a rollback removes the points', async () => {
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
  ['broken JSON', Buffer.from('{oops'), 'JSON'],
  ['unknown currency', { ...settled('b1', '25'), currency: 'XXX' }, 'XXX'],
])(
  '%s goes to the dead-letter queue with a reason and does not block other events',
  async (_name, event, reason) => {
    await publish(BET_SETTLED, event);
    await publish(BET_SETTLED, settled('b2', '5'));

    const message = await takeDeadLetter();
    expect(message.fields.routingKey).toBe(BET_SETTLED);
    expect(message.properties.headers?.['x-error']).toContain(reason);
    expect(message.properties.deliveryMode).toBe(2); // survives a RabbitMQ restart
    await eventually(async () => expect((await player()).points).toBe(5));
  },
);

it('temporary error: the event is processed on the next attempt', async () => {
  vi.spyOn(BetsService.prototype, 'handle').mockRejectedValueOnce(new Error('failure'));
  await publish(BET_SETTLED, settled('b1', '25'));
  await eventually(async () => expect((await player()).points).toBe(25));
});

it('data rejected by the database goes to the dead-letter queue without retries', async () => {
  const handle = vi.spyOn(BetsService.prototype, 'handle');
  await publish(BET_SETTLED, { ...settled('b1', '25'), settledAt: '0000-01-01T00:00:00Z' });
  await takeDeadLetter();
  expect(handle).toHaveBeenCalledTimes(1);
});

it('permanent unexpected error: three attempts with a pause, then the dead-letter queue', async () => {
  const attempts: number[] = [];
  vi.spyOn(BetsService.prototype, 'handle').mockImplementation(() => {
    attempts.push(Date.now());
    return Promise.reject(new Error('bug'));
  });
  await publish(BET_SETTLED, settled('b1', '25'));

  const message = await takeDeadLetter();
  expect(message.properties.headers?.['x-error']).toBe('bug');
  expect(attempts).toHaveLength(3);
  expect(attempts[1] - attempts[0]).toBeGreaterThan(900);
});

it('a database outage longer than all attempts loses no events', async () => {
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

it('read-only database: events wait instead of going to the dead-letter queue', async () => {
  await setReadOnly(process.env.DATABASE_URL!, true);
  for (let i = 0; i < 20; i++) {
    await publish(BET_SETTLED, settled(`b${i}`, '2'));
  }
  await new Promise((resolve) => setTimeout(resolve, 4000)); // longer than three attempts
  const deadLetters = await deadLetterCount();
  await setReadOnly(process.env.DATABASE_URL!, false);

  expect(deadLetters).toBe(0);
  await eventually(async () => expect(await score()).toBe(40));
});

it.each([
  ['several failures in a row', (request: number) => request <= 5],
  ['every other request fails', (request: number) => request % 2 === 1 && request < 10],
])('no free database connections, %s: the event waits in the queue', async (_name, fails) => {
  const pool = app.get(DataSource).driver as unknown as {
    master: { connect: (callback: (...result: unknown[]) => void) => void };
  };
  const connectToPool = pool.master.connect.bind(pool.master);
  let requests = 0;
  vi.spyOn(pool.master, 'connect').mockImplementation((callback) => {
    if (fails(++requests)) {
      callback(new Error('sorry, too many clients already'));
    } else {
      connectToPool(callback);
    }
  });
  await publish(BET_SETTLED, settled('b1', '25'));

  await eventually(async () => expect(await score()).toBe(25));
  expect(await deadLetterCount()).toBe(0);
});

it('database hangs in the middle of a write: the leaderboard returns an error, no points are lost', async () => {
  await player(); // opens a connection in advance, so that it hangs rather than a new connection attempt
  const manager = EntityManager.prototype as unknown as {
    query: (...args: unknown[]) => Promise<unknown>;
  };
  const query = manager.query;
  vi.spyOn(manager, 'query').mockImplementationOnce(function (this: unknown, ...args) {
    proxy.freeze(); // the transaction is open, INSERT INTO bets is stuck on its way to the database
    return query.apply(this, args);
  });
  await publish(BET_SETTLED, settled('b1', '25'));
  await vi.waitFor(() => expect(manager.query).toHaveBeenCalled());
  const response = request(app.getHttpServer())
    .get('/leaderboard')
    .timeout(20_000)
    .then(({ status }) => status);
  // Long enough for INSERT and ROLLBACK to time out and for the event to be delivered again.
  await new Promise((resolve) => setTimeout(resolve, 13_000));
  proxy.unfreeze();

  // A bet and its points are saved together, so there is no need to wait for the points.
  await eventually(async () => {
    expect(await db.query('SELECT bet_id FROM bets')).toHaveLength(1);
  });
  expect(await score()).toBe(25);
  expect(await response).toBe(500);
  expect(await deadLetterCount()).toBe(0);
});

it('a surge of leaderboard requests does not block scoring', async () => {
  const leaderboard = LeaderboardService.prototype as unknown as {
    getTop: (tx: EntityManager) => Promise<unknown>;
  };
  vi.spyOn(leaderboard, 'getTop').mockImplementation(async (tx) => {
    await tx.query('SELECT pg_sleep(1)'); // like a slow leaderboard with hundreds of thousands of players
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

it('RabbitMQ connection lost after the commit: points are not doubled, consuming resumes', async () => {
  const bets = app.get(BetsService);
  const handle = bets.handle.bind(bets);
  vi.spyOn(BetsService.prototype, 'handle').mockImplementationOnce(async (event) => {
    await handle(event);
    await rabbitProxy.stop(); // the bet is saved, but the acknowledgement will not reach RabbitMQ
  });
  await publish(BET_SETTLED, settled('b1', '25')).catch(() => undefined);
  await eventually(async () => expect(await score()).toBe(25));
  await rabbitProxy.start();

  // While the service is disconnected, another source sends one more bet.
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

it('a deleted queue is created again, consuming resumes', async () => {
  await rabbit.channel.deleteQueue(BETS_QUEUE);
  await eventually(async () => {
    await publish(BET_SETTLED, settled('b1', '25')); // safe to repeat: the betId is the same
    expect(await score()).toBe(25);
  });
});

it('a deleted dead-letter queue is created again and keeps the event', async () => {
  await rabbit.channel.deleteQueue(DEAD_LETTER_QUEUE);
  await publish(BET_SETTLED, Buffer.from('{oops'));

  // Checking a missing queue closes the channel, so use a separate connection.
  const connection = await connectRabbit(inject('rabbitmqUrl'));
  await eventually(async () => {
    const channel = await connection.createChannel();
    channel.on('error', () => undefined);
    expect((await channel.checkQueue(DEAD_LETTER_QUEUE)).messageCount).toBe(1);
  });
  await connection.close();
});

it('an event moved back from the dead-letter queue is processed', async () => {
  await publish(BET_SETTLED, { ...settled('b1', '100'), currency: 'CHF' });
  const { content, properties } = await takeDeadLetter();
  const rates: Map<string, string> = app.get(CURRENCY_RATES);
  rates.set('CHF', '1.25');

  // "Move messages" in the RabbitMQ interface keeps the properties but replaces the routing key.
  const { type, headers } = properties;
  rabbit.channel.sendToQueue(BETS_QUEUE, content, { type, headers });
  await eventually(async () => expect(await score()).toBe(125));
  rates.delete('CHF');
});

it('a failing dead-letter queue: the event is retried with a pause and is not lost', async () => {
  const add = vi.spyOn(DeadLetterQueue.prototype, 'add').mockRejectedValue(new Error('full'));
  await publish(BET_SETTLED, Buffer.from('{oops'));
  await new Promise((resolve) => setTimeout(resolve, 3500));
  expect(add.mock.calls.length).toBeGreaterThan(1);
  expect(add.mock.calls.length).toBeLessThan(6);

  add.mockRestore();
  await takeDeadLetter();
});

it('RabbitMQ is out of memory: an invalid event does not stop the others', async () => {
  let release = () => {};
  const alarmIsOn = new Promise<void>((resolve) => (release = resolve));
  const bets = app.get(BetsService);
  const handle = bets.handle.bind(bets);
  vi.spyOn(BetsService.prototype, 'handle').mockImplementation(async (event) => {
    await alarmIsOn;
    await handle(event);
  });
  // The first 10 events are being processed, so the invalid one waits in the queue until the alarm.
  for (let i = 0; i < 10; i++) await publish(BET_SETTLED, settled(`b${i}`, '2'));
  await publish(BET_SETTLED, Buffer.from('{oops'));
  for (let i = 10; i < 50; i++) await publish(BET_SETTLED, settled(`b${i}`, '2'));

  await setMemoryAlarm(true);
  try {
    release();
    await eventually(async () => expect(await score()).toBe(100));
  } finally {
    await setMemoryAlarm(false);
  }
  await takeDeadLetter();
});

describe('health', () => {
  const health = async () => (await request(app.getHttpServer()).get('/health')).status;

  it('is fine while bets can be processed', async () => {
    await eventually(async () => expect(await health()).toBe(200));
  });

  it.each([
    ['RabbitMQ', () => rabbitProxy],
    ['the database', () => proxy],
  ])('reports that %s is unavailable and recovers', async (_name, getProxy) => {
    await getProxy().stop();
    try {
      await eventually(async () => expect(await health()).toBe(503));
    } finally {
      await getProxy().start();
    }
    await eventually(async () => expect(await health()).toBe(200));
  });
});

// Must be the last test in the file: it stops the application.
it('shutdown returns an unfinished event to the queue', async () => {
  const handle = vi.spyOn(BetsService.prototype, 'handle').mockRejectedValue(new Error('failure'));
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
