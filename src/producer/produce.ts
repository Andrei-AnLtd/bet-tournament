/**
 * Проверка сервиса целиком: отправляет события в RabbitMQ и сверяет очки через GET /leaderboard.
 * Запуск: npm run produce [-- количество случайных ставок]
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { connect } from 'amqplib';
import { z } from 'zod';
import { BETS_EXCHANGE } from '../bets/topology.js';
import { configSchema } from '../config/config.js';
import type { Leaderboard } from '../leaderboard/leaderboard.service.js';
import { bulkScenario, demoScenario, type ProducedEvent } from './scenarios.js';

const TIMEOUT_MS = 60_000;

const env = configSchema
  .pick({ RABBITMQ_URL: true, POINTS_BASIS: true })
  .extend({ API_URL: z.url().default('http://localhost:3000') })
  .parse(process.env);
const betCount = z.coerce.number().int().min(0).max(100_000).default(1000).parse(process.argv[2]);

// Свой префикс у каждого запуска, чтобы повторная проверка не мешала предыдущей.
const run = `run${Date.now()}`;
const demo = demoScenario(run, env.POINTS_BASIS);
const bulk = bulkScenario(run, env.POINTS_BASIS, betCount);
const events = [...demo.events, ...bulk.events];
const expected = new Map([...demo.expected, ...bulk.expected]);

await getLeaderboard(); // сервис запущен, значит очередь уже создана
await publish(events);
console.log(`Отправлено событий: ${events.length}. Жду обработки...`);

const mismatches = await waitForExpectedPoints();

console.table((await getLeaderboard()).top.slice(0, 10));
if (mismatches.length > 0) {
  console.table(mismatches);
  console.error(`ОШИБКА: очки не совпали у ${mismatches.length} из ${expected.size} игроков`);
  process.exitCode = 1;
} else {
  console.log(`OK: очки совпали у всех игроков (${expected.size})`);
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

/** Очки должны совпасть дважды подряд: так видно и повтор, который обработан последним. */
async function waitForExpectedPoints() {
  const deadline = Date.now() + TIMEOUT_MS;
  let previousMatched = false;
  for (;;) {
    const mismatches = await findMismatches();
    const matched = mismatches.length === 0;
    if ((matched && previousMatched) || Date.now() > deadline) {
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
    throw new Error(`GET /leaderboard вернул ${response.status}`);
  }
  return (await response.json()) as Leaderboard;
}
