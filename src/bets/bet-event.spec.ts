import type { ConsumeMessage } from 'amqplib';
import {
  BET_ROLLBACK,
  BET_SETTLED,
  getEventType,
  InvalidEventError,
  parseBetEvent,
} from './bet-event.js';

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
  it('accepts an event that matches the schema from the task', () => {
    expect(settled()).toEqual({ type: BET_SETTLED, data: valid });
  });

  it('accepts numbers and converts them to strings', () => {
    const { data } = settled({ betId: 42, stake: 10, winAmount: 0.0000001 });
    expect(data).toMatchObject({
      betId: '42',
      stake: '10',
      winAmount: '0.0000001',
    });
  });

  it('accepts a number with a float error: 0.1 * 0.012', () => {
    expect(settled({ winAmount: 0.1 * 0.012 }).data).toMatchObject({
      winAmount: '0.0012000000000000001',
    });
  });

  it('ignores currency case and skips unknown fields', () => {
    expect(settled({ currency: 'eur', extra: true }).data).toEqual(valid);
  });

  it.each([
    ['negative amount', { winAmount: '-1' }],
    ['exponent is too large', { winAmount: '1e1000000' }],
    ['amount is too long', { winAmount: '1234567890123' }],
    ['not a number', { stake: 'many' }],
    ['missing player', { playerId: undefined }],
    ['empty betId', { betId: '' }],
    ['invalid characters in betId', { betId: 'bet\u0000' }],
    ['date without a time zone', { settledAt: '2026-01-15T12:00:00' }],
  ])('rejects: %s', (_name, changes) => {
    expect(() => settled(changes)).toThrow(InvalidEventError);
  });

  it.each([
    ['not JSON', Buffer.from('{oops')],
    ['empty body', Buffer.alloc(0)],
    ['invalid UTF-8 inside an id', Buffer.from('{"betId":"Jos\xe9"}', 'latin1')],
    ['number that JSON cannot read exactly', Buffer.from('{"betId":9007199254740993}')],
  ])('rejects body: %s', (_name, body) => {
    expect(() => parseBetEvent(BET_ROLLBACK, body)).toThrow(InvalidEventError);
  });

  it('rejects an unknown event type', () => {
    expect(() => parseBetEvent('bet.placed', Buffer.from('{}'))).toThrow(InvalidEventError);
  });

  it('accepts a rollback with all fields from the task', () => {
    const event = parseBetEvent(BET_ROLLBACK, Buffer.from(JSON.stringify(valid)));
    expect(event).toEqual({ type: BET_ROLLBACK, data: { betId: 'bet-1' } });
  });

  it('needs only betId for a rollback', () => {
    const event = parseBetEvent(BET_ROLLBACK, Buffer.from('{"betId":"bet-1"}'));
    expect(event).toEqual({ type: BET_ROLLBACK, data: { betId: 'bet-1' } });
  });
});

describe('getEventType', () => {
  it.each([
    ['routing key', BET_SETTLED, undefined, BET_SETTLED],
    ['routing key is more important than the property', BET_SETTLED, BET_ROLLBACK, BET_SETTLED],
    ['moved back from the dead-letter queue', 'some.queue', BET_ROLLBACK, BET_ROLLBACK],
    ['unknown everywhere', 'some.queue', 'other', 'some.queue'],
  ])('%s', (_name, routingKey, type, expected) => {
    const message = { fields: { routingKey }, properties: { type } } as unknown as ConsumeMessage;
    expect(getEventType(message)).toBe(expected);
  });
});
