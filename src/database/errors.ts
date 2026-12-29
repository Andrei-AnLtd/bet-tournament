import { QueryFailedError, QueryRunnerAlreadyReleasedError } from 'typeorm';

// The first two characters of a PostgreSQL error code are its class:
// https://www.postgresql.org/docs/current/errcodes-appendix.html
const DATA_EXCEPTION = '22';
const CONSTRAINT_VIOLATION = '23';

/** Could not connect: the database is unavailable or has no free connections left. */
export class NoConnectionError extends Error {
  override name = 'NoConnectionError';
}

function errorClass(error: QueryFailedError<Error & { code?: string }>): string | undefined {
  return error.driverError.code?.slice(0, 2);
}

/** The database rejected the data itself, for example a date that does not exist. Retrying will not help. */
export function isInvalidData(error: unknown): boolean {
  return error instanceof QueryFailedError && errorClass(error) === DATA_EXCEPTION;
}

/**
 * The event was not saved because of the database state, not the data: no connection, read-only mode,
 * full disk, deadlock. The same event will succeed once the database recovers.
 */
export function isDatabaseFault(error: unknown): boolean {
  if (error instanceof QueryFailedError) {
    return ![DATA_EXCEPTION, CONSTRAINT_VIOLATION].includes(errorClass(error) ?? '');
  }
  // The second error means that the connection was lost between two queries.
  return error instanceof NoConnectionError || error instanceof QueryRunnerAlreadyReleasedError;
}
