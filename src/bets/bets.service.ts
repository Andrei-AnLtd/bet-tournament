import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import type { Config } from '../config/config.js';
import { CURRENCY_RATES, type CurrencyRates } from '../config/currency-rates.js';
import { runInTransaction } from '../database/transaction.js';
import {
  BET_SETTLED,
  InvalidEventError,
  type BetEvent,
  type BetRollback,
  type BetSettled,
} from './bet-event.js';
import { calculatePoints } from './points.js';

/** A win of more than a billion dollars is a source error, not luck. */
const MAX_POINTS_PER_BET = 1_000_000_000;

/**
 * Adds and removes points. Each event is processed in a single transaction.
 *
 * Rows are always locked in the same order: the bet first, then the player score.
 * This way concurrent events cannot deadlock each other.
 */
@Injectable()
export class BetsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigService<Config, true>,
    @Inject(CURRENCY_RATES) private readonly rates: CurrencyRates,
  ) {}

  async handle(event: BetEvent): Promise<void> {
    if (event.type === BET_SETTLED) {
      await this.settle(event.data);
    } else {
      await this.rollback(event.data);
    }
  }

  private async settle(bet: BetSettled): Promise<void> {
    const usdRate = this.rates.get(bet.currency);
    if (!usdRate) {
      throw new InvalidEventError(`No rate for currency ${bet.currency}`);
    }
    const basis = this.config.get('POINTS_BASIS', { infer: true });
    const points = calculatePoints({ ...bet, usdRate, basis });
    if (Number(points) > MAX_POINTS_PER_BET) {
      throw new InvalidEventError(`Win amount is too large: ${bet.winAmount} ${bet.currency}`);
    }

    await runInTransaction(this.dataSource, async (tx) => {
      // The primary key decides whether the bet is new or a duplicate, even if events arrive at the same time.
      const inserted: unknown[] = await tx.query(
        `INSERT INTO bets
           (bet_id, status, player_id, currency, stake, win_amount, usd_rate, points, settled_at)
         VALUES ($1, 'settled', $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (bet_id) DO NOTHING
         RETURNING bet_id`,
        [
          bet.betId,
          bet.playerId,
          bet.currency,
          bet.stake,
          bet.winAmount,
          usdRate,
          points,
          bet.settledAt,
        ],
      );

      if (inserted.length === 0) {
        await this.assertSameBet(tx, bet);
        return;
      }
      if (points !== '0') {
        await tx.query(
          `INSERT INTO player_scores (player_id, points, reached_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (player_id) DO UPDATE SET
             points = player_scores.points + EXCLUDED.points,
             reached_at = GREATEST(player_scores.reached_at, EXCLUDED.reached_at)`,
          [bet.playerId, points, bet.settledAt],
        );
      }
    });
  }

  private async rollback({ betId }: BetRollback): Promise<void> {
    await runInTransaction(this.dataSource, async (tx) => {
      // One query covers all cases:
      //   no bet yet       - remember the rollback, a bet settled later will earn nothing;
      //   bet is settled   - cancel it and find out how many points to remove and from whom;
      //   already canceled - change nothing, the query returns no rows.
      const [bet]: { player_id: string; points: string }[] = await tx.query(
        `INSERT INTO bets (bet_id, status) VALUES ($1, 'rolled_back')
         ON CONFLICT (bet_id) DO UPDATE SET status = 'rolled_back'
           WHERE bets.status = 'settled'
         RETURNING player_id, points`,
        [betId],
      );

      if (bet && bet.points !== '0') {
        await this.takePointsBack(tx, bet.player_id, bet.points);
      }
    });
  }

  private async takePointsBack(tx: EntityManager, playerId: string, points: string): Promise<void> {
    // The lock must be a separate query: the next one then sees every bet saved before it.
    // Otherwise concurrent events could make reached_at be calculated from stale data.
    await tx.query('SELECT 1 FROM player_scores WHERE player_id = $1 FOR UPDATE', [playerId]);
    await tx.query(
      `UPDATE player_scores SET
         points = points - $2,
         reached_at = (
           SELECT max(settled_at) FROM bets
           WHERE player_id = $1 AND status = 'settled' AND points > 0
         )
       WHERE player_id = $1`,
      [playerId, points],
    );
  }

  /**
   * The same betId with different data is a source error, not a repeated delivery.
   * If the rollback came before the bet, there is no bet data yet and nothing to compare with.
   */
  private async assertSameBet(tx: EntityManager, bet: BetSettled): Promise<void> {
    const [saved]: { same: boolean }[] = await tx.query(
      `SELECT player_id IS NULL OR (
                player_id = $2 AND currency = $3 AND stake = $4
                AND win_amount = $5 AND settled_at = $6
              ) AS same
       FROM bets WHERE bet_id = $1`,
      [bet.betId, bet.playerId, bet.currency, bet.stake, bet.winAmount, bet.settledAt],
    );
    if (!saved.same) {
      throw new InvalidEventError(`Bet ${bet.betId} is already saved with different data`);
    }
  }
}
