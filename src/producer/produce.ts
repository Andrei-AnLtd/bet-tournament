/**
 * End-to-end check: sends events to RabbitMQ and compares the points via GET /leaderboard.
 * Usage: npm run produce [-- number of random bets]
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { connect } from 'amqplib';
import { z } from 'zod';
import { BETS_EXCHANGE } from '../bets/topology.js';
import { configSchema } from '../config/config.js';
import type { Leaderboard } from '../leaderboard/leaderboard.service.js';
import { bulkScenario, demoScenario, type ProducedEvent } from './scenarios.js';

/** Give up only if the points have not changed for this long: a slow service is not an error. */
const STALL_TIMEOUT_MS = 60_000;

const env = configSchema
  .pick({ RABBITMQ_URL: true, POINTS_BASIS: true })
  .extend({ API_URL: z.url().default('http://localhost:3000') })
  .parse(process.env);
const betCount = z.coerce.number().int().min(0).max(100_000).default(1000).parse(process.argv[2]);

// Each run has its own prefix, so a repeated check does not interfere with the previous one.
const run = `run${Date.now()}`;
const demo = demoScenario(run, env.POINTS_BASIS);
const bulk = bulkScenario(run, env.POINTS_BASIS, betCount);
const events = [...demo.events, ...bulk.events];
const expected = new Map([...demo.expected, ...bulk.expected]);

await getLeaderboard(); // the service is running, so the queue already exists
await publish(events);
console.log(`Events sent: ${events.length}. Waiting for processing...`);

const mismatches = await waitForExpectedPoints();

console.table((await getLeaderboard()).top.slice(0, 10));
if (mismatches.length > 0) {
  console.table(mismatches);
  console.error(`ERROR: points do not match for ${mismatches.length} of ${expected.size} players`);
  process.exitCode = 1;
} else {
  console.log(`OK: points match for all players (${expected.size})`);
}

async function publish(events: ProducedEvent[]): Promise<void> {
  const connection = await connect(env.RABBITMQ_URL);
  const channel = await connection.createConfirmChannel();
  for (const { type, body } of events) {
    channel.publish(BETS_EXCHANGE, type, Buffer.from(JSON.stringify(body)), {
      persistent: true,
    });
  }
  await channel.waitForConfirms();
  await connection.close();
}

/** Points must match twice in a row: this also catches a duplicate that is processed last. */
async function waitForExpectedPoints() {
  let previousMatched = false;
  let previousState = '';
  let changedAt = Date.now();
  for (;;) {
    const mismatches = await findMismatches();
    const matched = mismatches.length === 0;
    const state = JSON.stringify(mismatches);
    if (state !== previousState) {
      previousState = state;
      changedAt = Date.now();
    }
    if ((matched && previousMatched) || Date.now() - changedAt > STALL_TIMEOUT_MS) {
      return mismatches;
    }
    previousMatched = matched;
    await sleep(1000);
  }
}

async function findMismatches() {
  const mismatches: { playerId: string; expected: number; actual?: number }[] = [];
  for (const [playerId, points] of expected) {
    const { player } = await getLeaderboard(playerId);
    if (player?.points !== points) {
      mismatches.push({ playerId, expected: points, actual: player?.points });
    }
  }
  return mismatches;
}

async function getLeaderboard(playerId?: string): Promise<Leaderboard> {
  const response = await fetch(`${env.API_URL}/leaderboard`, {
    headers: playerId ? { 'X-Player-Id': playerId } : {},
  });
  if (!response.ok) {
    throw new Error(`GET /leaderboard returned ${response.status}`);
  }
  return (await response.json()) as Leaderboard;
}
