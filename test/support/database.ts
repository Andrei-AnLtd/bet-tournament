import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { inject } from 'vitest';
import { InitSchema1767000000000 } from '../../src/database/migrations/1767000000000-init-schema.js';

/** A separate empty database for each test file, so that they do not affect each other. */
export async function createDatabaseUrl(): Promise<string> {
  const url = new URL(inject('postgresUrl'));
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = await new DataSource({
    type: 'postgres',
    url: url.href,
  }).initialize();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.destroy();
  url.pathname = name;
  return url.href;
}

export async function connect(url: string): Promise<DataSource> {
  return new DataSource({
    type: 'postgres',
    url,
    migrations: [InitSchema1767000000000],
    migrationsRun: true,
    poolSize: 10,
    connectTimeoutMS: 5000,
  }).initialize();
}

/** Turns on read-only mode, as in a failover to a standby database, and drops the connections. */
export async function setReadOnly(databaseUrl: string, readOnly: boolean): Promise<void> {
  const name = new URL(databaseUrl).pathname.slice(1);
  const admin = await new DataSource({
    type: 'postgres',
    url: inject('postgresUrl'),
  }).initialize();
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_read_only = ${readOnly}`);
  await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1', [
    name,
  ]);
  await admin.destroy();
}

export async function clean(db: DataSource): Promise<void> {
  await db.query('TRUNCATE bets, player_scores');
}

/** The main rule: each player score equals the sum of points of their active bets. */
export async function expectScoresMatchBets(db: DataSource): Promise<void> {
  const broken: unknown[] = await db.query(`
    WITH expected AS (
      SELECT player_id, sum(points) AS points, max(settled_at) AS reached_at
      FROM bets WHERE status = 'settled' AND points > 0
      GROUP BY player_id
    ), actual AS (
      SELECT * FROM player_scores WHERE points > 0
    )
    SELECT * FROM expected FULL JOIN actual USING (player_id)
    WHERE expected.points IS DISTINCT FROM actual.points
       OR expected.reached_at IS DISTINCT FROM actual.reached_at
  `);
  expect(broken).toEqual([]);
}
