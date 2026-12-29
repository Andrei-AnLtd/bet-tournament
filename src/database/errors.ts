import { QueryFailedError } from 'typeorm';

// Первые два символа кода ошибки PostgreSQL - её класс:
// https://www.postgresql.org/docs/current/errcodes-appendix.html
const DATA_EXCEPTION = '22';
const CONSTRAINT_VIOLATION = '23';

function errorClass(error: QueryFailedError<Error & { code?: string }>): string | undefined {
  return error.driverError.code?.slice(0, 2);
}

/** База не приняла сами данные, например несуществующую дату. Повтор не поможет. */
export function isInvalidData(error: unknown): boolean {
  return error instanceof QueryFailedError && errorClass(error) === DATA_EXCEPTION;
}

/**
 * Запрос не выполнен из-за состояния базы, а не из-за данных: обрыв связи, режим «только чтение»,
 * нет места на диске, взаимная блокировка. То же событие пройдёт, когда база придёт в порядок.
 */
export function isDatabaseFault(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    ![DATA_EXCEPTION, CONSTRAINT_VIOLATION].includes(errorClass(error) ?? '')
  );
}
