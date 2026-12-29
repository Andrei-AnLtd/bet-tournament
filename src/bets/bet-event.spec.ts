import { BET_ROLLBACK, BET_SETTLED, InvalidEventError, parseBetEvent } from './bet-event.js';

const valid = {
  betId: 'bet-1',
  playerId: 'player-1',
  currency: 'EUR',
  stake: '10.00',
  winAmount: '25.50',
  settledAt: '2026-01-15T12:00:00Z',
};

const settled = (changes: object = {}) =>
  parseBetEvent(BET_SETTLED, Buffer.from(JSON.stringify({ ...valid, ...changes })));

describe('parseBetEvent', () => {
  it('принимает событие по схеме из задания', () => {
    expect(settled()).toEqual({ type: BET_SETTLED, data: valid });
  });

  it('принимает числа и приводит их к строкам', () => {
    const { data } = settled({ betId: 42, stake: 10, winAmount: 0.0000001 });
    expect(data).toMatchObject({
      betId: '42',
      stake: '10',
      winAmount: '0.0000001',
    });
  });

  it('принимает число с погрешностью float: 0.1 * 0.012', () => {
    expect(settled({ winAmount: 0.1 * 0.012 }).data).toMatchObject({
      winAmount: '0.0012000000000000001',
    });
  });

  it('не различает регистр валюты и пропускает незнакомые поля', () => {
    expect(settled({ currency: 'eur', extra: true }).data).toEqual(valid);
  });

  it.each([
    ['отрицательная сумма', { winAmount: '-1' }],
    ['слишком большая степень', { winAmount: '1e1000000' }],
    ['слишком длинная сумма', { winAmount: '1234567890123' }],
    ['не число', { stake: 'много' }],
    ['нет игрока', { playerId: undefined }],
    ['пустой betId', { betId: '' }],
    ['недопустимые символы в betId', { betId: 'bet\u0000' }],
    ['дата без часового пояса', { settledAt: '2026-01-15T12:00:00' }],
  ])('отклоняет: %s', (_name, changes) => {
    expect(() => settled(changes)).toThrow(InvalidEventError);
  });

  it.each([
    ['не JSON', Buffer.from('{oops')],
    ['пустое тело', Buffer.alloc(0)],
    ['не UTF-8 внутри id', Buffer.from('{"betId":"Jos\xe9"}', 'latin1')],
    ['число, которое JSON прочитает неточно', Buffer.from('{"betId":9007199254740993}')],
  ])('отклоняет тело: %s', (_name, body) => {
    expect(() => parseBetEvent(BET_ROLLBACK, body)).toThrow(InvalidEventError);
  });

  it('отклоняет неизвестный тип события', () => {
    expect(() => parseBetEvent('bet.placed', Buffer.from('{}'))).toThrow(InvalidEventError);
  });

  it('принимает отмену со всеми полями из задания', () => {
    const event = parseBetEvent(BET_ROLLBACK, Buffer.from(JSON.stringify(valid)));
    expect(event).toEqual({ type: BET_ROLLBACK, data: { betId: 'bet-1' } });
  });

  it('для отмены достаточно betId', () => {
    const event = parseBetEvent(BET_ROLLBACK, Buffer.from('{"betId":"bet-1"}'));
    expect(event).toEqual({ type: BET_ROLLBACK, data: { betId: 'bet-1' } });
  });
});
