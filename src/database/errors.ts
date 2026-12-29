import { QueryFailedError } from 'typeorm';

// The first two characters of a PostgreSQL error code are its class:
// https://www.postgresql.org/docs/current/errcodes-appendix.html
const DATA_EXCEPTION = '22';
const CONSTRAINT_VIOLATION = '23';

function errorClass(error: QueryFailedError<Error & { code?: string }>): string | undefined {
  return error.driverError.code?.slice(0, 2);
}

/** The database rejected the data itself, for example a date that does not exist. Retrying will not help. */
export function isInvalidData(error: unknown): boolean {
  return error instanceof QueryFailedError && errorClass(error) === DATA_EXCEPTION;
}

/**
 * The query failed because of the database state, not the data: lost connection, read-only mode,
 * full disk, deadlock. The same event will succeed once the database recovers.
 */
export function isDatabaseFault(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    ![DATA_EXCEPTION, CONSTRAINT_VIOLATION].includes(errorClass(error) ?? '')
  );
}
