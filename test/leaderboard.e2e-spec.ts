import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { inject } from 'vitest';
import type { Leaderboard } from '../src/leaderboard/leaderboard.service.js';
import { clean, createDatabaseUrl } from './support/database.js';

let app: INestApplication;
let db: DataSource;

beforeAll(async () => {
  process.env.DATABASE_URL = await createDatabaseUrl();
  process.env.RABBITMQ_URL = inject('rabbitmqUrl');
  // Настройки читаются при импорте модулей, поэтому импортируем их после подготовки окружения.
  const { ConfigModule } = await import('../src/config/config.module.js');
  const { DatabaseModule } = await import('../src/database/database.module.js');
  const { LeaderboardModule } =
    await import('../src/leaderboard/leaderboard.module.js');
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
  const response = await (playerId === undefined
    ? call
    : call.set('X-Player-Id', playerId));
  expect(response.status).toBe(200);
  return response.body;
};

const add = (
  playerId: string,
  points: number,
  reachedAt = '2026-01-15T12:00:00Z',
) =>
  db.query('INSERT INTO player_scores VALUES ($1, $2, $3)', [
    playerId,
    points,
    reachedAt,
  ]);

it('без заголовка отдаёт только топ', async () => {
  await add('alice', 10);
  expect(await get()).toEqual({
    top: [{ position: 1, playerId: 'alice', points: 10 }],
    player: null,
  });
});

it('при равных очках выше тот, кто набрал их раньше, затем по playerId', async () => {
  await add('late', 50, '2026-01-15T12:00:00.000002Z');
  await add('early', 50, '2026-01-15T12:00:00.000001Z');
  await add('b-same', 30);
  await add('a-same', 30);
  const { top } = await get();
  expect(top.map((entry) => entry.playerId)).toEqual([
    'early',
    'late',
    'a-same',
    'b-same',
  ]);
  expect((await get('late')).player?.position).toBe(2);
});

it('возвращает место игрока за пределами топ-100', async () => {
  for (let i = 1; i <= 150; i++) {
    await add(`p${i}`, 1000 - i);
  }
  const { top, player } = await get('p150');
  expect(top).toHaveLength(100);
  expect(player).toEqual({ position: 150, playerId: 'p150', points: 850 });
});

it('место каждого игрока совпадает с порядком рейтинга', async () => {
  const players = Array.from({ length: 80 }, (_, i) => ({
    id: `p${i}`,
    points: Math.floor(Math.random() * 5) + 1,
    at: new Date(
      Date.UTC(2026, 0, 1, 0, 0, Math.floor(Math.random() * 5)),
    ).toISOString(),
  }));
  for (const { id, points, at } of players) {
    await add(id, points, at);
  }
  players.sort(
    (a, b) =>
      b.points - a.points || a.at.localeCompare(b.at) || (a.id < b.id ? -1 : 1),
  );
  const { top } = await get();
  expect(top.map((entry) => entry.playerId)).toEqual(
    players.map(({ id }) => id),
  );
  for (const entry of top) {
    expect((await get(entry.playerId)).player).toEqual(entry);
  }
});

it('игрок без очков и неизвестный игрок не имеют места', async () => {
  await db.query(`INSERT INTO player_scores VALUES ('zero', 0, NULL)`);
  expect(await get('zero')).toEqual({
    top: [],
    player: { position: null, playerId: 'zero', points: 0 },
  });
  expect((await get('nobody')).player?.position).toBeNull();
});

it.each([
  ['пустой', ''],
  ['слишком длинный', 'x'.repeat(129)],
])('отклоняет %s X-Player-Id', async (_name, playerId) => {
  await request(app.getHttpServer())
    .get('/leaderboard')
    .set('X-Player-Id', playerId)
    .expect(400);
});
