import { configSchema } from './config.js';

const required = {
  DATABASE_URL: 'postgres://user:password@localhost:5432/db',
  RABBITMQ_URL: 'amqp://localhost:5672',
};

describe('configSchema', () => {
  it('uses the full payout by default', () => {
    expect(configSchema.parse(required)).toMatchObject({ PORT: 3000, POINTS_BASIS: 'win_amount' });
  });

  it('allows net_win', () => {
    const config = configSchema.parse({ ...required, POINTS_BASIS: 'net_win' });
    expect(config.POINTS_BASIS).toBe('net_win');
  });

  it.each([
    ['missing database URL', { DATABASE_URL: undefined }],
    ['missing RabbitMQ URL', { RABBITMQ_URL: undefined }],
    ['wrong protocol', { DATABASE_URL: 'http://localhost' }],
    ['unknown points basis', { POINTS_BASIS: 'stake' }],
    ['invalid port', { PORT: 'abc' }],
  ])('rejects: %s', (_name, changes) => {
    expect(configSchema.safeParse({ ...required, ...changes }).success).toBe(false);
  });
});
