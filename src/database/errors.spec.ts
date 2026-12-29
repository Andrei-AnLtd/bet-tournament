import { QueryFailedError, QueryRunnerAlreadyReleasedError } from 'typeorm';
import { isDatabaseFault, isInvalidData, NoConnectionError } from './errors.js';

const queryError = (code?: string) =>
  new QueryFailedError('', [], Object.assign(new Error('failure'), { code }));

describe('database errors', () => {
  it.each([
    ['read-only mode', '25006'],
    ['disk is full', '53100'],
    ['deadlock', '40P01'],
    ['database is shutting down', '57P01'],
    ['lost connection, no code', undefined],
  ])('database fault: %s', (_name, code) => {
    expect(isDatabaseFault(queryError(code))).toBe(true);
    expect(isInvalidData(queryError(code))).toBe(false);
  });

  it.each([
    ['no free connections', new NoConnectionError('sorry, too many clients already')],
    ['connection lost between two queries', new QueryRunnerAlreadyReleasedError()],
  ])('database fault: %s', (_name, error) => {
    expect(isDatabaseFault(error)).toBe(true);
  });

  it('invalid data: a date that does not exist', () => {
    expect(isInvalidData(queryError('22008'))).toBe(true);
    expect(isDatabaseFault(queryError('22008'))).toBe(false);
  });

  it.each([
    ['table constraint violation', queryError('23514')],
    ['error in the code', new TypeError('bug')],
  ])('unclear cause, needs retries: %s', (_name, error) => {
    expect(isDatabaseFault(error)).toBe(false);
    expect(isInvalidData(error)).toBe(false);
  });
});
