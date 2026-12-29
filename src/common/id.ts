import { z } from 'zod';

/**
 * The rule for betId and playerId. The same one applies to events and to the X-Player-Id header,
 * so any player who has earned points can find themselves in the leaderboard.
 *
 * Leading and trailing spaces are not allowed: HTTP strips them, and such a player would not be found.
 * PostgreSQL rejects control characters, and corrupted ones (U+FFFD) could merge different ids into one.
 */
export const idSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((id) => id === id.trim(), 'Leading or trailing spaces')
  .regex(/^[^\p{Cc}\p{Cs}\uFFFD]*$/u, 'Invalid characters');
