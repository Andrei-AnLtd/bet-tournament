import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { vi } from 'vitest';
import { BET_ROLLBACK, BET_SETTLED, InvalidEventError } from '../src/bets/bet-event.js';
import { BetsService } from '../src/bets/bets.service.js';
import type { Config } from '../src/config/config.js';
import { clean, connect, createDatabaseUrl, expectScoresMatchBets } from './support/database.js';

let db: DataSource;
let bets: BetsService;

const createService = (basis: string, eurRate: string) =>
  new BetsService(
    db,
    { get: () => basis } as unknown as ConfigService<Config, true>,
    new Map([
      ['USD', '1'],
      ['EUR', eurRate],
    ]),
  );

const settle = (betId: string, winAmount: string, changes: object = {}, service = bets) =>
  service.handle({
    type: BET_SETTLED,
    data: {
      betId,
      playerId: 'alice',
      currency: 'USD',
      stake: '10',
      winAmount,
      settledAt: '2026-01-15T12:00:00Z',
      ...changes,
    },
  });

const rollback = (betId: string, service = bets) =>
  service.handle({ type: BET_ROLLBACK, data: { betId } });

async function score(playerId = 'alice'): Promise<{ points: number; reachedAt?: string }> {
  const [row] = await db.query(
    'SELECT points, reached_at FROM player_scores WHERE player_id = $1',
    [playerId],
  );
  return {
    points: Number(row?.points ?? 0),
    reachedAt: row?.reached_at?.toISOString(),
  };
}

beforeAll(async () => {
  db = await connect(await createDatabaseUrl());
});
beforeEach(async () => {
  await clean(db);
  bets = createService('win_amount', '1.08');
});
afterEach(() => expectScoresMatchBets(db));
afterAll(() => db.destroy());

describe('начисление', () => {
  it('складывает очки за ставки в разных валютах', async () => {
    await settle('b1', '25.99');
    await settle('b2', '100', { currency: 'EUR' });
    expect((await score()).points).toBe(25 + 108);
  });

  it('не даёт очков за проигранную ставку', async () => {
    await settle('b1', '0');
    expect((await score()).points).toBe(0);
  });

  it('в режиме net_win засчитывает только заработанное', async () => {
    await settle('b1', '1010', { stake: '1000' }, createService('net_win', '1.08'));
    expect((await score()).points).toBe(10);
  });

  it('отклоняет валюту без курса и ничего не сохраняет', async () => {
    await expect(settle('b1', '10', { currency: 'XXX' })).rejects.toThrow(InvalidEventError);
    expect(await db.query('SELECT * FROM bets')).toEqual([]);
  });
});

describe('повторы', () => {
  it('засчитывает одну ставку один раз', async () => {
    await settle('b1', '25');
    await settle('b1', '25.00', { settledAt: '2026-01-15T15:00:00+03:00' });
    expect((await score()).points).toBe(25);
  });

  it.each([
    ['сумма', { winAmount: '99' }],
    ['игрок', { playerId: 'bob' }],
    ['время', { settledAt: '2026-01-16T12:00:00Z' }],
  ])('тот же betId, но другие данные (%s): остаётся первая ставка', async (_name, changes) => {
    await settle('b1', '25');
    await expect(settle('b1', '25', changes)).rejects.toThrow(InvalidEventError);
    expect((await score()).points).toBe(25);
    expect((await score('bob')).points).toBe(0);
  });
});

describe('отмена', () => {
  it('снимает очки только отменённой ставки, повторная отмена ничего не меняет', async () => {
    await settle('b1', '25');
    await settle('b2', '10');
    await rollback('b1');
    await rollback('b1');
    expect((await score()).points).toBe(10);
  });

  it('пришла раньше расчёта: ставка не засчитывается', async () => {
    await rollback('b1');
    await settle('b1', '25');
    expect((await score()).points).toBe(0);
  });

  it('окончательна: повторный расчёт очки не возвращает', async () => {
    await settle('b1', '25');
    await rollback('b1');
    await settle('b1', '25');
    expect((await score()).points).toBe(0);
  });

  it('снимает ровно начисленное, даже если курс изменился', async () => {
    await settle('b1', '100', { currency: 'EUR' });
    await settle('b2', '5');
    await rollback('b1', createService('win_amount', '1.50'));
    expect((await score()).points).toBe(5);
  });

  it('возвращает время набора очков, как будто отменённой ставки не было', async () => {
    await settle('b1', '10', { settledAt: '2026-01-15T10:00:00Z' });
    await settle('b2', '10', { settledAt: '2026-01-15T18:00:00Z' });
    expect((await score()).reachedAt).toBe('2026-01-15T18:00:00.000Z');
    await rollback('b2');
    expect((await score()).reachedAt).toBe('2026-01-15T10:00:00.000Z');
  });
});

describe('параллельная обработка', () => {
  it('50 копий одного события дают очки один раз', async () => {
    await Promise.all(Array.from({ length: 50 }, () => settle('b1', '25')));
    expect((await score()).points).toBe(25);
  });

  it('200 ставок одного игрока складываются без потерь', async () => {
    await Promise.all(Array.from({ length: 200 }, (_, i) => settle(`b${i}`, '3')));
    expect((await score()).points).toBe(600);
  });

  it('одновременные расчёты и отмены: отменённые ставки не засчитаны ни при каком порядке', async () => {
    const events = Array.from({ length: 200 }, (_, i) => {
      const settledAt = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
      const event = [() => settle(`b${i}`, '7', { settledAt })];
      return i % 2 ? [...event, () => rollback(`b${i}`)] : event;
    }).flat();
    events.sort(() => Math.random() - 0.5);

    await Promise.all(events.map((send) => send()));
    expect((await score()).points).toBe(100 * 7);
  });

  it('две отмены одновременно: время набора очков считается по свежим данным', async () => {
    await settle('b1', '10', { settledAt: '2026-01-15T10:00:00Z' });
    await settle('b2', '10', { settledAt: '2026-01-15T18:00:00Z' });
    await settle('b3', '10', { settledAt: '2026-01-15T20:00:00Z' });

    // Держим счёт игрока, пока обе отмены не встанут в ожидание: так они точно пересекутся.
    let rollbacks: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.query(`SELECT 1 FROM player_scores WHERE player_id = 'alice' FOR UPDATE`);
      rollbacks = Promise.all([rollback('b2'), rollback('b3')]);
      await vi.waitFor(async () => {
        const [{ waiting }] = await db.query(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        expect(waiting).toBe(2);
      }, 10_000);
    });
    await rollbacks;

    expect(await score()).toEqual({ points: 10, reachedAt: '2026-01-15T10:00:00.000Z' });
  });
});
