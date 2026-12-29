import { QueryFailedError } from 'typeorm';
import { isDatabaseFault, isInvalidData } from './errors.js';

const queryError = (code?: string) =>
  new QueryFailedError('', [], Object.assign(new Error('сбой'), { code }));

describe('ошибки базы', () => {
  it.each([
    ['только чтение', '25006'],
    ['нет места на диске', '53100'],
    ['взаимная блокировка', '40P01'],
    ['база останавливается', '57P01'],
    ['обрыв связи, кода нет', undefined],
  ])('виновата база: %s', (_name, code) => {
    expect(isDatabaseFault(queryError(code))).toBe(true);
    expect(isInvalidData(queryError(code))).toBe(false);
  });

  it('виноваты данные: несуществующая дата', () => {
    expect(isInvalidData(queryError('22008'))).toBe(true);
    expect(isDatabaseFault(queryError('22008'))).toBe(false);
  });

  it.each([
    ['нарушено ограничение таблицы', queryError('23514')],
    ['ошибка в коде', new TypeError('баг')],
  ])('причина неясна, нужны повторы: %s', (_name, error) => {
    expect(isDatabaseFault(error)).toBe(false);
    expect(isInvalidData(error)).toBe(false);
  });
});
