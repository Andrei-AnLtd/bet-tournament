import { randomInt } from 'node:crypto';
import { BET_ROLLBACK, BET_SETTLED, type BetRollback, type BetSettled } from '../bets/bet-event.js';
import type { PointsBasis } from '../config/config.js';

export type ProducedEvent =
  { type: typeof BET_SETTLED; body: BetSettled } | { type: typeof BET_ROLLBACK; body: BetRollback };

export interface Scenario {
  events: ProducedEvent[];
  /** Сколько очков должно получиться у каждого игрока. */
  expected: Map<string, number>;
}

/**
 * Короткие случаи с ответами, посчитанными вручную, а не кодом сервиса.
 * Рассчитаны на курсы из config/currency-rates.json: EUR = 1.08.
 */
export function demoScenario(run: string, basis: PointsBasis): Scenario {
  const cases: {
    name: string;
    points: Record<PointsBasis, number>;
    events: (betId: string, playerId: string) => ProducedEvent[];
  }[] = [
    {
      name: 'win-usd', // 25.99 -> 25, центы отбрасываются
      points: { win_amount: 25, net_win: 15 },
      events: (bet, player) => [settled(bet, player, '10', '25.99')],
    },
    {
      name: 'win-eur', // 100 * 1.08 = 108; (100 - 50) * 1.08 = 54
      points: { win_amount: 108, net_win: 54 },
      events: (bet, player) => [settled(bet, player, '50', '100', 'EUR')],
    },
    {
      name: 'lost',
      points: { win_amount: 0, net_win: 0 },
      events: (bet, player) => [settled(bet, player, '10', '0')],
    },
    {
      name: 'duplicate', // повтор не засчитывается
      points: { win_amount: 40, net_win: 30 },
      events: (bet, player) => [settled(bet, player, '10', '40'), settled(bet, player, '10', '40')],
    },
    {
      name: 'rollback', // остаётся только вторая ставка
      points: { win_amount: 7, net_win: 5 },
      events: (bet, player) => [
        settled(`${bet}-1`, player, '10', '500'),
        settled(`${bet}-2`, player, '2', '7'),
        rollback(`${bet}-1`),
      ],
    },
    {
      name: 'early-rollback', // отмена пришла раньше расчёта
      points: { win_amount: 0, net_win: 0 },
      events: (bet, player) => [rollback(bet), settled(bet, player, '10', '500')],
    },
    {
      name: 'unknown-currency', // уйдёт в очередь ошибок
      points: { win_amount: 0, net_win: 0 },
      events: (bet, player) => [settled(bet, player, '10', '500', 'XXX')],
    },
  ];

  return {
    events: cases.flatMap(({ name, events }) => events(`${run}-${name}`, `${run}-${name}`)),
    expected: new Map(cases.map(({ name, points }) => [`${run}-${name}`, points[basis]])),
  };
}

/** Много случайных ставок в целых долларах, с повторами и отменами, в случайном порядке. */
export function bulkScenario(run: string, basis: PointsBasis, betCount: number): Scenario {
  const events: ProducedEvent[] = [];
  const expected = new Map<string, number>();

  for (let i = 0; i < betCount; i++) {
    const betId = `${run}-bulk-${i}`;
    const playerId = `${run}-player-${randomInt(50)}`;
    const stake = randomInt(1, 100);
    const winAmount = randomInt(2) ? randomInt(1, 300) : 0;
    const bet = settled(betId, playerId, String(stake), String(winAmount));

    events.push(bet);
    if (randomInt(10) === 0) {
      events.push(bet);
    }
    const cancelled = randomInt(10) === 0;
    if (cancelled) {
      events.push(rollback(betId));
    }

    const won = basis === 'net_win' ? Math.max(winAmount - stake, 0) : winAmount;
    expected.set(playerId, (expected.get(playerId) ?? 0) + (cancelled ? 0 : won));
  }
  return { events: shuffle(events), expected };
}

function settled(
  betId: string,
  playerId: string,
  stake: string,
  winAmount: string,
  currency = 'USD',
): ProducedEvent {
  const settledAt = '2026-01-15T12:00:00.000Z';
  return {
    type: BET_SETTLED,
    body: { betId, playerId, currency, stake, winAmount, settledAt },
  };
}

function rollback(betId: string): ProducedEvent {
  return { type: BET_ROLLBACK, body: { betId } };
}

function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}
