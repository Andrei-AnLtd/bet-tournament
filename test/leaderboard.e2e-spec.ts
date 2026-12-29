import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { inject, vi } from 'vitest';
import { LeaderboardService, type Leaderboard } from '../src/leaderboard/leaderboard.service.js';
import { clean, createDatabaseUrl } from './support/database.js';

let app: INestApplication;
let db: DataSource;

beforeAll(async () => {
  process.env.DATABASE_URL = await createDatabaseUrl();
  process.env.RABBITMQ_URL = inject('rabbitmqUrl');
  // Settings are read when modules are imported, so import them after preparing the environment.
  const { ConfigModule } = await import('../src/config/config.module.js');
  const { DatabaseModule } = await import('../src/database/database.module.js');
  const { LeaderboardModule } = await import('../src/leaderboard/leaderboard.module.js');
  const module = await Test.createTestingModule({
    imports: [ConfigModule, DatabaseModule, LeaderboardModule],
  }).compile();
  app = await module.createNestApplication().init();
  db = app.get(DataSource);
});
beforeEach(() => clean(db));
afterAll(() => app.close());

const get = async (playerId?: string): Promise<Leaderboard> => {
  const call = request(app.getHttpServer()).get('/leaderboard');
  const response = await (playerId === undefined ? call : call.set('X-Player-Id', playerId));
  expect(response.status).toBe(200);
  return response.body;
};

const add = (playerId: string, points: number, reachedAt = '2026-01-15T12:00:00Z') =>
  db.query('INSERT INTO player_scores VALUES ($1, $2, $3)', [playerId, points, reachedAt]);

it('returns only the top without the header', async () => {
  await add('alice', 10);
  expect(await get()).toEqual({
    top: [{ position: 1, playerId: 'alice', points: 10 }],
    player: null,
  });
});

it('equal points: whoever reached them earlier is higher, then by playerId', async () => {
  await add('late', 50, '2026-01-15T12:00:00.000002Z');
  await add('early', 50, '2026-01-15T12:00:00.000001Z');
  await add('b-same', 30);
  await add('a-same', 30);
  const { top } = await get();
  expect(top.map((entry) => entry.playerId)).toEqual(['early', 'late', 'a-same', 'b-same']);
  expect((await get('late')).player?.position).toBe(2);
});

it('returns the position of a player outside the top 100', async () => {
  for (let i = 1; i <= 150; i++) {
    await add(`p${i}`, 1000 - i);
  }
  const { top, player } = await get('p150');
  expect(top).toHaveLength(100);
  expect(player).toEqual({ position: 150, playerId: 'p150', points: 850 });
});

it('the position of every player matches the leaderboard order', async () => {
  const players = Array.from({ length: 150 }, (_, i) => ({
    id: `p${i}`,
    points: Math.floor(Math.random() * 5) + 1,
    at: new Date(Date.UTC(2026, 0, 1, 0, 0, Math.floor(Math.random() * 5))).toISOString(),
  }));
  for (const { id, points, at } of players) {
    await add(id, points, at);
  }
  players.sort((a, b) => b.points - a.points || a.at.localeCompare(b.at) || (a.id < b.id ? -1 : 1));
  const { top } = await get();
  expect(top.map((entry) => entry.playerId)).toEqual(players.slice(0, 100).map(({ id }) => id));
  for (const [index, { id }] of players.entries()) {
    expect((await get(id)).player?.position).toBe(index + 1);
  }
});

it('the top and the player position agree even if points change during the request', async () => {
  await add('alice', 10);
  const service = LeaderboardService.prototype as unknown as {
    getPlayer: (...args: unknown[]) => Promise<unknown>;
  };
  const getPlayer = service.getPlayer;
  const spy = vi.spyOn(service, 'getPlayer').mockImplementation(async function (
    this: unknown,
    ...args
  ) {
    await add('newcomer', 999); // the top is already read, the player position is not
    return getPlayer.apply(this, args);
  });

  const { top, player } = await get('alice');
  spy.mockRestore();
  expect(top).toEqual([{ position: 1, playerId: 'alice', points: 10 }]);
  expect(player).toEqual(top[0]);
  expect((await get('alice')).player?.position).toBe(2);
});

it.each(['игрок', 'José', '玩家'])('finds a player with a non-Latin id: %s', async (playerId) => {
  await add(playerId, 10);
  const header = Buffer.from(playerId, 'utf8').toString('latin1'); // this is how UTF-8 travels over the network
  expect((await get(header)).player).toEqual({ position: 1, playerId, points: 10 });
});

it('forbids caching: the answer depends on the player', async () => {
  await request(app.getHttpServer()).get('/leaderboard').expect('Cache-Control', 'no-store');
});

it('a player without points and an unknown player have no position', async () => {
  await db.query(`INSERT INTO player_scores VALUES ('zero', 0, NULL)`);
  expect(await get('zero')).toEqual({
    top: [],
    player: { position: null, playerId: 'zero', points: 0 },
  });
  expect((await get('nobody')).player?.position).toBeNull();
});

it.each([
  ['an empty', ''],
  ['a too long', 'x'.repeat(129)],
  ['a non-UTF-8', 'Jos\xe9'],
])('rejects %s X-Player-Id', async (_name, playerId) => {
  await request(app.getHttpServer()).get('/leaderboard').set('X-Player-Id', playerId).expect(400);
});
