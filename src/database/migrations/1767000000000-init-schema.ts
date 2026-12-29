import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitSchema1767000000000 implements MigrationInterface {
  name = 'InitSchema1767000000000';

  async up(runner: QueryRunner): Promise<void> {
    // Одна строка на ставку. Первичный ключ защищает от повторного начисления.
    // Если отмена пришла раньше расчёта, известен только bet_id, остальные поля пустые.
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

    // Нужен при отмене: находит последнюю действующую ставку игрока, которая принесла очки.
    await runner.query(`
      CREATE INDEX bets_scoring_idx ON bets (player_id, settled_at)
      WHERE status = 'settled' AND points > 0
    `);

    // Готовый счёт игрока: сумма очков его действующих ставок и момент, когда он её набрал.
    await runner.query(`
      CREATE TABLE player_scores (
        player_id   text COLLATE "C" PRIMARY KEY,
        points      bigint NOT NULL CHECK (points >= 0),
        reached_at  timestamptz,
        CHECK (points = 0 OR reached_at IS NOT NULL)
      )
    `);

    // Повторяет порядок рейтинга, поэтому топ-100 читается без сортировки.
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
