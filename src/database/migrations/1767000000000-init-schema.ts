import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitSchema1767000000000 implements MigrationInterface {
  name = 'InitSchema1767000000000';

  async up(runner: QueryRunner): Promise<void> {
    // One row per bet. The primary key prevents scoring a bet twice.
    // If the rollback came before the bet, only bet_id is known and the other fields are empty.
    await runner.query(`
      CREATE TABLE bets (
        bet_id      text PRIMARY KEY,
        status      text NOT NULL CHECK (status IN ('settled', 'rolled_back')),
        player_id   text COLLATE "C",
        currency    text,
        stake       numeric,
        win_amount  numeric,
        usd_rate    numeric,
        points      bigint NOT NULL DEFAULT 0 CHECK (points >= 0),
        settled_at  timestamptz,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CHECK (
          status = 'rolled_back'
          OR num_nulls(player_id, currency, stake, win_amount, usd_rate, settled_at) = 0
        )
      )
    `);

    // Used by rollbacks: finds the latest active bet that earned the player points.
    await runner.query(`
      CREATE INDEX bets_scoring_idx ON bets (player_id, settled_at)
      WHERE status = 'settled' AND points > 0
    `);

    // Ready-made player score: the points of all active bets and the moment the player reached them.
    await runner.query(`
      CREATE TABLE player_scores (
        player_id   text COLLATE "C" PRIMARY KEY,
        points      bigint NOT NULL CHECK (points >= 0),
        reached_at  timestamptz,
        CHECK (points = 0 OR reached_at IS NOT NULL)
      )
    `);

    // Matches the leaderboard order, so the top 100 is read without sorting.
    await runner.query(`
      CREATE INDEX player_scores_rank_idx ON player_scores (points DESC, reached_at, player_id)
      WHERE points > 0
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE player_scores');
    await runner.query('DROP TABLE bets');
  }
}
