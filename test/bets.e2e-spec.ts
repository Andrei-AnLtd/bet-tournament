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

describe('scoring', () => {
  it('adds up points for bets in different currencies', async () => {
    await settle('b1', '25.99');
    await settle('b2', '100', { currency: 'EUR' });
    expect((await score()).points).toBe(25 + 108);
  });

  it('saves the rate used for the bet together with the bet', async () => {
    await settle('b1', '100', { currency: 'EUR' });
    expect(await db.query('SELECT usd_rate, points FROM bets')).toEqual([
      { usd_rate: '1.08', points: '108' },
    ]);
  });

  it('gives no points for a lost bet', async () => {
    await settle('b1', '0');
    expect((await score()).points).toBe(0);
  });

  it('does not change the time the score was reached for a bet without points', async () => {
    await settle('b1', '10', { settledAt: '2026-01-15T10:00:00Z' });
    await settle('b2', '0.99', { settledAt: '2026-01-15T18:00:00Z' });
    expect(await score()).toEqual({ points: 10, reachedAt: '2026-01-15T10:00:00.000Z' });
  });

  it('counts only the profit in net_win mode', async () => {
    await settle('b1', '1010', { stake: '1000' }, createService('net_win', '1.08'));
    expect((await score()).points).toBe(10);
  });

  it('rejects a currency without a rate and saves nothing', async () => {
    await expect(settle('b1', '10', { currency: 'XXX' })).rejects.toThrow(InvalidEventError);
    expect(await db.query('SELECT * FROM bets')).toEqual([]);
  });
});

describe('limits', () => {
  it('rejects a win of more than a billion dollars', async () => {
    await settle('b1', '1000000000');
    await expect(settle('b2', '1000000001')).rejects.toThrow(InvalidEventError);
    expect((await score()).points).toBe(1_000_000_000);
  });
});

describe('duplicates', () => {
  it('counts a bet only once', async () => {
    await settle('b1', '25');
    await settle('b1', '25.00', { settledAt: '2026-01-15T15:00:00+03:00' });
    expect((await score()).points).toBe(25);
  });

  it.each([
    ['win amount', { winAmount: '99' }],
    ['stake', { stake: '11' }],
    ['currency', { currency: 'EUR' }],
    ['player', { playerId: 'bob' }],
    ['time', { settledAt: '2026-01-16T12:00:00Z' }],
  ])('same betId with different data (%s): the first bet stays', async (_name, changes) => {
    await settle('b1', '25');
    await expect(settle('b1', '25', changes)).rejects.toThrow(InvalidEventError);
    expect((await score()).points).toBe(25);
    expect((await score('bob')).points).toBe(0);
  });
});

describe('rollback', () => {
  it('removes points of the canceled bet only, a repeated rollback changes nothing', async () => {
    await settle('b1', '25');
    await settle('b2', '10');
    await rollback('b1');
    await rollback('b1');
    expect((await score()).points).toBe(10);
  });

  it('arrives before the bet: the bet is not counted', async () => {
    await rollback('b1');
    await settle('b1', '25');
    expect((await score()).points).toBe(0);
  });

  it('does not let a bet with different data pass silently afterwards', async () => {
    await settle('b1', '25');
    await rollback('b1');
    await expect(settle('b1', '99')).rejects.toThrow(InvalidEventError);
    expect((await score()).points).toBe(0);
  });

  it('lets the player keep earning points even after the score drops to zero', async () => {
    await settle('b1', '25');
    await rollback('b1');
    await settle('b2', '10', { settledAt: '2026-01-15T09:00:00Z' });
    expect(await score()).toEqual({ points: 10, reachedAt: '2026-01-15T09:00:00.000Z' });
  });

  it('ignores bets without points when it restores the time', async () => {
    await settle('b1', '10', { settledAt: '2026-01-15T10:00:00Z' });
    await settle('b2', '10', { settledAt: '2026-01-15T12:00:00Z' });
    await settle('b3', '0.99', { settledAt: '2026-01-15T18:00:00Z' });
    await rollback('b2');
    expect(await score()).toEqual({ points: 10, reachedAt: '2026-01-15T10:00:00.000Z' });
  });

  it('is final: settling the bet again does not return the points', async () => {
    await settle('b1', '25');
    await rollback('b1');
    await settle('b1', '25');
    expect((await score()).points).toBe(0);
  });

  it('removes exactly what was given, even if the rate has changed', async () => {
    await settle('b1', '100', { currency: 'EUR' });
    await settle('b2', '5');
    await rollback('b1', createService('win_amount', '1.50'));
    expect((await score()).points).toBe(5);
  });

  it('restores the time the score was reached, as if the canceled bet never existed', async () => {
    await settle('b1', '10', { settledAt: '2026-01-15T10:00:00Z' });
    await settle('b2', '10', { settledAt: '2026-01-15T18:00:00Z' });
    expect((await score()).reachedAt).toBe('2026-01-15T18:00:00.000Z');
    await rollback('b2');
    expect((await score()).reachedAt).toBe('2026-01-15T10:00:00.000Z');
  });
});

describe('failure in the middle of a write', () => {
  it('does not leave a bet without points', async () => {
    await settle('b1', '10');
    await db.query('ALTER TABLE player_scores ADD CONSTRAINT broken CHECK (points < 100)');
    try {
      await expect(settle('b2', '500')).rejects.toThrow('broken');
    } finally {
      await db.query('ALTER TABLE player_scores DROP CONSTRAINT broken');
    }
    expect(await db.query('SELECT bet_id FROM bets')).toEqual([{ bet_id: 'b1' }]);

    await settle('b2', '500'); // a redelivery works as usual
    expect((await score()).points).toBe(510);
  });
});

describe('concurrent processing', () => {
  it('50 copies of one event give points once', async () => {
    await Promise.all(Array.from({ length: 50 }, () => settle('b1', '25')));
    expect((await score()).points).toBe(25);
  });

  it('50 copies of one rollback remove points once', async () => {
    await settle('b1', '25');
    await settle('b2', '100');
    await Promise.all(Array.from({ length: 50 }, () => rollback('b1')));
    expect((await score()).points).toBe(100);
  });

  it('200 bets of one player add up without losses', async () => {
    await Promise.all(Array.from({ length: 200 }, (_, i) => settle(`b${i}`, '3')));
    expect((await score()).points).toBe(600);
  });

  it('mixed bets, rollbacks and duplicates: every player has correct points in any order', async () => {
    // 300 bets by three players, every third one is canceled, every event arrives twice.
    const expected: Record<string, number> = { alice: 0, bob: 0, carol: 0 };
    const events = Array.from({ length: 300 }, (_, i) => {
      const playerId = Object.keys(expected)[i % 3];
      const settledAt = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
      const isEuro = i % 2 === 0;
      const isCancelled = i % 9 < 3;
      const send = () =>
        settle(`b${i}`, '100', { playerId, settledAt, currency: isEuro ? 'EUR' : 'USD' });
      if (!isCancelled) {
        expected[playerId] += isEuro ? 108 : 100;
      }
      return isCancelled ? [send, () => rollback(`b${i}`)] : [send];
    }).flat();
    const shuffled = [...events, ...events]
      .map((send) => ({ send, order: Math.random() }))
      .sort((a, b) => a.order - b.order);

    await Promise.all(shuffled.map(({ send }) => send()));
    for (const [playerId, points] of Object.entries(expected)) {
      expect((await score(playerId)).points).toBe(points);
    }
  });

  it('two simultaneous rollbacks: the time the score was reached is based on fresh data', async () => {
    await settle('b1', '10', { settledAt: '2026-01-15T10:00:00Z' });
    await settle('b2', '10', { settledAt: '2026-01-15T18:00:00Z' });
    await settle('b3', '10', { settledAt: '2026-01-15T20:00:00Z' });

    // Hold the player score until both rollbacks are waiting: this guarantees that they overlap.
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
