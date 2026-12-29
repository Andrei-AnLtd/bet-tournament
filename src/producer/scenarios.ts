import { randomInt } from 'node:crypto';
import { BET_ROLLBACK, BET_SETTLED, type BetRollback, type BetSettled } from '../bets/bet-event.js';
import type { PointsBasis } from '../config/config.js';

export type ProducedEvent =
  { type: typeof BET_SETTLED; body: BetSettled } | { type: typeof BET_ROLLBACK; body: BetRollback };

export interface Scenario {
  events: ProducedEvent[];
  /** How many points each player should end up with. */
  expected: Map<string, number>;
}

/**
 * Short cases with answers calculated by hand, not by the service code.
 * They rely on the rates from config/currency-rates.json: EUR = 1.08.
 */
export function demoScenario(run: string, basis: PointsBasis): Scenario {
  const cases: {
    name: string;
    points: Record<PointsBasis, number>;
    events: (betId: string, playerId: string) => ProducedEvent[];
  }[] = [
    {
      name: 'win-usd', // 25.99 -> 25, cents are dropped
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
      name: 'duplicate', // the duplicate is not counted
      points: { win_amount: 40, net_win: 30 },
      events: (bet, player) => [settled(bet, player, '10', '40'), settled(bet, player, '10', '40')],
    },
    {
      name: 'rollback', // only the second bet remains
      points: { win_amount: 7, net_win: 5 },
      events: (bet, player) => [
        settled(`${bet}-1`, player, '10', '500'),
        settled(`${bet}-2`, player, '2', '7'),
        rollback(`${bet}-1`),
      ],
    },
    {
      name: 'early-rollback', // the rollback came before the bet
      points: { win_amount: 0, net_win: 0 },
      events: (bet, player) => [rollback(bet), settled(bet, player, '10', '500')],
    },
    {
      name: 'unknown-currency', // goes to the dead-letter queue
      points: { win_amount: 0, net_win: 0 },
      events: (bet, player) => [settled(bet, player, '10', '500', 'XXX')],
    },
  ];

  return {
    events: cases.flatMap(({ name, events }) => events(`${run}-${name}`, `${run}-${name}`)),
    expected: new Map(cases.map(({ name, points }) => [`${run}-${name}`, points[basis]])),
  };
}

/** Many random bets in whole dollars, with duplicates and rollbacks, in random order. */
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
