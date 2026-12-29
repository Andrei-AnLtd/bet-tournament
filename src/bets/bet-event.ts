import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { idSchema } from '../common/id.js';

export const BET_SETTLED = 'bet.settled';
export const BET_ROLLBACK = 'bet.rollback';

// Типы полей в задании не указаны, поэтому числа тоже принимаются. Внутри сервиса всё строки.
const id = z.union([z.string(), z.int().nonnegative()]).transform(String).pipe(idSchema);

// Ограничение длины отсекает значения вроде 1e1000000 до того, как начнутся вычисления.
// 40 знаков после точки хватает и для маленьких чисел из JSON вроде 0.0012000000000000001.
const amount = z
  .union([z.string(), z.number().transform((value) => new Decimal(value).toFixed())])
  .pipe(z.string().regex(/^\d{1,12}(\.\d{1,40})?$/, 'Ожидается неотрицательное десятичное число'));

const settledSchema = z.object({
  betId: id,
  playerId: id,
  currency: z.string().min(1).max(10).toUpperCase(),
  stake: amount,
  winAmount: amount,
  settledAt: z.iso.datetime({ offset: true }),
});

// Для отмены нужен только betId: игрок и очки берутся из сохранённой ставки.
const rollbackSchema = z.object({ betId: id });

export type BetSettled = z.infer<typeof settledSchema>;
export type BetRollback = z.infer<typeof rollbackSchema>;
export type BetEvent =
  { type: typeof BET_SETTLED; data: BetSettled } | { type: typeof BET_ROLLBACK; data: BetRollback };

/** Событие неверно само по себе: повтор не поможет, нужно разбираться вручную. */
export class InvalidEventError extends Error {
  override name = 'InvalidEventError';
}

/** Тип события передаётся в routing key, тело точно соответствует схеме из задания. */
export function parseBetEvent(routingKey: string, content: Buffer): BetEvent {
  switch (routingKey) {
    case BET_SETTLED:
      return { type: BET_SETTLED, data: parse(settledSchema, content) };
    case BET_ROLLBACK:
      return { type: BET_ROLLBACK, data: parse(rollbackSchema, content) };
    default:
      throw new InvalidEventError(`Неизвестный тип события: ${routingKey}`);
  }
}

function parse<T>(schema: z.ZodType<T>, content: Buffer): T {
  let json: unknown;
  try {
    json = JSON.parse(content.toString('utf8'));
  } catch {
    throw new InvalidEventError('Тело сообщения не JSON');
  }
  const result = schema.safeParse(json);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new InvalidEventError(issues.join('; '));
  }
  return result.data;
}
