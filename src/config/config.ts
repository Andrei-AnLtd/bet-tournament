import { z } from 'zod';

export const POINTS_BASES = ['win_amount', 'net_win'] as const;
export type PointsBasis = (typeof POINTS_BASES)[number];

/** Checked at startup: the service does not start with invalid settings. */
export const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
  POINTS_BASIS: z.enum(POINTS_BASES).default('win_amount'),
});

export type Config = z.infer<typeof configSchema>;
