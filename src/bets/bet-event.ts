import type { ConsumeMessage } from 'amqplib';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { idSchema } from '../common/id.js';

export const BET_SETTLED = 'bet.settled';
export const BET_ROLLBACK = 'bet.rollback';

// The task does not specify field types, so numbers are accepted too. Inside the service everything is a string.
const id = z.union([z.string(), z.int().nonnegative()]).transform(String).pipe(idSchema);

// The length limit rejects values like 1e1000000 before any calculation starts.
// 40 decimal places are enough even for small JSON numbers like 0.0012000000000000001.
const amount = z
  .union([z.string(), z.number().transform((value) => new Decimal(value).toFixed())])
  .pipe(z.string().regex(/^\d{1,12}(\.\d{1,40})?$/, 'Expected a non-negative decimal number'));

const settledSchema = z.object({
  betId: id,
  playerId: id,
  currency: z.string().min(1).max(10).toUpperCase(),
  stake: amount,
  winAmount: amount,
  settledAt: z.iso.datetime({ offset: true }),
});

// A rollback only needs betId: the player and the points come from the saved bet.
const rollbackSchema = z.object({ betId: id });

export type BetSettled = z.infer<typeof settledSchema>;
export type BetRollback = z.infer<typeof rollbackSchema>;
export type BetEvent =
  { type: typeof BET_SETTLED; data: BetSettled } | { type: typeof BET_ROLLBACK; data: BetRollback };

/** The event itself is invalid: retrying will not help, it needs manual investigation. */
export class InvalidEventError extends Error {
  override name = 'InvalidEventError';
}

/**
 * The event type is passed in the routing key, the body matches the schema from the task exactly.
 *
 * When an event is moved back from the dead-letter queue, RabbitMQ replaces the routing key with the queue
 * name. In that case the type comes from the message properties, where the service saved it.
 */
export function getEventType({ fields, properties }: ConsumeMessage): string {
  const known: unknown[] = [BET_SETTLED, BET_ROLLBACK];
  return !known.includes(fields.routingKey) && known.includes(properties.type)
    ? properties.type
    : fields.routingKey;
}

export function parseBetEvent(type: string, content: Buffer): BetEvent {
  switch (type) {
    case BET_SETTLED:
      return { type: BET_SETTLED, data: parse(settledSchema, content) };
    case BET_ROLLBACK:
      return { type: BET_ROLLBACK, data: parse(rollbackSchema, content) };
    default:
      throw new InvalidEventError(`Unknown event type: ${type}`);
  }
}

function parse<T>(schema: z.ZodType<T>, content: Buffer): T {
  let json: unknown;
  try {
    json = JSON.parse(content.toString('utf8'));
  } catch {
    throw new InvalidEventError('Message body is not valid JSON');
  }
  const result = schema.safeParse(json);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new InvalidEventError(issues.join('; '));
  }
  return result.data;
}
