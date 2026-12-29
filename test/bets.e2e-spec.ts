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

  it('сохраняет вместе со ставкой курс, по которому она посчитана', async () => {
    await settle('b1', '100', { currency: 'EUR' });
    expect(await db.query('SELECT usd_rate, points FROM bets')).toEqual([
      { usd_rate: '1.08', points: '108' },
    ]);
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

describe('пределы', () => {
  it('отклоняет выигрыш больше миллиарда долларов', async () => {
    await settle('b1', '1000000000');
    await expect(settle('b2', '1000000001')).rejects.toThrow(InvalidEventError);
    expect((await score()).points).toBe(1_000_000_000);
  });
});

describe('повторы', () => {
  it('засчитывает одну ставку один раз', async () => {
    await settle('b1', '25');
    await settle('b1', '25.00', { settledAt: '2026-01-15T15:00:00+03:00' });
    expect((await score()).points).toBe(25);
  });

  it.each([
    ['выигрыш', { winAmount: '99' }],
    ['ставка', { stake: '11' }],
    ['валюта', { currency: 'EUR' }],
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

  it('после неё расчёт с другими данными не проходит молча', async () => {
    await settle('b1', '25');
    await rollback('b1');
    await expect(settle('b1', '99')).rejects.toThrow(InvalidEventError);
    expect((await score()).points).toBe(0);
  });

  it('не мешает набирать очки дальше, даже если счёт дошёл до нуля', async () => {
    await settle('b1', '25');
    await rollback('b1');
    await settle('b2', '10', { settledAt: '2026-01-15T09:00:00Z' });
    expect(await score()).toEqual({ points: 10, reachedAt: '2026-01-15T09:00:00.000Z' });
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

describe('сбой посреди записи', () => {
  it('не оставляет ставку без очков', async () => {
    await settle('b1', '10');
    await db.query('ALTER TABLE player_scores ADD CONSTRAINT broken CHECK (points < 100)');
    try {
      await expect(settle('b2', '500')).rejects.toThrow('broken');
    } finally {
      await db.query('ALTER TABLE player_scores DROP CONSTRAINT broken');
    }
    expect(await db.query('SELECT bet_id FROM bets')).toEqual([{ bet_id: 'b1' }]);

    await settle('b2', '500'); // повтор доставки проходит как обычно
    expect((await score()).points).toBe(510);
  });
});

describe('параллельная обработка', () => {
  it('50 копий одного события дают очки один раз', async () => {
    await Promise.all(Array.from({ length: 50 }, () => settle('b1', '25')));
    expect((await score()).points).toBe(25);
  });

  it('50 копий одной отмены снимают очки один раз', async () => {
    await settle('b1', '25');
    await settle('b2', '100');
    await Promise.all(Array.from({ length: 50 }, () => rollback('b1')));
    expect((await score()).points).toBe(100);
  });

  it('200 ставок одного игрока складываются без потерь', async () => {
    await Promise.all(Array.from({ length: 200 }, (_, i) => settle(`b${i}`, '3')));
    expect((await score()).points).toBe(600);
  });

  it('расчёты, отмены и дубли вперемешку: у каждого игрока верные очки при любом порядке', async () => {
    // 300 ставок трёх игроков, каждая третья отменена, все события пришли дважды.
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
